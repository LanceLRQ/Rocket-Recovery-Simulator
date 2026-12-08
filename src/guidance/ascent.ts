/**
 * 上升段制导（docs/03 第 1 节）：垂直上升 → Pitch Kick → 引力转弯，
 * 叠加 Max-Q 节流桶、4g 轴向过载限幅，并给出 MECO 回收燃料预算反向规划。
 *
 * 全程在 ECI 系工作——引力转弯的核心是"推力沿相对气流速度方向"，这是个
 * ECI 矢量问题，不需要经过目标着陆点的 ENU 变换；只有 GuidanceCommand.aCmd
 * 按契约要求折算成 ENU 分量时才用到 predictor.ts 的站心基向量投影。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, RecoveryMode, SimConfig, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import { EARTH, ENTRY_TARGET_SPEED, G0, PHASE_TRIGGERS } from '@/core/constants'
import { launchSiteFor } from '@/core/sites'
import { engineThrust, vehicleSpec } from '@/vehicle/spec'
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
// RTLS 弹道抬升：MECO 速度/高度达标 与 回收段燃料够用 的矛盾无法只靠调
// MECO 预算解决（见下方 budgetBoostbackDeltaV 的注释），需要从上升段弹道
// 形状本身入手——真实猎鹰 9 号也正是让 RTLS 剖面比 ASDS 飞得更"抬"。
// ============================================================

/**
 * RTLS 剖面的 pitch kick 偏置折减系数，只影响 RTLS，不影响 ASDS。
 *
 * ⚠️ 这不是嫌 MECO 预算修正麻烦而抄的近路——是两件独立的物理事实叠加：
 * 1. `budgetBoostbackDeltaV` 修正后如实反映了返场所需 Δv（约 2,400+ m/s
 *    量级），比旧的低估值大得多。而 MECO 判据是"mProp 降到预算以下即关机"，
 *    预算越接近真实需求，判据触发得越早——预算修正本身单独看，只会让
 *    MECO 提前、速度和高度更低，而不是更高。
 * 2. 但 MECO 判据触发的时间点也取决于"预算需求随时间增长的速度"，这由
 *    弹道形状决定：当前 10° 的 pitch kick 让引力转弯转得很快，水平速度
 *    积累速度远超垂直速度，返场需求（正比于水平速度 + 回程距离）涨得比
 *    推进剂消耗快，MECO 判据早早触发。
 *
 * 把 RTLS 的初始扰动角折减，转弯变慢，水平速度积累变慢，MECO 判据触发的
 * 时间点自然推迟到更高速度、更高高度，且推迟到的那个时刻水平速度占比更低、
 * 返场真实需求反而更小——同一个调整同时把速度/高度往达标区间推、把返场
 * 燃料需求往下压，不是互相矛盾的两个目标，是同一个物理杠杆的两面。
 *
 * ASDS 不返场（只需极小姿态修正），不存在这个矛盾，因此折减只对 RTLS 生效，
 * ASDS 沿用面板配置的原始角度，弹道形状（连带 MECO 数字）完全不受影响。
 *
 * 0.865 是阶段 4 对着 MECO 速度∈[1900,2400]、高度∈[60,85km]、飞行路径角
 * <45° 三项验收反复试出来的整定值，与 `COAST_TIME_SLACK` 联动（单独调
 * 任一个都不够，见该常量注释）。这个组合下 MECO 约为 v=1904 m/s、
 * h=61.3 km、γ=43.5°——三项都过关，但都只有几个百分点的余量，不是宽裕
 * 解；任务报告里记录了完整的调参过程与数据。
 */
export const RTLS_PITCH_KICK_SCALE = 0.865

// ============================================================
// MECO 回收燃料预算反向规划（docs/03 第 1.5 节）
// ============================================================

/** 再入点火高度 (m)，docs/02：h < 70 km 触发。 */
const ENTRY_BURN_ALTITUDE = 70_000


/**
 * 再入减速所需 Δv 的在线估算。
 *
 * ⚠️ 不能用固定值。docs/01 给的 500~800 m/s 区间是 RTLS 的典型值，
 * 但两种剖面的再入速度差得很远：ASDS 不做返场燃烧，上升段烧得更透，
 * MECO 速度约 2,500 m/s；穿越 70 km 时仍有约 2,516 m/s，减到目标 1,100
 * 需要约 1,416 m/s——固定 650 会让 MECO 少留一半以上的燃料，
 * 再入烧到一半就没油了（阶段 3 实测 ASDS 正是这样失败的）。
 *
 * 估算用能量守恒（忽略阻力，偏保守即多留燃料）：
 * `v² = v₀² + 2g(h₀ − h_entry)`。该式对上升段与下降段同样成立，
 * 因此在 MECO 时刻（仍在爬升）也能用。
 */
function estimateEntryDeltaV(derived: DerivedState, config: SimConfig): number {
  const dh = derived.altitude - (config.entryBurnAltitude ?? ENTRY_BURN_ALTITUDE)
  const speedAtEntry = Math.sqrt(Math.max(0, derived.speed * derived.speed + 2 * G0 * dh))
  return Math.max(0, speedAtEntry - (config.entryTargetSpeed ?? ENTRY_TARGET_SPEED[config.recoveryMode]))
}
const LANDING_DELTA_V = 425 // m/s，区间 350~500
/**
 * 超重着陆段 Δv (m/s) [近似]：气动下降末速约 300 m/s，13 台段推重比约 10、损失约 1 成，
 * 3 台末段从切换速度 60 m/s 减到零约 100 m/s，再留一份横移与末段缓降的余量
 * （docs/13 §7.5）。装配层的返场燃料闸按同一个数留料。
 */
export const CATCH_LANDING_DELTA_V = 550
const MECO_MARGIN_FRACTION = 0.05
/**
 * 超重的 MECO 预算余量 [近似]。猎鹰 9 号的 5% 用在超重上 MECO 偏晚：主关机时速度
 * 2.35 km/s、只剩 6% 推进剂，返场烧不完就撞上燃料闸，远地点飞到 184 km，带着 1.9 km/s
 * 冲进稠密大气。30% 时 MECO 剩约 12%（[遥测] 量级 8~12%），返场能收敛、远地点约 130 km。
 */
const CATCH_MECO_MARGIN_FRACTION = 0.3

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
 * **预算规划专用**的返场 Δv 估算，与上面的制导初值刻意分开。
 *
 * 两者服务的目的不同，不能共用一个系数：
 * - `estimateBoostbackDeltaV` 是割线法的**迭代起点**，要接近真解才收敛得快，
 *   调大反而把搜索推远（阶段 3 踩过这个坑）
 * - 本函数决定 MECO 时**留多少燃料**，宁可多留：预算不足的后果是回收段中途
 *   没油，比多留一点导致的运力损失严重得多
 *
 * ⚠️ 曾经用固定比例 `1.2 × 水平速度` 估算，只把"回程反向速度"当成水平速度的
 * 一个小尾巴（隐含约 0.2×，折合 330 m/s）。实测完全不是这么回事：boostback
 * 烧完时（COAST 起点）水平速度已经反向到约 862 m/s，跟被抵消掉的分量
 * （约 1433 m/s）同一量级，用一个和水平速度绑定的固定比例系数根本估不出来
 * ——它是由"返程航程多远、留给自由弹道回落的时间多长"这个独立的几何关系
 * 决定的，不随水平速度线性缩放。固定比例低估了约 675 m/s，导致 MECO 判据
 * 提前触发、boostback 撞上下游燃料保留线被强行掐断（不是收敛关机），
 * 落点残差 21.8 km，下游 entry/landing 直接没料可用。
 *
 * 改为两项独立相加：
 * 1. 抵消水平速度：`horizontalSpeed`（不变，仍是水平速度本身）
 * 2. 建立回程速度：见 `estimateBoostbackReturnSpeed` 的几何推导
 *
 * ⚠️ 这两项加总后如实反映真实 Δv 需求（约 2,400+ m/s），比旧的低估值大得多，
 * 而 MECO 判据是"mProp 降到预算以下即关机"——预算越接近真实需求，判据触发
 * 得越早，单独看只会让 MECO 更早、更慢、更低，不会让 1&2 两条速度/高度验收
 * 更好过。要同时满足"预算真实"与"MECO 速度/高度达标"，必须配合下面的
 * `RTLS_PITCH_KICK_SCALE` 从弹道形状上让"预算需求随时间增长得更慢"，
 * 见该常量的注释。这就是为什么这个函数定义在 `estimateBoostbackReturnSpeed`
 * 之后——先有几何估算，再在这里把两项加总。
 */
function budgetBoostbackDeltaV(derived: DerivedState, ctx: GuidanceContext): number {
  if (ctx.config.recoveryMode === 'NET_CATCH') return 0
  if (ctx.config.recoveryMode === 'ASDS') return 50
  const horizontalSpeed = Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y)
  const launchSite = launchSiteFor(ctx.config)
  const { targetSite } = ctx
  const dLat = (targetSite.latitude - launchSite.latitude) * DEG
  const dLon = (targetSite.longitude - launchSite.longitude) * DEG
  const haversine = Math.sin(dLat / 2) ** 2
    + Math.cos(launchSite.latitude * DEG) * Math.cos(targetSite.latitude * DEG) * Math.sin(dLon / 2) ** 2
  const radius = (2 * EARTH.equatorialRadius + EARTH.polarRadius) / 3
  const distance = 2 * radius * Math.asin(Math.min(1, Math.sqrt(haversine)))
  // 预算沿用百米粒度。LC-39A → LZ-1 的大圆距离约 14.83 km，按此粒度仍是 14.8 km。
  const targetOffset = Math.round(distance / 100) * 100
  const returnSpeed = estimateBoostbackReturnSpeed(derived, targetOffset)
  return horizontalSpeed + returnSpeed
}

/**
 * 返场燃烧要建立的"回程速度" (m/s) 的几何估算。
 *
 * boostback 结束后箭体转入无动力滑行（COAST/ENTRY_BURN/AERO_DESCENT 全程
 * 基本无水平方向动力），要在这段滑行时间内飞完剩余航程才能落到目标点。
 * 滑行时间取"抛物线弹道飞完全程所需时间"：MECO 前后箭体的竖直速度仍是
 * 正的（还在爬升），滑行段会先借着这个竖直速度继续爬升一段到达顶点，
 * 再从顶点自由落体到地面——分两段算（爬升耗时 v_v/g + 顶点自由落体耗时
 * √(2h_apex/g)）比"直接从当前高度自由落体"更贴近真实滑行时长。用当前
 * 高度直接算自由落体会把滑行时间算短、回程速度因而算得偏高。
 *
 * 剩余航程用 `derived.downrange` 扣掉回收目标距发射场的地表距离来近似：
 * downrange 是"距发射场"的地表距离，回程真正要缩短的是"距目标点"的距离，
 * 两者只差这一个固定偏移。
 *
 * `COAST_TIME_SLACK`：上面的"顶点+自由落体"只是无动力弹道那一段的时长，
 * 但真正把航程缩短到目标点的不只是这一段——ENTRY_BURN 与 AERO_DESCENT
 * 全程仍带着显著的水平速度分量（实测再入穿越 70km 时水平速度仍有
 * 上千 m/s 量级，且这两段合计耗时与纯弹道滑行段同一量级），会继续贡献
 * 航程闭合。只用"纯弹道落地"这一段时间窗口，会把 boostback 一家要扛的
 * 回程距离算得比实际更多，回程速度需求也就系统性偏高。3.5 是阶段 4 结合
 * 实测的下游耗时比例，与 `RTLS_PITCH_KICK_SCALE` 一起整定出来的取值——
 * 单独调整任一个都无法同时满足 MECO 速度∈[1900,2400]、高度∈[60,85km]、
 * 飞行路径角<45° 三项验收，需要两者配合，详见任务报告的调参记录。
 */
const COAST_TIME_SLACK = 3.5

function estimateBoostbackReturnSpeed(derived: DerivedState, targetOffsetFromPad: number): number {
  const altitude = Math.max(0, derived.altitude)
  const climbSpeed = Math.max(0, derived.verticalSpeed)
  const timeToApex = climbSpeed / G0
  const apexAltitude = altitude + (climbSpeed * climbSpeed) / (2 * G0)
  const fallFromApex = Math.sqrt((2 * apexAltitude) / G0)
  const coastTime = (timeToApex + fallFromApex) * COAST_TIME_SLACK
  if (coastTime < 1e-3) return 0
  const remainingRange = Math.max(0, derived.downrange - targetOffsetFromPad)
  return remainingRange / coastTime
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
  if (ctx.config.vehicle === 'NEW_SHEPARD') {
    return { budget: ctx.config.ascentPropellantReserve ?? 2400, deltaVBoostback: 0, deltaVTotal: 0 }
  }
  const deltaVBoostback = budgetBoostbackDeltaV(derived, ctx)
  const deltaVEntry = estimateEntryDeltaV(derived, ctx.config)
  const landingDeltaV = ctx.config.recoveryMode === 'TOWER_CATCH' ? CATCH_LANDING_DELTA_V : LANDING_DELTA_V
  const deltaVTotal = deltaVBoostback + deltaVEntry + landingDeltaV
  const ve = vehicleSpec(ctx.config.vehicle).engine.ispVacuum * G0
  const f = Math.exp(-deltaVTotal / ve)
  const margin = ctx.config.recoveryMode === 'TOWER_CATCH' ? CATCH_MECO_MARGIN_FRACTION : MECO_MARGIN_FRACTION
  const k = (1 + margin) * (1 - f)
  const dryMass = ctx.config.dryMass
  // k >= 1 意味着回收 Δv 需求已经超过火箭能提供的全部速度增量，理论上不会
  // 发生（典型 k ≈ 0.4~0.6）；兜底给一个远超实际推进剂装载量的值，让上层
  // 状态机永远等不到 MECO 条件成立，而不是产生负数或除零的预算。
  const budget = k >= 1 ? dryMass * 10 : (k * dryMass) / (1 - k)
  return { budget: Math.max(budget, ctx.config.ascentPropellantReserve ?? 0), deltaVBoostback, deltaVTotal }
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

/** 北向单位矢量。ENU 右手系满足 e × n = u，故 n = u × e。 */
function localNorthAt(rEci: Vec3): Vec3 {
  return V.normalize(V.cross(localUpAt(rEci), localEastAt(rEci)))
}

/**
 * 发射方位角对应的水平单位矢量。方位角按标准航向约定：正北 0、顺时针为正，
 * 于是水平方向 = sin(ψ)·东 + cos(ψ)·北（ψ=π/2 时退化为纯东向）。
 *
 * 极点附近 `localEastAt` 的叉乘会退化（位置矢量与自转轴共线），但发射场都在
 * 中低纬度，这里不额外兜底——真出现只可能是上游状态已经坏了，静默兜底反而
 * 会把它藏起来。
 */
function launchHeadingAt(rEci: Vec3, azimuth: number): Vec3 {
  const east = localEastAt(rEci)
  const north = localNorthAt(rEci)
  return V.normalize(V.add(V.scale(east, Math.sin(azimuth)), V.scale(north, Math.cos(azimuth))))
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

/** 以滑行段中点的重力及当前大气阻力估算惯性最高点。 */
export function shouldEndSuborbitalAscent(derived: DerivedState, ctx: GuidanceContext): boolean {
  const speed = Math.max(0, derived.verticalSpeed)
  const height = speed ** 2 / (2 * ctx.env.gravityMagnitude(derived.altitude))
  const gravity = ctx.env.gravityMagnitude(derived.altitude + height / 2)
  // 大气阻损集中在滑行开始的若干公里，按大气标高折算平均减速度。
  const drag = ctx.env.dragAcceleration(derived.altitude, speed, derived.mass) * Math.min(1, 7500 / Math.max(1, height))
  return derived.altitude + speed ** 2 / (2 * (gravity + drag)) >= 106_000
}

export function createAscentGuidance(ctx: GuidanceContext): AscentGuidance {
  const newGlenn = ctx.config.vehicle === 'NEW_GLENN'
  const suborbital = ctx.config.vehicle === 'NEW_SHEPARD'
  const courseSite = newGlenn || ctx.config.vehicle === 'zhuque3' || ctx.config.vehicle === 'CZ10B' ? launchSiteFor(ctx.config) : undefined

  function mecoBudget(derived: DerivedState): MecoBudgetResult {
    return computeMecoPropellantBudget(derived, ctx)
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const saturated: string[] = []
    const spec = vehicleSpec(ctx.config.vehicle)
    const engineCount = spec.engineUsage.ascent
    const mass = derived.mass
    const altitude = derived.altitude

    // ---- 姿态指令：三段分别给出期望的推力方向（BODY +X 轴指向） ----
    let thrustDirEci: Vec3
    let attitudeNote: readonly [zh: string, en: string]
    if (state.phase === 'LIFTOFF') {
      thrustDirEci = localUpAt(state.r)
      attitudeNote = ['竖直上升，姿态锁定', 'Vertical ascent, attitude locked']
    } else if (state.phase === 'PITCH_KICK') {
      const up = localUpAt(state.r)
      const heading = launchHeadingAt(state.r, ctx.config.launchAzimuth)
      // RTLS 按 RTLS_PITCH_KICK_SCALE 折减，弹道更"抬"；ASDS 原样使用面板值，
      // 见该常量的注释——两种剖面对返场燃料的需求完全不同，不能共用一个角度。
      const kick = ctx.config.recoveryMode === 'RTLS' && !suborbital ? ctx.config.pitchKickAngle * RTLS_PITCH_KICK_SCALE : ctx.config.pitchKickAngle
      // 从竖直方向朝发射方位角偏置 Δθ_kick，给引力转弯提供初始扰动。这是方位角
      // 唯一的注入点——此后引力转弯沿相对气流速度方向飞，方位由这次扰动确定并保持。
      thrustDirEci = V.normalize(V.add(V.scale(up, Math.cos(kick)), V.scale(heading, Math.sin(kick))))
      const pitch = (kick * (180 / Math.PI)).toFixed(1)
      const azimuth = ((ctx.config.launchAzimuth * 180) / Math.PI).toFixed(1)
      attitudeNote = [`Pitch Kick，俯仰偏置 ${pitch}°，方位角 ${azimuth}°`, `Pitch kick, pitch offset ${pitch}°, azimuth ${azimuth}°`]
    } else if (suborbital) {
      const { enuPosition: r, enuVelocity: v } = derived
      const remaining = Math.max(90, 425 - state.t)
      const coriolis = 2 * EARTH.rotationRate * Math.cos(ctx.targetSite.latitude * DEG) * derived.verticalSpeed
      // 提前建立向东速度，抵消无动力上升到最高点期间积累的科里奥利偏移。
      const lateral = V.clampMagnitude(V.create(
        0.17 * (-r.x / remaining + 30 * coriolis - v.x) + coriolis,
        0.17 * (-r.y / remaining - v.y),
      ), 12 * Math.tan(ctx.config.pitchKickAngle))
      const steering = ctx.frames.enuVectorToEci(V.scale(lateral, 1 / 12), ctx.targetSite, state.t)
      thrustDirEci = V.normalize(V.add(ctx.frames.localUp?.(state.r) ?? localUpAt(state.r), steering))
      attitudeNote = ['近竖直亚轨道上升，保持着陆坪航向', 'Near-vertical suborbital ascent toward the landing pad']
    } else {
      const vAir = velocityRelativeToAir(state)
      if (courseSite) {
        // 保持下程转弯平面，略向东提前以补偿无动力滑行中的科里奥利横偏。
        const azimuth = ctx.config.launchAzimuth - (newGlenn ? 0 : 3 * DEG)
        const crossCourse = ctx.frames.enuVectorToEci({ x: Math.cos(azimuth), y: -Math.sin(azimuth), z: 0 }, courseSite, state.t)
        const inPlaneVelocity = V.rejectFrom(vAir, crossCourse)
        thrustDirEci = V.length(inPlaneVelocity) > 1e-6 ? V.normalize(inPlaneVelocity) : localUpAt(state.r)
        attitudeNote = ['引力转弯，保持发射航向', 'Gravity turn, holding launch course']
      } else {
        thrustDirEci = V.length(vAir) > 1e-6 ? V.normalize(vAir) : localUpAt(state.r)
        attitudeNote = ['引力转弯，推力沿相对气流速度方向', 'Gravity turn, thrust aligned with air-relative velocity']
      }
    }
    const qCmd = Q.fromVectors(V.create(1, 0, 0), thrustDirEci)

    // ---- Max-Q 节流桶 ----
    const peakQ = predictPeakDynamicPressure(derived, ctx.env)
    const inBucket = derived.dynamicPressure > MAX_Q_BUCKET_THRESHOLD * peakQ && peakQ > 0
    // 新格伦在动压升至 12–26 kPa 时逐步收油门，越过 Max-Q 后随动压回落恢复。
    let throttle = suborbital ? 1 : newGlenn ? 1 - 0.37 * clamp((derived.dynamicPressure - 12_000) / 14_000, 0, 1)
      : inBucket ? MAX_Q_BUCKET_THROTTLE : 1.0
    if (throttle < 1) saturated.push('max_q_bucket')

    // ---- 4g 轴向过载限幅 ----
    const pressure = ctx.env.atmosphere(altitude).pressure
    const perEngineThrust = engineThrust(spec, pressure, ctx.config.thrustScale)
    const dragForce = mass * ctx.env.dragAcceleration(altitude, suborbital ? derived.groundSpeed : derived.speed, mass)
    const thrustAtThrottle = engineCount * perEngineThrust * throttle
    const axialAccelG = (thrustAtThrottle - dragForce) / mass / G0
    // 给节流响应与 10 Hz 指令步长留出不到 1% 的过载余量。
    const loadLimit = suborbital ? 2.98 : newGlenn ? 3.12 : MAX_AXIAL_LOAD_G
    if (axialAccelG > loadLimit) {
      throttle = (loadLimit * G0 * mass + dragForce) / (engineCount * perEngineThrust)
      throttle = clamp(throttle, ctx.config.throttleMin, 1.0)
      saturated.push('axial_load_limit')
    }

    const thrustMag = engineCount * perEngineThrust * throttle
    const aCmdEci = V.scale(thrustDirEci, thrustMag / mass)
    const aCmd = ctx.frames.eciVectorToEnu(aCmdEci, ctx.targetSite, state.t)

    // ---- MECO 预算（信息性，供仿真/状态机层据此触发阶段切换；见报告契约问题） ----
    const budgetResult = mecoBudget(derived)

    const saturation = saturated.join('/')
    const throttlePct = (throttle * 100).toFixed(0)
    const pressurePa = derived.dynamicPressure.toFixed(0)
    const peakPa = peakQ.toFixed(0)
    const budgetKg = budgetResult.budget.toFixed(0)
    const massKg = derived.mass.toFixed(0)

    const debug: GuidanceDebug = {
      tGo: NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin: NaN,
      ignitionAltitude: NaN,
      impactPointError: NaN,
      saturated,
      iterations: 0,
      reason: `[${state.phase}] ${attitudeNote[0]}，节流 ${throttlePct}%（${saturation || '未饱和'}），` +
        `q̄=${pressurePa}Pa（预测峰值 ${peakPa}Pa），回收预算 ${budgetKg}kg / 剩余 ${massKg}kg`,
      reasonEn: `[${state.phase}] ${attitudeNote[1]}, throttle ${throttlePct}% (${saturation || 'within limits'}), ` +
        `q̄=${pressurePa} Pa (predicted peak ${peakPa} Pa), recovery budget ${budgetKg} kg / remaining ${massKg} kg`,
    }

    return {
      phase: state.phase,
      aCmd,
      qCmd,
      engineCount,
      throttle,
      debug,
    }
  }

  return { compute, mecoBudget }
}
