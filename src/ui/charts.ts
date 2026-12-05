/**
 * 四联滚动图表：高度剖面 / 速度-高度 / 节流历史 / 动压。Canvas 2D 自绘，
 * 不引入图表库（docs/04 第 7.3 节）。
 *
 * update() 每帧被调用，但画布重绘按帧降频（REDRAW_INTERVAL），避免 60 fps 下
 * 反复清屏重绘的开销；样本序列已由 TelemetryView 按 MAX_SAMPLES 上限保留，
 * 本模块不再重复降采样。
 */

import type { FlightEvent, TelemetrySample } from '@/types'
import { bi, type BilingualText } from '@/i18n'
import type { TelemetryView } from '@/sim/telemetry'
import type { VehicleSpec } from '@/vehicle/spec'
import { G0 } from '@/core/constants'
import { PHASE_COLORS } from './panels'
import { el, refreshLocalized } from './localizedDom'

export interface ChartsPanel {
  element: HTMLElement
  /** @param landingEngineCount 当前配置的着陆发动机台数，供速度-高度图的边界曲线使用 */
  update(view: TelemetryView, landingEngineCount: 1 | 3, spec: VehicleSpec, force?: boolean): void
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
  spec: VehicleSpec,
  altitude: number,
  mass: number,
  landingEngineCount: 1 | 3,
): number {
  if (!Number.isFinite(altitude) || altitude < 0) return NaN
  if (!Number.isFinite(mass) || mass <= 0) return NaN
  const thrustAccel =
    (spec.engine.thrustSeaLevel * landingEngineCount * spec.engine.throttleMax) / mass
  const netDecel = thrustAccel - G0
  if (netDecel <= 0) return NaN
  return Math.sqrt(2 * netDecel * altitude)
}

/** 速度-高度图的两条序列，**数据坐标**（未映射到像素）。 */
export interface SpeedAltitudeSeries {
  /** 实际弹道，速度取对地速度 */
  trajectory: Array<{ altitude: number; speed: number }>
  /** suicide burn 边界，沿高度域等距采样；净减速度无解的高度已剔除 */
  boundary: Array<{ altitude: number; speed: number }>
  /** 绘图用的高度域（含留白） */
  altitudeDomain: [number, number]
  /** 绘图用的速度域（含留白） */
  speedDomain: [number, number]
}

/**
 * 组装速度-高度图的两条序列。
 *
 * 抽成纯函数是为了**可测**：jsdom 没有 2D 画布后端，`drawSpeedAltitudeChart`
 * 里的绘制整体是 no-op，"把哪一路数据画上去"这件事在画布层测不出来——本模块
 * 的参考系错误正是因此活了下来（docs/06 D12）。
 *
 * ⚠️ 弹道一侧必须取 `groundSpeed`（对地速度）而**不是** `speed`（ECI 惯性速度）。
 * `suicideBurnSpeed` 解的是 `v = sqrt(2·a·h)`，一个当地的、以地面为零点的一维
 * 能量关系；ECI 速度含地球自转牵连（卡纳维拉尔角约 409 m/s），箭体停在发射台
 * 上时它就是 408.6 m/s，触地停稳时仍是 409.1 m/s。两者不同参考系，画在同一根
 * y 轴上时边界曲线永远够不着弹道，这张图也就丢掉了它唯一的信息量。
 *
 * 边界用**最新样本的质量**：这条曲线表达的是"以此刻的箭体质量，在各高度上还
 * 剩多少减速余量"，是一条随飞行推进而下移的动态边界，不是一条固定曲线。
 * ⚠️ 由此带来一个读图陷阱：**只有弹道最前端那一点与边界同时刻**，其余各点都是
 * "过去的箭体"撞上"现在的边界"，它们的交点没有物理含义。实测标称 RTLS 的全局
 * 最小间隙出现在 h≈30 km 的气动下降段中途，而真正的切触发生在 h≈1 km
 * （docs/06 E54）。
 *
 * ⚠️ 切点也**不是**点火时刻。本边界无阻力、等质量，真实点火判据
 * （`predictTouchdownVelocity`）带阻力；点火瞬间阻力减速度实测 4.54 g，比单台
 * 梅林的推力加速度还大，所以真实点火必然落在这条边界上方（实测高 179.6 m/s），
 * 要等 h≈1 km 阻力衰减殆尽，弹道才压到边界上。
 */
export function speedAltitudeSeries(
  spec: VehicleSpec,
  samples: readonly TelemetrySample[],
  landingEngineCount: 1 | 3,
  boundarySteps = 48,
): SpeedAltitudeSeries {
  const trajectory = samples.map((s) => ({
    altitude: s.derived.altitude,
    speed: s.derived.groundSpeed,
  }))
  const altitudes = trajectory.map((p) => p.altitude)
  const speeds = trajectory.map((p) => p.speed)
  const altitudeDomain = nonNegativeDomain(altitudes)
  const speedDomain = nonNegativeDomain(speeds)

  const latestMass = samples[samples.length - 1]?.derived.mass ?? NaN
  const [aMin, aMax] = altitudeDomain
  const boundary: Array<{ altitude: number; speed: number }> = []
  for (let i = 0; i <= boundarySteps; i++) {
    const altitude = aMin + ((aMax - aMin) * i) / boundarySteps
    if (altitude < 0) continue
    const speed = suicideBurnSpeed(spec, altitude, latestMass, landingEngineCount)
    if (!Number.isFinite(speed)) continue
    boundary.push({ altitude, speed })
  }

  return { trajectory, boundary, altitudeDomain, speedDomain }
}

// ============================================================
// 通用绘制辅助
// ============================================================

interface MiniChart {
  wrap: HTMLElement
  canvas: HTMLCanvasElement
}

function createMiniChart(title: BilingualText): MiniChart {
  const wrap = document.createElement('div')
  wrap.className = 'ui-chart'
  const titleEl = el('div', 'ui-chart__title', title)
  wrap.appendChild(titleEl)
  const canvas = document.createElement('canvas')
  canvas.className = 'ui-chart__canvas'
  wrap.appendChild(canvas)
  return { wrap, canvas }
}

const MARGIN = { top: 10, right: 12, bottom: 20, left: 56 }

function niceDomain(min: number, max: number): [number, number] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  if (min === max) {
    const pad = Math.abs(min) > 0 ? Math.abs(min) * 0.1 : 1
    return [min - pad, max + pad]
  }
  const pad = (max - min) * 0.06
  return [min - pad, max + pad]
}

function nonNegativeDomain(values: readonly number[]): [number, number] {
  const min = Math.min(0, ...values)
  const [lower, upper] = niceDomain(min, Math.max(...values))
  return [min < 0 ? lower : 0, upper]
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
  ctx.fillStyle = '#080c13'
  ctx.fillRect(0, 0, width, height)
  const plotLeft = MARGIN.left
  const plotTop = MARGIN.top
  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
  const plotHeight = Math.max(1, height - MARGIN.top - MARGIN.bottom)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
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
  ctx.fillStyle = '#9aa6b5'
  ctx.font = '11px "JetBrains Mono", "Cascadia Code", Consolas, monospace'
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

  const title = el('h2', 'ui-panel__title', ['核心曲线', 'Flight Charts'])
  element.appendChild(title)

  const grid = document.createElement('div')
  grid.className = 'ui-charts__grid'
  element.appendChild(grid)

  const altitudeChart = createMiniChart(['高度剖面 (h - t)', 'Altitude vs. Time'])
  const speedAltitudeChart = createMiniChart(['速度—高度 · 自杀点火包线', 'Speed vs. Altitude · Suicide Burn Envelope'])
  const throttleChart = createMiniChart(['节流历史', 'Throttle History'])
  const dynamicPressureChart = createMiniChart(['动压 q̄', 'Dynamic Pressure q̄'])
  const heatFluxChart = createMiniChart(['驻点热流（kW/m²，仅遥测）', 'Stagnation Heat Flux (kW/m², telemetry only)'])
  const gLoadChart = createMiniChart(['非引力过载（g）', 'Non-gravitational Load (g)'])

  grid.appendChild(altitudeChart.wrap)
  grid.appendChild(speedAltitudeChart.wrap)
  grid.appendChild(throttleChart.wrap)
  grid.appendChild(dynamicPressureChart.wrap)

  const entry = document.createElement('details')
  entry.className = 'ui-charts__entry'
  const entryTitle = el('summary', 'ui-panel__title', ['星舰再入曲线', 'Starship Entry Charts'])
  const entryGrid = document.createElement('div')
  entryGrid.className = 'ui-charts__grid'
  entryGrid.append(heatFluxChart.wrap, gLoadChart.wrap)
  entry.append(entryTitle, entryGrid)
  let redrawEntry = false
  entry.addEventListener('toggle', () => { redrawEntry = entry.open })

  const sizes = new Map<Element, { width: number; height: number }>()
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
    for (const entry of entries) sizes.set(entry.target, entry.contentRect)
  })
  for (const chart of [altitudeChart, speedAltitudeChart, throttleChart, dynamicPressureChart, heatFluxChart, gLoadChart]) {
    observer?.observe(chart.canvas)
  }

  /** 首次绘制同步取尺寸；之后由布局通知更新缓存，DPR 仍按当前屏幕取值。 */
  function syncCanvasSize(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    let size = sizes.get(canvas)
    if (!size) {
      size = { width: canvas.clientWidth, height: canvas.clientHeight }
      if (observer) sizes.set(canvas, size)
    }
    const width = Math.round(size.width) || 280
    const height = Math.round(size.height) || 140
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const pixelWidth = Math.max(1, Math.round(width * dpr))
    const pixelHeight = Math.max(1, Math.round(height * dpr))
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    return { width, height }
  }

  let frame = 0
  let hasSamples = false

  function drawAltitudeChart(samples: readonly TelemetrySample[], events: readonly FlightEvent[]): void {
    const ctx = altitudeChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(altitudeChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const ts = samples.map((s) => s.t)
    const alts = samples.map((s) => s.derived.altitude)
    const [tMin, tMax] = niceDomain(Math.min(...ts), Math.max(...ts))
    const [aMin, aMax] = nonNegativeDomain(alts)
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(aMin, aMax, plotTop + plotHeight, plotTop)

    for (const event of events) {
      const x = scaleX(event.t)
      ctx.save()
      ctx.strokeStyle = PHASE_COLORS[event.phase] ?? 'rgba(255, 255, 255, 0.16)'
      ctx.globalAlpha = 0.6
      ctx.setLineDash([2, 3])
      ctx.beginPath()
      ctx.moveTo(x, plotTop)
      ctx.lineTo(x, plotTop + plotHeight)
      ctx.stroke()
      ctx.restore()
    }

    const points = samples.map((s) => ({ x: scaleX(s.t), y: scaleY(s.derived.altitude) }))
    drawPolyline(ctx, points, '#ffffff')
    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, aMin, aMax, (v) => `${Math.round(v)}m`)
  }

  function drawSpeedAltitudeChart(
    samples: readonly TelemetrySample[],
    landingEngineCount: 1 | 3,
    spec: VehicleSpec,
  ): void {
    const ctx = speedAltitudeChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(speedAltitudeChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const series = speedAltitudeSeries(spec, samples, landingEngineCount)
    const [aMin, aMax] = series.altitudeDomain
    const [vMin, vMax] = series.speedDomain
    const scaleX = makeScale(aMin, aMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(vMin, vMax, plotTop + plotHeight, plotTop)

    const toPixels = (p: { altitude: number; speed: number }) => ({
      x: scaleX(p.altitude),
      y: scaleY(p.speed),
    })
    drawPolyline(ctx, series.boundary.map(toPixels), '#ff8a1e', 1.5, [5, 4])
    drawPolyline(ctx, series.trajectory.map(toPixels), '#ffffff')
    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, vMin, vMax, (v) => `${Math.round(v)}m/s`)
  }

  function drawThrottleChart(samples: readonly TelemetrySample[], spec: VehicleSpec): void {
    const ctx = throttleChart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(throttleChart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)

    const ts = samples.map((s) => s.t)
    const [tMin, tMax] = niceDomain(Math.min(...ts), Math.max(...ts))
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(0, 100, plotTop + plotHeight, plotTop)

    const throttleMinPct = spec.engine.throttleMin * 100
    const throttleMaxPct = spec.engine.throttleMax * 100
    for (const pct of [throttleMinPct, throttleMaxPct]) {
      const y = scaleY(pct)
      ctx.save()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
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
    drawPolyline(ctx, points, '#ffffff')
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
    const [qMin, qMax] = nonNegativeDomain(qs)
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(qMin, qMax, plotTop + plotHeight, plotTop)

    const points = samples.map((s) => ({
      x: scaleX(s.t),
      y: scaleY(s.derived.dynamicPressure / 1000),
    }))
    drawPolyline(ctx, points, '#ffffff')

    let maxIndex = 0
    for (let i = 1; i < qs.length; i++) {
      if (qs[i]! > qs[maxIndex]!) maxIndex = i
    }
    const maxQSample = samples[maxIndex]
    if (maxQSample && qs[maxIndex]! > 0) {
      const x = scaleX(maxQSample.t)
      const y = scaleY(qs[maxIndex]!)
      ctx.save()
      ctx.fillStyle = '#ff8a1e'
      ctx.beginPath()
      ctx.arc(x, y, 2.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.font = '11px "JetBrains Mono", "Cascadia Code", Consolas, monospace'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'bottom'
      ctx.fillText('Max-Q', x + 4, y - 2)
      ctx.restore()
    }

    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, qMin, qMax, (v) => `${Math.round(v)}kPa`)
  }

  function drawEntryChart(chart: MiniChart, samples: readonly TelemetrySample[], field: 'heatFlux' | 'gLoad'): void {
    const ctx = chart.canvas.getContext('2d')
    if (!ctx || samples.length === 0) return
    const { width, height } = syncCanvasSize(chart.canvas, ctx)
    const { plotLeft, plotTop, plotWidth, plotHeight } = clearAndFrame(ctx, width, height)
    const divisor = field === 'heatFlux' ? 1000 : 1
    const values = samples.map((sample) => (sample.derived[field] ?? 0) / divisor)
    const [tMin, tMax] = niceDomain(samples[0]!.t, samples[samples.length - 1]!.t)
    const [yMin, yMax] = nonNegativeDomain(values)
    const scaleX = makeScale(tMin, tMax, plotLeft, plotLeft + plotWidth)
    const scaleY = makeScale(yMin, yMax, plotTop + plotHeight, plotTop)
    drawPolyline(ctx, samples.map((sample, i) => ({ x: scaleX(sample.t), y: scaleY(values[i]!) })), '#ffffff')
    const peak = Math.max(...values)
    const peakIndex = values.indexOf(peak)
    ctx.save()
    ctx.fillStyle = '#ff8a1e'
    ctx.font = '11px monospace'
    ctx.textAlign = 'right'
    ctx.fillText(`${bi('峰值', 'Peak')} ${peak.toFixed(2)} ${field === 'heatFlux' ? 'kW/m²' : 'g'} · ${samples[peakIndex]!.t.toFixed(1)}s`, plotLeft + plotWidth, plotTop + 9)
    ctx.beginPath()
    ctx.arc(scaleX(samples[peakIndex]!.t), scaleY(peak), 2.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    drawAxisLabels(ctx, plotLeft, plotTop, plotHeight, yMin, yMax, (value) => value.toFixed(1))
  }

  function update(view: TelemetryView, landingEngineCount: 1 | 3, spec: VehicleSpec, force = false): void {
    const isShip = spec.id === 'STARSHIP'
    if (isShip && !entry.parentElement) {
      refreshLocalized(entry)
      element.append(entry)
    }
    if (!isShip && entry.parentElement) entry.remove()
    force ||= redrawEntry
    redrawEntry = false
    frame = force ? 1 : frame + 1
    if (frame % REDRAW_INTERVAL !== 1) return
    if (force) sizes.clear() // 隐藏时缓存的尺寸可能为零，补刷时重新测量可见画布。

    const samples = view.samples()
    if (samples.length === 0) {
      if (hasSamples) {
        for (const { canvas } of [altitudeChart, speedAltitudeChart, throttleChart, dynamicPressureChart, heatFluxChart, gLoadChart]) {
          canvas.width = canvas.width
        }
        hasSamples = false
      }
      return
    }
    hasSamples = true
    const events = view.events()

    drawAltitudeChart(samples, events)
    drawSpeedAltitudeChart(samples, landingEngineCount, spec)
    drawThrottleChart(samples, spec)
    drawDynamicPressureChart(samples)
    if (isShip && entry.open) {
      drawEntryChart(heatFluxChart, samples, 'heatFlux')
      drawEntryChart(gLoadChart, samples, 'gLoad')
    }
  }

  function dispose(): void {
    observer?.disconnect()
  }

  return { element, update, dispose }
}
