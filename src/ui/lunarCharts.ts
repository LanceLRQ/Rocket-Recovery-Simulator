import type { LunarTelemetrySample } from '@/core/lunar/types'
import { LUNAR_MAIN_ENGINE } from '@/core/lunar/lunarConstants'
import { RAD } from '@/core/math'
import type { BilingualText } from '@/i18n'
import { canvasSurface } from './broadcastUi'
import { bindLocale, el } from './localizedDom'

type Trace = readonly [label: BilingualText, unit: string, value: (sample: LunarTelemetrySample) => number]
const CHARTS = [
  ['altitude', ['月面高度', 'Altitude'], [[['月面高', 'ALT'], 'm', s => s.altitudeM]]],
  ['speed', ['垂速与水平速', 'Velocity'], [
    [['垂速', 'V_Z'], 'm/s', s => s.verticalSpeed], [['水平速', 'V_H'], 'm/s', s => s.horizontalSpeed],
  ]],
  ['thrust', ['7500 N 主发节流', '7500 N throttle'], [
    [['主发推力', 'Thrust'], 'N', s => s.thrustN], [['节流', 'Throttle'], '%', s => 100 * s.thrustN / LUNAR_MAIN_ENGINE.maxN],
  ]],
  ['attitude', ['姿态与净空', 'Attitude & clearance'], [
    [['倾角', 'Tilt'], '°', s => s.tiltRad * RAD], [['喷管净空', 'Clearance'], 'm', s => s.nozzleClearanceM],
  ]],
] as const satisfies readonly (readonly [string, BilingualText, readonly Trace[]])[]

export function lunarChartSeries(samples: readonly LunarTelemetrySample[]) {
  return CHARTS.map(([, , traces]) => traces.map(([, , value]) => samples.map(s => [s.t, value(s)] as const)))
}

function formatTick(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-6) return '0'
  if (Math.abs(value) >= 10_000) return `${Number((value / 1000).toPrecision(3))}k`
  return String(Number(value.toPrecision(3)))
}

const COLORS = ['--brand', '--warn']
function plot(canvas: HTMLCanvasElement, lines: ReturnType<typeof lunarChartSeries>[number], spark = false) {
  if (typeof CanvasRenderingContext2D === 'undefined') return
  const surface = canvasSurface(canvas, spark ? 28 : 118)
  if (!surface) return
  const { ctx, width, height } = surface
  const style = getComputedStyle(canvas)
  const start = lines[0][0][0], end = lines[0].at(-1)![0]
  const left = spark ? 2 : 42, right = width - (spark ? 2 : lines.length > 1 ? 42 : 6)
  const top = spark ? 2 : 9, bottom = height - (spark ? 2 : 20)
  ctx.font = '9px ' + style.getPropertyValue('--font-mono')
  if (!spark) {
    ctx.fillStyle = style.getPropertyValue('--ink-2')
    ctx.textAlign = 'left'
    ctx.fillText(start.toFixed(1) + ' s', left, height - 4)
    ctx.textAlign = 'right'
    ctx.fillText(end.toFixed(1) + ' s', right, height - 4)
    ctx.strokeStyle = style.getPropertyValue('--hair')
    for (let i = 0; i <= 4; i++) {
      const y = top + i * (bottom - top) / 4
      ctx.beginPath()
      ctx.moveTo(left, y)
      ctx.lineTo(right, y)
      ctx.stroke()
    }
  }
  lines.forEach((line, index) => {
    const values = line.map(p => p[1])
    const lo = Math.min(...values), hi = Math.max(...values)
    ctx.fillStyle = ctx.strokeStyle = style.getPropertyValue(COLORS[index])
    if (!spark) {
      ctx.textAlign = index ? 'left' : 'right'
      for (let i = 0; i <= 4; i++) {
        const tick = hi - i * (hi - lo) / 4
        if (hi === lo && i !== 2) continue
        ctx.fillText(formatTick(tick), index ? right + 4 : left - 4, top + i * (bottom - top) / 4 + 3)
      }
    }
    ctx.lineWidth = 1.4
    ctx.beginPath()
    line.forEach(([time, value], i) => {
      const x = left + (time - start) / (end - start || 1) * (right - left)
      const y = hi === lo ? (top + bottom) / 2 : bottom - (value - lo) / (hi - lo) * (bottom - top)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
      if (i === line.length - 1) ctx.fillRect(x - 1.5, y - 1.5, 3, 3)
    })
    ctx.stroke()
  })
}

export function createLunarCharts() {
  const element = el('div', 'lunar-charts tw2-charts')
  const canvases = CHARTS.map(([key, title, traces]) => {
    const figure = el('figure', 'tw2-chart lunar-chart')
    figure.dataset.chart = key
    const caption = el('figcaption', undefined, title)
    const legend = el('div', 'tw2-chart__legend')
    traces.forEach(([name, unit], i) => {
      const label = el('span', undefined, [name[0] + ' · ' + unit, name[1] + ' · ' + unit])
      label.style.setProperty('--trace', 'var(' + COLORS[i] + ')')
      legend.append(label)
    })
    const canvas = el('canvas')
    canvas.setAttribute('role', 'img')
    bindLocale(canvas, title, 'aria-label')
    figure.append(caption, legend, canvas)
    element.append(figure)
    return canvas
  })
  let latest: LunarTelemetrySample | undefined
  let last = -Infinity
  return { element, update(samples: readonly LunarTelemetrySample[], force = false) {
    const now = performance.now()
    if (!samples.length || !force && (latest === samples.at(-1) || now - last < 160)) return
    last = now
    latest = samples.at(-1)
    const series = lunarChartSeries(samples)
    canvases.forEach((canvas, i) => plot(canvas, series[i]))
  } }
}

export function createLunarSparklines() {
  const element = el('div', 'ui-sparklines')
  const canvases = ([['月面高 · m', 'Altitude · m'], ['垂速 · m/s  /  推力 · N', 'Vertical · m/s  /  Thrust · N']] as const).map(label => {
    const wrap = el('div', 'ui-sparkline')
    const canvas = el('canvas', 'ui-sparkline__canvas')
    canvas.setAttribute('aria-hidden', 'true')
    wrap.append(el('span', 'ui-sparkline__label', label), canvas)
    element.append(wrap)
    return canvas
  })
  let latest: LunarTelemetrySample | undefined
  return { element, update(samples: readonly LunarTelemetrySample[], force: boolean) {
    if (!samples.length || !force && latest === samples.at(-1)) return
    latest = samples.at(-1)
    const series = lunarChartSeries(samples.slice(-96))
    plot(canvases[0], series[0], true)
    plot(canvases[1], [series[1][0], series[2][0]], true)
  } }
}
