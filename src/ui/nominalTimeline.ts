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

import { MISSION_PHASES } from '@/app/missionModules'
import type { CompanionPhase, FlightEvent, MissionId, Phase, RecoveryMode, VehicleId } from '@/types'
import { MISSION_MILESTONE_TIMES, NS_COMPANION_MILESTONE_TIMES } from '@/core/missionMilestones'
import { bi, NET_CATCH_LABEL, NET_CATCH_VERDICT_LABELS, NET_RECOVERY_BURN_LABEL, NG_LANDING_BURN_LABEL, type BilingualText } from '@/i18n'
import { missionOf } from '@/vehicle/missions'

/**
 * RTLS 弧上展示的节点，按标称发生顺序排列（不含 FLIP / LEG_DEPLOY 等极短过渡相位）。
 * 返场点火关机后紧跟数分钟无动力弹道滑行，因此保留 COAST 节点标示关机入滑时刻。
 *
 * 不含 SEPARATION：实测该阶段只持续一个物理步长（5ms，见下方"SEPARATION
 * 验证"），与 FLIP 几乎同一时刻发生，在分钟级的弧上画一个独立节点毫无意义，
 * 反而会让人以为它是一段有实际时长的过程。
 */
export const RTLS_ARC_PHASES = [
  'LIFTOFF',
  'MECO',
  'BOOSTBACK',
  'COAST',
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
  'COAST',
  'ENTRY_BURN',
  'AERO_DESCENT',
  'LANDING_BURN',
  'TOUCHDOWN',
] as const satisfies readonly Phase[]

const NG_ASDS_ARC_PHASES = [
  'LIFTOFF', 'MECO', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN',
] as const satisfies readonly Phase[]
const NS_ARC_PHASES = [
  'LIFTOFF', 'MECO', 'SEPARATION', 'AERO_DESCENT', 'LANDING_BURN', 'TOUCHDOWN',
] as const satisfies readonly Phase[]
const NS_COMPANION_ARC_NODES = [
  ['LANDING_BURN', 'CAPSULE_DROGUE', 'DROGUE_DESCENT', ['减速伞', 'DROGUE']],
  ['TOUCHDOWN', 'CAPSULE_MAIN_CHUTE', 'MAIN_CHUTE_DESCENT', ['主伞展开', 'MAIN CHUTE']],
  ['TOUCHDOWN', 'CAPSULE_TOUCHDOWN', 'TOUCHDOWN', ['载人舱触地', 'CAPSULE TD']],
] as const satisfies readonly [Phase, string, keyof typeof NS_COMPANION_MILESTONE_TIMES, BilingualText][]

/**
 * 超重塔臂捕获弧上展示的节点（docs/13 §4.3）。热分离是超重的标志性事件，单列；不打
 * 再入点火，没有 ENTRY_BURN；返场关机后保留 COAST 滑行节点；终局是 CATCH 而不是 TOUCHDOWN。
 */
export const CATCH_ARC_PHASES = [
  'LIFTOFF',
  'MECO',
  'HOT_STAGING',
  'BOOSTBACK',
  'COAST',
  'AERO_DESCENT',
  'LANDING_BURN',
  'CATCH',
] as const satisfies readonly Phase[]

export const SHIP_ARC_PHASES = MISSION_PHASES.SHIP_CATCH

const NET_ARC_PHASES = [
  'LIFTOFF', 'MECO', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH',
] as const satisfies readonly Phase[]

export type ArcPhase =
  | (typeof RTLS_ARC_PHASES)[number]
  | (typeof ASDS_ARC_PHASES)[number]
  | (typeof NG_ASDS_ARC_PHASES)[number]
  | (typeof NS_ARC_PHASES)[number]
  | (typeof CATCH_ARC_PHASES)[number]
  | (typeof SHIP_ARC_PHASES)[number]

/** 按回收剖面取该剖面实际会经过的节点集合与顺序。 */
export function arcPhasesFor(recoveryMode: RecoveryMode, vehicle?: VehicleId): readonly ArcPhase[] {
  if (vehicle === 'STARSHIP') return SHIP_ARC_PHASES
  if (vehicle === 'NEW_GLENN') return NG_ASDS_ARC_PHASES
  if (vehicle === 'NEW_SHEPARD') return NS_ARC_PHASES
  if (recoveryMode === 'TOWER_CATCH') return CATCH_ARC_PHASES
  if (recoveryMode === 'NET_CATCH') return NET_ARC_PHASES
  return recoveryMode === 'ASDS' ? ASDS_ARC_PHASES : RTLS_ARC_PHASES
}

/** 对齐实拍直播叠层的简短大写标签。 */
const ARC_LABELS: Record<ArcPhase, string> = {
  HYPERSONIC_ENTRY: 'ENTRY',
  BELLY_FLOP: 'BELLY',
  LANDING_FLIP: 'FLIP',
  LIFTOFF: 'LIFTOFF',
  MECO: 'MECO',
  SEPARATION: 'SEP',
  BOOSTBACK: 'BOOSTBACK',
  COAST: 'COAST',
  ENTRY_BURN: 'ENTRY',
  AERO_DESCENT: 'AERO',
  LANDING_BURN: 'LANDING',
  LEG_DEPLOY: 'LEG DEPLOY',
  TOUCHDOWN: 'TOUCHDOWN',
  HOT_STAGING: 'STAGING',
  CATCH: 'CATCH',
}

const ZH_ARC_LABELS: Record<ArcPhase, string> = {
  HYPERSONIC_ENTRY: '高超再入',
  BELLY_FLOP: '腹部下落',
  LANDING_FLIP: '翻转点火',
  LIFTOFF: '起飞',
  MECO: '主机关机',
  SEPARATION: '分离',
  BOOSTBACK: '返场点火',
  COAST: '自由滑行',
  ENTRY_BURN: '再入点火',
  AERO_DESCENT: '气动下降',
  LANDING_BURN: '着陆点火',
  LEG_DEPLOY: '展腿',
  TOUCHDOWN: '触地',
  HOT_STAGING: '热分离',
  CATCH: '塔臂捕获',
}

const NET_EVENT_LABELS: Partial<Record<string, BilingualText>> = {
  'Catch - CAUGHT': NET_CATCH_VERDICT_LABELS.CAUGHT,
  'Catch - HARD_CATCH': NET_CATCH_VERDICT_LABELS.HARD_CATCH,
  'Missed Net': NET_CATCH_VERDICT_LABELS.MISSED_ARMS,
  'Strike - TOWER_STRIKE': NET_CATCH_VERDICT_LABELS.TOWER_STRIKE,
}

/**
 * 「标称表未过期」回归测试的容差 (s)。理由见 nominalTimeline.test.ts 里对应
 * 用例的注释：仿真是确定性的，这里防的是"整定漂移几十秒但表没更新"，不是
 * 逐次运行的随机噪声。
 */
export const NOMINAL_TOLERANCE_S = 15

/** 弧上一个节点：真实事件覆盖标称值时 `actual` 为真，画实心点；否则画空心点。 */
export interface ArcNode {
  id: string
  phase: Phase
  track?: 'primary' | 'companion'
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
export function mergeTimeline(events: readonly FlightEvent[], recoveryMode: RecoveryMode, vehicle: VehicleId | undefined, profile?: MissionId): ArcNode[]
export function mergeTimeline(
  events: readonly FlightEvent[],
  recoveryMode: RecoveryMode,
  vehicle?: VehicleId,
  profile?: MissionId,
): ArcNode[] {
  const mission = profile ?? missionOf({ vehicle: vehicle ?? (recoveryMode === 'TOWER_CATCH' ? 'SUPER_HEAVY' : recoveryMode === 'NET_CATCH' ? 'CZ10B' : 'FALCON9'), recoveryMode })
  const phases = arcPhasesFor(recoveryMode, mission === 'NG_ASDS' ? 'NEW_GLENN' : mission === 'NS_SUBORBITAL' ? 'NEW_SHEPARD' : vehicle)
  const nominal: Partial<Record<ArcPhase, number>> = MISSION_MILESTONE_TIMES[mission]
  const actualByPhase = new Map<Phase, number>()
  const actualByCompanion = new Map<CompanionPhase, number>()
  let netLabel: BilingualText = NET_CATCH_LABEL
  for (const event of events) {
    if (event.companionPhase !== undefined) {
      if (!actualByCompanion.has(event.companionPhase)) actualByCompanion.set(event.companionPhase, event.t)
      continue
    }
    if (!actualByPhase.has(event.phase)) actualByPhase.set(event.phase, event.t)
    const label = recoveryMode === 'NET_CATCH' ? NET_EVENT_LABELS[event.label] : undefined
    if (label) {
      netLabel = label
      actualByPhase.set('CATCH', event.t)
    }
  }

  return phases.flatMap((phase) => {
    const actualT = actualByPhase.get(phase)
    let label = bi(ZH_ARC_LABELS[phase], ARC_LABELS[phase])
    if (mission === 'NG_ASDS' && phase === 'LANDING_BURN') label = bi(...NG_LANDING_BURN_LABEL)
    if (mission === 'NS_SUBORBITAL') {
      if (phase === 'SEPARATION') label = bi('舱箭分离', 'SEP')
      if (phase === 'TOUCHDOWN') label = bi('推进触地', 'PM LAND')
    }
    if (recoveryMode === 'NET_CATCH') {
      if (phase === 'LANDING_BURN') label = bi(...NET_RECOVERY_BURN_LABEL)
      if (phase === 'CATCH') label = bi(...netLabel)
    }
    const nodes: ArcNode[] = [{
      id: phase,
      phase,
      track: 'primary',
      label,
      t: actualT ?? nominal[phase] ?? null,
      actual: actualT !== undefined,
    }]
    if (mission === 'NS_SUBORBITAL') {
      for (const [after, id, companionPhase, text] of NS_COMPANION_ARC_NODES) {
        if (phase !== after) continue
        const measuredT = actualByCompanion.get(companionPhase)
        nodes.push({ id, phase, track: 'companion', label: bi(text[0], text[1]),
          t: measuredT ?? NS_COMPANION_MILESTONE_TIMES[companionPhase], actual: measuredT !== undefined })
      }
    }
    return nodes
  })
}
