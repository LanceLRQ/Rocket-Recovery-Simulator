/**
 * 遥测存储：环形缓冲 + 事件时间线 + 算法决策日志。
 *
 * 三条数据流的消费者不同，保留策略也不同：
 * - `samples`  → 图表。20 Hz 记录，长任务（ASDS ~9 分钟）会产生上万点，
 *                必须有上限并在超出时降采样，否则内存与绘制开销都会失控。
 * - `events`   → 时间线面板。只在阶段切换等关键时刻产生，数量天然很少，全部保留。
 * - `decisions`→ 决策日志。10 Hz 产生，同时维护两份缓冲：
 *                `decisions()` 是最近若干条的滚动窗口，专供决策日志面板渲染——
 *                面板靠这个上限做 DOM 修剪，改大它会让面板一次渲染几千个节点卡死；
 *                `allDecisions()` 是全量（仅受 `MAX_DECISIONS_FULL` 兜底上限约束），
 *                供导出与弹层浏览使用——一次 ASDS 任务全程约 5700 条决策，导出必须
 *                能覆盖全程，不能只有最近 20 秒。
 *
 * 本模块是纯数据结构，不依赖 DOM，可独立单元测试。
 */

import type { FlightEvent, GuidanceDebug, Phase, TelemetrySample, VehicleId } from '@/types'
import { formatMissionClock } from '@/core/missionClock'

/**
 * 一条算法决策日志。
 *
 * `lines` 是预格式化好的可读文本（每元素一行），UI 层直接渲染不再做数值格式化——
 * 这样"决策日志长什么样"这件事有唯一的实现位置，改格式不需要动 UI。
 * 格式参考 docs/04 第 7.2 节。
 */
export interface DecisionEntry {
  /** 任务时间 T+ (s) */
  t: number
  phase: Phase
  /** 原始 debug 快照，供需要精确值的消费者（如导出）使用 */
  debug: GuidanceDebug
  /** 预格式化的展示文本，每元素一行 */
  lines: string[]
  linesEn?: string[]
  /** 本条是否含饱和标记，UI 可据此高亮 */
  hasSaturation: boolean
}

/** 遥测存储的只读视图，UI 层只依赖这个接口，不依赖 Simulation。 */
export interface TelemetryView {
  /** 按时间升序的采样序列，已降采样 */
  samples(): readonly TelemetrySample[]
  /** 按时间升序的关键事件 */
  events(): readonly FlightEvent[]
  /** 按时间升序的决策日志（最近 N 条滚动窗口，专供决策日志面板） */
  decisions(): readonly DecisionEntry[]
  /** 全量决策日志（不受 200 条滚动窗口限制），供弹层浏览与导出使用 */
  allDecisions(): readonly DecisionEntry[]
  /**
   * 累计调用过 record() 的次数（即原始采样点总数）。
   *
   * samples() 因 MAX_SAMPLES 上限做过 2:1 抽稀，长度不等于真实采样数。
   * 导出时要如实告诉用户抽稀了多少，靠的就是这个计数。
   */
  totalRecorded(): number
  /**
   * 累计调用过 pushDecision() 的次数（即原始决策条数）。
   *
   * allDecisions() 受 MAX_DECISIONS_FULL 兜底上限约束，超出后按先进先出丢弃
   * 最旧的条目；本计数不受影响，与 totalRecorded() 之于 samples() 是同一种
   * 设计：导出时用 `totalDecisionsRecorded() - allDecisions().length` 就能
   * 算出丢弃了多少条，不允许静默截断而不让用户知道。
   */
  totalDecisionsRecorded(): number
  /** 最新一次采样，无数据时为 null */
  latest(): TelemetrySample | null
}

export interface TelemetryStore extends TelemetryView {
  record(sample: TelemetrySample): void
  pushEvent(event: FlightEvent): void
  pushDecision(entry: DecisionEntry): void
  truncateAfter(timeS: number, counts?: { totalRecorded: number; totalDecisionsRecorded: number }): void
  reset(): void
}

/** 采样保留上限。超出后按 2:1 抽稀，保证图表点数始终有界（docs/04 §7.3：每图 2,000 点）。 */
export const MAX_SAMPLES = 2_000

/** 决策日志滚动窗口条数。10 Hz 产生，200 条约覆盖最近 20 秒，专供决策日志面板。 */
export const MAX_DECISIONS = 200

/**
 * 决策日志全量缓冲的兜底上限。10 Hz 产生，20,000 条约覆盖 33 分钟——
 * 远超一次任务的实际时长（ASDS 全程约 570 s ≈ 5,700 条），只是防止极端情况
 * （如反复暂停/长时间挂机）下内存无限增长。真超出时同样按先进先出丢弃最旧的，
 * 并通过 totalDecisionsRecorded() 让调用方能够察觉发生过丢弃。
 */
export const MAX_DECISIONS_FULL = 20_000

export function createTelemetryStore(): TelemetryStore {
  let sampleBuf: TelemetrySample[] = []
  let eventBuf: FlightEvent[] = []
  let decisionBuf: DecisionEntry[] = [] // 最近 MAX_DECISIONS 条滚动窗口，供决策日志面板
  let decisionFullBuf: DecisionEntry[] = [] // 全量（兜底 MAX_DECISIONS_FULL 条），供导出/弹层浏览
  let totalRecordedCount = 0 // 累计 record() 次数，不受 samples() 抽稀影响
  let totalDecisionsCount = 0 // 累计 pushDecision() 次数，不受 allDecisions() 兜底截断影响

  return {
    samples() {
      return sampleBuf
    },
    events() {
      return eventBuf
    },
    decisions() {
      return decisionBuf
    },
    allDecisions() {
      return decisionFullBuf
    },
    totalRecorded() {
      return totalRecordedCount
    },
    totalDecisionsRecorded() {
      return totalDecisionsCount
    },
    latest() {
      return sampleBuf.length > 0 ? sampleBuf[sampleBuf.length - 1]! : null
    },

    record(sample) {
      totalRecordedCount++
      sampleBuf.push(sample)
      if (sampleBuf.length >= MAX_SAMPLES) {
        // 2:1 抽稀：丢弃偶数索引，只保留奇数索引，容量减半。
        // 保留的最早元素是原索引 1（几乎等于原索引 0 的时刻），最新元素
        // 是原索引末位（未变）——首尾时间跨度因此实质上不丢失。
        sampleBuf = sampleBuf.filter((_, i) => i % 2 === 1)
      }
    },

    pushEvent(event) {
      eventBuf.push(event)
    },

    pushDecision(entry) {
      totalDecisionsCount++

      decisionBuf.push(entry)
      if (decisionBuf.length > MAX_DECISIONS) {
        // 先进先出：丢弃最旧的一条
        decisionBuf.shift()
      }

      decisionFullBuf.push(entry)
      if (decisionFullBuf.length > MAX_DECISIONS_FULL) {
        decisionFullBuf.shift()
      }
    },

    truncateAfter(timeS, counts) {
      const inclusiveEnd = timeS + 1e-9
      sampleBuf = sampleBuf.filter(sample => sample.t <= inclusiveEnd)
      eventBuf = eventBuf.filter(event => event.t <= inclusiveEnd)
      // 决策用步进前的时刻。下一步产生的决策可能与关键帧同一时间，须由计数区分。
      const firstDecision = totalDecisionsCount - decisionFullBuf.length
      decisionFullBuf = decisionFullBuf.filter((entry, i) =>
        entry.t <= inclusiveEnd && (counts === undefined || firstDecision + i < counts.totalDecisionsRecorded))
      decisionBuf = decisionFullBuf.slice(-MAX_DECISIONS)
      totalRecordedCount = counts?.totalRecorded ?? sampleBuf.length
      totalDecisionsCount = counts?.totalDecisionsRecorded ?? decisionFullBuf.length
    },

    reset() {
      sampleBuf = []
      eventBuf = []
      decisionBuf = []
      decisionFullBuf = []
      totalRecordedCount = 0
      totalDecisionsCount = 0
    },
  }
}

/** 把带符号的数值格式化为 "+1.2" / "-0.4" 这种始终带符号的字符串。 */
function formatSigned(value: number, digits: number): string {
  const fixed = value.toFixed(digits)
  return value >= 0 ? `+${fixed}` : fixed
}

/**
 * 把制导输出格式化成决策日志条目。
 *
 * 与 createTelemetryStore 分开导出，便于单独测试格式化逻辑，
 * 也便于 UI 在需要时对历史 debug 重新格式化。
 *
 * 格式参考 docs/04 第 7.2 节。NaN 字段（多数阶段 tGo/zem/zev/ignitionMargin/
 * impactPointError 都是 NaN）整项跳过，不输出 "NaN" 字样。
 */
export function formatDecision(
  t: number,
  phase: Phase,
  debug: GuidanceDebug,
  throttle: number,
  engineCount: number,
  vehicle?: VehicleId,
): DecisionEntry {
  const head: string[] = [vehicle === 'STARSHIP' ? formatMissionClock(t, vehicle) : `T+ ${t.toFixed(1)}`, `[${phase}]`]
  if (Number.isFinite(debug.tGo)) head.push(`t_go=${debug.tGo.toFixed(2)}s`)
  if (Number.isFinite(debug.zem)) head.push(`ZEM=${debug.zem.toFixed(1)}m`)
  if (Number.isFinite(debug.zev)) head.push(`ZEV=${debug.zev.toFixed(1)}m/s`)

  const detail: string[] = []
  const detailEn: string[] = []
  if (engineCount > 0) {
    const saturation = debug.saturated.join('/')
    const percent = (throttle * 100).toFixed(0)
    detail.push(`节流 ${percent}% (${saturation || '未饱和'})`)
    detailEn.push(`Throttle ${percent}% (${saturation || 'within limits'})`)
  } else {
    detail.push('发动机关闭')
    detailEn.push('Engines off')
  }
  if (Number.isFinite(debug.ignitionMargin)) {
    const speed = formatSigned(debug.ignitionMargin, 1)
    detail.push(vehicle === 'NEW_GLENN' ? `悬停面减速裕度 ${speed} m/s` : `预测触地速度 ${speed} m/s`)
    detailEn.push(vehicle === 'NEW_GLENN' ? `Hover-plane braking margin ${speed} m/s` : `Predicted touchdown speed ${speed} m/s`)
  }
  if (Number.isFinite(debug.impactPointError)) {
    const error = debug.impactPointError.toFixed(0)
    detail.push(`落点误差 ${error}m`)
    detailEn.push(`Landing error ${error} m`)
  }

  const heading = head.join('  ')
  return {
    t,
    phase,
    debug,
    lines: [heading, `          ${detail.join('  ')}`, `          → ${debug.reason}`],
    linesEn: [heading, `          ${detailEn.join('  ')}`, `          → ${debug.reasonEn ?? debug.reason}`],
    hasSaturation: debug.saturated.length > 0,
  }
}
