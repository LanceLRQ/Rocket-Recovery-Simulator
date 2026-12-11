import type { LunarRenderFrame } from '@/core/lunar/types'
import { bi, onLocaleChange, type BilingualText } from '@/i18n'
import type { LunarCameraMode } from '@/render/lunar'
import { LUNAR_OUTCOME_LABELS, LUNAR_PHASE_LABELS, type LunarSimulation } from '@/sim/lunarSimulation'
import { bindLocale, createLanguageToggle, el, refreshLocalized, setText } from './localizedDom'
import './lunarHud.css'

const MODES: Record<LunarCameraMode, BilingualText> = {
  FOLLOW: ['追踪', 'Follow'], LCAM: ['降落相机 LCAM', 'LCAM'], HEATMAP: ['热力俯瞰', 'Hazards'],
  SURFACE: ['月面仰拍', 'Surface'], ORBIT: ['环绕', 'Orbit'], SPLIT: ['分屏', 'Split'],
}
const RADAR = {
  elevation: { label: ['高程', 'Elevation'], unit: 'm', scale: 1 },
  slopeRad: { label: ['坡度', 'Slope'], unit: '°', scale: 180 / Math.PI },
  roughnessM: { label: ['粗糙度', 'Roughness'], unit: 'm', scale: 1 },
  cost: { label: ['综合代价', 'Cost'], unit: '', scale: 1 },
} as const

interface LunarHudActions {
  home(): void
  togglePause(): void
  step(): void
  speed(rate: number): void
  rewind(t: number): void
  restart(): void
  camera(mode: LunarCameraMode): void
  obstacleEditor(trigger: HTMLElement): void
  batch(trigger: HTMLElement): void
  exportTelemetry(): void
}

export function createLunarHud(actions: LunarHudActions) {
  const element = el('section', 'lunar-hud')
  bindLocale(element, ['嫦娥四号飞行直播', 'Chang’e-4 flight display'], 'aria-label')
  element.hidden = true
  const header = el('header', 'lunar-hud__header')
  const identity = el('div', 'lunar-hud__identity')
  identity.append(el('h1', undefined, ['嫦娥四号', 'Chang’e-4']), el('span', undefined, ['月球背面 · 冯·卡门坑', 'Lunar far side · Von Kármán']))
  const phase = el('strong', 'lunar-hud__phase')
  const stats = el('div', 'lunar-hud__stats')
  const footer = el('footer', 'lunar-hud__footer')
  const playback = el('div', 'lunar-hud__playback')
  const camera = el('select')
  for (const [key, label] of Object.entries(MODES)) {
    const option = el('option', undefined, label)
    option.value = key
    camera.append(option)
  }
  bindLocale(camera, ['机位', 'Camera'], 'aria-label')
  camera.addEventListener('change', () => actions.camera(camera.value as LunarCameraMode))

  function button(copy: BilingualText, action: (trigger: HTMLButtonElement) => void) {
    const node = el('button', 'ui-button', copy)
    node.type = 'button'
    node.addEventListener('click', () => action(node))
    return node
  }
  header.append(button(['机库', 'Hangar'], actions.home), identity, phase, stats, createLanguageToggle())
  const pause = button(['播放', 'Play'], actions.togglePause)
  const step = button(['单步', 'Step'], actions.step)
  const speed = el('select')
  bindLocale(speed, ['播放倍速', 'Playback rate'], 'aria-label')
  for (const rate of [0.25, 0.5, 1, 2, 4, 8, 16]) {
    const option = el('option', undefined, rate + '×')
    option.value = String(rate)
    speed.append(option)
  }
  speed.addEventListener('change', () => actions.speed(Number(speed.value)))
  const reset = button(['重置', 'Reset'], actions.restart)
  playback.append(pause, step, speed, reset, camera)
  const timeline = el('input')
  Object.assign(timeline, { type: 'range', min: '0', max: '0', value: '0', step: '0.005' })
  bindLocale(timeline, ['回退至仿真时间', 'Rewind to simulation time'], 'aria-label')
  timeline.addEventListener('change', () => actions.rewind(timeline.valueAsNumber))
  const axis = el('ol', 'lunar-hud__timeline')
  bindLocale(axis, ['飞行事件轴', 'Flight event timeline'], 'aria-label')
  footer.append(axis, timeline, playback)

  const drawer = el('details', 'lunar-hud__drawer')
  drawer.open = true
  drawer.append(el('summary', undefined, ['飞行工程', 'Flight engineering']))
  const content = el('div', 'lunar-hud__drawer-content')
  const fuel = el('span'), thrust = el('span'), rcs = el('span'), engineering = el('dl', 'lunar-hud__engineering')
  for (const [copy, value] of [
    [['推进剂', 'Propellant'], fuel], [['主发 / 7500 N', 'Main / 7500 N'], thrust], [['姿控力矩', 'RCS torque'], rcs],
  ] satisfies [BilingualText, HTMLElement][]) {
    const row = el('div')
    row.append(el('dt', undefined, copy), el('dd'))
    row.lastElementChild!.append(value)
    engineering.append(row)
  }
  const meter = el('meter')
  meter.min = 0; meter.max = 7500
  bindLocale(meter, ['主发动机推力', 'Main engine thrust'], 'aria-label')
  const radarTabs = el('div', 'lunar-hud__radar-tabs')
  radarTabs.setAttribute('role', 'group')
  bindLocale(radarTabs, ['激光避障雷达图层', 'LiDAR hazard layers'], 'aria-label')
  const radar = el('canvas', 'lunar-hud__radar')
  radar.width = radar.height = 264
  bindLocale(radar, ['激光避障热力雷达', 'LiDAR hazard heatmap'], 'aria-label')
  const radarLegend = el('output', 'lunar-hud__legend')
  const radarPending = el('p', 'lunar-hud__radar-pending', ['等待激光扫描', 'Awaiting LiDAR scan'])
  let radarLayer: keyof typeof RADAR = 'elevation'
  let flight: LunarSimulation | undefined
  let shownFrame: LunarRenderFrame | undefined
  let lastSelection: LunarSimulation['selection']
  let lastMap: LunarRenderFrame['hazardMap']
  let lastEvents = 0
  let previousTime = -1
  let updatingTimeline = false
  let fps = 0
  timeline.addEventListener('input', () => { updatingTimeline = true })

  const radarButtons = (Object.keys(RADAR) as (keyof typeof RADAR)[]).map(key => {
    const node = button(RADAR[key].label, () => {
      radarLayer = key
      for (const tab of radarButtons) tab.setAttribute('aria-pressed', String(tab.dataset.layer === key))
      paintRadar()
    })
    node.dataset.layer = key
    node.setAttribute('aria-pressed', String(key === radarLayer))
    radarTabs.append(node)
    return node
  })
  const table = el('table', 'lunar-hud__candidates')
  table.append(el('caption', undefined, ['前三候选落点', 'Top three landing sites']))
  const headings = el('tr')
  for (const copy of [
    ['东 / 北 (m)', 'E / N (m)'], ['坡度', 'Slope'], ['粗糙', 'Rough.'], ['裕度', 'Margin'],
    ['推进剂', 'Fuel'], ['偏航', 'Yaw'], ['代价', 'Cost'],
  ] satisfies BilingualText[]) {
    const cell = el('th', undefined, copy)
    cell.scope = 'col'; headings.append(cell)
  }
  table.createTHead().append(headings)
  const tableBody = table.createTBody()
  const log = el('ol', 'lunar-hud__log')
  const tools = el('div', 'lunar-hud__tools')
  const place = button(['布放月面障碍', 'Place obstacles'], actions.obstacleEditor)
  const batch = button(['批量打靶', 'Monte Carlo'], actions.batch)
  for (const trigger of [place, batch]) trigger.setAttribute('aria-haspopup', 'dialog')
  tools.append(place, batch, button(['导出遥测', 'Export telemetry'], actions.exportTelemetry))
  content.append(engineering, meter, radarTabs, radar, radarPending, radarLegend, table,
    el('h2', undefined, ['决策日志', 'Decision log']), log, tools)
  drawer.append(content)
  element.append(header, footer, drawer)

  function paintRadar() {
    const map = shownFrame?.hazardMap
    radar.hidden = radarLegend.hidden = !map
    radarPending.hidden = !!map
    const ctx = typeof CanvasRenderingContext2D === 'undefined' ? null : radar.getContext('2d')
    if (!map || !ctx || !flight) return
    const { width, height, originX, originY, spacingM } = map
    const selection = flight.selection
    const data = radarLayer === 'cost' ? selection?.costGrid : map[radarLayer]
    const { unit, scale } = RADAR[radarLayer]
    let low = Infinity, high = -Infinity
    for (const value of data ?? []) if (Number.isFinite(value)) {
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
    radarLegend.value = Number.isFinite(low)
      ? `${(low * scale).toFixed(2)} – ${(high * scale).toFixed(2)} ${unit}` : '—'
    const sx = radar.width / width, sy = radar.height / height
    const range = Math.max(1e-6, high - low)
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      const i = row * width + col
      const value = data?.[i] ?? NaN
      const p = (value - low) / range
      ctx.fillStyle = Number.isFinite(value) && map.occlusion[i] <= 0.15
        ? `hsl(${Math.round((radarLayer === 'elevation' ? 245 : 170) * (1 - p))} 64% ${30 + 21 * p}%)` : '#283441'
      const x = Math.floor(col * sx), y = Math.floor((height - row - 1) * sy)
      ctx.fillRect(x, y, Math.ceil(sx), Math.ceil(sy))
    }
    function px(x: number) { return ((x - originX) / spacingM + 0.5) * sx }
    function py(y: number) { return (height - (y - originY) / spacingM - 0.5) * sy }
    ctx.strokeStyle = '#fff'
    const reach = radarLayer === 'cost' ? selection?.reachableRadiusM : undefined
    const center = selection?.reachableCenter
    if (reach !== undefined && center) {
      ctx.beginPath()
      ctx.setLineDash([4, 3])
      ctx.ellipse(px(center.x), py(center.y), reach * sx / spacingM, reach * sy / spacingM, 0, 0, 2 * Math.PI)
      ctx.stroke()
      ctx.setLineDash([])
      radarLegend.value += bi(` · 可达半径 ${reach.toFixed(1)} m`, ` · Reach ${reach.toFixed(1)} m`)
    }
    const target = shownFrame?.target
    if (target) {
      ctx.beginPath()
      ctx.arc(px(target.x), py(target.y), 5, 0, 2 * Math.PI)
      ctx.stroke()
    }
  }

  function paintCandidates(selection: LunarSimulation['selection']) {
    tableBody.replaceChildren()
    for (const candidate of selection?.candidates ?? []) {
      const row = tableBody.insertRow()
      for (const value of [
        `${candidate.x.toFixed(1)} / ${candidate.y.toFixed(1)}`, (candidate.slopeRad * 180 / Math.PI).toFixed(1) + '°',
        candidate.roughnessM.toFixed(2), candidate.marginM.toFixed(1), candidate.fuelKg.toFixed(1),
        (candidate.yawRad * 180 / Math.PI).toFixed(0) + '°', candidate.cost.toFixed(2),
      ]) row.insertCell().textContent = value
    }
  }

  function update(next: LunarSimulation, frame: LunarRenderFrame, currentFps: number) {
    if (next !== flight || frame.t < previousTime) {
      axis.replaceChildren()
      log.replaceChildren()
      lastEvents = 0
      updatingTimeline = false
    }
    flight = next
    shownFrame = frame
    fps = currentFps
    const { state, outcome } = next
    const status = outcome ? LUNAR_OUTCOME_LABELS[outcome] : LUNAR_PHASE_LABELS[state.phase]
    phase.dataset.outcome = outcome ?? ''
    setText(phase, bi(...status))
    setText(stats, `T+ ${state.t.toFixed(1)} s · ${frame.altitudeM.toFixed(1)} m · ${state.velocity.z.toFixed(2)} m/s · ${fps} fps`)
    setText(fuel, state.propellantKg.toFixed(1) + ' kg')
    setText(thrust, Math.round(state.thrustN) + ' N · ' + (100 * frame.mainThrottle).toFixed(1) + '%')
    setText(rcs, [state.rcsTorqueNm.x, state.rcsTorqueNm.y, state.rcsTorqueNm.z].map(value => Math.round(value)).join(' / ') + ' N·m')
    meter.value = state.thrustN
    setText(pause, next.paused ? bi('播放', 'Play') : bi('暂停', 'Pause'))
    pause.disabled = step.disabled = !!outcome
    speed.value = String(next.timeScale)
    if (!updatingTimeline && previousTime !== state.t) {
      timeline.max = timeline.value = String(state.t)
    }
    previousTime = state.t
    if (next.selection !== lastSelection || frame.hazardMap !== lastMap) {
      lastSelection = next.selection
      lastMap = frame.hazardMap
      paintRadar()
      paintCandidates(next.selection)
    }
    for (const event of next.events.slice(lastEvents)) {
      const entry = el('li')
      const logged = el('li')
      const time = event.t.toFixed(2)
      logged.append(el('time', undefined, time + ' s'), el('span', undefined, event.reason))
      log.prepend(logged)
      if (event.code !== 'TARGET_CONFIRMED' && event.code !== 'NO_TARGET') {
        const seek = button([`${time} · ${event.reason[0]}`, `${time} · ${event.reason[1]}`], () => actions.rewind(event.t))
        entry.append(seek)
        axis.append(entry)
      }
    }
    lastEvents = next.events.length
  }
  timeline.addEventListener('change', () => {
    updatingTimeline = false
    if (flight) timeline.max = timeline.value = String(flight.state.t)
  })
  const unsubscribe = onLocaleChange(() => {
    refreshLocalized(element)
    if (flight && shownFrame) update(flight, shownFrame, fps)
    paintRadar()
  })
  paintRadar()
  return { element, update, dispose: unsubscribe }
}
