/**
 * 弧形事件轴要显示"未来"事件，但 `telemetry.events()` 只记录已经发生的阶段
 * 切换（状态机每次相变推一条，见 vehicle/stateMachine.ts 的 goTo()）。真实
 * 直播叠层里，还没发生的里程碑也会画在时间轴上（空心点），所以这里维护一份
 * 标称时间表，用来补全"尚未发生"的节点。
 *
 * ⚠️ 这些数值**不是**照抄 SpaceX 公开时间线（docs/02-flight-profile.md）算出
 * 来的——本项目的返回程序整定（尤其 boostback/entry burn 的关机判据、气动段
 * 横向增益）跑出来的实际时序与 SpaceX 真实剖面差出几十秒，拿公开时间线当
 * 标称表会让弧上的"未来节点"预测系统性跑偏。这里改用 `defaultSimConfig()`
 * 跑一次完整仿真（`src/sim/flightProfile.ts` 的 `runFlight`）实测得到的相变
 * 时刻，逐个记录来源。这仍然只是**标称工况的一次实测快照**，不是仿真真值：
 * 一旦整定（增益、关机判据、质量/推力参数……）变了，这份表就可能过期——
 * `nominalTimeline.test.ts` 里有一条容差 ±15s 的回归测试专门盯着这件事，
 * 表过期时会报红逼着更新，而不是任由弧上的预测悄悄失真却没人发现。
 *
 * 一旦 `events()` 里出现了真实时刻，必须用真实值覆盖标称值，绝不能拿标称值
 * 冒充实测。
 */

import type { FlightEvent, Phase, RecoveryMode, VehicleId } from '@/types'

/**
 * RTLS 弧上展示的节点，按标称发生顺序排列（不含 FLIP / LEG_DEPLOY / COAST，
 * 这些是状态机内部的中间相位，不是直播叠层会标注的里程碑）。
 *
 * 不含 SEPARATION：实测该阶段只持续一个物理步长（5ms，见下方"SEPARATION
 * 验证"），与 FLIP 几乎同一时刻发生，在分钟级的弧上画一个独立节点毫无意义，
 * 反而会让人以为它是一段有实际时长的过程。
 */
export const RTLS_ARC_PHASES = [
  'LIFTOFF',
  'MECO',
  'BOOSTBACK',
  'ENTRY_BURN',
  'AERO_DESCENT',
  'LANDING_BURN',
  'TOUCHDOWN',
] as const satisfies readonly Phase[]

/**
 * ASDS 弧上展示的节点。**不含 BOOSTBACK**——ASDS 剖面顺着弹道飞向下游驳船，
 * 不做返场反推，状态机 FLIP 之后直接进 COAST（实测两个默认配置的仿真都验证
 * 过：RTLS 会经过 BOOSTBACK，ASDS 完全跳过）。在这个剖面的弧上画 BOOSTBACK
 * 节点等于画一个永远不会发生的事件。
 */
export const ASDS_ARC_PHASES = [
  'LIFTOFF',
  'MECO',
  'ENTRY_BURN',
  'AERO_DESCENT',
  'LANDING_BURN',
  'TOUCHDOWN',
] as const satisfies readonly Phase[]

/**
 * 超重塔臂捕获弧上展示的节点（docs/13 §4.3）。热分离是超重的标志性事件，单列；不打
 * 再入点火，没有 ENTRY_BURN；终局是 CATCH 而不是 TOUCHDOWN。
 */
export const CATCH_ARC_PHASES = [
  'LIFTOFF',
  'MECO',
  'HOT_STAGING',
  'BOOSTBACK',
  'AERO_DESCENT',
  'LANDING_BURN',
  'CATCH',
] as const satisfies readonly Phase[]

export const SHIP_ARC_PHASES = [
  'HYPERSONIC_ENTRY', 'BELLY_FLOP', 'LANDING_FLIP', 'LANDING_BURN', 'CATCH',
] as const satisfies readonly Phase[]

export type ArcPhase =
  | (typeof RTLS_ARC_PHASES)[number]
  | (typeof ASDS_ARC_PHASES)[number]
  | (typeof CATCH_ARC_PHASES)[number]
  | (typeof SHIP_ARC_PHASES)[number]

/** 按回收剖面取该剖面实际会经过的节点集合与顺序。 */
export function arcPhasesFor(recoveryMode: RecoveryMode, vehicle?: VehicleId): readonly ArcPhase[] {
  if (vehicle === 'STARSHIP') return SHIP_ARC_PHASES
  if (recoveryMode === 'TOWER_CATCH') return CATCH_ARC_PHASES
  return recoveryMode === 'ASDS' ? ASDS_ARC_PHASES : RTLS_ARC_PHASES
}

/** 对齐实拍直播叠层的简短大写标签。 */
const ARC_LABELS: Record<ArcPhase, string> = {
  HYPERSONIC_ENTRY: 'ENTRY',
  BELLY_FLOP: 'BELLY',
  LANDING_FLIP: 'FLIP',
  LIFTOFF: 'LIFTOFF',
  MECO: 'MECO',
  BOOSTBACK: 'BOOSTBACK',
  ENTRY_BURN: 'ENTRY',
  AERO_DESCENT: 'AERO',
  LANDING_BURN: 'LANDING',
  TOUCHDOWN: 'TOUCHDOWN',
  HOT_STAGING: 'STAGING',
  CATCH: 'CATCH',
}

/**
 * RTLS 标称 T+ (s)。
 *
 * 来源：`runFlight(defaultSimConfig())`（`defaultSimConfig()` 见
 * `src/vehicle/falcon9.ts`：`recoveryMode: 'RTLS'`，即引擎默认整定，未加风扰）。
 * 判决 SUCCESS，终止于 TOUCHDOWN。
 *
 * 最近一次重测：ENTRY_BURN 改为消费制导层的关机动作之后。**AERO_DESCENT 前移
 * 20.30 s**（488.80 → 468.50）——这一项独自越过了 ±15 s 容差，正是回归测试该报
 * 红的情形：主发动机早在 t=468.50（h=57.8 km）就关了，旧判据却要等高度掉到
 * 40 km 才转阶段，那 20 秒里发动机关着、气动段制导也还没接管。其余节点变化
 * 在 0.01~0.02 s（LANDING_BURN 527.45 → 527.44、TOUCHDOWN 547.63 → 547.61），
 * 触地判决仍是 SUCCESS，落点 1.18 → 0.89 m、倾角 2.25° → 2.01°。
 * 旧值：127.5 / 150.31 / 458.07 / 488.8 / 527.45 / 547.63。
 *
 * LIFTOFF 记 0 是 T+0 的惯例记法，状态机实际相变在 t=0.005（第一个物理步）。
 */
const RTLS_NOMINAL: Record<(typeof RTLS_ARC_PHASES)[number], number> = {
  LIFTOFF: 0,
  MECO: 127.5,
  BOOSTBACK: 150.31,
  ENTRY_BURN: 458.07,
  AERO_DESCENT: 468.5,
  LANDING_BURN: 527.44,
  TOUCHDOWN: 547.61,
}

/**
 * ASDS 标称 T+ (s)。
 *
 * 来源同上，`defaultSimConfig()` 改 `recoveryMode: 'ASDS'`。`droneShipSite`
 * 走 `SITES.droneShipSolved`（解算过的驳船位置，见 `src/core/constants.ts`
 * 注释）——固定典型值 `SITES.droneShip` 下程失配 178 km，会让默认配置一进
 * ASDS 就 OUT_OF_FUEL。
 *
 * ⚠️ **本剖面的判决是 HARD_LANDING，不是 SUCCESS**（这里以前写的是 SUCCESS，
 * 已过期）。触地实测：落点 3.87 m、竖速 0.95 m/s、横速 1.10 m/s、倾角 3.65°、
 * 余料 1018 kg——卡的是横速 1.10 越过成功判据要求的 1 m/s。详见
 * `SITES.droneShipSolved` 的注释与 docs/06 E68。**弧上的标称节点与判决无关**，
 * 这份表照样有效。
 *
 * 最近一次重测：ENTRY_BURN 改为消费制导层的关机动作之后。**AERO_DESCENT 前移
 * 14.88 s**（478.18 → 463.30，理由同 RTLS 那份表），其余节点变化 0.04~0.11 s。
 * 触地指标同时有增有减：落点 5.47 → 3.87 m（气动段多出近 15 s 修正窗口），
 * 横速 0.10 → 1.10 m/s（同一个窗口也让横向速度积累更多），判决仍是 HARD_LANDING
 * 但卡住它的判据从落点换成了横速。
 * 旧值：131.76 / 432.55 / 478.18 / 554.38 / 569.0。
 */
const ASDS_NOMINAL: Record<(typeof ASDS_ARC_PHASES)[number], number> = {
  LIFTOFF: 0,
  MECO: 131.76,
  ENTRY_BURN: 432.55,
  AERO_DESCENT: 463.3,
  LANDING_BURN: 554.42,
  TOUCHDOWN: 568.89,
}

/**
 * 超重塔臂捕获标称 T+ (s)。
 *
 * 来源：`superHeavyCatchConfig()`（`src/vehicle/superHeavy.ts`，未加风扰）跑一次完整
 * 仿真。判决 CAUGHT：偏差 0.28 m、竖速 0.69 m/s、横速 0.06 m/s，捕获时余料 32.6 t；
 * 滑车下放 15 s 后于 T+511.19 停机。
 */
const CATCH_NOMINAL: Record<(typeof CATCH_ARC_PHASES)[number], number> = {
  LIFTOFF: 0,
  MECO: 125.56,
  HOT_STAGING: 132.57,
  BOOSTBACK: 152.41,
  AERO_DESCENT: 419.35,
  LANDING_BURN: 461.33,
  CATCH: 496.19,
}

/**
 * 默认 120 t 飞船真实 EI 全程快照（`starshipCatchConfig()`，未加风扰）。
 * 判决 CAUGHT：偏差 0.037 m、竖速 0.73 m/s、横速 0.06 m/s、余料 1.640 t；
 * 滑车下放 15 s 后于 EI+1101.82 s 停机。
 */
const SHIP_NOMINAL: Record<(typeof SHIP_ARC_PHASES)[number], number | null> = {
  HYPERSONIC_ENTRY: 0,
  BELLY_FLOP: 847.59,
  LANDING_FLIP: 1051.61,
  LANDING_BURN: 1056.7,
  CATCH: 1086.82,
}

/**
 * 「标称表未过期」回归测试的容差 (s)。理由见 nominalTimeline.test.ts 里对应
 * 用例的注释：仿真是确定性的，这里防的是"整定漂移几十秒但表没更新"，不是
 * 逐次运行的随机噪声。
 */
export const NOMINAL_TOLERANCE_S = 15

/** 弧上一个节点：真实事件覆盖标称值时 `actual` 为真，画实心点；否则画空心点。 */
export interface ArcNode {
  phase: Phase
  label: string
  t: number | null
  actual: boolean
}

/**
 * 合并真实事件与标称时间表。
 *
 * 规则：`events` 里出现过的阶段（取该阶段**第一次**出现的时刻，即状态机进入
 * 该阶段的时刻）用真实值、`actual: true`；否则回退标称值、`actual: false`。
 * 节点集合与顺序由 `recoveryMode` 决定（见 `arcPhasesFor`）——两种剖面走的
 * 是不同的状态机路径，弧不该替一个剖面画出另一个剖面才会经过的节点。
 */
export function mergeTimeline(events: readonly FlightEvent[], recoveryMode: RecoveryMode): Array<ArcNode & { t: number }>
export function mergeTimeline(events: readonly FlightEvent[], recoveryMode: RecoveryMode, vehicle: VehicleId | undefined): ArcNode[]
export function mergeTimeline(
  events: readonly FlightEvent[],
  recoveryMode: RecoveryMode,
  vehicle?: VehicleId,
): ArcNode[] {
  const phases = arcPhasesFor(recoveryMode, vehicle)
  const nominal = vehicle === 'STARSHIP' ? SHIP_NOMINAL : recoveryMode === 'TOWER_CATCH' ? CATCH_NOMINAL : recoveryMode === 'ASDS' ? ASDS_NOMINAL : RTLS_NOMINAL
  const actualByPhase = new Map<Phase, number>()
  for (const event of events) {
    if (!actualByPhase.has(event.phase)) actualByPhase.set(event.phase, event.t)
  }

  return phases.map((phase) => {
    const actualT = actualByPhase.get(phase)
    return {
      phase,
      label: ARC_LABELS[phase],
      t: actualT ?? (nominal as Record<ArcPhase, number | null>)[phase],
      actual: actualT !== undefined,
    }
  })
}
