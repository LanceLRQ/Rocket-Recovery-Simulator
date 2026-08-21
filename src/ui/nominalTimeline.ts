/**
 * 弧形事件轴要显示"未来"事件，但 `telemetry.events()` 只记录已经发生的阶段
 * 切换（状态机每次相变推一条，见 vehicle/stateMachine.ts 的 goTo()）。真实
 * 直播叠层里，还没发生的里程碑也会画在时间轴上（空心点），所以这里维护一份
 * 标称时间表，用来补全"尚未发生"的 8 个节点。
 *
 * ⚠️ 这些数值全部来自 docs/02-flight-profile.md 的公开时间线，**仅供事件轴
 * 定位使用，不是仿真真值**——真实的相变时刻由物理状态触发（见该文档第 5 节），
 * 逐次仿真会有波动。一旦 `events()` 里出现了真实时刻，必须用真实值覆盖，
 * 绝不能拿标称值冒充实测。
 */

import type { FlightEvent, Phase, RecoveryMode } from '@/types'

/** 弧上固定展示的 8 个里程碑，按标称发生顺序排列（不含 FLIP / LEG_DEPLOY）。 */
export const ARC_PHASES = [
  'LIFTOFF',
  'MECO',
  'SEPARATION',
  'BOOSTBACK',
  'ENTRY_BURN',
  'AERO_DESCENT',
  'LANDING_BURN',
  'TOUCHDOWN',
] as const satisfies readonly Phase[]

type ArcPhase = (typeof ARC_PHASES)[number]

/** 对齐实拍直播叠层的简短大写标签。 */
const ARC_LABELS: Record<ArcPhase, string> = {
  LIFTOFF: 'LIFTOFF',
  MECO: 'MECO',
  SEPARATION: 'SEP',
  BOOSTBACK: 'BOOSTBACK',
  ENTRY_BURN: 'ENTRY',
  AERO_DESCENT: 'AERO',
  LANDING_BURN: 'LANDING',
  TOUCHDOWN: 'TOUCHDOWN',
}

/** `M:SS` 转秒数，仅用于把文档表格里的时间戳转换成本模块的数值常量。 */
function mmss(min: number, sec: number): number {
  return min * 60 + sec
}

/**
 * RTLS 标称 T+ (s)。每个值取 docs/02-flight-profile.md 第 2 节表格给出区间的
 * 中点；区间行号见各常量后的注释。
 */
const RTLS_NOMINAL: Record<ArcPhase, number> = {
  // docs/02 §2 第 29 行："起飞 Liftoff | T+ 0:00"
  LIFTOFF: 0,
  // docs/02 §2 第 34 行："一级关机 MECO | ~2:20 ~ 2:35"，取中点 2:27.5
  MECO: (mmss(2, 20) + mmss(2, 35)) / 2,
  // docs/02 §2 第 35 行："级间分离 Stage Sep | MECO + 4 s"
  SEPARATION: (mmss(2, 20) + mmss(2, 35)) / 2 + 4,
  // docs/02 §2 第 39 行："返场点火 Boostback Burn | ~2:45 ~ 3:40"，取中点 3:12.5
  BOOSTBACK: (mmss(2, 45) + mmss(3, 40)) / 2,
  // docs/02 §2 第 41 行："再入点火 Entry Burn | ~6:20 ~ 6:50"，取中点 6:35
  ENTRY_BURN: (mmss(6, 20) + mmss(6, 50)) / 2,
  // docs/02 §2 第 42 行："气动下降 Aero Descent | 6:50 ~ 7:40"，取中点 7:15
  AERO_DESCENT: (mmss(6, 50) + mmss(7, 40)) / 2,
  // docs/02 §2 第 43 行："着陆点火 Landing Burn | ~7:40 ~ 8:00"，取中点 7:50
  LANDING_BURN: (mmss(7, 40) + mmss(8, 0)) / 2,
  // docs/02 §2 第 45 行："触地 Touchdown | ~8:00"（单点，无区间）
  TOUCHDOWN: mmss(8, 0),
}

/**
 * ASDS 标称 T+ (s)。差异行见 docs/02-flight-profile.md 第 3 节（第 49-55 行）；
 * 未在该节列出差异的节点沿用 RTLS 数值（如 SEPARATION，仍是 MECO + 4s）。
 */
const ASDS_NOMINAL: Record<ArcPhase, number> = {
  LIFTOFF: 0,
  // docs/02 §3 第 51 行："MECO | ~2:35 ~ 2:45 | 更晚、速度更高"，取中点 2:40
  MECO: (mmss(2, 35) + mmss(2, 45)) / 2,
  SEPARATION: (mmss(2, 35) + mmss(2, 45)) / 2 + 4,
  // docs/02 §3 第 52 行："Boostback | 跳过或极短"。ASDS 剖面顺着弹道飞向下游
  // 驳船，不做返场反推——这里没有真实的"事件时长"可言。为了让弧上仍能画出
  // 这个固定节点（8 节点集合不因剖面而变），取一个紧贴分离时刻之后的占位值，
  // 代表"分离后立即进入极短/跳过的 boostback 窗口"，不代表真实持续时间。
  BOOSTBACK: (mmss(2, 35) + mmss(2, 45)) / 2 + 4 + 8,
  // docs/02 §3 第 53 行："Entry Burn | ~6:30 ~ 6:45 | 起始速度更高"，取中点 6:37.5
  ENTRY_BURN: (mmss(6, 30) + mmss(6, 45)) / 2,
  // docs/02 §3 未单列 AERO_DESCENT 差异行。按同一份表格里 Entry Burn 的偏移量
  // （ASDS 中点 - RTLS 中点 = 2.5 s）线性外推 RTLS 的 Aero Descent 中点，
  // 而不是直接照搬 RTLS 数值——ASDS 全程更晚，气动段没有理由恰好对齐。
  AERO_DESCENT:
    (mmss(6, 50) + mmss(7, 40)) / 2 + ((mmss(6, 30) + mmss(6, 45)) / 2 - (mmss(6, 20) + mmss(6, 50)) / 2),
  // docs/02 §3 第 54 行："Landing Burn | ~8:00 ~ 8:30 | 常用 3 台点火→关 2 台→单台收尾"，取中点 8:15
  LANDING_BURN: (mmss(8, 0) + mmss(8, 30)) / 2,
  // docs/02 §3 第 55 行："触地 | ~8:30 ~ 9:00 | 总时长更长"，取中点 8:45
  TOUCHDOWN: (mmss(8, 30) + mmss(9, 0)) / 2,
}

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
 * 节点集合与顺序固定为 `ARC_PHASES`，与 `recoveryMode` 无关。
 */
export function mergeTimeline(
  events: readonly FlightEvent[],
  recoveryMode: RecoveryMode,
): ArcNode[] {
  const nominal = recoveryMode === 'ASDS' ? ASDS_NOMINAL : RTLS_NOMINAL
  const actualByPhase = new Map<Phase, number>()
  for (const event of events) {
    if (!actualByPhase.has(event.phase)) actualByPhase.set(event.phase, event.t)
  }

  return ARC_PHASES.map((phase) => {
    const actualT = actualByPhase.get(phase)
    return {
      phase,
      label: ARC_LABELS[phase],
      t: actualT ?? nominal[phase],
      actual: actualT !== undefined,
    }
  })
}
