/**
 * 控制分配（docs/03 第 7 节）：把姿态控制层给出的角加速度指令换算成力矩，
 * 按 TVC → 栅格翼 → RCS 优先级逐级分配，每一级都算出"实际达成的力矩"，
 * 残差才传给下一级——TVC 有 ±5° 硬限幅，饱和后的剩余力矩必须由后级补偿。
 *
 * ⚠️ 契约缺口：`createController(config)` 的签名只带 SimConfig，
 * `Controller.compute(state, derived, cmd)` 里 DerivedState 也没有转动惯量
 * 与质心位置（那是 MassProperties，由 physics/rigidbody.ts 持有，未走接口
 * 暴露给控制层）。本文件用 derived.mass 结合 falcon9.ts 的几何参数做工程
 * 近似：横向惯量按细长杆 I≈(1/12)mL²，滚转惯量按实心圆柱 I≈½mr²，TVC
 * 力臂取半箭长。这些近似只影响分配的"手感"（响应快慢），不影响算法结构，
 * 已在报告"契约问题"一节说明，供后续把真实 MassProperties 接进来时替换。
 */

import type { Vec3 } from '@/types'
import { V, clamp, smoothstep } from '@/core/math'
import { FALCON9 } from '@/vehicle/falcon9'

export interface AllocationInput {
  /** 来自 control/attitude.ts 的角加速度指令 (rad/s²) */
  angularAccelCmd: Vec3
  /** 当前总质量 (kg)，derived.mass */
  mass: number
  /** 动压 (Pa) */
  dynamicPressure: number
  /** 当前点火台数，0 表示未点火（TVC 不可用） */
  engineCount: 0 | 1 | 3 | 9
  /** 当前节流 [0,1] */
  throttle: number
  thrustScale: number
  /** 栅格翼是否已展开（分离前恒为 false） */
  gridfinDeployed: boolean
}

export interface AllocationResult {
  gimbalPitch: number
  gimbalYaw: number
  gridfin: [number, number, number, number]
  rcsTorque: Vec3
  rcsFiring: boolean
  saturated: string[]
  /** 供调试/测试：三级各自实际达成的力矩，之和应等于力矩指令（未整体饱和时）。 */
  achievedTorque: Vec3
}

/** 细长杆近似横向惯量 + 实心圆柱近似滚转惯量（工程近似，见文件头说明）。 */
function estimateInertia(mass: number): Vec3 {
  const L = FALCON9.stage1.length
  const r = FALCON9.stage1.diameter / 2
  return V.create(0.5 * mass * r * r, (mass * L * L) / 12, (mass * L * L) / 12)
}

const TVC_ARM_LENGTH = FALCON9.stage1.length / 2 // 工程近似，见文件头说明

function tvcAxis(torqueComponent: number, thrust: number): { angle: number; achieved: number; saturated: boolean } {
  if (thrust <= 1e-6) return { angle: 0, achieved: 0, saturated: false }
  const ratio = clamp(torqueComponent / (thrust * TVC_ARM_LENGTH), -1, 1)
  const rawAngle = Math.asin(ratio)
  const gimbalMax = FALCON9.stage1.gimbalMax
  const angle = clamp(rawAngle, -gimbalMax, gimbalMax)
  const saturated = Math.abs(rawAngle) > gimbalMax + 1e-9
  return { angle, achieved: thrust * TVC_ARM_LENGTH * Math.sin(angle), saturated }
}

const GRIDFIN_Q_LOW = 1_000 // Pa，docs/03 4.3 & 7 节
const GRIDFIN_Q_HIGH = 5_000

/** 单轴栅格翼力矩能力：两片对置偏转到最大角，line-lift 近似 L=q̄·S·Cl_α·δ。 */
function gridfinAxisCapacity(dynamicPressure: number): number {
  const { area, liftSlope, maxDeflect, armFromCoM } = FALCON9.gridFin
  return 2 * dynamicPressure * area * liftSlope * maxDeflect * armFromCoM
}

function gridfinAllocate(
  residual: Vec3,
  weight: number,
  dynamicPressure: number,
): { deflections: [number, number, number, number]; achieved: Vec3; saturated: boolean } {
  if (weight <= 1e-6) return { deflections: [0, 0, 0, 0], achieved: V.zero(), saturated: false }

  const capacity = gridfinAxisCapacity(dynamicPressure)
  const { maxDeflect, armFromCoM, area, liftSlope } = FALCON9.gridFin
  const perAxisForce = 2 * dynamicPressure * area * liftSlope * armFromCoM
  const desired = V.scale(residual, weight)

  const deflectFor = (component: number) => (perAxisForce > 1e-6 ? clamp(component / perAxisForce, -maxDeflect, maxDeflect) : 0)
  const dRoll = deflectFor(desired.x)
  const dPitch = deflectFor(desired.y)
  const dYaw = deflectFor(desired.z)

  let d1 = dRoll + dPitch
  let d2 = dRoll + dYaw
  let d3 = dRoll - dPitch
  let d4 = dRoll - dYaw
  const maxAbs = Math.max(Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4))
  let saturated = false
  let achieved = desired
  if (maxAbs > maxDeflect) {
    const scale = maxDeflect / maxAbs
    d1 *= scale
    d2 *= scale
    d3 *= scale
    d4 *= scale
    achieved = V.scale(desired, scale)
    saturated = true
  }
  // 幅值兜底：即使未触发整组缩放，desired 也不应超过物理能力上限
  achieved = V.clampMagnitude(achieved, capacity)

  return { deflections: [d1, d2, d3, d4], achieved, saturated }
}

const RCS_DEADBAND_FRACTION = 0.05 // 工程近似：把 0.5° 姿态死区折算成力矩死区的比例，见文件头说明

function rcsAllocate(residual: Vec3, weight: number): { torque: Vec3; firing: boolean; saturated: boolean } {
  const maxPerAxis = FALCON9.rcs.thrustPerCluster * FALCON9.rcs.armFromCoM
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
  const inertia = estimateInertia(input.mass)
  const torqueCmd = V.mulComponents(inertia, input.angularAccelCmd)

  const engineOn = input.engineCount > 0 && input.throttle > 0
  const wTvc = engineOn ? 1 : 0
  const wGridfin = input.gridfinDeployed ? smoothstep(GRIDFIN_Q_LOW, GRIDFIN_Q_HIGH, input.dynamicPressure) : 0

  // ---- 第一级：TVC（只能控制俯仰/偏航，滚转分量原样传给下一级） ----
  const thrust = input.engineCount * FALCON9.stage1.thrustSeaLevel * input.throttle * input.thrustScale
  const pitchResult = tvcAxis(torqueCmd.y * wTvc, thrust)
  const yawResult = tvcAxis(torqueCmd.z * wTvc, thrust)
  if (pitchResult.saturated || yawResult.saturated) saturated.push('gimbal_limit')

  const tvcAchieved = V.create(0, pitchResult.achieved, yawResult.achieved)
  let residual = V.sub(torqueCmd, tvcAchieved)

  // ---- 第二级：栅格翼 ----
  const gridfinResult = gridfinAllocate(residual, wGridfin, input.dynamicPressure)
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
  const rcsResult = rcsAllocate(residual, 1)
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
