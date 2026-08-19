/**
 * 上升段制导（docs/03 第 1 节）：垂直上升 → Pitch Kick → 引力转弯，
 * 叠加 Max-Q 节流桶、4g 轴向过载限幅，并给出 MECO 回收燃料预算反向规划。
 *
 * 全程在 ECI 系工作——引力转弯的核心是"推力沿相对气流速度方向"，这是个
 * ECI 矢量问题，不需要经过目标着陆点的 ENU 变换；只有 GuidanceCommand.aCmd
 * 按契约要求折算成 ENU 分量时才用到 predictor.ts 的站心基向量投影。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, RecoveryMode, Vec3, VehicleState } from '@/types'
import { Q, V, clamp } from '@/core/math'
import { EARTH, G0, PHASE_TRIGGERS } from '@/core/constants'
import { FALCON9, engineThrust } from '@/vehicle/falcon9'
import type { GuidanceContext } from './predictor'

/**
 * 阶段切换阈值统一由 `core/constants.ts` 的 PHASE_TRIGGERS 提供。
 *
 * 这两个门限同时被本文件（制导律）与 vehicle/stateMachine.ts（阶段机）消费，
 * 曾各自定义一份并因判据对象不一致而导致 PITCH_KICK 永不退出，故下沉到 core 层。
 * 此处保留再导出，兼容既有引用。
 */
export const PITCH_KICK_ALTITUDE = PHASE_TRIGGERS.pitchKickAltitude
export const GRAVITY_TURN_TRIGGER = PHASE_TRIGGERS.gravityTurnTrigger

// Pitch kick 偏置改由 SimConfig.pitchKickAngle 提供——它是上升段弹道形状的
// 主控参数，需要在参数面板上整定，不能再写死在模块里。
const MAX_Q_BUCKET_THROTTLE = 0.7
const MAX_Q_BUCKET_THRESHOLD = 0.8 // q̄ > 0.8·q̄_peak 时进入节流桶
const MAX_AXIAL_LOAD_G = 4.0

// ============================================================
// MECO 回收燃料预算反向规划（docs/03 第 1.5 节）
// ============================================================

// Δv 估算区间取中值：docs 未给出精确值，标记为工程近似，面板可调
const ENTRY_DELTA_V = 650 // m/s，区间 500~800
const LANDING_DELTA_V = 425 // m/s，区间 350~500
const MECO_MARGIN_FRACTION = 0.05

export interface MecoBudgetResult {
  /** 需要保留的回收推进剂预算（含安全裕度），MECO 判据：mProp <= budget */
  budget: number
  deltaVBoostback: number
  deltaVTotal: number
}

/**
 * RTLS 返场 Δv 与分离时水平速度的经验比例——docs/01 第 2.1 节给出 RTLS 典型
 * Δv_boostback ≈ 1,200~1,600 m/s，对应 MECO 水平速度 ~1,800~2,100 m/s，
 * 比例约 0.7~0.8。booster 靠抛物线弹道自然飞回，不需要真的把水平速度
 * 完全反向到同等量级。
 *
 * ⚠️ **这个系数有两个消费者，改它会同时影响两边**：
 *   1. `computeMecoPropellantBudget` —— MECO 判据的燃料预算
 *   2. `guidance/boostback.ts` —— 割线法反解落点时的**迭代初值**
 *
 * 阶段 3 曾因"boostback 实测消耗 1717 m/s 超出预算 1383"而把它调到 1.0，
 * 结果把割线法的搜索起点推远，25 次迭代收敛不到 500 m 阈值，boostback
 * 反而一路烧到燃料耗尽——因果被搞反了：不是预算不够导致烧太多，而是
 * 不收敛导致烧太多。要调预算请另立系数，不要动这个。
 */
const BOOSTBACK_DELTA_V_RATIO = 0.8

/**
 * 返场所需 Δv 的在线估算。ASDS 只需极小的姿态/微调燃烧。真正精确的 Δv 由
 * boostback.ts 的割线法在飞行中给出，这里只是给反向预算规划用的粗估，
 * 且每制导周期用实际状态刷新（docs 原文要求）。
 */
export function estimateBoostbackDeltaV(derived: DerivedState, recoveryMode: RecoveryMode): number {
  if (recoveryMode === 'ASDS') return 50
  const horizontalSpeed = Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y)
  return BOOSTBACK_DELTA_V_RATIO * horizontalSpeed
}

/**
 * 反向规划回收所需的推进剂预算。用齐奥尔科夫斯基公式对三段回收燃烧
 * （boostback + entry + landing）反算，见 docs/03 第 1.5 节。
 *
 * 三段燃烧消耗的推进剂占"分离时质量"（= 干质量 + 预算本身）的比例是
 * `1 - exp(-Δv总/(Isp_vac·g0))`，而预算又要求恰好等于这个消耗量再加 5% 裕度，
 * 这构成一个关于 budget 的线性方程（budget 只出现在两侧各一次），可以直接
 * 解出闭式解，不需要迭代：设 f = exp(-Δv总/ve)，k = 1.05·(1-f)，则
 * budget = k·dryMass / (1-k)。
 */
export function computeMecoPropellantBudget(derived: DerivedState, ctx: GuidanceContext): MecoBudgetResult {
  const deltaVBoostback = estimateBoostbackDeltaV(derived, ctx.config.recoveryMode)
  const deltaVTotal = deltaVBoostback + ENTRY_DELTA_V + LANDING_DELTA_V
  const ve = FALCON9.stage1.ispVacuum * G0
  const f = Math.exp(-deltaVTotal / ve)
  const k = (1 + MECO_MARGIN_FRACTION) * (1 - f)
  const dryMass = ctx.config.dryMass
  // k >= 1 意味着回收 Δv 需求已经超过火箭能提供的全部速度增量，理论上不会
  // 发生（典型 k ≈ 0.4~0.6）；兜底给一个远超实际推进剂装载量的值，让上层
  // 状态机永远等不到 MECO 条件成立，而不是产生负数或除零的预算。
  const budget = k >= 1 ? dryMass * 10 : (k * dryMass) / (1 - k)
  return { budget, deltaVBoostback, deltaVTotal }
}

// ============================================================
// Max-Q 节流桶：粗略预测峰值动压
// ============================================================

/**
 * 用当前轴向过载做匀加速外推，粗扫 20s 内的动压峰值。
 *
 * 真实的"快速前向积分"需要模拟後续的引力转弯全过程（推力方向、节流反馈都
 * 会变化），本质上是在制导内部套一层完整仿真，复杂度和实时性都不划算。
 * 上升段加速度在数秒到数十秒尺度上变化平缓，用当前加速度做匀加速外推是
 * 标准的工程近似，抓住的是"动压先随速度上升、后随空气变稀而下降"这个
 * 单峰形状，足以支撑节流桶的开关判据。
 */
export function predictPeakDynamicPressure(
  derived: DerivedState,
  env: { atmosphere(altitude: number): { density: number } },
  horizonSec = 20,
  stepSec = 1,
): number {
  const v0 = derived.speed
  const h0 = derived.altitude
  const a = derived.axialAccel * G0
  let peak = 0.5 * env.atmosphere(h0).density * v0 * v0
  for (let t = stepSec; t <= horizonSec; t += stepSec) {
    const v = v0 + a * t
    const h = h0 + v0 * t + 0.5 * a * t * t
    if (h < 0 || v < 0) break
    const q = 0.5 * env.atmosphere(h).density * v * v
    if (q > peak) peak = q
  }
  return peak
}

// ============================================================
// 姿态指令
// ============================================================

function localUpAt(rEci: Vec3): Vec3 {
  return V.normalize(rEci)
}

/** 东向单位矢量，由自转轴与位置矢量的叉乘给出——不依赖具体经纬度查表。 */
function localEastAt(rEci: Vec3): Vec3 {
  const spinAxis = V.create(0, 0, 1)
  return V.normalize(V.cross(spinAxis, rEci))
}

/** 相对大气的速度：扣除地球自转牵连（docs/03 1.2 节）。风场未接入 EnvironmentModel，见任务报告"契约问题"。 */
function velocityRelativeToAir(state: VehicleState): Vec3 {
  const transportVelocity = V.cross(V.create(0, 0, EARTH.rotationRate), state.r)
  return V.sub(state.v, transportVelocity)
}

// ============================================================
// 制导调度
// ============================================================

export interface AscentGuidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
  mecoBudget(derived: DerivedState): MecoBudgetResult
}

export function createAscentGuidance(ctx: GuidanceContext): AscentGuidance {
  function mecoBudget(derived: DerivedState): MecoBudgetResult {
    return computeMecoPropellantBudget(derived, ctx)
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const saturated: string[] = []
    const engineCount = 9
    const mass = derived.mass
    const altitude = derived.altitude

    // ---- 姿态指令：三段分别给出期望的推力方向（BODY +X 轴指向） ----
    let thrustDirEci: Vec3
    let attitudeNote: string
    if (state.phase === 'LIFTOFF') {
      thrustDirEci = localUpAt(state.r)
      attitudeNote = '竖直上升，姿态锁定'
    } else if (state.phase === 'PITCH_KICK') {
      const up = localUpAt(state.r)
      const east = localEastAt(state.r)
      const kick = ctx.config.pitchKickAngle
      // 从竖直方向朝发射方位角（取东向）偏置 Δθ_kick，给引力转弯提供初始扰动
      thrustDirEci = V.normalize(V.add(V.scale(up, Math.cos(kick)), V.scale(east, Math.sin(kick))))
      attitudeNote = `Pitch Kick，俯仰偏置 ${(kick * (180 / Math.PI)).toFixed(1)}°`
    } else {
      const vAir = velocityRelativeToAir(state)
      thrustDirEci = V.length(vAir) > 1e-6 ? V.normalize(vAir) : localUpAt(state.r)
      attitudeNote = '引力转弯，推力沿相对气流速度方向'
    }
    const qCmd = Q.fromVectors(V.create(1, 0, 0), thrustDirEci)

    // ---- Max-Q 节流桶 ----
    const peakQ = predictPeakDynamicPressure(derived, ctx.env)
    const inBucket = derived.dynamicPressure > MAX_Q_BUCKET_THRESHOLD * peakQ && peakQ > 0
    let throttle = inBucket ? MAX_Q_BUCKET_THROTTLE : 1.0
    if (inBucket) saturated.push('max_q_bucket')

    // ---- 4g 轴向过载限幅 ----
    const pressure = ctx.env.atmosphere(altitude).pressure
    const perEngineThrust = engineThrust(pressure, ctx.config.thrustScale)
    const dragForce = mass * ctx.env.dragAcceleration(altitude, derived.speed, mass)
    const thrustAtThrottle = engineCount * perEngineThrust * throttle
    const axialAccelG = (thrustAtThrottle - dragForce) / mass / G0
    if (axialAccelG > MAX_AXIAL_LOAD_G) {
      throttle = (MAX_AXIAL_LOAD_G * G0 * mass + dragForce) / (engineCount * perEngineThrust)
      throttle = clamp(throttle, ctx.config.throttleMin, 1.0)
      saturated.push('axial_load_limit')
    }

    const thrustMag = engineCount * perEngineThrust * throttle
    const aCmdEci = V.scale(thrustDirEci, thrustMag / mass)
    const aCmd = ctx.frames.eciVectorToEnu(aCmdEci, ctx.targetSite, state.t)

    // ---- MECO 预算（信息性，供仿真/状态机层据此触发阶段切换；见报告契约问题） ----
    const budgetResult = mecoBudget(derived)

    const reason = `[${state.phase}] ${attitudeNote}，节流 ${(throttle * 100).toFixed(0)}%（${
      saturated.length > 0 ? saturated.join('/') : '未饱和'
    }），q̄=${derived.dynamicPressure.toFixed(0)}Pa（预测峰值 ${peakQ.toFixed(0)}Pa），回收预算 ${budgetResult.budget.toFixed(
      0,
    )}kg / 剩余 ${derived.mass.toFixed(0)}kg`

    const debug: GuidanceDebug = {
      tGo: NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin: NaN,
      impactPointError: NaN,
      saturated,
      iterations: 0,
      reason,
    }

    return {
      phase: state.phase,
      aCmd,
      qCmd,
      engineCount: 9,
      throttle,
      debug,
    }
  }

  return { compute, mecoBudget }
}
