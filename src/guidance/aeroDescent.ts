/**
 * 气动下降段制导（docs/03 第 4 节）：无动力段唯一的控制手段是 4 片栅格翼。
 * 落点误差 → 比例导引横向加速度指令 → 攻角/倾侧角 → 4 片偏角。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, Vec3, VehicleState } from '@/types'
import { DEG, V, clamp } from '@/core/math'
import { FALCON9, normalForceCoefficient } from '@/vehicle/falcon9'
import { attitudeFromEnuThrustDirection, predictImpactPoint, type GuidanceContext } from './predictor'
import { createLandingGuidance, type LandingGuidance } from './landing'

const AOA_MAX = 20 * DEG // docs/03 4.1 节
const CN_MAX = normalForceCoefficient(AOA_MAX) // 复用 vehicle/falcon9.ts 已实现的 CN(α)

/**
 * 期望横向加速度：比例导引 + 阻尼（docs/03 4.1 节）。
 * e 是落点误差矢量（目标 − 预报落点），vLateral 是当前水平速度。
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
 * 栅格翼 4 片偏角反解（docs/03 4.2 节），这里只用攻角/倾侧角构造一个无滚转
 * 分量的前馈估计——真正的姿态闭环力矩分配（含滚转、饱和后残差转移）是
 * control/allocation.ts 的职责，两者的关系见任务报告"关键设计决策"一节。
 */
export function allocateGridfins(aoaCmd: number, bankAngle: number): GridfinAllocation {
  const maxDeflect = FALCON9.gridFin.maxDeflect
  const raw = clamp(aoaCmd, -maxDeflect, maxDeflect)
  const saturated = Math.abs(aoaCmd) > maxDeflect
  const pitch = raw * Math.cos(bankAngle)
  const yaw = raw * Math.sin(bankAngle)
  return { deflections: [pitch, yaw, -pitch, -yaw], saturated }
}

export interface AeroDescentGuidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
}

export function createAeroDescentGuidance(ctx: GuidanceContext): AeroDescentGuidance {
  const landing: LandingGuidance = createLandingGuidance(ctx)

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const saturated: string[] = []
    const r = derived.enuPosition
    const v = derived.enuVelocity
    const mass = derived.mass
    const q = derived.dynamicPressure

    const prediction = predictImpactPoint({ t: 0, position: r, velocity: v, mass }, ctx.env, ctx.targetSite)
    const e = V.negate(prediction.point) // 目标在原点：误差 = 0 - 预报落点
    const impactPointError = V.length(e)
    const tGo = Math.max(prediction.timeToImpact, 0.5)

    const vLateral = V.create(v.x, v.y, 0)
    let aLatCmd = computeLateralAccelCommand(e, vLateral, tGo, ctx.config.gains.aeroKp, ctx.config.gains.aeroKd)

    const refArea = FALCON9.gridFin.count * FALCON9.gridFin.area
    const aLatMax = (q * refArea * CN_MAX) / mass
    const aLatMagRaw = V.length(aLatCmd)
    // clampMagnitude 对 maxLen=0 也正确处理（退化为零矢量）——q̄ 过低时栅格翼
    // 完全没有横向权能（docs/03 4.3 节），必须能把指令压到零，而不是只在
    // aLatMax>0 时才生效，否则动压极低时会把未经约束的指令误当作可行值下发。
    aLatCmd = V.clampMagnitude(aLatCmd, aLatMax)
    if (aLatMagRaw > aLatMax + 1e-9) saturated.push('aero_lateral_accel_limit')

    const aoaCmd = angleOfAttackForLateralAccel(V.length(aLatCmd), mass, q, refArea)
    const bankAngle = Math.atan2(aLatCmd.x, aLatCmd.y) // atan2(east, north)，docs/03 4.1 节

    const velDir = V.length(v) > 1e-6 ? V.normalize(v) : V.create(0, 0, -1)
    const retroDir = V.negate(velDir)
    const bankAxis = V.create(Math.sin(bankAngle), Math.cos(bankAngle), 0)
    const bankAxisPerp = V.normalize(V.rejectFrom(bankAxis, velDir))
    const thrustDirEnu =
      V.lengthSq(bankAxisPerp) > 1e-9
        ? V.normalize(V.add(V.scale(retroDir, Math.cos(aoaCmd)), V.scale(bankAxisPerp, Math.sin(aoaCmd))))
        : retroDir
    const qCmd = attitudeFromEnuThrustDirection(thrustDirEnu, ctx.targetSite, state.t, ctx.frames)

    const allocation = allocateGridfins(aoaCmd, bankAngle)
    if (allocation.saturated) saturated.push('gridfin_limit')

    const ignitionMargin = landing.ignitionMargin(derived)
    const ignitionAltitude = landing.ignitionAltitude(derived)

    const reason = `落点误差 ${impactPointError.toFixed(0)}m（t_go≈${tGo.toFixed(1)}s），攻角 ${(
      (aoaCmd * 180) /
      Math.PI
    ).toFixed(1)}°，倾侧角 ${((bankAngle * 180) / Math.PI).toFixed(0)}°（${
      saturated.length > 0 ? saturated.join('/') : '未饱和'
    }），点火裕度 ${Number.isFinite(ignitionMargin) ? `${ignitionMargin.toFixed(1)}m/s` : '窗口未开启'}${
      Number.isFinite(ignitionAltitude) ? `，点火高度 ${ignitionAltitude.toFixed(0)}m` : ''
    }`

    const debug: GuidanceDebug = {
      tGo: NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin,
      ignitionAltitude,
      impactPointError,
      saturated,
      iterations: 0,
      reason,
    }

    return {
      phase: 'AERO_DESCENT',
      aCmd: V.create(aLatCmd.x, aLatCmd.y, 0),
      qCmd,
      engineCount: 0,
      throttle: 0,
      gridfinCmd: allocation.deflections,
      debug,
    }
  }

  return { compute }
}
