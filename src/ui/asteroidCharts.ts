import type { AsteroidFlightEvent, AsteroidPhase, AsteroidSimConfig, AsteroidTelemetrySample } from '@/core/asteroid/types'
import { RAD, V } from '@/core/math'
import { bi, type BilingualText } from '@/i18n'
import { ASTEROID_PHASES, asteroidButton } from './asteroidUi'
import { bindLocale, el, setText } from './localizedDom'

type Point = readonly [x: number, y: number]
type Domain = [min: number, max: number]
type Trace = { label: BilingualText; unit: string; axis: number; color: string }
type Limit = { value: number; label: BilingualText; axis?: number }
type PhaseMarker = { x: number; phase: AsteroidPhase }

const REDRAW_INTERVAL = 160
const COLORS = ['#52b3ff', '#ffb158', '#59e9b2'] as const
const NORMAL_LIMIT: Limit = { value: 0.15, label: ['触地法向限值', 'Normal contact limit'] }
const SLIP_LIMIT: Limit = { value: 0.08, label: ['侧滑限值', 'Slip limit'] }
const FDIR_GATE: Limit = { value: 10, label: ['FDIR 避撞门限', 'FDIR gate'] }
const WING_LIMITS: readonly Limit[] = [
  { value: 1.2, label: ['翼缘警戒', 'Wing warning'] },
  { value: 0, label: ['撞击线', 'Impact'] },
  { value: 14, label: ['倾角警戒', 'Tilt warning'], axis: 1 },
]
const CONTACT_LIMITS: readonly Limit[] = [
  { value: 10, label: ['压紧目标', 'Preload goal'] },
  { value: 45, label: ['压缩硬限位', 'Stroke limit'], axis: 1 },
]

export function asteroidChartSeries(samples: readonly AsteroidTelemetrySample[],
  { profile, initialPropellantKg }: Pick<AsteroidSimConfig, 'profile' | 'initialPropellantKg'>) {
  const replay = profile === 'TW2_REHEARSAL_REPLAY'
  const contact = !replay && (profile === 'TW2_SAMPLING' || samples.some(s =>
    s.state.phase === 'SAMPLING_CONTACT' || s.derived.contactForceN > 0 || s.derived.boomCompressionM > 0 || s.state.sampleMassG > 0))
  const distance: [Point[], Point[]] = [[], []]
  const envelope: [Point[], Point[]] = [[], []]
  const attitude: [Point[], Point[]] = [[], []]
  const mechanics: Point[][] = contact || replay ? [[], [], []] : [[], []]
  for (const { t, state, derived: d, actuator } of samples) {
    distance[0].push([t, d.rangeToComM])
    distance[1].push([t, d.surfaceAltitudeM])
    envelope[0].push([d.surfaceAltitudeM, Math.abs(d.radialSpeedMs)])
    envelope[1].push([d.surfaceAltitudeM, d.lateralSlipMs])
    attitude[0].push([t, d.solarArrayMinClearanceM])
    attitude[1].push([t, d.tiltAngleRad * RAD])
    if (replay) {
      mechanics[0]!.push([t, d.radialSpeedMs])
      mechanics[1]!.push([t, d.inertialSpeedMs])
      mechanics[2]!.push([t, Math.hypot(d.radialSpeedMs, d.lateralSlipMs)])
    } else if (contact) {
      mechanics[0]!.push([t, d.contactForceN])
      mechanics[1]!.push([t, d.boomCompressionM * 100])
      mechanics[2]!.push([t, state.sampleMassG])
    } else {
      mechanics[0]!.push([t, V.length(actuator.thrustBodyN)])
      mechanics[1]!.push([t, Math.max(0, initialPropellantKg - state.mProp)])
    }
  }
  return { distance, envelope, attitude, mechanics, contact, replay }
}

export function asteroidCanvas(canvas: HTMLCanvasElement, fallbackHeight: number) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const width = canvas.clientWidth || 300
  const height = canvas.clientHeight || fallbackHeight
  const ratio = window.devicePixelRatio || 1
  const w = Math.round(width * ratio), h = Math.round(height * ratio)
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, width, height)
  return { ctx, width, height }
}

function drawChart(canvas: HTMLCanvasElement, series: readonly Point[][], traces: readonly Trace[],
  markers: readonly PhaseMarker[], limits: readonly Limit[], xGate?: Limit, logarithmic = false) {
  const surface = asteroidCanvas(canvas, 118)
  if (!surface) return
  const { ctx, width, height } = surface
  const x0 = 37, x1 = width - (traces.some(trace => trace.axis === 1) ? 38 : 12)
  const y0 = 13, y1 = height - 22
  const xDomain: Domain = xGate ? [0, xGate.value] : [0, 1]
  const axes: Domain[] = Array.from({ length: traces.length }, () => [Infinity, -Infinity])
  const toY = (y: number) => logarithmic ? Math.log10(y) : y
  const include = (domain: Domain, value: number) => {
    if (!Number.isFinite(value)) return
    domain[0] = Math.min(domain[0], value)
    domain[1] = Math.max(domain[1], value)
  }
  series.forEach((trace, i) => {
    const axis = axes[traces[i]!.axis]!
    for (const [x, y] of trace) {
      include(xDomain, x)
      include(axis, toY(y))
    }
  })
  for (const { value, axis = 0 } of limits) include(axes[axis]!, toY(value))
  for (const axis of axes) {
    if (!Number.isFinite(axis[0])) axis[0] = 0
    if (!Number.isFinite(axis[1])) axis[1] = 1
    if (axis[0] === axis[1]) axis[1] += 1
    const span = axis[1] - axis[0]
    axis[0] -= span * 0.06
    axis[1] += span * 0.08
  }
  const sx = (v: number) => x0 + (x1 - x0) * (v - xDomain[0]) / (xDomain[1] - xDomain[0])
  const sy = (v: number, axis: number) => {
    const [lo, hi] = axes[axis]!
    return y1 - (y1 - y0) * (toY(v) - lo) / (hi - lo)
  }
  const font = getComputedStyle(canvas).getPropertyValue('--font-mono').trim() || 'monospace'
  ctx.font = '9px ' + font
  ctx.lineWidth = 1
  ctx.fillStyle = '#adbbcb'
  const shownAxes = [...new Set(traces.map(trace => trace.axis))].filter(axis => axis < 2)
  for (let i = 0; i <= 4; i++) {
    const y = y1 - i * (y1 - y0) / 4
    ctx.strokeStyle = 'rgba(255,255,255,.12)'
    ctx.beginPath()
    ctx.moveTo(x0, y)
    ctx.lineTo(x1, y)
    ctx.stroke()
    for (const axisId of shownAxes) {
      const [lo, hi] = axes[axisId]!
      const tick = lo + (hi - lo) * i / 4
      ctx.fillStyle = traces.find(trace => trace.axis === axisId)!.color
      ctx.textAlign = axisId === 0 ? 'right' : 'left'
      const value = logarithmic ? 10 ** tick : tick
      ctx.fillText(Number(value.toPrecision(2)).toString(), axisId === 0 ? x0 - 5 : x1 + 5, y + 3)
    }
  }
  ctx.fillStyle = '#adbbcb'
  ctx.textAlign = 'left'
  const unit = xGate ? ' m' : ' s'
  ctx.fillText(Number(xDomain[0].toFixed(2)) + unit, x0, height - 5)
  ctx.textAlign = 'right'
  ctx.fillText(Number(xDomain[1].toFixed(2)) + unit, x1, height - 5)

  ctx.save()
  ctx.beginPath()
  ctx.rect(x0, y0, Math.max(0, x1 - x0), y1 - y0)
  ctx.clip()
  ctx.setLineDash([4, 4])
  ctx.strokeStyle = 'rgba(255,255,255,.32)'
  let lastLabelX = -Infinity
  for (const marker of [...markers].sort((a, b) => a.x - b.x)) {
    if (marker.x < xDomain[0] || marker.x > xDomain[1]) continue
    const x = sx(marker.x)
    ctx.beginPath()
    ctx.moveTo(x, y0)
    ctx.lineTo(x, y1)
    ctx.stroke()
    const label = bi(...ASTEROID_PHASES[marker.phase])
    if (x < lastLabelX + 78 || x > x1 - 48) continue
    ctx.fillStyle = '#becbda'
    ctx.textAlign = 'left'
    ctx.fillText(label, x + 3, y0 + 11)
    lastLabelX = x
  }
  ctx.strokeStyle = '#ff667f'
  for (const { value, axis = 0 } of limits) {
    const y = sy(value, axis)
    ctx.beginPath()
    ctx.moveTo(x0, y)
    ctx.lineTo(x1, y)
    ctx.stroke()
  }
  if (xGate) {
    const x = sx(xGate.value)
    ctx.beginPath()
    ctx.moveTo(x, y0)
    ctx.lineTo(x, y1)
    ctx.stroke()
  }
  ctx.setLineDash([])
  series.forEach((trace, i) => {
    ctx.strokeStyle = traces[i]!.color
    ctx.lineWidth = 1.25
    ctx.beginPath()
    let connected = false
    for (const [x, y] of trace) {
      if (!Number.isFinite(x) || !Number.isFinite(toY(y))) { connected = false; continue }
      const px = sx(x), py = sy(y, traces[i]!.axis)
      if (connected) ctx.lineTo(px, py)
      else ctx.moveTo(px, py)
      connected = true
    }
    ctx.stroke()
  })
  ctx.restore()
  return axes
}

function createChart(title: BilingualText, key: string) {
  const element = el('figure', 'tw2-chart')
  element.dataset.chart = key
  const caption = el('figcaption')
  caption.append(el('strong', undefined, title))
  const legend = el('div', 'tw2-chart__legend')
  const canvas = el('canvas')
  canvas.setAttribute('role', 'img')
  bindLocale(canvas, title, 'aria-label')
  const limits = el('div', 'tw2-chart__limits')
  element.append(caption, legend, canvas, limits)
  return { element, caption, legend, canvas, limits }
}

const trace = (label: BilingualText, unit: string, color: number, axis = 0): Trace =>
  ({ label, unit, color: COLORS[color]!, axis })
const DISTANCE = [trace(['质心距', 'Range'], 'm', 0), trace(['表面高', 'ALT'], 'm', 1)]
const ENVELOPE = [trace(['径向速度绝对值', '|V_rad|'], 'm/s', 0), trace(['侧滑速率', 'V_slip'], 'm/s', 1)]
const ATTITUDE = [trace(['翼缘净空', 'Wing'], 'm', 0), trace(['倾角', 'Tilt'], '°', 1, 1)]
const CONTACT = [trace(['接触力', 'Force'], 'N', 0), trace(['压缩', 'Stroke'], 'cm', 1, 1), trace(['样品', 'Sample'], 'g', 2, 2)]
const PROPULSION = [trace(['总推力', 'Thrust'], 'N', 0), trace(['推进剂消耗', 'Propellant used'], 'kg', 1, 1)]
const REPLAY_VELOCITY = [trace(['径向速', 'Radial'], 'm/s', 0), trace(['惯性速', 'Inertial'], 'm/s', 1),
  trace(['表面相对速', 'Surface-relative'], 'm/s', 2)]

export function createAsteroidCharts() {
  const element = el('div', 'tw2-charts')
  const distance = createChart(['距离与高度剖面', 'Range & altitude profile'], 'distance')
  const envelope = createChart(['接近安全包络', 'Approach safety envelope'], 'envelope')
  const attitude = createChart(['翼缘净空与姿态倾角', 'Wing clearance & tilt'], 'attitude')
  const mechanics = createChart(['接触力学与采样', 'Contact mechanics & sample'], 'mechanics')
  const mechanicsTitle = mechanics.caption.querySelector('strong')!
  let logarithmic = false
  let last = -Infinity
  let lastTraces: readonly Trace[] | undefined
  let data: { samples: readonly AsteroidTelemetrySample[]; events: readonly AsteroidFlightEvent[]; config: AsteroidSimConfig } | undefined
  const logAxis = el('span', 'tw2-chart__scale-note', ['仅显示正距离', 'Positive distances only'])
  logAxis.hidden = true
  const scale = asteroidButton(['对数', 'Log'], () => {
    logarithmic = !logarithmic
    scale.setAttribute('aria-pressed', String(logarithmic))
    logAxis.hidden = !logarithmic
    if (data) update(data.samples, data.events, data.config, true)
  })
  scale.setAttribute('aria-pressed', 'false')
  bindLocale(scale, ['距离轴线性 / 对数', 'Linear / logarithmic distance axis'], 'title')
  distance.caption.append(scale)
  distance.canvas.after(logAxis)
  element.append(distance.element, envelope.element, attitude.element, mechanics.element)

  function legend(chart: ReturnType<typeof createChart>, traces: readonly Trace[], limits: readonly Limit[], xGate?: Limit) {
    chart.legend.replaceChildren(...traces.map(item => {
      const label = el('span', undefined, [`${item.label[0]} · ${item.unit}`, `${item.label[1]} · ${item.unit}`])
      label.style.setProperty('--trace', item.color)
      return label
    }))
    chart.limits.replaceChildren(...[...limits, ...(xGate ? [xGate] : [])].map(({ label, value, axis = 0 }) => {
      const unit = xGate?.value === value ? 'm' : traces.find(item => item.axis === axis)?.unit
      return el('span', undefined, [`${label[0]} ${value} ${unit}`, `${label[1]} ${value} ${unit}`])
    }))
    chart.limits.hidden = !chart.limits.childElementCount
  }
  legend(distance, DISTANCE, [])
  legend(envelope, ENVELOPE, [NORMAL_LIMIT, SLIP_LIMIT], FDIR_GATE)
  legend(attitude, ATTITUDE, WING_LIMITS)

  function update(samples: readonly AsteroidTelemetrySample[], events: readonly AsteroidFlightEvent[],
    config: AsteroidSimConfig, force = false) {
    const now = performance.now()
    if (!force && (now - last < REDRAW_INTERVAL || (config.profile === 'TW2_REHEARSAL_REPLAY' && data?.samples === samples))) return
    last = now
    data = { samples, events, config }
    const model = asteroidChartSeries(samples, config)
    const traces = model.replay ? REPLAY_VELOCITY : model.contact ? CONTACT : PROPULSION
    const limits = model.contact ? CONTACT_LIMITS : []
    if (traces !== lastTraces) {
      lastTraces = traces
      const title: BilingualText = model.replay ? ['复盘速度剖面', 'Reconstructed velocity']
        : model.contact ? ['接触力学与采样', 'Contact mechanics & sample'] : ['推进剖面', 'Propulsion profile']
      bindLocale(mechanicsTitle, title)
      bindLocale(mechanics.canvas, title, 'aria-label')
      legend(mechanics, traces, limits)
    }
    const timeMarkers = events.slice(1).map(event => ({ x: event.t, phase: event.phase }))
    const altitudeMarkers = events.slice(1).flatMap(event => {
      const sample = samples.find(frame => frame.t >= event.t)
      return sample ? [{ x: sample.derived.surfaceAltitudeM, phase: event.phase }] : []
    })
    drawChart(distance.canvas, model.distance, DISTANCE, timeMarkers, [], undefined, logarithmic)
    drawChart(envelope.canvas, model.envelope, ENVELOPE, altitudeMarkers, [NORMAL_LIMIT, SLIP_LIMIT], FDIR_GATE)
    drawChart(attitude.canvas, model.attitude, ATTITUDE, timeMarkers, WING_LIMITS)
    const axes = drawChart(mechanics.canvas, model.mechanics, traces, timeMarkers, limits)
    if (model.contact && axes) {
      const sample = model.mechanics[2]!.at(-1)?.[1] ?? 0
      const [min, max] = axes[2]!.map(value => Number(value.toPrecision(2)))
      const label = mechanics.legend.lastElementChild!
      setText(label, bi(`样品 · ${min}–${max} g · 当前 ${sample.toFixed(1)} g`,
        `Sample · ${min}–${max} g · ${sample.toFixed(1)} g`))
    }
  }
  return { element, update }
}
