/**
 * 控制分配（docs/03 第 7 节）：把姿态控制层给出的角加速度指令换算成力矩，
 * 按 TVC → 栅格翼 → RCS 优先级逐级分配，每一级都算出"实际达成的力矩"，
 * 残差才传给下一级——TVC 有 ±5° 硬限幅，饱和后的剩余力矩必须由后级补偿。
 *
 * 力矩指令与 TVC 力臂直接使用 derived.inertia / derived.comOffset（来自
 * physics/rigidbody.ts 的 massProperties() 真实质量特性），不再用细长杆
 * 惯量估算或半箭长力臂近似——质心随推进剂消耗在 7~21 m 之间大幅变化且
 * 非单调，取固定值会让 TVC 力臂差到一倍，等效于姿态环增益翻倍。
 */

import type { Vec3 } from '@/types'
import { V, clamp, smoothstep } from '@/core/math'
import type { EngineCount } from '@/types'
import { rcsMaxTorquePerAxis, type VehicleSpec } from '@/vehicle/spec'
import { gridfinDeflectionsForMoment, gridfinMoment, starshipAero } from '@/vehicle/aeroModel'
import { updateFlaps } from '@/vehicle/flap'

export interface AllocationInput {
  spec: VehicleSpec
  bodyAirflow?: Vec3
  mach?: number
  flapActual?: [number, number, number, number]
  /** 下一物理步时长，用真实作动速率回算已达成力矩。 */
  flapDt?: number
  /** 来自 control/attitude.ts 的角加速度指令 (rad/s²) */
  angularAccelCmd: Vec3
  /** 质心距箭底的距离 (m)，derived.comOffset——万向节在箭底，此即 TVC 力臂 */
  comOffset: number
  /** 主惯量 (kg·m²)，derived.inertia */
  inertia: Vec3
  /** 动压 (Pa) */
  dynamicPressure: number
  /** 当前点火台数，0 表示未点火（TVC 不可用） */
  engineCount: EngineCount
  /** 当前节流 [0,1] */
  throttle: number
  thrustScale: number
  /**
   * 栅格翼**实际展开比例** [0,1]，来自 `ActuatorState.gridfinDeployRatio`。
   *
   * 不是布尔量：展开要花 2 秒，期间偏角锁死（`effectiveRate = 0`）。用布尔量
   * 会让这 2 秒里的分配把力矩当成"已达成"从残差里扣掉，而栅格翼纹丝不动，
   * 后级也就不会去补这份缺口（D7）。分离前调用方传 0。
   */
  gridfinDeployRatio: number
}

export interface AllocationResult {
  flap?: [number, number, number, number]
  gimbalPitch: number
  gimbalYaw: number
  gridfin: [number, number, number, number]
  rcsTorque: Vec3
  rcsFiring: boolean
  saturated: string[]
  /** 供调试/测试：三级各自实际达成的力矩，之和应等于力矩指令（未整体饱和时）。 */
  achievedTorque: Vec3
}

/**
 * TVC 单轴力矩换算：力臂用调用方传入的真实质心-箭底距离（万向节在箭底）。
 *
 * **摆角与力矩反号**，两轴皆然，这不是笔误：
 * - 俯仰：绕 +Y 摆 θ 使推力方向变成 (cosθ, 0, −sinθ)，即 `F_z = −F·sinθ`，
 *   而 `τ_y = +arm·F_z`（见 `physics/rigidbody.ts` 的推导），合起来
 *   `τ_y = −arm·F·sinθ`
 * - 偏航：绕 +Z 摆 ψ 得 `F_y = +F·sinψ`，而 `τ_z = −arm·F_y`，
 *   同样得到 `τ_z = −arm·F·sinψ`
 *
 * 所以要达成 τ 需要 `angle = −asin(τ / (F·arm))`。曾经这里与物理层各带一个
 * 反号、互相抵消，闭环照样收敛，只有渲染出来的喷管往反方向摆（D8）。
 */
function tvcAxis(
  spec: VehicleSpec,
  torqueComponent: number,
  thrust: number,
  armLength: number,
): { angle: number; achieved: number; saturated: boolean } {
  if (thrust <= 1e-6 || armLength <= 1e-6) return { angle: 0, achieved: 0, saturated: false }
  const ratio = clamp(torqueComponent / (thrust * armLength), -1, 1)
  const rawAngle = -Math.asin(ratio)
  const gimbalMax = spec.engine.gimbalMax
  const angle = clamp(rawAngle, -gimbalMax, gimbalMax)
  const saturated = Math.abs(rawAngle) > gimbalMax + 1e-9
  return { angle, achieved: -thrust * armLength * Math.sin(angle), saturated }
}

const GRIDFIN_Q_LOW = 1_000 // Pa，docs/03 4.3 & 7 节
const GRIDFIN_Q_HIGH = 5_000

/**
 * 栅格翼分配：力矩指令经 `gridfinDeflectionsForMoment` 反解成 4 片偏角，
 * 超限时**整组等比缩放**（保持力矩方向不变），达成力矩再由正向模型算回来。
 *
 * ⚠️ 反解与达成量都必须走 physics/aerodynamics.ts 的那一对函数。这里曾经自己
 * 写过一份"单轴力臂力 = 2·q̄·S·Cl_α·arm"的系数，比物理模型大一倍——分配层
 * 以为自己给出了 16000 N·m，箭体实际只收到 8000 N·m，且传给 RCS 的残差按虚高
 * 值扣减，导致后级也少补（D10）。同一个物理问题只能有一处答案。
 */
function gridfinAllocate(
  spec: VehicleSpec,
  residual: Vec3,
  weight: number,
  dynamicPressure: number,
  deployRatio: number,
): { deflections: [number, number, number, number]; achieved: Vec3; saturated: boolean } {
  if (weight <= 1e-6 || deployRatio <= 1e-6) {
    return { deflections: [0, 0, 0, 0], achieved: V.zero(), saturated: false }
  }

  const desired = V.scale(residual, weight)
  const raw = gridfinDeflectionsForMoment(spec, desired, dynamicPressure, deployRatio)

  const maxDeflect = spec.gridFin.maxDeflect
  const maxAbs = Math.max(Math.abs(raw[0]), Math.abs(raw[1]), Math.abs(raw[2]), Math.abs(raw[3]))
  const saturated = maxAbs > maxDeflect
  const scale = saturated ? maxDeflect / maxAbs : 1
  const deflections: [number, number, number, number] = [raw[0] * scale, raw[1] * scale, raw[2] * scale, raw[3] * scale]

  return {
    deflections,
    achieved: gridfinMoment(spec, deflections, dynamicPressure, deployRatio),
    saturated,
  }
}

/** 工程近似：把 0.5° 姿态死区折算成力矩死区的比例，见文件头说明。 */
export const RCS_DEADBAND_FRACTION = 0.05

/**
 * RCS 单轴力矩上限 (N·m) = 单组推力 × 到质心力臂，取 `rcsMaxTorquePerAxis(spec)`。
 * UI 的力矩标尺也用这个函数——那边如果自己再乘一遍，改了推力或力臂之后标尺
 * 就会悄悄画错，而这种错在界面上完全看不出来。
 */
function rcsAllocate(
  spec: VehicleSpec,
  residual: Vec3,
  weight: number,
): { torque: Vec3; firing: boolean; saturated: boolean } {
  const maxPerAxis = rcsMaxTorquePerAxis(spec)
  const weighted = V.scale(residual, weight)
  const deadband = maxPerAxis * RCS_DEADBAND_FRACTION

  const fireAxis = (v: number) => (Math.abs(v) < deadband ? 0 : clamp(v, -maxPerAxis, maxPerAxis))
  const torque = V.create(fireAxis(weighted.x), fireAxis(weighted.y), fireAxis(weighted.z))
  const firing = V.length(torque) > 1e-9
  const saturated = Math.abs(weighted.x) > maxPerAxis || Math.abs(weighted.y) > maxPerAxis || Math.abs(weighted.z) > maxPerAxis
  return { torque, firing, saturated }
}

/**
 * 三级控制分配主入口。权重计算与优先级顺序见 docs/03 第 7 节：
 * TVC 优先，栅格翼按动压平滑接管，RCS 兜底吸收前两级的饱和残差。
 */
export function allocateControl(input: AllocationInput): AllocationResult {
  const saturated: string[] = []
  const torqueCmd = V.mulComponents(input.inertia, input.angularAccelCmd)

  const engineOn = input.engineCount > 0 && input.throttle > 0
  const wTvc = engineOn ? 1 : 0
  const wGridfin =
    input.gridfinDeployRatio > 0 ? smoothstep(GRIDFIN_Q_LOW, GRIDFIN_Q_HIGH, input.dynamicPressure) : 0

  // ---- 第一级：TVC（只能控制俯仰/偏航，滚转分量原样传给下一级） ----
  // 只有可摆的那几台出侧向力（超重外环 20 台固定），见 physics/rigidbody.ts computeThrust
  const gimballedCount = Math.min(input.engineCount, input.spec.engine.gimballedCount)
  const thrust = gimballedCount * input.spec.engine.thrustSeaLevel * input.throttle * input.thrustScale
  const pitchResult = tvcAxis(input.spec, torqueCmd.y * wTvc, thrust, input.comOffset)
  const yawResult = tvcAxis(input.spec, torqueCmd.z * wTvc, thrust, input.comOffset)
  if (pitchResult.saturated || yawResult.saturated) saturated.push('gimbal_limit')

  const tvcAchieved = V.create(0, pitchResult.achieved, yawResult.achieved)
  let residual = V.sub(torqueCmd, tvcAchieved)

  if (input.spec.flaps && input.bodyAirflow && input.flapActual) {
    const body = starshipAero(input.spec, input.bodyAirflow, input.mach ?? 0, input.dynamicPressure,
      input.comOffset, input.flapActual).bodyMoment
    const flaps = allocateFlaps(input.spec, V.sub(residual, body), input.bodyAirflow, input.mach ?? 0,
      input.dynamicPressure, input.comOffset, input.flapActual)
    // 指令在两个物理步间保持；目标可超出单步行程，已达成量只计实际能走到的角度。
    const reached = updateFlaps(input.flapActual, flaps.angles, input.flapDt ?? 0, input.spec)
    const achieved = starshipAero(input.spec, input.bodyAirflow, input.mach ?? 0,
      input.dynamicPressure, input.comOffset, reached).flapMoment
    residual = V.sub(V.sub(residual, body), achieved)
    const rcs = rcsAllocate(input.spec, residual, 1)
    if (V.length(residual) > 1) saturated.push('flap_limit')
    if (rcs.saturated) saturated.push('rcs_limit')
    return { gimbalPitch: pitchResult.angle, gimbalYaw: yawResult.angle, gridfin: [0, 0, 0, 0],
      flap: flaps.angles, rcsTorque: rcs.torque, rcsFiring: rcs.firing, saturated,
      achievedTorque: V.add(V.add(V.add(tvcAchieved, body), achieved), rcs.torque) }
  }

  // ---- 第二级：栅格翼 ----
  const gridfinResult = gridfinAllocate(input.spec, residual, wGridfin, input.dynamicPressure, input.gridfinDeployRatio)
  if (gridfinResult.saturated) saturated.push('gridfin_limit')
  residual = V.sub(residual, gridfinResult.achieved)

  // ---- 第三级：RCS 兜底 ----
  // docs/03 第 7 节字面公式 w_rcs = 1 - max(w_tvc, w_gridfin) 在 engineOn 恒为
  // true 时把 w_rcs 直接锁死为 0——但 TVC 结构上完全不能产生滚转力矩（只控
  // 俯仰/偏航），这会导致动力飞行段滚转彻底失控，与文档自己强调的"饱和后
  // 的剩余力矩必须由后级补偿"直接矛盾。这里改为让 RCS 作为最终兜底级，
  // 始终吃下前两级留下的全部残差（不再乘 w_rcs 门控）——正常工况下残差本就
  // 接近零，RCS 不会有明显介入，只有饱和/结构性缺口（如滚转）时才会真正
  // 出力，与"三级级联补偿"的设计意图一致。差异已在任务报告"契约问题"节说明。
  const rcsResult = rcsAllocate(input.spec, residual, 1)
  if (rcsResult.saturated) saturated.push('rcs_limit')

  const achievedTorque = V.add(V.add(tvcAchieved, gridfinResult.achieved), rcsResult.torque)

  return {
    gimbalPitch: pitchResult.angle,
    gimbalYaw: yawResult.angle,
    gridfin: gridfinResult.deflections,
    rcsTorque: rcsResult.torque,
    rcsFiring: rcsResult.firing,
    saturated,
    achievedTorque,
  }
}

/** 当前角附近差分线性化 + 有界坐标下降最小二乘；非线性回算决定最终残差。 */
export function allocateFlaps(
  spec: VehicleSpec, target: Vec3, airflow: Vec3, mach: number, dynamicPressure: number,
  comOffset: number, current: [number, number, number, number], dt?: number,
): { angles: [number, number, number, number]; achieved: Vec3 } {
  const reach = dt === undefined ? Math.PI / 2 : (spec.flaps?.rate ?? 0) * Math.max(0, dt)
  const lower = current.map(a => Math.max(0, a - reach))
  const upper = current.map(a => Math.min(Math.PI / 2, a + reach))
  const angles: [number, number, number, number] = [...current]
  const forward = (a: typeof angles) => starshipAero(spec, airflow, mach, dynamicPressure, comOffset, a).flapMoment
  for (let iteration = 0; iteration < 24; iteration++) {
    const actual = forward(angles)
    const residual = V.sub(target, actual)
    if (V.length(residual) < .01) break
    const jacobian = angles.map((a, i) => {
      const minus: typeof angles = [...angles]
      const plus: typeof angles = [...angles]
      minus[i] = Math.max(0, a - 1e-4)
      plus[i] = Math.min(Math.PI / 2, a + 1e-4)
      return V.scale(V.sub(forward(plus), forward(minus)), 1 / (plus[i]! - minus[i]!))
    })
    const delta = [0, 0, 0, 0]
    let error = residual
    for (let sweep = 0; sweep < 160; sweep++) {
      for (let i = 0; i < 4; i++) {
        const column = jacobian[i]!
        const gain = V.dot(column, column)
        if (gain < 1e-12) continue
        const next = clamp(delta[i]! + V.dot(column, error) / gain,
          Math.max(lower[i]! - angles[i]!, -.25), Math.min(upper[i]! - angles[i]!, .25))
        error = V.sub(error, V.scale(column, next - delta[i]!))
        delta[i] = next
      }
    }
    // 回溯只接受真实正向模型残差减少，硬边界始终有效。
    let accepted = false
    for (let line = 0; line < 8; line++) {
      const scale = 2 ** -line
      const candidate = angles.map((a, i) => clamp(a + scale * delta[i]!, lower[i]!, upper[i]!)) as typeof angles
      if (V.length(V.sub(target, forward(candidate))) < V.length(residual)) {
        candidate.forEach((a, i) => { angles[i] = a })
        accepted = true
        break
      }
    }
    if (!accepted) break
  }
  return { angles, achieved: forward(angles) }
}
