import { type BilingualText, bi, onLocaleChange } from '@/i18n'
import type { AsteroidPhase, AsteroidProfileId, AsteroidSimConfig, AsteroidTelemetrySample } from '@/core/asteroid/types'
import { formatClock } from '@/core/missionClock'
import { RAD, V } from '@/core/math'
import type { createAsteroidSimulation } from '@/sim/asteroidSimulation'
import type { AsteroidCameraMode, AsteroidTrajectoryFrame, getNavCameraHudTelemetry } from '@/render/asteroid'
import { defaultAsteroidSimConfig, TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { bindLocale, createLanguageToggle, el, refreshLocalized, setText } from './localizedDom'
import { triggerDownload } from './download'
import { createAsteroidParamEditor } from './asteroidParamEditor'
import { ASTEROID_VERDICT_LABELS } from './asteroidVerdicts'
import './asteroidHud.css'

type Flight = Pick<ReturnType<typeof createAsteroidSimulation>,
  'state' | 'derived' | 'command' | 'actuator' | 'config' | 'outcome' | 'telemetry' | 'paused'>
type NavTelemetry = ReturnType<typeof getNavCameraHudTelemetry>

export interface AsteroidHudCallbacks {
  onHome(): void
  onTogglePause(): void
  onStep(): void
  onRestart(): void
  onRewind(seconds: number): void
  onConfigChange(patch: Partial<AsteroidSimConfig>): void
  onCameraChange(mode: AsteroidCameraMode): void
  onTrajectoryFrame(frame: AsteroidTrajectoryFrame): void
  onTrajectoryVisible(visible: boolean): void
  onGuidesVisible(visible: boolean): void
  onNavFilter(mono: boolean, defocus: boolean): void
  onMonteCarlo(): void
  onToggleQuality(): void
}

const phases: Record<AsteroidPhase, BilingualText> = {
  HOVER_300M: ['300 m 悬停', '300 m hover'], DESCENT_100M: ['下降至 100 m', 'Descend to 100 m'],
  HOVER_100M: ['100 m 悬停', '100 m hover'], APPROACH_34M: ['逼近 34 m', 'Approach 34 m'],
  HOVER_ALIGN: ['悬停对准', 'Hover alignment'], CO_ROTATING_DESCENT: ['随动垂降', 'Co-rotating descent'],
  SAMPLING_CONTACT: ['接触采样', 'Contact sampling'], ASCENT_RECOVERY: ['复飞', 'Ascent recovery'],
  ABORT_ASCENT: ['避撞撤离', 'Abort ascent'], COMPLETE: ['完成', 'Complete'], FAILED: ['失败', 'Failed'],
}
const cameraModes = [
  ['ASTEROID_CHASE', ['追踪', 'Chase']], ['ASTEROID_FIXED', ['固连', 'Fixed']],
  ['NAV_CAMERA', ['导航', 'Nav']], ['SAMPLER_CAM', ['采样', 'Sampler']],
  ['SELFIE_CAM', ['自拍', 'Selfie']], ['ASTEROID_SPLIT', ['分屏', 'Split']],
] as const satisfies ReadonlyArray<readonly [AsteroidCameraMode, BilingualText]>
const tabs = [
  ['推进采样', 'Propulsion'], ['制导算法', 'Guidance'], ['飞行图表', 'Charts'], ['实时调参', 'Tuning'],
] as const
const profiles: Record<AsteroidProfileId, AsteroidPhase[]> = {
  TW2_SAMPLING: ['HOVER_ALIGN', 'CO_ROTATING_DESCENT', 'SAMPLING_CONTACT', 'ASCENT_RECOVERY', 'COMPLETE'],
  TW2_REHEARSAL_300M: ['HOVER_300M', 'DESCENT_100M', 'HOVER_100M', 'APPROACH_34M',
    'HOVER_ALIGN', 'CO_ROTATING_DESCENT', 'ASCENT_RECOVERY', 'COMPLETE'],
}
let hudCount = 0

function button(label: BilingualText, action: () => void) {
  const node = el('button', 'ui-button', label)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

function numberText(value: number, digits: number) {
  return Number.isFinite(value) ? value.toFixed(digits) : '—'
}

function reading(parent: HTMLElement, label: BilingualText, unit: string, code?: string) {
  const cell = el('div', 'tw2-reading')
  const caption = el('span', 'tw2-caption')
  if (code) {
    cell.dataset.reading = code
    caption.append(el('b', 'tw2-code', code))
  }
  caption.append(el('span', undefined, label))
  cell.append(caption)
  const value = el('strong', 'tw2-value', '—')
  cell.append(value, el('small', 'tw2-unit', unit))
  parent.append(cell)
  return value
}

type Series = readonly [label: BilingualText, unit: string, value: (sample: AsteroidTelemetrySample) => number]
const charts: ReadonlyArray<readonly [Series, Series]> = [
  [[['质心距', 'Range'], 'm', s => s.derived.rangeToComM], [['表面高', 'Altitude'], 'm', s => s.derived.surfaceAltitudeM]],
  [[['径向速度', 'Radial speed'], 'm/s', s => s.derived.radialSpeedMs], [['侧滑速度', 'Slip speed'], 'm/s', s => s.derived.lateralSlipMs]],
  [[['接触力', 'Contact force'], 'N', s => s.derived.contactForceN], [['样品量', 'Sample mass'], 'g', s => s.state.sampleMassG]],
]
const lineColors = ['#73c2ff', '#ffb760']

/** 两分钟随动窗口。不同单位用左右独立刻度；高度用共同的对数刻度。 */
function drawChart(canvas: HTMLCanvasElement, chart: number, samples: readonly AsteroidTelemetrySample[]) {
  const ctx = canvas.getContext('2d')
  if (!ctx || !samples.length) return
  const w = canvas.width, h = canvas.height, left = 38, right = w - 38, top = 14, bottom = h - 22
  const last = samples[samples.length - 1]!.t
  const start = Math.max(0, last - 120)
  let first = samples.length - 1
  while (first > 0 && samples[first - 1]!.t >= start) first--
  const visible = samples.slice(first)
  const series = charts[chart]!
  const scaled = series.map(([, , value]) => visible.map(s => chart === 0 ? Math.log10(Math.max(0.01, value(s))) : value(s)))
  const domains = scaled.map(values => [Math.min(...values), Math.max(...values)])
  if (chart !== 2) {
    domains[0] = [Math.min(domains[0]![0]!, domains[1]![0]!), Math.max(domains[0]![1]!, domains[1]![1]!)]
    domains[1] = domains[0]!
  }
  ctx.clearRect(0, 0, w, h)
  ctx.font = '11px monospace'
  for (const fraction of [0, 0.5, 1]) {
    const y = top + (bottom - top) * fraction
    ctx.strokeStyle = '#34404d'
    ctx.beginPath()
    ctx.moveTo(left, y)
    ctx.lineTo(right, y)
    ctx.stroke()
  }
  scaled.forEach((values, line) => {
    const [min, max] = domains[line]!
    const range = Math.max(max - min, 0.001)
    ctx.strokeStyle = ctx.fillStyle = lineColors[line]!
    ctx.textAlign = line === 0 ? 'right' : 'left'
    const xLabel = line === 0 ? left - 3 : right + 3
    if (line === 0 || chart === 2) {
      for (const [value, y] of [[min, bottom], [min + range, top]]) {
        const actual = chart === 0 ? 10 ** value : value
        ctx.fillText(numberText(actual, actual >= 10 ? 0 : 2), xLabel, y + 4)
      }
    }
    ctx.beginPath()
    values.forEach((v, i) => {
      const x = left + (right - left) * (visible[i]!.t - start) / Math.max(1, last - start)
      const y = bottom - (bottom - top) * (v - min) / range
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  })
  ctx.fillStyle = '#adbbcb'
  ctx.textAlign = 'left'
  ctx.fillText(start.toFixed(0) + ' s', left, h - 3)
  ctx.textAlign = 'right'
  ctx.fillText(last.toFixed(0) + ' s', right, h - 3)
}

export function createAsteroidHud(callbacks: AsteroidHudCallbacks) {
  const id = 'tw2-hud-' + ++hudCount
  const element = el('section', 'tw2-hud')
  bindLocale(element, ['天问二号深空遥测', 'Tianwen-2 deep-space telemetry'], 'aria-label')
  let flight: Flight | undefined, navTelemetry: NavTelemetry | undefined
  let fps = 0, camera = 0, tab = 0
  let lastChartTime = -Infinity, arcKey = '', lastLog = '', scrub = false
  let lastProfile: AsteroidProfileId | undefined
  const header = el('header', 'tw2-top')
  const mission = el('div', 'tw2-top__mission')
  const phase = el('span', 'tw2-phase')
  phase.dataset.phase = ''
  const clock = el('time', 'tw2-clock'), fpsLabel = el('small', 'tw2-fps')
  mission.append(button(['返回大厅', 'Lobby'], callbacks.onHome), el('strong', 'tw2-title', 'TIANWEN-2 · 2016 HO3'), phase, clock, fpsLabel)
  const playback = el('div', 'tw2-controls')
  const play = button(['暂停', 'Pause'], callbacks.onTogglePause)
  play.setAttribute('aria-keyshortcuts', 'Space')
  bindLocale(play, ['开始或暂停（空格）', 'Play or pause (Space)'], 'title')
  const step = button(['+1 s', '+1 s'], callbacks.onStep)
  bindLocale(step, ['单步推进一秒', 'Step one second'], 'aria-label')
  const speed = el('select', 'tw2-speed')
  speed.dataset.speed = ''
  bindLocale(speed, ['播放倍速', 'Playback speed'], 'aria-label')
  speed.onchange = () => callbacks.onConfigChange({ timeScale: Number(speed.value) })
  const rewind = el('input', 'tw2-rewind')
  rewind.type = 'range'
  rewind.min = '0'
  rewind.step = '0.02'
  rewind.dataset.rewind = ''
  bindLocale(rewind, ['时间轴回退', 'Rewind timeline'], 'aria-label')
  rewind.oninput = () => { scrub = true }
  rewind.onchange = () => {
    scrub = false
    callbacks.onRewind(rewind.valueAsNumber)
  }
  rewind.onblur = rewind.onpointercancel = () => { scrub = false }
  playback.append(play, step, button(['重跑', 'Restart'], callbacks.onRestart), rewind, speed)
  const tools = el('div', 'tw2-controls')
  const drawerToggle = button(['工程抽屉', 'Engineering'], () => {
    drawer.hidden = !drawer.hidden
    drawerToggle.setAttribute('aria-expanded', String(!drawer.hidden))
    element.classList.toggle('tw2-hud--drawer', !drawer.hidden)
    refreshDrawer(true)
  })
  drawerToggle.setAttribute('aria-controls', id + '-drawer')
  drawerToggle.setAttribute('aria-expanded', 'false')
  tools.append(drawerToggle, button(['切换画质', 'Quality'], callbacks.onToggleQuality), button(['蒙特卡洛打靶', 'Monte Carlo'], callbacks.onMonteCarlo), createLanguageToggle())
  header.append(mission, playback, tools)

  const instruments = el('aside', 'tw2-readouts')
  const readouts = el('div', 'tw2-metrics')
  const range = reading(readouts, ['质心距', 'CoM range'], 'm', 'RANGE')
  const alt = reading(readouts, ['表面高', 'Altitude'], 'm', 'ALT')
  const tip = reading(readouts, ['采样头净空', 'Tip clearance'], 'm', 'TIP')
  const relative = reading(readouts, ['相对速度', 'Relative speed'], 'm/s', 'V_REL')
  const radial = reading(readouts, ['径向速度', 'Radial speed'], 'm/s', 'V_RAD')
  const slip = reading(readouts, ['侧滑速率', 'Lateral slip'], 'cm/s', 'SLIP')
  const spin = reading(readouts, ['翻滚角速率', 'Spin rate'], '°/min', 'SPIN')
  const nut = reading(readouts, ['章动角', 'Nutation'], '°', 'NUT')
  const wing = reading(readouts, ['翼缘净空', 'Wing clearance'], 'm', 'WING')
  const sampling = el('div', 'tw2-metrics tw2-sampling')
  const force = reading(sampling, ['接触力', 'Contact force'], 'N', 'FORCE')
  const stroke = reading(sampling, ['采样臂压缩', 'Boom stroke'], '/ ' + TIANWEN2_SPEC.boomStrokeM * 100 + ' cm', 'STROKE')
  const sample = reading(sampling, ['采集样品', 'Sample mass'], 'g', 'SAMPLE')
  const progress = el('progress', 'tw2-sample-progress')
  progress.dataset.sampleProgress = ''
  bindLocale(progress, ['采样完成度', 'Sample progress'], 'aria-label')
  instruments.append(readouts, sampling, progress)

  const nav = el('div', 'tw2-nav')
  nav.dataset.nav = ''
  nav.hidden = true
  const optical = el('i', 'tw2-nav__cross')
  optical.setAttribute('aria-hidden', 'true')
  const navText = el('pre', 'tw2-nav__telemetry')
  nav.append(navText, optical)
  let filterState = ''
  function renderNav() {
    const mono = cameraModes[camera]![0] === 'NAV_CAMERA'
    nav.hidden = !mono
    const blur = mono && Boolean(navTelemetry?.nearDefocus)
    const key = mono + '/' + blur
    if (filterState !== key) {
      filterState = key
      callbacks.onNavFilter(mono, blur)
    }
    if (!mono || !navTelemetry || !flight) return
    const n = navTelemetry
    setText(navText, [
      'SEQ ' + n.frameNumber.toString().padStart(7, '0'), 'FOCUS ' + n.focusSetting,
      'EXP ' + n.exposureMs.toFixed(1) + ' ms', 'RANGE ' + n.rangeToComM.toFixed(2) + ' m',
      'ALT ' + n.surfaceAltitudeM.toFixed(2) + ' m', 'SPIN ' + n.spinRateDegMin.toFixed(2) + ' °/min',
      'T+' + formatClock(flight.state.t),
    ].join('\n'))
  }
  const footer = el('footer', 'tw2-bottom')
  const arc = el('ol', 'tw2-arc')
  bindLocale(arc, ['任务阶段', 'Mission phases'], 'aria-label')
  const cameraBar = el('div', 'tw2-controls tw2-cameras')
  bindLocale(cameraBar, ['机位 1–6 · R 复位视角', 'Cameras 1–6 · R to reset view'], 'title')
  function selectCamera(index: number) {
    if (!cameraModes[index]) return
    camera = index
    cameraButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)))
    callbacks.onCameraChange(cameraModes[index]![0])
    renderNav()
  }
  const cameraButtons = cameraModes.map(([mode, name], i) => {
    const b = el('button', 'ui-button')
    b.type = 'button'
    b.onclick = () => selectCamera(i)
    b.append(el('kbd', undefined, String(i + 1)), el('span', undefined, name))
    bindLocale(b, [name[0] + '机位（' + (i + 1) + '）', name[1] + ' camera (' + (i + 1) + ')'], 'aria-label')
    b.setAttribute('aria-pressed', String(i === 0))
    b.setAttribute('aria-keyshortcuts', String(i + 1))
    b.dataset.camera = mode
    cameraBar.append(b)
    return b
  })
  const frame = el('select', 'tw2-speed')
  bindLocale(frame, ['轨迹参考系', 'Trajectory frame'], 'aria-label')
  for (const [value, label] of [['INERTIAL', ['惯性轨迹', 'Inertial trail']], ['BODY', ['固连轨迹', 'Body-fixed trail']]] as const) {
    const opt = el('option', undefined, label)
    opt.value = value
    frame.append(opt)
  }
  frame.onchange = () => callbacks.onTrajectoryFrame(frame.value as AsteroidTrajectoryFrame)
  cameraBar.append(frame)
  for (const [label, change] of [[['轨迹', 'Trail'], callbacks.onTrajectoryVisible], [['力学辅助线', 'Guides'], callbacks.onGuidesVisible]] as const) {
    const b = button(label, () => {
      const visible = b.getAttribute('aria-pressed') !== 'true'
      b.setAttribute('aria-pressed', String(visible))
      change(visible)
    })
    b.setAttribute('aria-pressed', 'true')
    cameraBar.append(b)
  }
  footer.append(arc, cameraBar)

  const drawer = el('aside', 'tw2-drawer')
  drawer.id = id + '-drawer'
  drawer.hidden = true
  const tabBar = el('div', 'tw2-tabs')
  tabBar.setAttribute('role', 'tablist')
  bindLocale(tabBar, ['工程抽屉', 'Engineering'], 'aria-label')
  const panes = tabs.map((_, i) => {
    const pane = el('section', 'tw2-pane')
    pane.id = id + '-pane-' + i
    pane.setAttribute('role', 'tabpanel')
    pane.setAttribute('aria-labelledby', id + '-tab-' + i)
    pane.tabIndex = 0
    pane.hidden = i !== 0
    return pane
  })
  const tabButtons = tabs.map((label, i) => {
    const b = button(label, () => {
      tab = i
      tabButtons.forEach((other, idx) => {
        other.setAttribute('aria-selected', String(idx === tab))
        other.tabIndex = idx === tab ? 0 : -1
        panes[idx]!.hidden = idx !== tab
      })
      refreshDrawer(true)
    })
    b.id = id + '-tab-' + i
    b.setAttribute('role', 'tab')
    b.setAttribute('aria-selected', String(i === 0))
    b.setAttribute('aria-controls', panes[i]!.id)
    b.tabIndex = i === 0 ? 0 : -1
    b.onkeydown = event => {
      const next = ({ ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1 } as Record<string, number>)[event.key]
      if (next === undefined) return
      event.preventDefault()
      tabButtons[next]!.click()
      tabButtons[next]!.focus()
    }
    tabBar.append(b)
    return b
  })
  drawer.append(tabBar, ...panes)

  const power = el('div', 'tw2-engineering-values'), jets = el('div', 'tw2-jets')
  const fuel = reading(power, ['推进剂余量', 'Propellant'], 'kg')
  const thrust = reading(power, ['总推力', 'Thrust'], 'N')
  const torque = reading(power, ['总力矩', 'Torque'], 'N·m')
  const gimbal = reading(power, ['太阳翼追日角', 'Array gimbal'], '°')
  const contact = reading(power, ['接触缓冲', 'Contact buffer'], '')
  const nozzleBars: HTMLMeterElement[] = []
  for (const axis of ['x', 'y', 'z'] as const) {
    for (const sign of [1, -1]) {
      const group = el('div', 'tw2-jets__group')
      group.append(el('strong', undefined, (sign > 0 ? '+' : '−') + axis.toUpperCase()))
      TIANWEN2_SPEC.thrusters.forEach((jet, i) => {
        if (jet.directionBody[axis] !== sign) return
        const nozzle = el('label', 'tw2-jet')
        nozzle.dataset.nozzle = String(i + 1)
        const bar = el('meter')
        bar.min = 0
        bar.max = 1
        const name = 'T' + String(i + 1).padStart(2, '0')
        nozzle.append(el('i'), el('span', undefined, name), bar)
        group.append(nozzle)
        nozzleBars[i] = bar
      })
      jets.append(group)
    }
  }
  panes[0]!.append(power, jets)

  const guidance = el('div', 'tw2-engineering-values')
  const guidanceRows = [
    ['tGo', ['剩余时间', 'Time to go'], 's'], ['posErrorM', ['位置误差', 'Position error'], 'm'],
    ['velErrorMs', ['速度误差', 'Velocity error'], 'm/s'], ['attitudeErrorDeg', ['姿态误差', 'Attitude error'], '°'],
    ['ffCentripetalMs2', ['向心前馈', 'Centripetal feedforward'], 'm/s²'],
    ['ffCoriolisMs2', ['科氏前馈', 'Coriolis feedforward'], 'm/s²'], ['ffEulerMs2', ['欧拉前馈', 'Euler feedforward'], 'm/s²'],
    ['ffGravitySrpMs2', ['引力 + 光压前馈', 'Gravity + SRP feedforward'], 'm/s²'],
  ] as const
  const guidanceValues = guidanceRows.map(([key, name, unit]) => reading(guidance, name, unit, key === 'tGo' ? 't_go' : undefined))
  const log = el('ol', 'tw2-log')
  log.setAttribute('role', 'log')
  bindLocale(log, ['制导决策日志', 'Guidance decision log'], 'aria-label')
  panes[1]!.append(guidance, el('h3', undefined, ['制导决策日志', 'Guidance decision log']), log)

  const canvases = charts.map((series, i) => {
    const figure = el('figure', 'tw2-chart')
    const caption = el('figcaption')
    for (const [label, unit] of series) caption.append(el('span', undefined, [label[0] + ' (' + unit + ')', label[1] + ' (' + unit + ')']))
    if (!i) caption.append(el('small', undefined, ['对数', 'Log']))
    const canvas = el('canvas')
    canvas.width = 360
    canvas.height = 104
    canvas.setAttribute('role', 'img')
    bindLocale(canvas, [series[0][0][0] + '与' + series[1][0][0] + '时间曲线', series[0][0][1] + ' and ' + series[1][0][1] + ' over time'], 'aria-label')
    figure.append(caption, canvas)
    panes[2]!.append(figure)
    return canvas
  })
  const exports = el('div', 'tw2-controls')
  for (const kind of ['JSON', 'CSV'] as const) {
    const b = button([kind, kind], () => {
      if (!flight) return
      const samples = flight.telemetry.samples()
      const name = flight.config.profile.toLowerCase()
      if (kind === 'JSON') {
        triggerDownload(name + '.json', 'application/json', JSON.stringify({ config: flight.config,
          outcome: flight.outcome, events: flight.telemetry.events(), samples }))
      } else {
        const cols = ['time_s,phase,range_m,altitude_m,tip_clearance_m,wing_clearance_m,radial_m_s,slip_m_s,contact_N,stroke_m,sample_g']
        for (const { t, state, derived: d } of samples) cols.push([t, state.phase, d.rangeToComM, d.surfaceAltitudeM,
          d.samplerClearanceM, d.solarArrayMinClearanceM, d.radialSpeedMs, d.lateralSlipMs,
          d.contactForceN, d.boomCompressionM, state.sampleMassG].join(','))
        triggerDownload(name + '.csv', 'text/csv;charset=utf-8', cols.join('\n'))
      }
    })
    bindLocale(b, ['导出 ' + kind, 'Export ' + kind], 'aria-label')
    exports.append(b)
  }
  panes[2]!.append(exports)
  const editor = createAsteroidParamEditor(defaultAsteroidSimConfig(), callbacks.onConfigChange, id + '-tuning')
  panes[3]!.append(editor.element, button(['复位重跑', 'Reset and rerun'], () => {
    if (!flight) return
    callbacks.onConfigChange(defaultAsteroidSimConfig(flight.config.profile))
    callbacks.onRestart()
  }))

  function refreshDrawer(force = false) {
    if (drawer.hidden || !flight) return
    const { state, actuator, derived, command } = flight
    if (tab === 0) {
      setText(fuel, numberText(state.mProp, 2))
      setText(thrust, numberText(V.length(actuator.thrustBodyN), 2))
      setText(torque, numberText(V.length(actuator.torqueBodyNm), 2))
      setText(gimbal, numberText(derived.solarArrayGimbalRad * RAD, 1))
      setText(contact, derived.boomCompressionM > 0 ? bi('压紧', 'Loaded') : bi('自由', 'Free'))
      nozzleBars.forEach((bar, i) => {
        const duty = actuator.thrusterDuty[i]!
        if (bar.value !== duty || force) {
          bar.value = duty
          bar.title = Math.round(duty * 100) + '%'
          bar.parentElement!.classList.toggle('is-firing', duty > 0)
        }
      })
    } else if (tab === 1) {
      guidanceRows.forEach(([key], i) => {
        const value = command.debug[key]
        setText(guidanceValues[i]!, key.startsWith('ff') ? value.toExponential(2) : numberText(value, 3))
      })
      const events = flight.telemetry.events().slice(-8).reverse()
      const content = events.map(e => 'T+' + formatClock(e.t) + '  ' + bi(e.label, e.labelEn))
      const key = content.join('\n')
      if (key !== lastLog) {
        lastLog = key
        log.replaceChildren(...content.map(line => el('li', undefined, line)))
      }
    } else if (tab === 2) {
      // Wall time bounds drawing cost at all simulation rates, including during rewind.
      const now = performance.now()
      if (force || now - lastChartTime >= 160) {
        lastChartTime = now
        canvases.forEach((canvas, i) => drawChart(canvas, i, flight!.telemetry.samples()))
      }
    } else if (force || flight.config !== editorConfig) {
      editor.update(flight.config)
      editorConfig = flight.config
    }
  }
  let editorConfig: AsteroidSimConfig | undefined

  const result = el('section', 'tw2-result')
  result.dataset.result = ''
  result.hidden = true
  const verdict = el('h2')
  verdict.setAttribute('role', 'status')
  const resultValues = el('div', 'tw2-result-values')
  const touchdown = reading(resultValues, ['触地速度', 'Touchdown speed'], 'm/s')
  const side = reading(resultValues, ['触地侧滑', 'Contact slip'], 'cm/s')
  const tilt = reading(resultValues, ['触地倾角', 'Contact tilt'], '°')
  const collected = reading(resultValues, ['采样量', 'Sample mass'], 'g')
  const clearance = reading(resultValues, ['太阳翼最小净空', 'Minimum wing clearance'], 'm')
  const resultActions = el('div', 'tw2-controls')
  resultActions.append(button(['重新模拟', 'Run again'], callbacks.onRestart), button(['回退复盘', 'Review approach'], () => {
    if (flight?.outcome) callbacks.onRewind(Math.max(0, (flight.outcome.touchdown?.t ?? flight.outcome.durationS) - 10))
  }), button(['返回大厅', 'Lobby'], callbacks.onHome))
  result.append(verdict, resultValues, resultActions)
  element.append(header, nav, instruments, footer, drawer, result)

  function refresh() {
    if (!flight) return
    const { state, derived: d, config, paused, outcome } = flight
    setText(phase, bi(...phases[state.phase]))
    setText(clock, 'T+' + formatClock(state.t))
    setText(fpsLabel, Math.round(fps) + ' FPS')
    setText(play, paused ? bi('开始', 'Play') : bi('暂停', 'Pause'))
    play.disabled = step.disabled = Boolean(outcome)
    if (config.profile !== lastProfile) {
      const speeds = config.profile === 'TW2_SAMPLING' ? [0.5, 1, 2, 4, 8, 16] : [0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256]
      speed.replaceChildren(...speeds.map(n => new Option(n + '×', String(n))))
      lastProfile = config.profile
    }
    if (speed.value !== String(config.timeScale)) speed.value = String(config.timeScale)
    if (!scrub) {
      rewind.max = String(state.t)
      rewind.value = String(state.t)
    }
    rewind.disabled = state.t <= 0
    setText(range, numberText(d.rangeToComM, 2))
    setText(alt, numberText(d.surfaceAltitudeM, 2))
    setText(tip, numberText(d.samplerClearanceM, 2))
    setText(relative, numberText(V.length(d.surfaceRelVelocityInertial), 3))
    setText(radial, numberText(d.radialSpeedMs, 3))
    setText(slip, numberText(d.lateralSlipMs * 100, 2))
    setText(spin, numberText(d.asteroid.spinRateDegMin, 2))
    setText(nut, numberText(d.asteroid.nutationAngleDeg, 2))
    setText(wing, numberText(d.solarArrayMinClearanceM, 2))
    wing.parentElement!.dataset.severity = d.solarArrayMinClearanceM < 1 ? 'danger' : d.solarArrayMinClearanceM < 2 ? 'warning' : 'normal'
    setText(force, numberText(d.contactForceN, 2))
    setText(stroke, numberText(d.boomCompressionM * 100, 1))
    setText(sample, numberText(state.sampleMassG, 1) + '/' + config.targetSampleMassG)
    if (progress.max !== config.targetSampleMassG) progress.max = config.targetSampleMassG
    if (progress.value !== state.sampleMassG) progress.value = state.sampleMassG
    const pathKey = config.profile + '/' + state.phase
    if (pathKey !== arcKey) {
      arcKey = pathKey
      const flown = flight.telemetry.events().map(e => e.phase)
      const diverted = flown.includes('ABORT_ASCENT') || state.phase === 'FAILED'
      const path = diverted ? [...new Set([...flown, state.phase])] : profiles[config.profile]
      const current = path.indexOf(state.phase)
      arc.replaceChildren(...path.map((p, i) => {
        const li = el('li', undefined, phases[p])
        if (i === current) li.setAttribute('aria-current', 'step')
        if (i < current) li.className = 'is-done'
        return li
      }))
    }
    result.hidden = !outcome
    if (outcome) {
      const [zh, en] = ASTEROID_VERDICT_LABELS[outcome.verdict]
      setText(verdict, bi(zh, en))
      result.dataset.verdict = outcome.verdict
      const td = outcome.touchdown
      setText(touchdown, td ? numberText(td.normalSpeedMs, 3) : '—')
      setText(side, td ? numberText(td.lateralSlipMs * 100, 2) : '—')
      setText(tilt, td ? numberText(td.tiltAngleDeg, 2) : '—')
      setText(collected, numberText(outcome.sampleMassG, 1))
      setText(clearance, numberText(outcome.minSolarArrayClearanceM, 2))
    }
    renderNav()
    refreshDrawer()
  }
  const unbind = onLocaleChange(() => { refreshLocalized(element); refresh() })
  return {
    element, selectCamera,
    update(snapshot: Flight, frameRate: number, telemetry: NavTelemetry) {
      flight = snapshot
      fps = frameRate
      navTelemetry = telemetry
      refresh()
    },
    dispose() {
      unbind()
      callbacks.onNavFilter(false, false)
      flight = undefined
      navTelemetry = undefined
      element.remove()
    },
  }
}
