/**
 * 单次飞行数据导出：把 TelemetryView 转成可直接写文件的字符串。
 *
 * 本模块是纯函数集合，不碰 DOM——触发浏览器下载（Blob/`<a download>` 之类）
 * 是 UI 层的事。`exportedAt` 由调用方传入而非内部取 `Date.now()`，是为了让
 * 这些函数保持纯粹、可确定性测试。
 *
 * 三个数据流的采样密度天差地别（samples 20 Hz、decisions 10 Hz），且 samples
 * 受 MAX_SAMPLES 抽稀、decisions 受 MAX_DECISIONS_FULL 兜底截断——导出的东西
 * 一旦看起来像"全量"却其实被裁过，用户没法察觉。所以 JSON 的 meta 段必须把
 * 「原始产生了多少、实际导出了多少」如实写出来，这是本模块最重要的一条约束。
 */

import type { FlightEvent, FlightOutcome, SimConfig, TelemetrySample } from '@/types'
import type { DecisionEntry, TelemetryView } from './telemetry'

/** 一次导出所需的输入。config/outcome/exportedAt 均由调用方（UI 层）提供。 */
export interface RunExportInput {
  view: TelemetryView
  config: SimConfig
  outcome: FlightOutcome | null
  /** ISO 时间戳，由调用方传入而非模块内部取 Date.now()——纯函数才可测 */
  exportedAt: string
}

/** JSON 导出里对采样数据完整性的说明。 */
interface SamplesMeta {
  /** 累计 record() 次数，即真实产生过的采样点数 */
  totalRecorded: number
  /** 本次实际导出的采样点数（经 MAX_SAMPLES 抽稀后） */
  exported: number
  /** 是否发生过抽稀 */
  decimated: boolean
  /** 抽稀比例 totalRecorded / exported；未抽稀或无数据时为 1 */
  decimationRatio: number
}

/** JSON 导出里对决策日志完整性的说明。 */
interface DecisionsMeta {
  /** 累计 pushDecision() 次数，即真实产生过的决策条数 */
  totalRecorded: number
  /** 本次实际导出的决策条数（受 MAX_DECISIONS_FULL 兜底上限约束） */
  exported: number
  /** 是否发生过 FIFO 丢弃 */
  truncated: boolean
  /** 被丢弃的决策条数 */
  dropped: number
}

/** 导出快照的元信息：如实标注数据完整性，不允许静默丢弃而不告诉用户。 */
export interface RunExportMeta {
  exportedAt: string
  recoveryMode: SimConfig['recoveryMode']
  samples: SamplesMeta
  decisions: DecisionsMeta
}

/** buildRunExportJson 输出的完整文档结构，供消费方 JSON.parse 后按此形状读取。 */
export interface RunExportDocument {
  meta: RunExportMeta
  config: SimConfig
  outcome: FlightOutcome | null
  events: readonly FlightEvent[]
  samples: readonly TelemetrySample[]
  decisions: readonly DecisionEntry[]
}

/**
 * 把数值格式化为定长小数位的字符串，NaN/Infinity 输出空字符串（CSV 空单元格）。
 *
 * 四舍五入到 0 时统一去掉负号——否则物理上"恰好为零"的量会因浮点噪声
 * 显示成 -0.000，读起来像"有一个微小的负值"，其实只是噪声。
 */
function formatNum(value: number, digits: number): string {
  if (!Number.isFinite(value)) return ''
  const fixed = value.toFixed(digits)
  return fixed.startsWith('-') && Number(fixed) === 0 ? fixed.slice(1) : fixed
}

/** 按 RFC 4180 转义一个 CSV 字段：含逗号/引号/换行时用双引号包裹，内部引号翻倍。 */
function csvField(raw: string): string {
  if (raw.includes(',') || raw.includes('"') || raw.includes('\n') || raw.includes('\r')) {
    return `"${raw.replace(/"/g, '""')}"`
  }
  return raw
}

/** 拼装表头 + 数据行为 CSV 文本，末尾补一个换行符。 */
export function buildCsv(header: readonly string[], rows: readonly (readonly string[])[], lineEnding = '\n'): string {
  const lines = [header.join(','), ...rows.map((row) => row.map(csvField).join(','))]
  return lines.join(lineEnding) + lineEnding
}

const SAMPLES_CSV_HEADER = [
  't',
  'altitude',
  'groundSpeed',
  'verticalSpeed',
  'horizontalSpeed',
  'mass',
  'throttle',
  'enginesFiring',
  'dynamicPressure',
  'mach',
  'heatFlux_W_m2',
  'heatLoad_J_m2',
  'gLoad_g',
] as const

/** 采样时序表（CSV 文本，含表头）。 */
export function buildSamplesCsv(view: TelemetryView): string {
  const rows = view.samples().map((sample) => {
    // DerivedState 没有 horizontalSpeed 字段（只有 FlightOutcome 触地那一刻才有），
    // 项目里各处（simulation.ts、guidance/ascent.ts、vehicle/stateMachine.ts）
    // 一致用 ENU 水平分量的模长现算，这里保持同一套定义。
    const horizontalSpeed = Math.hypot(sample.derived.enuVelocity.x, sample.derived.enuVelocity.y)
    return [
      formatNum(sample.t, 3),
      formatNum(sample.derived.altitude, 1),
      formatNum(sample.derived.groundSpeed, 3),
      formatNum(sample.derived.verticalSpeed, 3),
      formatNum(horizontalSpeed, 3),
      formatNum(sample.derived.mass, 1),
      // ActuatorState.throttleActual 是执行机构的实际节流；GuidanceDebug 里
      // 并不携带指令节流，遥测采样也没有另存一份，这里如实导出"实际值"。
      formatNum(sample.actuator.throttleActual, 4),
      String(sample.actuator.enginesFiring),
      formatNum(sample.derived.dynamicPressure, 1),
      formatNum(sample.derived.mach, 3),
      formatNum(sample.derived.heatFlux ?? NaN, 1),
      formatNum(sample.derived.heatLoad ?? NaN, 1),
      formatNum(sample.derived.gLoad ?? NaN, 3),
    ]
  })
  return buildCsv(SAMPLES_CSV_HEADER, rows)
}

const DECISIONS_CSV_HEADER = [
  't',
  'phase',
  'tGo',
  'zem',
  'zev',
  'ignitionMargin',
  'ignitionAltitude',
  'impactPointError',
  'saturated',
  'iterations',
  'reason',
] as const

/** 决策日志表（CSV 文本，含表头），用全量 allDecisions()，不受 200 条滚动窗口限制。 */
export function buildDecisionsCsv(view: TelemetryView): string {
  const rows = view.allDecisions().map((entry) => {
    const { debug } = entry
    return [
      formatNum(entry.t, 3),
      entry.phase,
      // tGo/zem/zev/ignitionMargin/impactPointError 在多数阶段是 NaN（仅动力
      // 下降段等特定阶段有效），formatNum 统一输出空单元格，Excel/pandas 都能
      // 正确识别为缺失值，而不是被误读成字符串 "NaN"。
      formatNum(debug.tGo, 2),
      formatNum(debug.zem, 1),
      formatNum(debug.zev, 2),
      formatNum(debug.ignitionMargin, 2),
      formatNum(debug.ignitionAltitude, 1),
      formatNum(debug.impactPointError, 1),
      debug.saturated.join('|'),
      formatNum(debug.iterations, 0),
      debug.reason,
    ]
  })
  return buildCsv(DECISIONS_CSV_HEADER, rows)
}

/** 完整快照：meta + events + samples + decisions，返回可直接写文件的 JSON 文本。 */
export function buildRunExportJson(input: RunExportInput): string {
  const { view, config, outcome, exportedAt } = input

  const totalRecordedSamples = view.totalRecorded()
  const exportedSamples = view.samples().length
  const totalRecordedDecisions = view.totalDecisionsRecorded()
  const exportedDecisions = view.allDecisions().length

  const meta: RunExportMeta = {
    exportedAt,
    recoveryMode: config.recoveryMode,
    samples: {
      totalRecorded: totalRecordedSamples,
      exported: exportedSamples,
      decimated: totalRecordedSamples > exportedSamples,
      decimationRatio: exportedSamples > 0 ? totalRecordedSamples / exportedSamples : 1,
    },
    decisions: {
      totalRecorded: totalRecordedDecisions,
      exported: exportedDecisions,
      truncated: totalRecordedDecisions > exportedDecisions,
      dropped: totalRecordedDecisions - exportedDecisions,
    },
  }

  // 变量不叫 document：浏览器环境里那是全局 DOM 对象，在这里遮蔽它迟早会让
  // 某次「顺手用一下 document.createElement」在本函数内静默拿到错误的东西。
  const doc: RunExportDocument = {
    meta,
    config,
    outcome,
    events: view.events(),
    samples: view.samples(),
    decisions: view.allDecisions(),
  }

  // JSON.stringify 会把 NaN/Infinity 序列化成 null（GuidanceDebug 里 tGo/zem/
  // zev/ignitionMargin/impactPointError 在多数阶段本就是 NaN）。这里保留该默认
  // 行为：null 明确表示"这项判据在本周期未生效"，消费方按 null 处理即可，
  // 不需要额外的哨兵值——与 CSV 里空单元格是同一个意思，只是 JSON 里的等价物。
  return JSON.stringify(doc, null, 2)
}

/**
 * 把 ISO 时间戳格式化为文件名用的 yyyyMMdd-HHmmssZ。
 *
 * 取 UTC 分量而非本地分量，是为了让这个函数保持确定性——按本地时区解析的话，
 * 同一份测试在不同时区的机器上会算出不同的文件名。代价是东八区用户 16:15 导出
 * 拿到的文件名写着 0815，所以末尾**必须**留 `Z`：没有它，这串数字看起来就是
 * 本地时间，读的人不会想到差了 8 小时。精确时刻在 JSON meta 的 exportedAt 里。
 */
function formatTimestampForFilename(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = d.getUTCFullYear()
  const mo = pad(d.getUTCMonth() + 1)
  const day = pad(d.getUTCDate())
  const hh = pad(d.getUTCHours())
  const mm = pad(d.getUTCMinutes())
  const ss = pad(d.getUTCSeconds())
  return `${y}${mo}${day}-${hh}${mm}${ss}Z`
}

const EXPORT_VEHICLE_PREFIX: Record<SimConfig['vehicle'], string> = {
  FALCON9: 'falcon9',
  FALCON_HEAVY: 'falconheavy',
  SUPER_HEAVY: 'superheavy',
  STARSHIP: 'starship',
  zhuque3: 'zhuque3',
  CZ10B: 'cz10b',
  NEW_GLENN: 'newglenn',
  NEW_SHEPARD: 'newshepard',
}

/** 建议文件名，如 falcon9-ASDS-T569s-20260826-161559Z。不含扩展名。 */
export function buildExportBaseName(input: RunExportInput): string {
  const latest = input.view.latest()
  const missionSeconds = Math.round(latest?.t ?? 0)
  const timestamp = formatTimestampForFilename(input.exportedAt)
  const { vehicle, recoveryMode } = input.config
  const profile = vehicle === 'zhuque3' && recoveryMode === 'ASDS' ? 'DOWNRANGE' : recoveryMode
  return `${EXPORT_VEHICLE_PREFIX[vehicle]}-${profile}-T${missionSeconds}s-${timestamp}`
}
