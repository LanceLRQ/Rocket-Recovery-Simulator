/**
 * 四联滚动图表：高度剖面 / 速度-高度 / 节流历史 / 动压。Canvas 2D 自绘，
 * 不引入图表库（docs/04 第 7.3 节）。
 *
 * update() 每帧被调用，但画布重绘按帧降频（REDRAW_INTERVAL），避免 60 fps 下
 * 反复清屏重绘的开销；样本序列已由 TelemetryView 按 MAX_SAMPLES 上限保留，
 * 本模块不再重复降采样。
 */

import type { FlightEvent, TelemetrySample } from '@/types'
import type { TelemetryView } from '@/sim/telemetry'
import { FALCON9 } from '@/vehicle/falcon9'
import { G0 } from '@/core/constants'
import { PHASE_COLORS } from './panels'

export interface ChartsPanel {
  element: HTMLElement
  /** @param landingEngineCount 当前配置的着陆发动机台数，供速度-高度图的边界曲线使用 */
  update(view: TelemetryView, landingEngineCount: 1 | 3): void
  dispose(): void
}

/** 每隔多少次 update() 调用重绘一次画布。 */
const REDRAW_INTERVAL = 4

// ============================================================
// suicide burn 边界曲线（纯函数，独立可测）
// ============================================================

/**
 * suicide burn 边界：给定高度 h、当前质量 mass 与着陆发动机台数，
 * 以节流上限全推力减速、恰好使触地速度为零所需的（当前）速度。
 *
 * 一维能量法：v(h) = sqrt(2 · a_decel · h)。
 *
 * a_decel 必须是净减速度——推力产生的加速度减去重力，而不是推力加速度本身：
 * 若只用推力加速度，边界曲线会系统性偏高，无法与真实弹道相切，图表也就
 * 失去"切点即点火时刻"这一核心信息量。若净减速度 <= 0（当前质量下，
 * 该台数的推力连重力都克服不了，物理上不存在"自由落体到此高度再全力
 * 减速到零"的解），返回 NaN，图表在该高度不绘制曲线。
 */
export function suicideBurnSpeed(
  altitude: number,
  mass: number,
  landingEngineCount: 1 | 3,
): number {
  if (!Number.isFinite(altitude) || altitude < 0) return NaN
  if (!Number.isFinite(mass) || mass <= 0) return NaN
  const thrustAccel =
    (FALCON9.stage1.thrustSeaLevel * landingEngineCount * FALCON9.stage1.throttleMax) / mass
  const netDecel = thrustAccel - G0
  if (netDecel <= 0) return NaN
  return Math.sqrt(2 * netDecel * altitude)
}

// ============================================================
// 通用绘制辅助
// ============================================================

interface MiniChart {
  wrap: HTMLElement
  canvas: HTMLCanvasElement
}

function createMiniChart(title: string): MiniChart {
  const wrap = document.createElement('div')
  wrap.className = 'ui-chart'
  const titleEl = document.createElement('div')
  titleEl.className = 'ui-chart__title'
  titleEl.textContent = title
  wrap.appendChild(titleEl)
  const canvas = document.createElement('canvas')
  canvas.className = 'ui-chart__canvas'
  wrap.appendChild(canvas)
  return { wrap, canvas }
}

const MARGIN = { top: 10, right: 12, bottom: 20, left: 48 }

/** 按 CSS 尺寸与 devicePixelRatio 同步画布像素尺寸，返回 CSS 逻辑尺寸。 */
function syncCanvasSize(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
): { width: number; height: number } {
  const dpr = window.devicePixelRatio || 1
  const width = canvas.clientWidth || 280
  const height = canvas.clientHeight || 140
  const pixelWidth = Math.max(1, Math.round(width * dpr))
  const pixelHeight = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { width, height }
}

function niceDomain(min: number, max: number): [number, number] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) {
    const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.1 : 1
    return [min - pad, max + pad]
  }
  const pad = (max - min) * 0.06
  return [min - pad, max + pad]
}

function makeScale(domainMin: number, domainMax: number, rangeMin: number, rangeMax: number) {
  const span = domainMax - domainMin
  if (!Number.isFinite(span) || span === 0) {
    const mid = (rangeMin + rangeMax) / 2
    return () => mid
  }
  return (value: number) => rangeMin + ((value - domainMin) / span) * (rangeMax - rangeMin)
}

function clearAndFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): { plotLeft: number; plotTop: number; plotWidth: number; plotHeight: number } {
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = '#0c1118'
  ctx.fillRect(0, 0, width, height)
  const plotLeft = MARGIN.left
  const plotTop = MARGIN.top
  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
  const plotHeight = Math.max(1, height - MARGIN.top - MARGIN.bottom)
  ctx.strokeStyle = '#26313f'
  ctx.lineWidth = 1
  ctx.strokeRect(plotLeft + 0.5, plotTop + 0.5, plotWidth, plotHeight)
  return { plotLeft, plotTop, plotWidth, plotHeight }
}

function drawAxisLabels(
  ctx: CanvasRenderingContext2D,
  plotLeft: number,
  plotTop: number,
  plotHeight: number,
  yMin: number,
  yMax: number,
  formatY: (v: number) => string,
): void {
  ctx.fillStyle = '#7d8894'
  ctx.font = '9px "JetBrains Mono", "Cascadia Code", Consolas, monospace'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.fillText(formatY(yMax), plotLeft - 4, plotTop)
  ctx.fillText(formatY(yMin), plotLeft - 4, plotTop + plotHeight)
}

function drawPolyline(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>,
  color: string,
  lineWidth = 1.5,
  dash: number[] = [],
): void {
  if (points.length < 2) return
  ctx.save()
  ctx.beginPath()
  ctx.setLineDash(dash)
  ctx.strokeStyle = color
  ctx.lineWidth = lineWidth
  ctx.moveTo(points[0]!.x, points[0]!.y)
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i]!.x, points[i]!.y)
  }
  ctx.stroke()
  ctx.restore()
}

// ============================================================
// 四联图表
// ============================================================

export function createChartsPanel(): ChartsPanel {
  const element = document.createElement('section')
  element.className = 'ui-panel ui-charts'

  const title = document.createElement('h2')
  title.className = 'ui-panel__title'
  title.textContent = '▸ 图表'
  element.appendChild(title)

  const grid = document.createElement('div')
  grid.className = 'ui-charts__grid'
  element.appendChild(grid)

  const altitudeChart = createMiniChart('高度剖面 (h - t)')
  const speedAltitudeChart = createMiniChart('速度-高度（叠加 suicide burn 边界）')
  const throttleChart = createMiniChart('节流历史')
  const dynamicPressureChart = createMiniChart('动压 q̄')

  grid.appendChild(altitudeChart.wrap)
  grid.appendChild(speedAltitudeChart.wrap)
  grid.appendChild(throttleChart.wrap)
  grid.appendChild(dynamicPressureChart.wrap)

  let frame = 0

  function drawAltitudeChart(samples: readonly TelemetrySample[], events: readonly FlightEvent[]): void {
    const ctx = altitudeChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(altitudeChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const ts = samples.map((s) => s.t)
    const alts = samples.map((s) => s.derived.altitude)
    const [tMin, tMax] = niceDomain(Math.min(...ts), Math.max(...ts))
    const [aMin, aMax] = niceDomain(Math.min(...alts, 0), Math.max(...alts))
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(aMin, aMax, plotTop + plotHeight, plotTop)

    for (const event of events) {
      const x = scaleX(event.t)
      ctx.save()
      ctx.strokeStyle = PHASE_COLORS[event.phase] ?? '#556'
      ctx.globalAlpha = 0.6
      ctx.setLineDash([2, 3])
      ctx.beginPath()
      ctx.moveTo(x, plotTop)
      ctx.lineTo(x, plotTop + plotHeight)
      ctx.stroke()
      ctx.restore()
    }

    const points = samples.map((s) => ({ x: scaleX(s.t), y: scaleY(s.derived.altitude) }))
    drawPolyline(ctx, points, '#4f9dff')
    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, aMin, aMax, (v) => `${Math.round(v)}m`)
  }

  function drawSpeedAltitudeChart(
    samples: readonly TelemetrySample[],
    landingEngineCount: 1 | 3,
  ): void {
    const ctx = speedAltitudeChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(speedAltitudeChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const alts = samples.map((s) => s.derived.altitude)
    const speeds = samples.map((s) => s.derived.speed)
    const [aMin, aMax] = niceDomain(Math.min(...alts, 0), Math.max(...alts))
    const [vMin, vMax] = niceDomain(Math.min(...speeds, 0), Math.max(...speeds))
    const scaleX = makeScale(aMin, aMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(vMin, vMax, plotTop + plotHeight, plotTop)

    // suicide burn 边界曲线：用最新样本的质量，沿高度域采样绘制。
    const latestMass = samples[samples.length - 1]!.derived.mass
    const boundaryPoints: Array<{ x: number; y: number }> = []
    const steps = 48
    for (let i = 0; i <= steps; i++) {
      const altitude = aMin + ((aMax - aMin) * i) / steps
      if (altitude < 0) continue
      const speed = suicideBurnSpeed(altitude, latestMass, landingEngineCount)
      if (!Number.isFinite(speed)) continue
      boundaryPoints.push({ x: scaleX(altitude), y: scaleY(speed) })
    }
    drawPolyline(ctx, boundaryPoints, '#ff9f45', 1.5, [5, 4])

    const trajectoryPoints = samples.map((s) => ({
      x: scaleX(s.derived.altitude),
      y: scaleY(s.derived.speed),
    }))
    drawPolyline(ctx, trajectoryPoints, '#3ad6d0')
    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, vMin, vMax, (v) => `${Math.round(v)}m/s`)
  }

  function drawThrottleChart(samples: readonly TelemetrySample[]): void {
    const ctx = throttleChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(throttleChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const ts = samples.map((s) => s.t)
    const [tMin, tMax] = niceDomain(Math.min(...ts), Math.max(...ts))
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(0, 100, plotTop + plotHeight, plotTop)

    const throttleMinPct = FALCON9.stage1.throttleMin * 100
    const throttleMaxPct = FALCON9.stage1.throttleMax * 100
    for (const pct of [throttleMinPct, throttleMaxPct]) {
      const y = scaleY(pct)
      ctx.save()
      ctx.strokeStyle = '#556'
      ctx.globalAlpha = 0.7
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(plotLeft, y)
      ctx.lineTo(plotLeft + plotWidth, y)
      ctx.stroke()
      ctx.restore()
    }

    const points = samples.map((s) => ({
      x: scaleX(s.t),
      y: scaleY(s.actuator.throttleActual * 100),
    }))
    drawPolyline(ctx, points, '#5ad86b')
    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, 0, 100, (v) => `${Math.round(v)}%`)
  }

  function drawDynamicPressureChart(samples: readonly TelemetrySample[]): void {
    const ctx = dynamicPressureChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(dynamicPressureChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const ts = samples.map((s) => s.t)
    const qs = samples.map((s) => s.derived.dynamicPressure / 1000)
    const [tMin, tMax] = niceDomain(Math.min(...ts), Math.max(...ts))
    const [qMin, qMax] = niceDomain(Math.min(...qs, 0), Math.max(...qs))
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(qMin, qMax, plotTop + plotHeight, plotTop)

    const points = samples.map((s) => ({
      x: scaleX(s.t),
      y: scaleY(s.derived.dynamicPressure / 1000),
    }))
    drawPolyline(ctx, points, '#e8c34a')

    let maxIndex = 0
    for (let i = 1; i < qs.length; i++) {
      if (qs[i]! > qs[maxIndex]!) maxIndex = i
    }
    const maxQSample = samples[maxIndex]
    if (maxQSample && qs[maxIndex]! > 0) {
      const x = scaleX(maxQSample.t)
      const y = scaleY(qs[maxIndex]!)
      ctx.save()
      ctx.fillStyle = '#ff5c5c'
      ctx.beginPath()
      ctx.arc(x, y, 2.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.font = '9px "JetBrains Mono", "Cascadia Code", Consolas, monospace'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      ctx.fillText('Max-Q', x + 4, y - 2)
      ctx.restore()
    }

    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, qMin, qMax, (v) => `${Math.round(v)}kPa`)
  }

  function update(view: TelemetryView, landingEngineCount: 1 | 3): void {
    frame++
    if (frame % REDRAW_INTERVAL !== 1) return

    const samples = view.samples()
    if (samples.length === 0) return
    const events = view.events()

    drawAltitudeChart(samples, events)
    drawSpeedAltitudeChart(samples, landingEngineCount)
    drawThrottleChart(samples)
    drawDynamicPressureChart(samples)
  }

  function dispose(): void {
    // 无全局监听 / 定时器需要清理，画布随容器一并回收。
  }

  return { element, update, dispose }
}
