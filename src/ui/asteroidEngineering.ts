import { RAD, V } from '@/core/math'
import { bi } from '@/i18n'
import { defaultAsteroidSimConfig, TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { formatClock } from '@/core/missionClock'
import type { AsteroidFlightEvent, AsteroidSimConfig } from '@/core/asteroid/types'
import type { TimelineAlarm } from '@/sim/alarmClock'
import type { AutoWarpSnapshot } from '@/sim/autoWarp'
import { createAlarmPanel } from './alarmPanel'
import { createAsteroidCharts } from './asteroidCharts'
import { createAsteroidExportButtons } from './asteroidDecisionLogModal'
import { createAsteroidParamEditor } from './asteroidParamEditor'
import { asteroidButton, asteroidReading, asteroidSvg as svg, numberText, type AsteroidFlight, type AsteroidHudCallbacks } from './asteroidUi'
import { wingSeverity } from './asteroidInstruments'
import { bindLocale, el, setText } from './localizedDom'
import { X } from './icons'

const TABS = [['动力采样', 'Propulsion'], ['制导算法', 'Guidance'], ['飞行图表', 'Charts'], ['运行设置', 'Settings & Tuning']] as const
const GUIDANCE = [
  ['tGo', ['剩余时间', 'Time to go'], 's'],
  ['posErrorM', ['位置误差', 'Position error'], 'm'],
  ['velErrorMs', ['速度误差', 'Velocity error'], 'm/s'],
  ['attitudeErrorDeg', ['姿态误差', 'Attitude error'], '°'],
  ['solarClearanceM', ['翼缘净空', 'Wing clearance'], 'm'],
] as const
const FEEDFORWARD = [
  ['ffCentripetalMs2', ['向心', 'Centripetal']],
  ['ffCoriolisMs2', ['科氏', 'Coriolis']],
  ['ffEulerMs2', ['欧拉', 'Euler']],
  ['ffGravitySrpMs2', ['引力 + 光压', 'Gravity + SRP']],
] as const

function createThrusterLayout() {
  const element = el('div', 'tw2-nozzle-diagram')
  const nozzles = TIANWEN2_SPEC.thrusters.map(jet => ({ jet,
    axis: (['x', 'y', 'z'] as const).find(axis => jet.directionBody[axis] !== 0)! }))
  const updates: { group: SVGGElement; value: SVGTextElement; index: number }[] = []
  for (const side of [false, true]) {
    const view = svg('svg', { viewBox: '0 0 304 132', role: 'img' })
    const title = side ? ['侧视 · XZ', 'Side · XZ'] as const : ['俯视 · XY', 'Top · XY'] as const
    bindLocale(view, title, 'aria-label')
    const caption = svg('text', { x: 152, y: 12, class: 'tw2-projection' })
    bindLocale(caption, title)
    view.append(caption, svg('path', { class: 'tw2-projection__axis', d: 'M99 72h106M152 22v100' }))
    view.append(svg('path', { class: 'tw2-projection__bus', d: 'M128 48H176L190 61V85L176 98H128L114 85V61Z' }))
    if (side) {
      view.append(svg('path', { class: 'tw2-projection__bus', d: 'M102 73H114M190 73H202M152 98V121M147 121H157' }))
    } else {
      view.append(svg('path', { class: 'tw2-projection__bus', d: 'M102 73H114M190 73H202M122 52V94M182 52V94' }))
    }
    const projected = nozzles.map((nozzle, index) => ({ ...nozzle, index }))
      .filter(({ axis }) => side ? axis !== 'x' : axis === 'x')
      .sort((a, b) => a.jet.positionBodyM.x - b.jet.positionBodyM.x)
    for (const [i, { index, jet, axis }] of projected.entries()) {
      const right = i >= 4
      const y = 32 + (i % 4) * 25
      const x = right ? 228 : 6
      const direction = jet.directionBody[axis]
      const sign = direction > 0 ? '+' : '−'
      const px = 152 + jet.positionBodyM.x * 27 + (axis === 'x' ? 0 : direction * 4)
      const py = 73 - jet.positionBodyM[side ? 'z' : 'y'] * 21 + (axis === 'x' ? direction * 4 : 0)
      const group = svg('g', { 'data-nozzle': index + 1, class: 'tw2-nozzle' })
      const name = svg('text', { x, y })
      name.textContent = `T${String(index + 1).padStart(2, '0')} ${sign}${axis.toUpperCase()}`
      const value = svg('text', { x, y: y + 11, class: 'tw2-nozzle__duty' })
      value.textContent = '0%'
      const lead = svg('path', { d: `M${right ? 222 : 82} ${y - 3}H${right ? 212 : 92}L${px} ${py}` })
      const dot = svg('circle', { cx: px, cy: py, r: 3 })
      group.append(lead, dot, name, value)
      view.append(group)
      updates.push({ group, value, index })
    }
    element.append(view)
  }
  return { element, update(duties: readonly number[]) {
    for (const { index, group, value } of updates) {
      const duty = duties[index] ?? 0
      group.dataset.active = String(duty > 0)
      setText(value, Math.round(duty * 100) + '%')
    }
  } }
}

export function createAsteroidEngineering(id: string, callbacks: Pick<AsteroidHudCallbacks, 'onConfigChange' | 'alarms' | 'autoWarp'>,
  getFlight: () => AsteroidFlight | undefined, onClose: () => void, openLog: (trigger: HTMLElement) => void,
  resetTuning: (trigger: HTMLElement) => void, view: HTMLElement) {
  const element = el('aside', 'ui-drawer tw2-drawer')
  element.id = id
  element.hidden = true
  bindLocale(element, ['工程数据面板', 'Engineering panel'], 'aria-label')
  const header = el('header', 'tw2-drawer__header')
  header.append(el('h2', undefined, ['工程数据', 'Engineering data']),
    asteroidButton(['关闭工程数据面板', 'Close engineering panel'], onClose, X, true))
  const tabBar = el('div', 'tw2-tabs')
  tabBar.setAttribute('role', 'tablist')
  bindLocale(tabBar, ['工程数据面板', 'Engineering panel'], 'aria-label')
  let tab = 0
  const panes = TABS.map((_, i) => {
    const pane = el('section', 'tw2-pane')
    pane.id = id + '-pane-' + i
    pane.setAttribute('role', 'tabpanel')
    pane.setAttribute('aria-labelledby', id + '-tab-' + i)
    pane.tabIndex = 0
    pane.hidden = i !== 0
    return pane
  })
  const tabs = TABS.map((label, i) => {
    const button = asteroidButton(label, () => {
      tab = i
      tabs.forEach((item, index) => {
        item.setAttribute('aria-selected', String(index === i))
        item.tabIndex = index === i ? 0 : -1
        panes[index]!.hidden = index !== i
      })
      element.scrollTop = 0
      update(true)
    })
    button.id = id + '-tab-' + i
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-selected', String(i === 0))
    button.setAttribute('aria-controls', panes[i]!.id)
    button.tabIndex = i === 0 ? 0 : -1
    button.onkeydown = event => {
      const next = ({ ArrowRight: (i + 1) % TABS.length, ArrowLeft: (i + TABS.length - 1) % TABS.length,
        Home: 0, End: TABS.length - 1 } as Record<string, number>)[event.key]
      if (next === undefined) return
      event.preventDefault()
      tabs[next]!.click()
      tabs[next]!.focus()
    }
    tabBar.append(button)
    return button
  })
  element.append(header, tabBar, ...panes)

  const power = el('div', 'tw2-engineering-values')
  const fuel = asteroidReading(power, ['推进剂余量', 'Propellant'], 'kg')
  const thrust = asteroidReading(power, ['总推力', 'Thrust'], 'N')
  const torque = asteroidReading(power, ['总力矩', 'Torque'], 'N·m')
  const gimbal = asteroidReading(power, ['太阳翼追日角', 'Array gimbal'], '°')
  const contact = asteroidReading(power, ['接触缓冲', 'Contact buffer'], '')
  const stroke = asteroidReading(power, ['采样臂压缩', 'Boom stroke'], `/ ${TIANWEN2_SPEC.boomStrokeM * 100} cm`)
  const fuelBar = el('progress')
  const strokeBar = el('progress')
  bindLocale(fuelBar, ['推进剂余量', 'Propellant remaining'], 'aria-label')
  bindLocale(strokeBar, ['采样臂压缩行程', 'Boom compression stroke'], 'aria-label')
  strokeBar.max = TIANWEN2_SPEC.boomStrokeM
  fuel.cell.append(fuelBar)
  stroke.cell.append(strokeBar)
  const layout = createThrusterLayout()
  panes[0]!.append(layout.element, power)

  const intent = el('section', 'tw2-card tw2-intent')
  const reason = el('p')
  intent.append(el('h3', undefined, ['当前制导意图', 'Current guidance intent']), reason)
  const guidance = el('div', 'tw2-engineering-values')
  const values = GUIDANCE.map(([key, label, unit]) => asteroidReading(guidance, label, unit, key === 'tGo' ? 't_go' : undefined))
  const feed = el('section', 'tw2-card tw2-feedforward')
  feed.append(el('h3', undefined, ['前馈加速度 · m/s²', 'Feedforward acceleration · m/s²']))
  const feedValues = FEEDFORWARD.map(([, label]) => {
    const row = el('div', 'tw2-feedforward__row')
    const value = el('output')
    const bar = el('meter')
    bindLocale(bar, label, 'aria-label')
    row.append(el('span', undefined, label), value, bar)
    feed.append(row)
    return { value, bar }
  })
  const log = el('ol', 'tw2-log')
  log.setAttribute('role', 'log')
  bindLocale(log, ['最近制导决策', 'Recent guidance decisions'], 'aria-label')
  const logButton = asteroidButton(['展开完整决策日志', 'Open full decision log'], () => openLog(logButton))
  logButton.setAttribute('aria-keyshortcuts', 'L')
  logButton.setAttribute('aria-haspopup', 'dialog')
  panes[1]!.append(intent, guidance, feed, log, logButton)

  const charts = createAsteroidCharts()
  const exportCard = el('section', 'tw2-card tw2-export')
  const count = el('output')
  exportCard.append(el('h3', undefined, ['飞行遥测导出', 'Flight telemetry export']), count, createAsteroidExportButtons(getFlight))
  panes[2]!.append(charts.element, exportCard)
  const alarmsPanel = createAlarmPanel(callbacks.alarms, callbacks.autoWarp)
  const editor = createAsteroidParamEditor(defaultAsteroidSimConfig(), callbacks.onConfigChange, id + '-tuning')
  const tuning = asteroidButton(['复位重跑', 'Reset and rerun'], () => resetTuning(tuning))
  tuning.setAttribute('aria-haspopup', 'dialog')
  panes[3]!.append(alarmsPanel.element, editor.element, tuning, el('h3', undefined, ['视图设置', 'View settings']), view)
  let editorConfig: AsteroidSimConfig | undefined
  let lastEvent: AsteroidFlightEvent | undefined
  let latestAlarms: readonly Readonly<TimelineAlarm>[] = []
  let latestAutoWarp: AutoWarpSnapshot | undefined

  function update(force = false, alarms?: readonly Readonly<TimelineAlarm>[], autoWarp?: AutoWarpSnapshot) {
    if (alarms) {
      latestAlarms = alarms
      latestAutoWarp = autoWarp
    }
    const flight = getFlight()
    if (element.hidden || !flight) return
    const { state, actuator, derived, command, config, telemetry } = flight
    if (tab === 0) {
      setText(fuel.value, numberText(state.mProp, 2))
      setText(thrust.value, numberText(V.length(actuator.thrustBodyN), 2))
      setText(torque.value, numberText(V.length(actuator.torqueBodyNm), 2))
      setText(gimbal.value, numberText(derived.solarArrayGimbalRad * RAD, 1))
      setText(contact.value, derived.boomCompressionM > 0 ? bi('压紧', 'Loaded') : bi('自由', 'Free'))
      setText(stroke.value, numberText(derived.boomCompressionM * 100, 1))
      fuelBar.max = config.initialPropellantKg || 1
      fuelBar.value = state.mProp
      strokeBar.value = derived.boomCompressionM
      layout.update(actuator.thrusterDuty)
    } else if (tab === 1) {
      const debug = command.debug
      setText(reason, bi(debug.reason, debug.reasonEn))
      GUIDANCE.forEach(([key], i) => setText(values[i]!.value, numberText(debug[key], 3)))
      values[4]!.cell.dataset.severity = wingSeverity(debug.solarClearanceM)
      const sum = FEEDFORWARD.reduce((total, [key]) => total + Math.abs(debug[key]), 0)
      FEEDFORWARD.forEach(([key], i) => {
        const { bar, value } = feedValues[i]!
        bar.value = sum > 0 ? Math.abs(debug[key]) / sum : 0
        setText(value, debug[key].toExponential(2))
      })
      const events = telemetry.events()
      if (force || events.at(-1) !== lastEvent) {
        lastEvent = events.at(-1)
        log.replaceChildren(...events.slice(-8).reverse().map(e => el('li', undefined,
          `T+${formatClock(e.t)}  ${bi(e.label, e.labelEn)}`)))
      }
    } else if (tab === 2) {
      const samples = telemetry.samples(), events = telemetry.events()
      charts.update(samples, events, config, force)
      setText(count, bi(`采样 ${samples.length} · 决策 ${events.length}`, `Samples ${samples.length} · Decisions ${events.length}`))
    } else {
      alarmsPanel.update(latestAlarms, state.t, latestAutoWarp)
      if (force || config !== editorConfig) {
        editor.element.hidden = tuning.hidden = config.profile === 'TW2_REHEARSAL_REPLAY'
        if (!tuning.hidden) editor.update(config)
        editorConfig = config
      }
    }
  }
  return { element, update, refreshLocale: () => alarmsPanel.refreshLocale() }
}
