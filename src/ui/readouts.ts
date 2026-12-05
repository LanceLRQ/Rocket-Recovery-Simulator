/**
 * 左侧制导与剖面、底部转播遥测。
 *
 * 仪表标签在上、大数居中、单位在下。Sparkline 只画趋势线和末端橙点。
 *
 * update() 每帧调用，只改 textContent/className/canvas 像素，不重建 DOM——
 * 唯一例外是 canvas 的像素尺寸随容器宽度变化时才会被动改写（与 charts.ts 同策略）。
 */

import type { BilingualText } from '@/i18n'
import type { DerivedState, GuidanceCommand, TelemetrySample, VehicleState } from '@/types'
import type { TelemetryView } from '@/sim/telemetry'
import { formatNumber } from './panels'
import { el, setText } from './localizedDom'
import './readouts.css'

export interface ReadoutsPanel {
  leftElement: HTMLElement
  telemetryElement: HTMLElement
  update(
    state: VehicleState,
    derived: DerivedState,
    command: GuidanceCommand,
    telemetry: TelemetryView,
  ): void
  dispose(): void
}

function createReading(parent: HTMLElement, label: BilingualText, unit: string): HTMLElement {
  const reading = el('div', 'ui-telemetry-reading')
  const value = el('span', 'ui-telemetry-reading__value', '—')
  reading.append(el('span', 'ui-telemetry-reading__label', label), value, el('span', 'ui-telemetry-reading__unit', unit))
  parent.append(reading)
  return value
}

export function createTelemetryReadings() {
  const element = el('div', 'ui-telemetry-readouts')
  const speed = createReading(element, ['速度', 'SPEED'], 'm/s')
  const altitude = createReading(element, ['高度', 'ALTITUDE'], 'km')
  const descent = createReading(element, ['下降率', 'DESCENT'], 'm/s')
  const downrange = createReading(element, ['航程', 'DOWNRANGE'], 'km')

  function update(derived: Pick<DerivedState, 'groundSpeed' | 'altitude' | 'verticalSpeed' | 'downrange'>): void {
    // 广播用对地速度，箭体停稳时读数归零。
    setText(speed, formatNumber(derived.groundSpeed, 1))
    setText(altitude, formatNumber(derived.altitude / 1000, 1))
    setText(descent, formatNumber(derived.verticalSpeed, 1))
    setText(downrange, formatNumber(derived.downrange / 1000, 1))
  }

  return { element, update }
}

// ============================================================
// 制导四项
// ============================================================

interface GuidanceRow {
  row: HTMLElement
  value: HTMLElement
}

function createGuidanceRow(label: string | BilingualText, unit: string): GuidanceRow {
  const row = el('div', 'ui-guidance__row')
  row.appendChild(el('span', 'ui-guidance__label', label))
  const value = el('span', 'ui-guidance__value', '—')
  row.appendChild(value)
  if (unit) row.appendChild(el('span', 'ui-guidance__unit', unit))
  return { row, value }
}

// ============================================================
// 剖面 sparkline
// ============================================================

interface Sparkline {
  wrap: HTMLElement
  canvas: HTMLCanvasElement
  latest?: TelemetrySample
  values: number[]
}

function createSparkline(label: BilingualText): Sparkline {
  const wrap = el('div', 'ui-sparkline')
  wrap.appendChild(el('span', 'ui-sparkline__label', label))
  const canvas = el('canvas', 'ui-sparkline__canvas')
  wrap.appendChild(canvas)
  return { wrap, canvas, values: [] }
}

/**
 * 单条 sparkline 绘制：1.2px 白线 + 末端橙点，无坐标轴无边框无网格。
 *
 * `samples()` 最多 2000 点，先按容器宽度抽稀再画——否则密集折线在窄容器里
 * 会被抖成一坨，且逐点绘制在 60 fps 下也没有必要。
 */
function drawSparkline(spark: Sparkline, samples: readonly TelemetrySample[], read: (sample: TelemetrySample) => number): void {
  const { canvas, values } = spark
  const ctx = canvas.getContext('2d')
  if (!ctx) return // jsdom 下 getContext('2d') 返回 null，测试环境必须容错

  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const width = canvas.clientWidth || 160
  const height = canvas.clientHeight || 32
  const pixelWidth = Math.max(1, Math.round(width * dpr))
  const pixelHeight = Math.max(1, Math.round(height * dpr))
  const latest = samples.at(-1)
  if (spark.latest === latest && canvas.width === pixelWidth && canvas.height === pixelHeight) return
  spark.latest = latest
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  if (samples.length === 0) return

  // 按目标像素宽度抽稀，避免把上千个采样点全部逐一描点。
  const maxPoints = Math.max(20, Math.floor(width))
  const step = Math.max(1, Math.floor(samples.length / maxPoints))
  values.length = 0
  for (let i = 0; i < samples.length; i += step) values.push(read(samples[i]!))
  if ((samples.length - 1) % step !== 0) values.push(read(samples[samples.length - 1]!))
  if (values.length < 2) return

  let min = Infinity
  let max = -Infinity
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
  }
  if (max - min < 1e-9) max = min + 1

  const pad = 2
  const x = (i: number) => (i / (values.length - 1)) * width
  const y = (v: number) => height - pad - ((v - min) / (max - min)) * (height - pad * 2)

  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 1.2
  ctx.beginPath()
  values.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))))
  ctx.stroke()

  ctx.fillStyle = '#FF8A1E'
  ctx.beginPath()
  ctx.arc(x(values.length - 1), y(values[values.length - 1]!), 2.4, 0, Math.PI * 2)
  ctx.fill()
}

// ============================================================
// createReadouts
// ============================================================

export function createReadouts(): ReadoutsPanel {
  // ---- 左浮层：制导四项 ----
  const leftElement = el('div', 'ui-readouts-left')

  const guidance = el('div', 'ui-guidance')
  const tGo = createGuidanceRow('t_go', 's')
  const zem = createGuidanceRow('ZEM', 'm')
  const zev = createGuidanceRow('ZEV', 'm/s')
  const margin = createGuidanceRow(['减速余量', 'Burn Margin'], 'm/s')
  guidance.appendChild(tGo.row)
  guidance.appendChild(zem.row)
  guidance.appendChild(zev.row)
  guidance.appendChild(margin.row)
  leftElement.appendChild(guidance)

  // ---- 左浮层：3 条剖面 sparkline ----
  const sparklines = el('div', 'ui-sparklines')
  const altitudeSpark = createSparkline(['高度', 'Altitude'])
  const speedSpark = createSparkline(['速度', 'Speed'])
  const propellantSpark = createSparkline(['推进剂', 'Propellant'])
  sparklines.appendChild(altitudeSpark.wrap)
  sparklines.appendChild(speedSpark.wrap)
  sparklines.appendChild(propellantSpark.wrap)
  leftElement.appendChild(sparklines)

  // ---- 转播带右侧：速度、高度、下降率、航程 ----
  const readings = createTelemetryReadings()

  function update(
    _state: VehicleState,
    derived: DerivedState,
    command: GuidanceCommand,
    telemetry: TelemetryView,
  ): void {
    readings.update(derived)

    const debug = command.debug
    setText(tGo.value, formatNumber(debug.tGo, 1))
    setText(zem.value, formatNumber(debug.zem, 1))
    setText(zev.value, formatNumber(debug.zev, 1))
    setText(margin.value, formatNumber(debug.ignitionMargin, 1))

    // 约束饱和时这四项同属一次决策，一起转橙——不逐字段拆分哪条约束对应
    // 哪个数字，那种精细归因意义不大，反而增加读者的解码负担。
    const alert = debug.saturated.length > 0
    tGo.row.classList.toggle('ui-guidance__row--alert', alert)
    zem.row.classList.toggle('ui-guidance__row--alert', alert)
    zev.row.classList.toggle('ui-guidance__row--alert', alert)
    margin.row.classList.toggle('ui-guidance__row--alert', alert)

    if (leftElement.hidden) return
    const samples = telemetry.samples()
    drawSparkline(altitudeSpark, samples, s => s.derived.altitude)
    drawSparkline(speedSpark, samples, s => s.derived.groundSpeed)
    drawSparkline(propellantSpark, samples, s => s.state.mProp)
  }

  function dispose(): void {
    // 无事件监听、无计时器，留空以满足接口；canvas 由 DOM 移除时一并回收。
  }

  return { leftElement, telemetryElement: readings.element, update, dispose }
}
