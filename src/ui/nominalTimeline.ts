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

import type { FlightEvent, Phase, RecoveryMode } from '@/types'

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

export type ArcPhase = (typeof RTLS_ARC_PHASES)[number] | (typeof ASDS_ARC_PHASES)[number]

/** 按回收剖面取该剖面实际会经过的节点集合与顺序。 */
export function arcPhasesFor(recoveryMode: RecoveryMode): readonly ArcPhase[] {
  return recoveryMode === 'ASDS' ? ASDS_ARC_PHASES : RTLS_ARC_PHASES
}

/** 对齐实拍直播叠层的简短大写标签。 */
const ARC_LABELS: Record<ArcPhase, string> = {
  LIFTOFF: 'LIFTOFF',
  MECO: 'MECO',
  BOOSTBACK: 'BOOSTBACK',
  ENTRY_BURN: 'ENTRY',
  AERO_DESCENT: 'AERO',
  LANDING_BURN: 'LANDING',
  TOUCHDOWN: 'TOUCHDOWN',
}

/**
 * RTLS 标称 T+ (s)。
 *
 * 来源：`runFlight(defaultSimConfig())`（`defaultSimConfig()` 见
 * `src/vehicle/falcon9.ts`：`recoveryMode: 'RTLS'`, `droneShipSite: null`，
 * 即引擎默认整定，未加风扰）。判决 SUCCESS，终止于 TOUCHDOWN，命令：
 * `npx vitest run src/ui/nominalTimeline.test.ts`（该文件内的探针用例，
 * 复核时临时加的探针文件已删除，最终值以此测试文件里跑出的数为准）。
 */
const RTLS_NOMINAL: Record<(typeof RTLS_ARC_PHASES)[number], number> = {
  LIFTOFF: 0,
  MECO: 127.65,
  BOOSTBACK: 150.41,
  ENTRY_BURN: 459.12,
  AERO_DESCENT: 489.57,
  LANDING_BURN: 527.59,
  TOUCHDOWN: 548.27,
}

/**
 * ASDS 标称 T+ (s)。
 *
 * 来源同上，`defaultSimConfig()` 改 `recoveryMode: 'ASDS'`。`droneShipSite`
 * 不再是 null：`defaultSimConfig()` 现在直接给 `SITES.droneShipSolved`（解算过
 * 的驳船位置，见 `src/core/constants.ts` 注释），固定典型值 `SITES.droneShip`
 * 下程失配 178 km 会让默认配置一进 ASDS 就 OUT_OF_FUEL。换成解算值后判决为
 * SUCCESS，旧表（OUT_OF_FUEL 剖面）已过期，此处按新剖面重测。
 *
 * 上升段与再入点不变（MECO 131.82、ENTRY_BURN 435.51 与旧表逐位相同——驳船
 * 位置不参与上升段制导）；分歧从气动段起：AERO_DESCENT +1.98 s、LANDING_BURN
 * +2.23 s，而 TOUCHDOWN 反而**提前** 17.27 s（588.35 → 571.08）。
 *
 * 提前的原因不是降得更快，而是旧剖面的着陆段跑出了一段多余的抛物线：目标点在
 * 178 km 之外，着陆制导为了够那个够不着的点一路满推，实测 t=580.02 s 推进剂
 * 耗尽时箭体在 151.8 m 高度、竖速 **+22.3 m/s（还在上升）**——刹过头飞起来了，
 * 随后无动力抛物线飞了 8.3 s 才砸回海面（−57.6 m/s，判 OUT_OF_FUEL）。新剖面
 * 着陆段只用 14.52 s（旧 34.02 s）、全程有推力、余料 970 kg，减速到 0.96 m/s 触地。
 */
const ASDS_NOMINAL: Record<(typeof ASDS_ARC_PHASES)[number], number> = {
  LIFTOFF: 0,
  MECO: 131.82,
  ENTRY_BURN: 435.51,
  AERO_DESCENT: 480.21,
  LANDING_BURN: 556.56,
  TOUCHDOWN: 571.08,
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
  t: number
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
export function mergeTimeline(
  events: readonly FlightEvent[],
  recoveryMode: RecoveryMode,
): ArcNode[] {
  const phases = arcPhasesFor(recoveryMode)
  const nominal = recoveryMode === 'ASDS' ? ASDS_NOMINAL : RTLS_NOMINAL
  const actualByPhase = new Map<Phase, number>()
  for (const event of events) {
    if (!actualByPhase.has(event.phase)) actualByPhase.set(event.phase, event.t)
  }

  return phases.map((phase) => {
    const actualT = actualByPhase.get(phase)
    return {
      phase,
      label: ARC_LABELS[phase],
      t: actualT ?? (nominal as Record<ArcPhase, number>)[phase],
      actual: actualT !== undefined,
    }
  })
}
