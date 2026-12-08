/**
 * 气动下降段制导（docs/03 第 4 节）：无动力段唯一的控制手段是 4 片栅格翼。
 * 落点误差 → 比例导引横向加速度指令 → 攻角/倾侧角 → 指令姿态 → 配平前馈偏角。
 *
 * 末尾那一步是 docs/08 补上的：姿态给出去还不够，PD 结构上守不住非零配平攻角，
 * 必须同时把抵消气动恢复力矩的栅格翼偏角一并算出来，作为前馈叠加到闭环分配上。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import { surfaceElevationOf } from '@/core/sites'
import { aeroLeverArm, bodyAeroMoment, gridfinDeflectionsForMoment } from '@/vehicle/aeroModel'
import { NEW_SHEPARD_DRAG_BRAKE_ALTITUDE } from '@/vehicle/newShepard'
import { dragCoefficient, normalForceCoefficient, normalForceScale, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'
import { attitudeFromEnuThrustDirection, predictImpactPoint, type GuidanceContext } from './predictor'
import { createLandingGuidance, type LandingGuidance } from './landing'
import { catchDivertPoint } from './catchLanding'
import { OFF_BARGE_AIMPOINT } from './hoverLanding'

const AOA_MAX = 20 * DEG // docs/03 4.1 节
const CN_MAX = normalForceCoefficient(AOA_MAX) // 复用 vehicle/spec.ts 已实现的 CN(α)


/**
 * 期望横向加速度：比例导引 + 阻尼（docs/03 4.1 节）。
 * e 是落点误差矢量（目标 − 预报落点），vLateral 是当前水平速度。
 *
 * ⚠️ `tGo` 传进来的是到**地面**的弹道时间，而气动段在点火高度就交班了
 * （RTLS 实测约 3.7 km、ASDS 约 1.9 km）。这个口径差让比例项系统性偏小：
 * 实测末段 tGo 高估剩余机动窗口约 2.2 倍，指令因此小 4.8 倍。当前靠把
 * `kp` 整定到死拍值（=2）之上吸收，不是靠改口径——因为 `solveIgnitionAltitude`
 * 在气动段绝大部分时间返回 NaN（高空全推力烧下去必然先烧干，是如实报告
 * 而非缺陷），拿不到点火高度就算不出真实窗口。登记为 docs/06 E42。
 *
 * 试过给 tGo 加下限（5/10/15 s）来压末段的 1/tGo² 发散，三种下限对两个
 * 回收模式的落点与触地姿态**都无可测影响**，已排除，不要重复尝试。
 *
 * ---
 *
 * **关于阻尼项（`kd`）：默认 0，且实测任何非零值都更差——这不是待整定项。**
 *
 * 它乘的是 `vLateral`（绝对水平地速），不是落点误差的变化率 `ė`，作用对象是错的
 * （docs/06 E36）。但**修正作用对象不会带来收益**，因为气动段根本不需要阻尼：
 * 实测预报落点误差全程单调收敛（RTLS 900 → 5.4 m、ASDS 1238 → 27 m），7,599 个
 * 采样点里误差回升只占 0.2%，单次最大回升 0.05 m——纯数值噪声。没有振荡也没有
 * 过冲，阻尼项无事可做；给一个已经单调收敛的系统加阻尼只会减缓收敛。
 *
 * 非零 kd 的实测代价（D8 修正后的动力学，ASDS 标称落点）：
 * `0 → 3.83 m`、`0.02 → 5.12`、`0.05 → 7.12`、`0.1 → 10.63`，单调恶化。机理是
 * E36 记的那个：阻尼项刹掉的是**下程运动本身**，而 ASDS 正是下程回收。
 *
 * ⚠️ E36 原记的危害是"kd=0.1 时 ASDS 触地倾角 14.4°"——那是 D8 修正前的数字，
 * 现在同样工况倾角只有 3.78°。危害换了形式（从倾角变成落点），结论没变。
 */
export function computeLateralAccelCommand(e: Vec3, vLateral: Vec3, tGo: number, kp: number, kd: number): Vec3 {
  const tGoSafe = Math.max(tGo, 0.5)
  return V.sub(V.scale(e, kp / (tGoSafe * tGoSafe)), V.scale(vLateral, kd / tGoSafe))
}

/**
 * 由横向加速度幅值反解所需攻角，由 CN(α)=2·sin(α)cos(α)=sin(2α) 反解。
 *
 * 分母不带多余的 ×2：CN_MAX = normalForceCoefficient(AOA_MAX) 本身已经是
 * "2·sin·cos"，aLatMax = q̄·S·CN_MAX/m 与这里的反解必须严格互逆——把
 * aLatMax 代回本函数必须精确解出 AOA_MAX，饱和时的攻角指令才不会失真。
 * 之前的实现在分母里多乘了一次 2，导致饱和时反解出的攻角只有 AOA_MAX 的
 * 一半左右（约 9.4° 而非 20°），横向操纵权能被腰斩。
 */
export function angleOfAttackForLateralAccel(aLatMag: number, mass: number, dynamicPressure: number, refArea: number): number {
  if (dynamicPressure * refArea < 1e-6) return 0
  const ratio = clamp((aLatMag * mass) / (dynamicPressure * refArea), -1, 1)
  return Math.asin(ratio) / 2
}

export interface GridfinAllocation {
  deflections: [number, number, number, number]
  saturated: boolean
}

/**
 * 配平前馈的求解动压。**结果与动压无关**，取 1 Pa 只是避开 0/0：
 *
 * ```
 * q̄·S_fin·Cl_α·δ·arm  =  q̄·S_ref·CN(α)·|cp − com|   → q̄ 两边约掉
 * ```
 *
 * 恢复力矩与栅格翼力矩都正比于 q̄，配平偏角只取决于攻角与几何（压心随马赫数
 * 移动、质心随推进剂消耗变化）。在这里显式取单位动压，让"与 q̄ 无关"这件事
 * 在代码里是可见的，而不是靠调用方记得约分。
 *
 * ⚠️ docs/08 曾把左边写成 `2·S_fin`（抄自 control/allocation.ts 当时的错误
 * 系数，即 D10），据此算出的配平需求整体只有真值的一半，得出"最坏工况 15.2°、
 * 全部落在 20° 限幅内"的结论。实测正好差一倍：跨音速下约 10° 攻角就打满 20°，
 * 质心偏低时 8° 即饱和。这也是本函数不自己写解析式、而是调正向模型精确逆的原因。
 */
const TRIM_REFERENCE_Q = 1

/**
 * 栅格翼展开比例：制导层看不到真实展开进度（D7）。气动下降段远在分离后 2 s
 * 的展开耗时之外，按已展开完成处理。
 */
const TRIM_DEPLOY_RATIO = 1

/**
 * 配平前馈：解出把箭体**稳在**指令姿态所需的 4 片栅格翼偏角（docs/08）。
 *
 * 箭尾朝前再入时压心在质心之后，气动恢复力矩像一个刚度正比于动压的弹簧，把
 * 攻角拉回零。PD 姿态环原理上守不住非零配平攻角——稳态解
 * `α_act/α_cmd = I·Kp/(I·Kp + q̄·C)` 随动压塌向零，这是控制律结构缺一项，
 * 不是增益没调好。本函数补的就是缺的那一项：抵消恢复力矩，让 PD 只需处理残差。
 *
 * 取指令姿态（而非当前姿态）下的气流，因为配平量是**目标工作点**上的平衡控制；
 * 用当前姿态算会退化成又一路反馈。
 *
 * 偏角由 `gridfinDeflectionsForMoment` 反解，它是 `vehicle/aeroModel.ts` 正向
 * 力矩模型的精确逆——符号与系数不可能与物理层走样，这是本前馈唯一安全的构造
 * 方式（开环注入的符号错误会主动把箭体推离指令攻角，且动压越高错得越狠）。
 */
export function trimGridfinDeflections(
  spec: VehicleSpec,
  vAirBodyCmd: Vec3,
  mach: number,
  comOffset: number,
): GridfinAllocation {
  const restoring = bodyAeroMoment(spec, vAirBodyCmd, mach, TRIM_REFERENCE_Q, comOffset)
  const raw = gridfinDeflectionsForMoment(spec, V.negate(restoring), TRIM_REFERENCE_Q, TRIM_DEPLOY_RATIO)

  const maxDeflect = spec.gridFin.maxDeflect
  const maxAbs = Math.max(Math.abs(raw[0]), Math.abs(raw[1]), Math.abs(raw[2]), Math.abs(raw[3]))
  const saturated = maxAbs > maxDeflect
  // 整组等比缩放而非逐片钳位：4 片偏角是一个力矩矢量的分解，逐片钳位会扭转
  // 合成力矩的方向，等比缩放只减幅值。
  const scale = saturated ? maxDeflect / maxAbs : 1

  return {
    deflections: [raw[0] * scale, raw[1] * scale, raw[2] * scale, raw[3] * scale],
    saturated,
  }
}

export interface AeroDescentGuidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
}

export function createAeroDescentGuidance(ctx: GuidanceContext): AeroDescentGuidance {
  const spec = vehicleSpec(ctx.config.vehicle)
  const newGlenn = spec.id === 'NEW_GLENN'
  const suborbital = spec.id === 'NEW_SHEPARD'
  const landing: LandingGuidance = createLandingGuidance(ctx)
  const brakeAltitude = surfaceElevationOf(ctx.targetSite) + NEW_SHEPARD_DRAG_BRAKE_ALTITUDE
  const env = suborbital ? {
    ...ctx.env,
    dragAcceleration: (altitude: number, speed: number, mass: number) =>
      ctx.env.dragAcceleration(altitude, speed, mass, altitude <= brakeAltitude ? 1 : 0),
  } : ctx.env

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const saturated: string[] = []
    const r = derived.enuPosition
    const v = derived.enuVelocity
    const mass = derived.mass
    const q = derived.dynamicPressure

    const prediction = predictImpactPoint({ t: 0, position: r, velocity: v, mass }, env, ctx.targetSite)
    const aimPoint = newGlenn ? OFF_BARGE_AIMPOINT
      : ctx.config.recoveryMode === 'TOWER_CATCH' ? catchDivertPoint(ctx.config.catchDivertOffset) : null
    const e = aimPoint === null ? V.negate(prediction.point) : V.sub(aimPoint, prediction.point)
    const impactPointError = V.length(e)
    const tGo = Math.max(prediction.timeToImpact, 0.5)

    const vLateral = V.create(v.x, v.y, 0)
    let aLatCmd = computeLateralAccelCommand(e, vLateral, tGo, ctx.config.gains.aeroKp, ctx.config.gains.aeroKd)
    if (newGlenn) {
      // 低空把落点追踪逐步交给动力段，先消减单机悬停段难以吸收的横向动量。
      const captureWeight = clamp((10_000 - derived.terminalHeight) / 8_000, 0, 1)
      const approachVelocity = V.clampMagnitude(V.scale(e, 1 / tGo), 30)
      const braking = V.scale(V.sub(approachVelocity, vLateral), 0.4)
      aLatCmd = V.add(V.scale(aLatCmd, 1 - captureWeight), V.scale(braking, captureWeight))
    }

    const deployDragBrakes = suborbital && derived.altitude <= brakeAltitude
    let refArea = spec.gridFin.count * spec.gridFin.area * normalForceScale(spec, derived.mach)
    if (suborbital) {
      const cpArm = aeroLeverArm(spec, derived.mach, derived.comOffset).x
      const cd = dragCoefficient(spec, derived.mach) + (deployDragBrakes ? spec.dragBrakes!.extraDragCoefficient : 0)
      // 小攻角下，配平尾翼与箭体法向力同向，轴向阻力的侧分量反向。
      refArea = spec.refArea * Math.max(0, normalForceScale(spec, derived.mach) * (1 + cpArm / spec.gridFin.armFromCoM) - cd / 2)
      const approachVelocity = V.clampMagnitude(V.scale(V.create(-r.x, -r.y), 0.04), 24)
      const captureWeight = clamp((9500 - derived.terminalHeight) / 7000, 0, 1)
      aLatCmd = V.lerp(aLatCmd, V.scale(V.sub(approachVelocity, vLateral), 0.38), captureWeight)
    }
    const aLatMax = (q * refArea * (suborbital ? normalForceCoefficient(8 * DEG) : CN_MAX)) / mass
    const aLatMagRaw = V.length(aLatCmd)
    // clampMagnitude 对 maxLen=0 也正确处理（退化为零矢量）——q̄ 过低时栅格翼
    // 完全没有横向权能（docs/03 4.3 节），必须能把指令压到零，而不是只在
    // aLatMax>0 时才生效，否则动压极低时会把未经约束的指令误当作可行值下发。
    aLatCmd = V.clampMagnitude(aLatCmd, aLatMax)
    if (aLatMagRaw > aLatMax + 1e-9) saturated.push('aero_lateral_accel_limit')

    const aoaCmd = angleOfAttackForLateralAccel(V.length(aLatCmd), mass, q, refArea)
    const bankAngle = Math.atan2(aLatCmd.x, aLatCmd.y) // atan2(east, north)，docs/03 4.1 节

    // 姿态参考取**气流相对速度**而非对地速度：攻角、法向力、配平力矩全都
    // 作用在气流上，箭体要压住的是相对气团的姿态。零风时 vAir 与 v 逐位相同，
    // 因此这一改动不扰动无风工况。见 EnvironmentModel.wind 契约注释。
    const vAir = V.sub(v, ctx.env.wind(Math.max(derived.altitude, 0)))
    const velDir = V.length(vAir) > 1e-6 ? V.normalize(vAir) : V.create(0, 0, -1)
    const retroDir = V.negate(velDir)
    const bankAxis = V.create(Math.sin(bankAngle), Math.cos(bankAngle), 0)
    const bankAxisPerp = V.normalize(V.rejectFrom(bankAxis, velDir))
    // 箭头要倾向 aLatCmd 的**反方向**。气动法向力产生在"速度前端倾向的那一侧"：
    // 飞机箭头朝前，抬头得到向上的升力；本级箭尾朝前，速度前端是**箭尾**，
    // 于是箭头朝东倾 = 箭尾朝西倾 = 气动力向西。把箭头朝指令方向倾会得到
    // 精确反向的横向力（实测 cos = −1.000），是 docs/08 未能诊断出的真正根因。
    const thrustDirEnu =
      V.lengthSq(bankAxisPerp) > 1e-9
        ? V.normalize(V.sub(V.scale(retroDir, Math.cos(aoaCmd)), V.scale(bankAxisPerp, Math.sin(aoaCmd))))
        : retroDir
    const qCmd = attitudeFromEnuThrustDirection(thrustDirEnu, ctx.targetSite, state.t, ctx.frames)

    // 配平前馈在**指令姿态**下求解：把 vAir 转进 qCmd 的体轴系，解出稳住这个
    // 姿态所需的偏角。`derived.enuVelocity` 已扣除地球自转牵连，再减去制导
    // 装订的风廓线即得 vAir（与 physics/rigidbody.ts 的 `airRelativeVelocity`
    // 同源，差别只在这里用的是装订值、那里用的是真值）。
    //
    // ⚠️ 这里原先直接用 `v`，注释写着"制导层与预报器一样不建模风"——那是
    // 阶段 4 之前的事实。补上 `EnvironmentModel.wind` 之后两处一并改掉了；
    // 若再看到哪里拿对地速度当 vAir 用，那就是漏改。
    const vAirBodyCmd = Q.rotateInverse(qCmd, ctx.frames.enuVectorToEci(vAir, ctx.targetSite, state.t))
    const allocation = trimGridfinDeflections(spec, vAirBodyCmd, derived.mach, derived.comOffset)
    if (allocation.saturated) saturated.push('gridfin_limit')

    const ignitionMargin = landing.ignitionMargin(derived)
    const ignitionAltitude = landing.ignitionAltitude(derived)

    const miss = impactPointError.toFixed(0)
    const remaining = tGo.toFixed(1)
    const aoa = ((aoaCmd * 180) / Math.PI).toFixed(1)
    const bank = ((bankAngle * 180) / Math.PI).toFixed(0)
    const saturation = saturated.join('/')
    const margin = Number.isFinite(ignitionMargin) ? ignitionMargin.toFixed(1) : undefined
    const ignition = Number.isFinite(ignitionAltitude) ? ignitionAltitude.toFixed(0) : undefined

    const debug: GuidanceDebug = {
      projection: prediction.reachedGround ? { kind: 'impact', offset: prediction.point } : undefined,
      tGo: prediction.reachedGround ? prediction.timeToImpact : NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin,
      ignitionAltitude,
      impactPointError,
      saturated,
      iterations: 0,
      reason: `落点误差 ${miss}m（t_go≈${remaining}s），攻角 ${aoa}°，倾侧角 ${bank}°（${saturation || '未饱和'}），` +
        `点火裕度 ${margin === undefined ? '窗口未开启' : `${margin}m/s`}${ignition === undefined ? '' : `，点火高度 ${ignition}m`}`,
      reasonEn: `Landing error ${miss} m (t_go≈${remaining} s), angle of attack ${aoa}°, bank ${bank}° (${saturation || 'within limits'}), ` +
        `ignition margin ${margin === undefined ? 'window not open' : `${margin} m/s`}${ignition === undefined ? '' : `, ignition altitude ${ignition} m`}`,
    }

    return {
      phase: 'AERO_DESCENT',
      aCmd: V.create(aLatCmd.x, aLatCmd.y, 0),
      qCmd,
      engineCount: 0,
      throttle: 0,
      gridfinCmd: allocation.deflections,
      ...(deployDragBrakes ? { deployDragBrakes } : {}),
      debug,
    }
  }

  return { compute }
}
