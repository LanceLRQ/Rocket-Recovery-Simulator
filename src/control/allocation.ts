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
import { activeGimballedCount, rcsMaxTorquePerAxis, type VehicleSpec } from '@/vehicle/spec'
import {
  gridfinDeflectionsForMoment,
  gridfinMoment,
  STARSHIP_FLAP_FRONT_CENTER_WEIGHT,
  STARSHIP_FLAP_NEUTRAL_ANGLE,
  starshipAero,
} from '@/vehicle/aeroModel'
import { updateFlaps } from '@/vehicle/flap'

export interface AllocationInput {
  spec: VehicleSpec
  bodyAirflow?: Vec3
  mach?: number
  flapActual?: [number, number, number, number]
  /** 末段收拢时绕过力矩求解，仍按实际翼面行程计入气动力矩。 */
  stowFlaps?: boolean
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
  const gimballedCount = activeGimballedCount(input.spec, input.engineCount)
  const thrust = gimballedCount * input.spec.engine.thrustSeaLevel * input.throttle * input.thrustScale
  const pitchResult = tvcAxis(input.spec, torqueCmd.y * wTvc, thrust, input.comOffset)
  const yawResult = tvcAxis(input.spec, torqueCmd.z * wTvc, thrust, input.comOffset)
  if (pitchResult.saturated || yawResult.saturated) saturated.push('gimbal_limit')

  const tvcAchieved = V.create(0, pitchResult.achieved, yawResult.achieved)
  let residual = V.sub(torqueCmd, tvcAchieved)

  if (input.spec.flaps && input.bodyAirflow && input.flapActual) {
    const body = starshipAero(input.spec, input.bodyAirflow, input.mach ?? 0, input.dynamicPressure,
      input.comOffset, input.flapActual).bodyMoment
    const flap: NonNullable<AllocationResult['flap']> = input.stowFlaps ? [0, 0, 0, 0]
      : allocateFlaps(input.spec, V.sub(residual, body), input.bodyAirflow, input.mach ?? 0,
        input.dynamicPressure, input.comOffset, input.flapActual, undefined, input.flapDt ?? 0).angles
    // 指令在两个物理步间保持；目标可超出单步行程，已达成量只计实际能走到的角度。
    const reached = updateFlaps(input.flapActual, flap, input.flapDt ?? 0, input.spec)
    const achieved = starshipAero(input.spec, input.bodyAirflow, input.mach ?? 0,
      input.dynamicPressure, input.comOffset, reached).flapMoment
    residual = V.sub(V.sub(residual, body), achieved)
    const rcs = rcsAllocate(input.spec, residual, 1)
    if (V.length(residual) > 1) saturated.push('flap_limit')
    if (rcs.saturated) saturated.push('rcs_limit')
    return { gimbalPitch: pitchResult.angle, gimbalYaw: yawResult.angle, gridfin: [0, 0, 0, 0],
      flap, rcsTorque: rcs.torque, rcsFiring: rcs.firing, saturated,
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

type FlapAngles = [number, number, number, number]

// 同一二次型用于角度代价、沿零空间的斜率和曲率。前翼在大展开角附近横向权能下降。
const symmetryWeight = 24
const frontCenterWeight = STARSHIP_FLAP_FRONT_CENTER_WEIGHT
const neutralFlapAngle = STARSHIP_FLAP_NEUTRAL_ANGLE
const torqueTolerance = .01
function trimMetric(a: number[], b: number[]) {
  return symmetryWeight * ((a[0] - a[1]) * (b[0] - b[1]) + (a[2] - a[3]) * (b[2] - b[3]))
    + frontCenterWeight * (a[0] * b[0] + a[1] * b[1]) + a[2] * b[2] + a[3] * b[3]
}

function trimCost(angles: FlapAngles) {
  const offset = angles.map(angle => angle - neutralFlapAngle)
  return trimMetric(offset, offset)
}

/** 线性力矩等式的通解为 correction + step * direction。 */
function flapDirections(columns: Vec3[], error: Vec3, symmetric: boolean) {
  const [a, b, c, d] = columns
  if (symmetric) {
    // 镜像平面内只剩俯仰等式。即使横向雅可比降秩，这个二维配平问题仍有解。
    const front = a.y + b.y, aft = c.y + d.y
    const gain = front * front + aft * aft
    if (gain === 0) return
    const pitch = error.y / gain
    return { correction: [front * pitch, front * pitch, aft * pitch, aft * pitch], direction: [aft, aft, -front, -front] }
  }
  const ab = V.cross(a, b), cd = V.cross(c, d)
  const direction = [V.dot(b, cd), -V.dot(a, cd), V.dot(d, ab), -V.dot(c, ab)]
  const largest = Math.max(...direction.map(Math.abs))
  if (largest <= 1e-10 * Math.max(...columns.map(column => V.length(column))) ** 3) return
  // 略去最大子式对应的列，用剩余三列求一个特解。
  const skip = direction.findIndex(value => Math.abs(value) === largest)
  const j = (skip + 1) % 4, k = (skip + 2) % 4, l = (skip + 3) % 4
  const u = columns[j], v = columns[k], w = columns[l]
  const vw = V.cross(v, w), det = V.dot(u, vw)
  const correction = [0, 0, 0, 0]
  correction[j] = V.dot(error, vw) / det
  correction[k] = V.dot(error, V.cross(w, u)) / det
  correction[l] = V.dot(error, V.cross(u, v)) / det
  return { correction, direction }
}

/** 当前角附近差分线性化 + 有界坐标下降最小二乘；非线性回算决定最终残差。 */
export function allocateFlaps(
  spec: VehicleSpec, target: Vec3, airflow: Vec3, mach: number, dynamicPressure: number,
  comOffset: number, current: FlapAngles, dt?: number,
  // 控制指令保持两个物理步。只有次级偏好必须在第一步走完。
  flapDt?: number,
): { angles: FlapAngles; achieved: Vec3 } {
  const reach = dt === undefined ? Math.PI / 2 : (spec.flaps?.rate ?? 0) * Math.max(0, dt)
  const lower = current.map(a => Math.max(0, a - reach))
  const upper = current.map(a => Math.min(Math.PI / 2, a + reach))
  let angles: FlapAngles = [...current]
  const forward = (a: FlapAngles) => starshipAero(spec, airflow, mach, dynamicPressure, comOffset, a).flapMoment
  const linearize = (at: FlapAngles, knownMoment?: Vec3) => at.map((a, i) => {
    if (knownMoment) {
      // 次级在收敛点差分，复用已知力矩，每列只需一次正向求值。
      const shifted: FlapAngles = [...at]
      shifted[i] = a + (a + 1e-6 <= Math.PI / 2 ? 1e-6 : -1e-6)
      return V.scale(V.sub(forward(shifted), knownMoment), 1 / (shifted[i] - a))
    }
    const minus: FlapAngles = [...at], plus: FlapAngles = [...at]
    minus[i] = Math.max(0, a - 1e-4)
    plus[i] = Math.min(Math.PI / 2, a + 1e-4)
    return V.scale(V.sub(forward(plus), forward(minus)), 1 / (plus[i] - minus[i]))
  })
  let achieved = forward(angles)
  if (reach === 0 || dynamicPressure === 0) return { angles, achieved }
  for (let iteration = 0; iteration < 24; iteration++) {
    const residual = V.sub(target, achieved)
    if (V.length(residual) < torqueTolerance) break
    const jacobian = linearize(angles)
    const delta = [0, 0, 0, 0]
    // 同一次线性化内系数与边界不变；标量残差保留原浮点运算顺序。
    const columns = jacobian.map((column, i) => ({ ...column, gain: V.dot(column, column),
      lower: Math.max(lower[i]! - angles[i]!, -.25), upper: Math.min(upper[i]! - angles[i]!, .25) }))
    let ex = residual.x, ey = residual.y, ez = residual.z
    for (let sweep = 0; sweep < 160; sweep++) {
      for (let i = 0; i < 4; i++) {
        const column = columns[i]!
        if (column.gain < 1e-12) continue
        const next = clamp(delta[i]! + (column.x * ex + column.y * ey + column.z * ez) / column.gain, column.lower, column.upper)
        const change = next - delta[i]!
        ex = ex - column.x * change
        ey = ey - column.y * change
        ez = ez - column.z * change
        delta[i] = next
      }
    }
    // 回溯只接受真实正向模型残差减少，硬边界始终有效。
    let accepted = false
    for (let line = 0; line < 8; line++) {
      const scale = 2 ** -line
      const candidate = angles.map((a, i) => clamp(a + scale * delta[i]!, lower[i]!, upper[i]!)) as typeof angles
      const moment = forward(candidate)
      if (V.length(V.sub(target, moment)) < V.length(residual)) {
        angles = candidate
        achieved = moment
        accepted = true
        break
      }
    }
    if (!accepted) break
  }
  const budget = flapDt === undefined ? reach : Math.min(reach, (spec.flaps?.rate ?? 0) * Math.max(0, flapDt))
  const unlimited = dt === undefined && flapDt === undefined
  if (dynamicPressure <= 0 || budget === 0 || V.length(V.sub(target, achieved)) >= torqueTolerance
    || angles.some((a, i) => Math.abs(a - current[i]) > budget)) return { angles, achieved }

  // EI 从共同的中立点搜索候选。飞行中从主解出发，整个候选须在第一物理步内可达。
  let trial: FlapAngles = unlimited ? [neutralFlapAngle, neutralFlapAngle, neutralFlapAngle, neutralFlapAngle] : angles
  let symmetric = false
  let pairing = false
  if (Math.abs(airflow.y) <= 1e-12 * V.length(airflow) && Math.hypot(target.x, target.z) < 1e-8) {
    const front = (trial[0] + trial[1]) / 2, aft = (trial[2] + trial[3]) / 2
    const paired: FlapAngles = [front, front, aft, aft]
    if (unlimited || paired.every((angle, i) => Math.abs(angle - current[i]) <= budget / 2)) {
      pairing = !unlimited && paired.some((x, i) => x !== angles[i])
      trial = paired
      symmetric = true
    }
  }
  let moment = trial === angles ? achieved : forward(trial)
  let bestCost = trimCost(angles)
  if (pairing && trimCost(trial) < bestCost && V.length(V.sub(target, moment)) < torqueTolerance) return { angles: trial, achieved: moment }
  for (let i = 0; i < 4; i++) {
    lower[i] = Math.max(0, current[i] - budget)
    upper[i] = Math.min(Math.PI / 2, current[i] + budget)
  }
  let jacobian: Vec3[] | undefined
  const maxStep = unlimited ? .15 : budget / 2
  for (let iteration = 0; iteration < (unlimited ? 48 : 3); iteration++) {
    if (unlimited || !jacobian) jacobian = linearize(trial, moment)
    const basis = flapDirections(jacobian, V.sub(target, moment), symmetric)
    if (!basis) break
    const { correction, direction } = basis
    // 后两次飞行求值仅作最小角位移的力矩回拉；首步及 EI 沿等式约束最小化次级代价。
    const seekingTrim = unlimited || (iteration === 0 && !pairing)
    const offset = trial.map((angle, i) => angle + correction[i] - neutralFlapAngle)
    // 以全行程的十分之一为渐近尺度，小偏差随每步行程平滑收敛。
    const relaxation = unlimited ? 1 : Math.min(1, budget / (.1 * Math.PI / 2))
    const step = seekingTrim ? -relaxation * trimMetric(offset, direction) / trimMetric(direction, direction)
      : -correction.reduce((sum, x, i) => sum + x * direction[i], 0) / direction.reduce((sum, x) => sum + x * x, 0)
    const delta = correction.map((x, i) => x + step * direction[i])
    const largest = Math.max(...delta.map(Math.abs))
    // 静态对称曲线在轻载时弯曲较大；缩短投影步，避免两侧往复直到耗尽迭代预算。
    let fraction = Math.min(unlimited && symmetric ? .4 : unlimited ? .5 : 1, maxStep / largest)
    for (let i = 0; i < 4; i++) {
      if (delta[i] > 0) fraction = Math.min(fraction, (upper[i] - trial[i]) / delta[i])
      if (delta[i] < 0) fraction = Math.min(fraction, (lower[i] - trial[i]) / delta[i])
    }
    if (fraction * largest < 1e-10) break
    trial = trial.map((angle, i) => clamp(angle + fraction * delta[i], lower[i], upper[i])) as FlapAngles
    moment = forward(trial)
    const cost = trimCost(trial)
    if (cost < bestCost && V.length(V.sub(target, moment)) < torqueTolerance) {
      angles = trial
      achieved = moment
      bestCost = cost
      if (!unlimited) break
    }
  }
  return { angles, achieved }
}
