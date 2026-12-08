import { createKeybindings, type KeybindingStore, type KeyboardAction } from '@/app/keybindings'
import { type BilingualText, bi, onLocaleChange } from '@/i18n'
import type { AsteroidProfileId, AsteroidTelemetrySample } from '@/core/asteroid/types'
import { findClosestRehearsalFrame, formatRehearsalClock, type sampleRehearsalAt } from '@/core/asteroid/ho3Rehearsal'
import type { AsteroidGuideVisibility, AsteroidTrajectoryFrame } from '@/render/asteroid'
import type { TimelineAlarm } from '@/sim/alarmClock'
import type { AutoWarpSnapshot } from '@/sim/autoWarp'
import { defaultAsteroidSimConfig, TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import {
  ASTEROID_CAMERAS, ASTEROID_PHASES, ASTEROID_PROFILES, asteroidButton as button, asteroidClock,
  asteroidReading as reading, numberText, type AsteroidFlight, type AsteroidHudCallbacks, type AsteroidNavTelemetry,
} from './asteroidUi'
import { bindLocale, createLanguageToggle, el, refreshLocalized, setText } from './localizedDom'
import { createIcon, ArrowLeft, Check, ChevronDown, ChevronUp, Crosshair, FileText, Info, PanelLeft, PanelRight,
  Pause, Play, SlidersHorizontal, Sparkles, Square, Wrench, X } from './icons'
import { createHudVisibility } from './hudVisibility'
import { asteroidCanvas } from './asteroidCharts'
import { createAsteroidInstruments, wingSeverity } from './asteroidInstruments'
import { asteroidTimeline, createAsteroidEventArc } from './asteroidEventArc'
import { createAsteroidControlHud } from './asteroidControlHud'
import { createAsteroidEngineering } from './asteroidEngineering'
import { createAsteroidCompareDock } from './asteroidCompareDock'
import { createAsteroidGuidesLegend } from './asteroidGuidesLegend'
import { createAsteroidRehearsalTimeline } from './asteroidRehearsalTimeline'
import { createAsteroidTumbleInset } from './asteroidTumbleInset'
import { createAsteroidDecisionLogModal, createAsteroidExportButtons } from './asteroidDecisionLogModal'
import { createAsteroidSpecModal } from './asteroidSpecModal'
import { createInfoModal } from './infoModal'
import { ASTEROID_VERDICT_LABELS } from './asteroidVerdicts'
import { createAlarmToast, createAutoWarpToggle } from './autoWarpControls'
import { ASTEROID_PLAYBACK_SPEEDS, ASTEROID_SPEEDS as SPEEDS } from './playback'
import './asteroidHud.css'

export type { AsteroidHudCallbacks } from './asteroidUi'

const PINNED_SPEEDS: Partial<Record<AsteroidProfileId, readonly number[]>> = {
  TW2_REHEARSAL_300M: [1, 4, 16, 64, 256],
  TW2_REHEARSAL_REPLAY: [1, 4, 16, 64, 512],
}
const CAM_ACTIONS: readonly KeyboardAction[] = ['cameraChase', 'cameraOnboard', 'cameraPad', 'cameraOrbit', 'cameraSplit', 'cameraTower']
let nextId = 0

function createMainReadings() {
  const element = el('div', 'tw2-main-readings')
  const range = reading(element, ['质心距', 'Range'], 'm', 'RANGE')
  const alt = reading(element, ['表面高', 'Altitude'], 'm', 'ALT')
  const radial = reading(element, ['径向速', 'Radial speed'], 'm/s', 'V_RAD')
  const dynamic = el('div', 'tw2-main-readings__dynamic')
  const wing = reading(dynamic, ['翼缘净空', 'Wing clearance'], 'm', 'WING')
  const force = reading(dynamic, ['接触力', 'Contact force'], 'N', 'FORCE')
  const sample = reading(dynamic, ['样品', 'Sample'], 'g', 'SAMPLE')
  const stroke = el('small', 'tw2-stroke-readout')
  force.cell.append(stroke)
  element.append(dynamic)
  return { element, update({ state, derived: d }: AsteroidFlight) {
    setText(range.value, numberText(d.rangeToComM, 1))
    setText(alt.value, numberText(d.surfaceAltitudeM, 2))
    setText(radial.value, numberText(d.radialSpeedMs, 3))
    setText(wing.value, numberText(d.solarArrayMinClearanceM, 2))
    wing.cell.dataset.severity = wingSeverity(d.solarArrayMinClearanceM)
    const contacting = state.phase === 'SAMPLING_CONTACT' || d.contactForceN > 0
    wing.cell.hidden = contacting || state.sampleMassG > 0
    force.cell.hidden = !contacting
    sample.cell.hidden = contacting || state.sampleMassG <= 0
    setText(force.value, numberText(d.contactForceN, 1))
    setText(stroke, `${numberText(d.boomCompressionM * 100, 1)} / ${TIANWEN2_SPEC.boomStrokeM * 100} cm`)
    setText(sample.value, numberText(state.sampleMassG, 1))
  } }
}

function createGuidanceOverlay(onClose: () => void) {
  const element = el('aside', 'ui-overlay-left tw2-guidance')
  const header = el('header', 'ui-overlay-left__header')
  const close = button(['关闭制导遥测', 'Close guidance telemetry'], onClose, X, true)
  close.classList.add('ui-overlay-left__close')
  header.append(el('h2', undefined, ['制导遥测', 'Guidance']), close)
  const body = el('div', 'ui-readouts-left')
  const rows = el('div', 'tw2-guidance__metrics')
  const time = reading(rows, ['剩余时间', 'Time to go'], 's', 't_go')
  const position = reading(rows, ['位置误差', 'Position error'], 'm')
  const slip = reading(rows, ['侧滑速率', 'Lateral slip'], 'cm/s', 'SLIP')
  const wing = reading(rows, ['翼缘净空', 'Wing clearance'], 'm', 'WING')
  const trends = el('div', 'ui-sparklines')
  const definitions: readonly (readonly [BilingualText, (s: AsteroidTelemetrySample, contact: boolean) => number])[] = [
    [['表面高 · ALT', 'Altitude · ALT'], (s: AsteroidTelemetrySample) => s.derived.surfaceAltitudeM],
    [['侧滑速率 · SLIP', 'Lateral slip · SLIP'], (s: AsteroidTelemetrySample, contact: boolean) =>
      contact ? s.derived.contactForceN : s.derived.lateralSlipMs * 100],
  ]
  const sparks = definitions.map(([label, read]) => {
    const wrap = el('div', 'ui-sparkline')
    const title = el('span', 'ui-sparkline__label', label)
    const canvas = el('canvas', 'ui-sparkline__canvas')
    canvas.setAttribute('aria-hidden', 'true')
    wrap.append(title, canvas)
    trends.append(wrap)
    return { canvas, title, read }
  })
  body.append(rows, trends)
  element.append(header, body)
  let latest: AsteroidTelemetrySample | undefined
  let contact = false
  return { element, update({ command, state, derived, telemetry, config }: AsteroidFlight, force = false) {
    setText(time.value, numberText(command.debug.tGo, 1))
    setText(position.value, numberText(command.debug.posErrorM, 2))
    setText(slip.value, numberText(derived.lateralSlipMs * 100, 2))
    slip.cell.dataset.severity = derived.lateralSlipMs > 0.08 ? 'danger' : 'normal'
    setText(wing.value, numberText(derived.solarArrayMinClearanceM, 2))
    wing.cell.dataset.severity = wingSeverity(derived.solarArrayMinClearanceM)
    const samples = telemetry.samples()
    const next = config.profile === 'TW2_REHEARSAL_REPLAY' ? samples.findIndex(sample => sample.t > state.t) : -1
    const end = next === -1 ? samples.length : next
    const nextContact = state.phase === 'SAMPLING_CONTACT' || derived.contactForceN > 0
    if (!force && latest === samples[end - 1] && nextContact === contact) return
    latest = samples[end - 1]
    contact = nextContact
    bindLocale(sparks[1]!.title, contact ? ['接触力 · FORCE', 'Contact force · FORCE'] : ['侧滑速率 · SLIP', 'Lateral slip · SLIP'])
    for (const { canvas, read } of sparks) {
      const surface = asteroidCanvas(canvas, 28)
      if (!surface) continue
      const { ctx, width, height } = surface
      const values = samples.slice(Math.max(0, end - 96), end).map(s => read(s, contact)).filter(Number.isFinite)
      if (!values.length) continue
      const min = Math.min(...values), span = Math.max(1e-9, Math.max(...values) - min)
      const x = (i: number) => 3 + (width - 6) * i / Math.max(1, values.length - 1)
      const y = (n: number) => span === 1e-9 ? height / 2 : height - 3 - (height - 6) * (n - min) / span
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      values.forEach((value, i) => i ? ctx.lineTo(x(i), y(value)) : ctx.moveTo(x(i), y(value)))
      ctx.stroke()
      ctx.fillStyle = '#FF8A1E'
      ctx.beginPath()
      ctx.arc(x(values.length - 1), y(values.at(-1)!), 2.3, 0, Math.PI * 2)
      ctx.fill()
    }
  } }
}

export function createAsteroidHud(callbacks: AsteroidHudCallbacks, bindings: KeybindingStore = createKeybindings(), viewport?: HTMLElement) {
  const id = 'tw2-hud-' + ++nextId
  const element = el('section', 'tw2-hud')
  bindLocale(element, ['天问二号深空遥测', 'Tianwen-2 deep-space telemetry'], 'aria-label')
  const listeners = new AbortController()
  const { signal } = listeners
  let flight: AsteroidFlight | undefined
  let navTelemetry: AsteroidNavTelemetry | undefined
  let rehearsal: Pick<ReturnType<typeof sampleRehearsalAt>, 'frame' | 'frameIndex'> | undefined
  let latestAlarms: readonly Readonly<TimelineAlarm>[] = []
  let latestAlarmToast: BilingualText | undefined
  let latestAutoWarp: AutoWarpSnapshot | undefined
  let fps = 0, camera = 0, previousTime = -1
  let frame: AsteroidTrajectoryFrame = 'INERTIAL'
  let lastProfile: AsteroidProfileId | undefined
  let availableSpeeds = ASTEROID_PLAYBACK_SPEEDS.TW2_SAMPLING
  let pinnedSpeeds: readonly number[] = availableSpeeds
  let collapsed = false
  const guides: AsteroidGuideVisibility = { trajectory: true, los: true, sun: true, momentum: true, axes: true, site: true }
  const visibility = createHudVisibility(false, renderVisibility, bindings)
  visibility.menu.querySelector('[name="countdown"]')?.parentElement?.remove()
  visibility.menu.querySelector('[name="backdrop"]')?.parentElement?.remove()
  const guidesCheck = el('input')
  guidesCheck.type = 'checkbox'
  guidesCheck.name = 'guides'
  const guidesLabel = el('label')
  guidesLabel.append(guidesCheck, el('span', undefined, ['力学辅助线', 'Mechanics guides']))
  const hudOptions = visibility.menu.querySelector('.ui-top__hud-options')!
  hudOptions.append(guidesLabel)
  guidesCheck.onchange = () => setGuides(guidesCheck.checked)
  const narrow = window.matchMedia?.('(max-width: 720px), (max-height: 540px)').matches ?? false
  const compactDrawer = window.matchMedia?.('(max-width: 720px)')
  const compare = createAsteroidCompareDock(id + '-compare', !narrow)
  const tumble = createAsteroidTumbleInset(id + '-tumble', !narrow)
  const legend = createAsteroidGuidesLegend(id + '-legend', (guide, enabled) => {
    if (guide === 'trajectory') visibility.setVisible('trajectory', enabled)
    else {
      guides[guide] = enabled
      callbacks.onGuideVisibility({ [guide]: enabled })
      syncGuideControls()
    }
  })
  const [compareCheck, tumbleCheck, legendCheck] = ([
    ['compareDock', ['实拍与模型对照', 'Camera & model comparison']],
    ['tumbleInset', ['翻滚状态小窗', 'Tumble inset']],
    ['guidesLegend', ['力学辅助线图例', 'Mechanics guides legend']],
  ] as const).map(([name, label]) => {
    const check = el('input')
    check.type = 'checkbox'
    check.name = name
    check.checked = true
    check.onchange = renderVisibility
    const row = el('label')
    row.append(check, el('span', undefined, label))
    hudOptions.append(row)
    return check
  }) as [HTMLInputElement, HTMLInputElement, HTMLInputElement]
  compareCheck.onchange = () => {
    if (compareCheck.checked && compare.element.open) dismissComparisonOverlays()
    renderVisibility()
  }
  const sidePanels = el('div', 'tw2-side-panels')
  sidePanels.append(compare.element, tumble.element)
  const hiddenCanvases = new Set<Element>()
  const panelObserver = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(entries => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      if (isIntersecting || intersectionRatio > 0) hiddenCanvases.delete(target)
      else hiddenCanvases.add(target)
    }
  }, { root: sidePanels })
  panelObserver?.observe(compare.canvas)
  panelObserver?.observe(tumble.canvas)

  const log = createAsteroidDecisionLogModal(() => flight)
  const spec = createAsteroidSpecModal()
  const restart = createInfoModal('ui-reset-confirm', ['重跑本次飞行？', 'Restart this flight?'], ['重跑选项', 'Restart options'])
  let resetDefaults = false
  const restartCopy = el('p')
  restartCopy.id = restart.element.id + '-description'
  restart.element.setAttribute('aria-describedby', restartCopy.id)
  const restartActions = el('div', 'ui-reset-confirm__actions')
  const accept = button(['确认重跑', 'Confirm restart'], () => {
    restart.close()
    if (resetDefaults && flight) callbacks.onConfigChange(defaultAsteroidSimConfig(flight.config.profile))
    callbacks.onRestart()
  })
  accept.classList.add('ui-reset-confirm__accept')
  restartActions.append(button(['取消', 'Cancel'], restart.close), accept)
  restart.body.append(restartCopy, restartActions)
  function requestRestart(trigger?: HTMLElement, tuning = false) {
    resetDefaults = tuning
    bindLocale(restartCopy, tuning ? ['恢复当前剖面的默认参数并重跑。', 'Restore the current profile defaults and restart.']
      : ['当前飞行进度将丢失。', 'Your current flight progress will be lost.'])
    restart.open(trigger)
  }
  const dialogs = [log, spec, restart]

  const header = el('header', 'ui-top ui-topbar tw2-top')
  const left = el('div', 'ui-top__left tw2-top__mission')
  const back = button(['返回大厅', 'Lobby'], callbacks.onHome, ArrowLeft)
  bindLocale(back, ['返回大厅', 'Lobby'], 'aria-label')
  back.classList.add('ui-top__return')
  const live = el('span', 'ui-top__live tw2-live', 'LIVE')
  const missionName = el('strong', 'tw2-title', 'TIANWEN-2 · 2016 HO3')
  const phase = el('span', 'tw2-phase')
  phase.dataset.phase = ''
  const count = el('span', 'tw2-phase-count')
  const fpsLabel = el('small', 'tw2-fps')
  const status = el('div', 'tw2-top__status')
  status.append(phase, count, fpsLabel)
  left.append(back, live, missionName, status)
  const topActions = el('div', 'ui-top__actions')
  const drawerToggle = button(['工程数据面板', 'Engineering panel'], () => toggle('drawer'), PanelRight, true)
  drawerToggle.classList.add('ui-top__drawer')
  drawerToggle.setAttribute('aria-controls', id + '-drawer')
  const tools = el('details', 'ui-top__tools')
  const toolsTrigger = el('summary', 'ui-button ui-button--icon-only')
  toolsTrigger.append(createIcon(Wrench, { size: 16 }))
  bindLocale(toolsTrigger, ['任务工具', 'Mission tools'], 'aria-label')
  bindLocale(toolsTrigger, ['任务工具', 'Mission tools'], 'title')
  const toolsOptions = el('div', 'ui-top__tools-options')
  const batch = button(['蒙特卡洛打靶', 'Monte Carlo'], () => { tools.open = false; callbacks.onMonteCarlo() }, Crosshair)
  batch.setAttribute('aria-haspopup', 'dialog')
  const logTool = button(['完整决策日志', 'Full decision log'], () => { tools.open = false; log.open(toolsTrigger) }, FileText)
  logTool.setAttribute('aria-keyshortcuts', 'L')
  logTool.setAttribute('aria-haspopup', 'dialog')
  const toolsExports = createAsteroidExportButtons(() => flight)
  toolsExports.classList.add('ui-top__export-options')
  toolsOptions.append(batch, logTool, button(['切换画质', 'Toggle quality'], callbacks.onToggleQuality, Sparkles), toolsExports)
  tools.append(toolsTrigger, toolsOptions)
  const specTrigger = button(['参数说明书', 'Technical dossier'], () => spec.open(specTrigger), FileText, true)
  const disclaimerTrigger = button(['免责声明', 'Disclaimer'], () => callbacks.onDisclaimer(disclaimerTrigger), Info, true)
  specTrigger.setAttribute('aria-haspopup', 'dialog')
  specTrigger.setAttribute('aria-controls', spec.element.id)
  disclaimerTrigger.setAttribute('aria-haspopup', 'dialog')
  topActions.append(drawerToggle, visibility.menu, tools, createLanguageToggle(), specTrigger, disclaimerTrigger)
  const alarmToast = createAlarmToast(callbacks.autoWarp?.onSkipObservation, viewport)
  header.append(left, topActions)

  const guidance = createGuidanceOverlay(() => visibility.setVisible('leftTelemetry', false))
  const nav = el('div', 'tw2-nav')
  nav.dataset.nav = ''
  const navText = el('pre', 'tw2-nav__telemetry')
  const cross = el('i', 'tw2-nav__cross')
  cross.setAttribute('aria-hidden', 'true')
  nav.append(navText, cross)
  let filterState = ''
  function renderNav() {
    const mono = ASTEROID_CAMERAS[camera]![0] === 'NAV_CAMERA'
    nav.hidden = !mono || visibility.clean
    const blur = mono && Boolean(navTelemetry?.nearDefocus)
    const key = mono + '/' + blur
    if (filterState !== key) {
      filterState = key
      callbacks.onNavFilter(mono, blur)
    }
    if (!mono || !navTelemetry || !flight) return
    const n = navTelemetry
    const frame = rehearsal?.frame
    setText(navText, [
      'SEQ ' + (frame?.seq ?? n.frameNumber).toString().padStart(7, '0'), 'FOCUS ' + (frame ? `F${frame.gear}` : n.focusSetting),
      'EXP ' + (frame ? frame.exposureMs.toFixed(3) : n.exposureMs.toFixed(1)) + ' ms', 'RANGE ' + n.rangeToComM.toFixed(2) + ' m',
      'ALT ' + n.surfaceAltitudeM.toFixed(2) + ' m', 'SPIN ' + n.spinRateDegMin.toFixed(2) + ' °/min',
      frame ? formatRehearsalClock(flight.state.t).slice(11) : asteroidClock(flight.state.t),
    ].join('\n'))
  }

  const footer = el('footer', 'ui-broadcast-footer tw2-bottom')
  const rail = el('div', 'ui-overlay-bottom tw2-control-rail')
  const playback = el('div', 'tw2-playback tw2-actions')
  const play = button(['暂停', 'Pause'], callbacks.onTogglePause, Pause, true)
  play.setAttribute('aria-keyshortcuts', 'Space')
  let playState: string | undefined
  const speedSelect = el('select', 'tw2-speed tw2-select')
  speedSelect.dataset.speed = ''
  bindLocale(speedSelect, ['播放倍速', 'Playback speed'], 'aria-label')
  speedSelect.onchange = () => setSpeed(Number(speedSelect.value))
  const speedMenu = el('details', 'tw2-rates')
  const speedSummary = el('summary', 'ui-button')
  const speedReadout = el('span')
  bindLocale(speedSummary, ['展开播放倍速', 'Expand playback speeds'], 'aria-label')
  speedSummary.append(speedReadout, createIcon(ChevronDown, { size: 12 }))
  const moreRates = el('div', 'tw2-rates__more')
  speedMenu.append(speedSummary, moreRates)
  function setSpeed(rate: number) {
    speedMenu.open = false
    callbacks.onConfigChange({ timeScale: rate })
  }
  const speedButtons = SPEEDS.map(rate => button([`${rate}×`, `${rate}×`], () => setSpeed(rate)))
  const quickRates = el('div', 'tw2-rates__quick')
  playback.append(play, quickRates, speedMenu, speedSelect)
  const autoWarp = callbacks.autoWarp && createAutoWarpToggle(callbacks.autoWarp.onToggle)
  if (autoWarp) playback.append(autoWarp.element)

  const cameras = el('div', 'tw2-cameras tw2-actions')
  const cameraGrid = el('div', 'ui-controlhud__cameras')
  const cameraButtons = [cameras, cameraGrid].map(group => ASTEROID_CAMERAS.map(([mode, name], index) => {
    const b = el('button', 'ui-button')
    b.type = 'button'
    if (group === cameras) b.dataset.camera = mode
    b.append(el('kbd', undefined, String(index + 1)), el('span', undefined, name))
    bindLocale(b, [`${name[0]}机位`, `${name[1]} camera`], 'aria-label')
    bindLocale(b, [`${name[0]}（${index + 1}）`, `${name[1]} (${index + 1})`], 'title')
    b.setAttribute('aria-keyshortcuts', String(index + 1))
    b.setAttribute('aria-pressed', String(index === 0))
    b.onclick = () => selectCamera(index)
    group.append(b)
    return b
  }))
  function selectCamera(index: number) {
    if (!ASTEROID_CAMERAS[index]) return
    camera = index
    for (const group of cameraButtons) group.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)))
    callbacks.onCameraChange(ASTEROID_CAMERAS[index]![0])
    renderNav()
  }
  const FRAME_OPTIONS = [
    ['INERTIAL', ['惯性', 'Inertial']],
    ['BODY', ['固连', 'Body fixed']],
  ] as const satisfies ReadonlyArray<readonly [AsteroidTrajectoryFrame, BilingualText]>
  const frameMenus: {
    details: HTMLDetailsElement
    label: HTMLSpanElement
    items: Map<AsteroidTrajectoryFrame, HTMLButtonElement>
  }[] = []
  const trailButtons: HTMLButtonElement[] = []
  const guideButtons: HTMLButtonElement[] = []
  function syncFrameMenus() {
    const active = FRAME_OPTIONS.find(([value]) => value === frame)!
    for (const menu of frameMenus) {
      bindLocale(menu.label, active[1])
      for (const [value, item] of menu.items) item.setAttribute('aria-checked', String(value === frame))
    }
  }
  function createFrameSelect(placement: 'up' | 'up-left' | 'down' = 'down') {
    const details = el('details', 'tw2-frame-menu')
    details.dataset.placement = placement
    const trigger = el('summary', 'ui-button tw2-frame-menu__trigger')
    trigger.id = `${id}-frame-trigger-${frameMenus.length}`
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', 'false')
    bindLocale(trigger, ['轨迹参考系', 'Trajectory frame'], 'aria-label')
    bindLocale(trigger, ['切换轨迹参考系（惯性 / 固连）', 'Switch trajectory frame (Inertial / Body fixed)'], 'title')
    const label = el('span', 'tw2-frame-menu__label')
    trigger.append(label, createIcon(ChevronDown, { size: 12 }))
    const options = el('div', 'tw2-frame-menu__options')
    options.id = `${trigger.id}-options`
    options.setAttribute('role', 'menu')
    options.setAttribute('aria-labelledby', trigger.id)
    trigger.setAttribute('aria-controls', options.id)
    const items = new Map<AsteroidTrajectoryFrame, HTMLButtonElement>()
    function setOpen(open: boolean) {
      details.open = open
      trigger.setAttribute('aria-expanded', String(open))
    }
    function closeMenu() {
      setOpen(false)
      trigger.focus({ preventScroll: true })
    }
    for (const [value, text] of FRAME_OPTIONS) {
      const item = el('button', 'ui-button tw2-frame-menu__item')
      item.type = 'button'
      item.setAttribute('role', 'menuitemradio')
      item.tabIndex = -1
      item.dataset.frame = value
      item.append(createIcon(Check, { size: 13, className: 'tw2-frame-menu__check' }), el('span', undefined, text))
      item.addEventListener('click', event => {
        frame = value
        if (event.detail === 0) closeMenu()
        else {
          setOpen(false)
          if (document.activeElement instanceof HTMLElement && details.contains(document.activeElement)) {
            document.activeElement.blur()
          }
        }
        syncFrameMenus()
        callbacks.onTrajectoryFrame(frame)
      })
      options.append(item)
      items.set(value, item)
    }
    const buttons = [...items.values()]
    trigger.addEventListener('click', event => {
      event.preventDefault()
      setOpen(!details.open)
      if (details.open) buttons[0]!.focus({ preventScroll: true })
    })
    details.addEventListener('toggle', () => trigger.setAttribute('aria-expanded', String(details.open)))
    details.addEventListener('focusout', event => {
      if (details.open && (!(event.relatedTarget instanceof Node) || !details.contains(event.relatedTarget))) setOpen(false)
    })
    details.addEventListener('keydown', event => {
      if (event.key === 'Escape' && details.open) {
        event.preventDefault()
        closeMenu()
        return
      }
      const index = buttons.findIndex(item => item === event.target)
      const last = buttons.length - 1
      let next: number
      switch (event.key) {
        case 'ArrowDown': next = (index + 1) % buttons.length; break
        case 'ArrowUp': next = index <= 0 ? last : index - 1; break
        case 'Home': next = 0; break
        case 'End': next = last; break
        default: return
      }
      event.preventDefault()
      setOpen(true)
      buttons[next]!.focus({ preventScroll: true })
    })
    details.append(trigger, options)
    frameMenus.push({ details, label, items })
    syncFrameMenus()
    return details
  }
  function setGuides(visible: boolean) {
    guides.los = guides.sun = guides.momentum = guides.axes = guides.site = visible
    callbacks.onGuidesVisible(visible)
    syncGuideControls()
  }
  function syncGuideControls() {
    const mechanics = [guides.los, guides.sun, guides.momentum, guides.axes, guides.site]
    guidesCheck.checked = mechanics.some(Boolean)
    guidesCheck.indeterminate = guidesCheck.checked && !mechanics.every(Boolean)
    for (const b of guideButtons) b.setAttribute('aria-pressed', String(guidesCheck.checked))
    legend.update(guides, lastProfile === 'TW2_REHEARSAL_REPLAY')
  }
  function createViewOptions(quality = false, framePlacement: 'up' | 'up-left' | 'down' = 'down') {
    const view = el('div', 'tw2-actions')
    const trail = button(['飞行轨道线', 'Flight trajectory'], () => toggle('trajectory'))
    const guides = button(['力学辅助线', 'Mechanics guides'], () => setGuides(!guidesCheck.checked))
    trailButtons.push(trail)
    guideButtons.push(guides)
    view.append(createFrameSelect(framePlacement), trail, guides)
    if (quality) view.append(button(['切换画质', 'Toggle quality'], callbacks.onToggleQuality))
    return view
  }
  const railRight = el('div', 'tw2-rail-right tw2-actions')
  function dismissComparisonOverlays() {
    visibility.setVisible('controlHud', false)
    visibility.setVisible('leftTelemetry', false)
  }
  const compareToggle = button(['实拍与模型对照', 'Camera & model comparison'], () => {
    const open = Boolean(compare.element.hidden) || !compare.element.open
    compareCheck.checked = open
    compare.element.open = open
    if (open) hiddenCanvases.delete(compare.canvas)
    if (open) dismissComparisonOverlays()
    renderVisibility()
  }, PanelLeft, true)
  compareToggle.setAttribute('aria-controls', compare.element.id)
  const controlToggle = button(['飞行控制', 'Flight controls'], () => toggle('controlHud'), SlidersHorizontal)
  controlToggle.classList.add('tw2-control-toggle')
  bindLocale(controlToggle, ['飞行控制', 'Flight controls'], 'aria-label')
  controlToggle.setAttribute('aria-keyshortcuts', 'F')
  controlToggle.setAttribute('aria-controls', id + '-flight-control')
  const collapse = button(['折叠底部仪表', 'Collapse instruments'], () => {
    collapsed = !collapsed
    renderVisibility()
  }, ChevronDown, true)
  collapse.setAttribute('aria-controls', id + '-instruments')
  railRight.append(cameras, createFrameSelect('up'), compareToggle, controlToggle, collapse)
  rail.append(playback, railRight)

  const strip = el('div', 'ui-arcbar tw2-broadcast-strip')
  const instrumentBlock = el('div', 'tw2-instrument-block')
  instrumentBlock.id = id + '-instruments'
  const instruments = createAsteroidInstruments()
  const readouts = createMainReadings()
  instrumentBlock.append(instruments.element, readouts.element)
  const arc = createAsteroidEventArc(callbacks.onRewind)
  let timeline: ReturnType<typeof createAsteroidRehearsalTimeline> | undefined
  strip.append(arc.element, instrumentBlock)
  const corner = el('div', 'ui-corner-hud tw2-corner')
  bindLocale(corner, ['极简角标', 'Minimal corner HUD'], 'aria-label')
  const cornerTelemetry = el('div', 'ui-corner-hud__telemetry')
  const cornerMission = el('div', 'ui-corner-hud__mission')
  const cornerTime = el('time', 'ui-corner-hud__clock')
  const cornerPhase = el('span', 'ui-corner-hud__phase')
  const cornerReadouts = createMainReadings()
  const mini = createAsteroidInstruments(true)
  cornerMission.append(cornerTime, cornerPhase)
  cornerTelemetry.append(cornerMission, cornerReadouts.element)
  corner.append(cornerTelemetry, mini.element)
  footer.append(rail, strip, corner, alarmToast.element)

  const control = createAsteroidControlHud(id + '-flight-control', callbacks, requestRestart,
    () => visibility.setVisible('controlHud', false), cameraGrid, createViewOptions(false, 'up-left'))
  const drawer = createAsteroidEngineering(id + '-drawer', callbacks, () => flight,
    () => { visibility.setVisible('drawer', false); drawerToggle.focus() }, log.open, trigger => requestRestart(trigger, true),
    createViewOptions(true, 'down'))

  const result = el('section', 'tw2-result')
  result.dataset.result = ''
  const verdict = el('h2')
  verdict.setAttribute('role', 'status')
  const results = el('div', 'tw2-result-values')
  const touchdown = reading(results, ['触地速度', 'Touchdown speed'], 'm/s')
  const side = reading(results, ['触地侧滑', 'Contact slip'], 'cm/s')
  const tilt = reading(results, ['触地倾角', 'Contact tilt'], '°')
  const collected = reading(results, ['采样量', 'Sample mass'], 'g')
  const clearance = reading(results, ['太阳翼最小净空', 'Minimum wing clearance'], 'm')
  const peakCompression = reading(results, ['最大压缩', 'Peak compression'], 'cm')
  const duration = reading(results, ['接触历时', 'Contact duration'], 's')
  const siteError = reading(results, ['采样点误差', 'Site error'], 'm')
  const resultActions = el('div', 'tw2-actions')
  const resultLog = button(['展开决策日志', 'Open decision log'], () => log.open(resultLog))
  resultLog.setAttribute('aria-haspopup', 'dialog')
  resultActions.append(button(['重新模拟', 'Run again'], callbacks.onRestart), button(['回退复盘', 'Review approach'], () => {
    if (flight?.outcome) callbacks.onRewind(Math.max(0, (flight.outcome.touchdown?.t ?? flight.outcome.durationS) - 10))
  }), button(['返回大厅', 'Lobby'], callbacks.onHome), resultLog)
  result.append(verdict, results, resultActions)

  const cleanControls = el('div', 'ui-clean-controls')
  bindLocale(cleanControls, ['纯净画面', 'Clean view'], 'aria-label')
  cleanControls.setAttribute('role', 'group')
  const cornerToggle = button(['角标', 'Corner HUD'], () => toggle('cornerOverlay'))
  const restore = button(['恢复 HUD', 'Restore HUD'], () => {
    visibility.setClean(false)
    if (!header.hidden) visibility.trigger.focus({ preventScroll: true })
  })
  cleanControls.append(cornerToggle, restore)
  const menus = [visibility.menu, tools, speedMenu, ...frameMenus.map(m => m.details)]
  let hideTimer: number | undefined
  let pointerInHotspot = false
  function revealControls(reveal: boolean) {
    window.clearTimeout(hideTimer)
    cleanControls.dataset.revealed = String(reveal)
    cleanControls.toggleAttribute('inert', !reveal)
  }
  function scheduleHide() {
    window.clearTimeout(hideTimer)
    if (!visibility.clean || cleanControls.dataset.revealed !== 'true' || pointerInHotspot ||
        cleanControls.contains(document.activeElement) || cleanControls.matches(':hover')) return
    hideTimer = window.setTimeout(() => revealControls(false), 3000)
  }
  window.addEventListener('pointermove', event => {
    if (!visibility.clean || element.hidden || event.pointerType !== 'mouse') return
    const inside = event.clientX >= window.innerWidth - 220 && event.clientY <= 88
    if (inside === pointerInHotspot) return
    pointerInHotspot = inside
    if (inside) revealControls(true)
    else scheduleHide()
  }, { signal })
  window.addEventListener('pointerout', event => {
    if (event.pointerType !== 'mouse' || event.relatedTarget !== null) return
    pointerInHotspot = false
    scheduleHide()
  }, { signal })
  cleanControls.addEventListener('pointerleave', scheduleHide, { signal })
  cleanControls.addEventListener('focusout', () => queueMicrotask(scheduleHide), { signal })
  let tap: PointerEvent | undefined
  viewport?.addEventListener('pointerdown', event => {
    tap = visibility.clean && event.pointerType === 'touch' && event.isPrimary ? event : undefined
  }, { signal })
  viewport?.addEventListener('pointercancel', () => { tap = undefined }, { signal })
  viewport?.addEventListener('pointerup', event => {
    if (tap?.pointerId !== event.pointerId) return
    if (event.timeStamp - tap.timeStamp <= 350 && Math.hypot(event.clientX - tap.clientX, event.clientY - tap.clientY) < 10) {
      revealControls(cleanControls.dataset.revealed !== 'true')
      scheduleHide()
    }
    tap = undefined
  }, { signal })
  for (const menu of menus) menu.addEventListener('toggle', () => {
    if (menu.open) for (const other of menus) if (other !== menu) other.open = false
  }, { signal })
  document.addEventListener('pointerdown', event => {
    if (!(event.target instanceof Node)) return
    for (const menu of menus) if (!menu.contains(event.target)) menu.open = false
  }, { signal })

  element.append(header, nav, legend.element, sidePanels, footer, guidance.element, control.element, drawer.element, result, cleanControls, visibility.hint,
    ...dialogs.map(dialog => dialog.element))
  let lastFooterHeight = 0
  function syncFooterHeight(triggerRefresh = false) {
    if (element.hidden) return
    const height = Math.ceil(footer.getBoundingClientRect().height)
    if (height <= 0 || height === lastFooterHeight) return
    lastFooterHeight = height
    element.style.setProperty('--tw2-footer', height + 'px')
    if (triggerRefresh && !element.hidden) refresh(true)
  }
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
    requestAnimationFrame(() => syncFooterHeight(true))
  })
  resize?.observe(footer)
  compactDrawer?.addEventListener?.('change', renderVisibility, { signal })
  compare.element.addEventListener('toggle', () => {
    if (compare.element.open) hiddenCanvases.delete(compare.canvas)
    refresh()
  }, { signal })
  tumble.element.addEventListener('toggle', () => {
    if (tumble.element.open) hiddenCanvases.delete(tumble.canvas)
    refresh()
  }, { signal })
  let trailVisible: boolean | undefined
  let wasClean = false
  let hadOutcome = false
  function toggle(module: Parameters<typeof visibility.setVisible>[0]) {
    visibility.setVisible(module, !visibility.isVisible(module))
  }
  function syncSidePanels() {
    const blocked = element.hidden || visibility.clean || !guidance.element.hidden || !control.element.hidden || !result.hidden ||
      (compactDrawer?.matches && !drawer.element.hidden)
    if (!blocked && compareCheck.checked && compare.element.hidden) hiddenCanvases.delete(compare.canvas)
    if (!blocked && tumbleCheck.checked && tumble.element.hidden) hiddenCanvases.delete(tumble.canvas)
    compare.element.hidden = blocked || !compareCheck.checked
    tumble.element.hidden = blocked || !tumbleCheck.checked
    sidePanels.hidden = compare.element.hidden && tumble.element.hidden
    const compareVisible = !compare.element.hidden && compare.element.open
    const pressed = String(compareVisible)
    if (compareToggle.getAttribute('aria-pressed') !== pressed) compareToggle.setAttribute('aria-pressed', pressed)
    if (!compareVisible) compare.setActive(false)
    return compareVisible
  }

  function renderVisibility() {
    const clean = visibility.clean
    header.hidden = !visibility.isVisible('topBar')
    guidance.element.hidden = !visibility.isVisible('leftTelemetry')
    control.setOpen(visibility.isVisible('controlHud'))
    rail.hidden = !visibility.isVisible('bottomControls')
    strip.hidden = !visibility.isVisible('eventArc')
    instrumentBlock.hidden = collapsed
    drawer.element.hidden = !visibility.isVisible('drawer')
    legend.element.hidden = clean || !legendCheck.checked || !drawer.element.hidden
    element.dataset.drawer = drawer.element.hidden ? 'closed' : 'open'
    element.dataset.topbar = header.hidden ? 'hidden' : 'visible'
    element.dataset.clean = String(clean)
    corner.hidden = !visibility.isVisible('cornerOverlay')
    alarmToast.element.hidden = !visibility.isVisible('notifications')
    cleanControls.hidden = !clean
    if (!clean) {
      pointerInHotspot = false
      revealControls(false)
    } else {
      for (const menu of menus) menu.open = false
      if (!wasClean) {
        revealControls(true)
        scheduleHide()
      }
    }
    wasClean = clean
    if (strip.hidden) arc.closePopover()
    if (rail.hidden) speedMenu.open = false
    if (header.hidden) visibility.menu.open = tools.open = false
    cornerToggle.setAttribute('aria-pressed', String(!corner.hidden))
    for (const attr of ['aria-pressed', 'aria-expanded']) {
      drawerToggle.setAttribute(attr, String(!drawer.element.hidden))
      controlToggle.setAttribute(attr, String(!control.element.hidden))
    }
    collapse.setAttribute('aria-expanded', String(!collapsed))
    const collapseCopy: BilingualText = collapsed ? ['展开底部仪表', 'Expand instruments'] : ['折叠底部仪表', 'Collapse instruments']
    bindLocale(collapse, collapseCopy, 'aria-label')
    bindLocale(collapse, collapseCopy, 'title')
    collapse.replaceChildren(createIcon(collapsed ? ChevronUp : ChevronDown, { size: 16 }))
    const trajectory = visibility.isVisible('trajectory')
    if (trailVisible !== undefined && trajectory !== trailVisible) callbacks.onTrajectoryVisible(trajectory)
    trailVisible = trajectory
    guides.trajectory = trajectory
    for (const b of trailButtons) b.setAttribute('aria-pressed', String(trajectory))
    syncGuideControls()
    refresh(true)
    requestAnimationFrame(() => syncFooterHeight(false))
  }

  function refresh(force = false) {
    if (!flight) { syncSidePanels(); return }
    const { state, config, paused, outcome, telemetry, command } = flight
    const t = state.t
    const events = telemetry.events()
    const nominal = ASTEROID_PROFILES[config.profile]
    const stage = nominal.indexOf(state.phase)
    const replay = config.profile === 'TW2_REHEARSAL_REPLAY'
    const phaseCopy = replay && events[stage] ? bi(events[stage].label, events[stage].labelEn) : bi(...ASTEROID_PHASES[state.phase])
    setText(phase, phaseCopy)
    const path = stage < 0 || events.some(event => event.phase === 'ABORT_ASCENT')
      ? asteroidTimeline(config.profile, state.phase, t, command.debug.tGo, events).map(node => node.phase) : nominal
    setText(count, `PHASE ${path.indexOf(state.phase) + 1}/${path.length}`)
    setText(fpsLabel, Math.round(fps) + ' FPS')
    live.dataset.paused = String(paused || !!outcome)
    const nextPlay = outcome ? 'stop' : paused ? 'play' : 'pause'
    if (nextPlay !== playState) {
      playState = nextPlay
      play.replaceChildren(createIcon(outcome ? Square : paused ? Play : Pause, { size: 16 }))
      const copy: BilingualText = outcome ? ['已结束', 'Stopped'] : paused ? ['开始', 'Play'] : ['暂停', 'Pause']
      bindLocale(play, copy, 'aria-label')
      bindLocale(play, copy, 'title')
    }
    play.disabled = Boolean(outcome)
    if (config.profile !== lastProfile) {
      lastProfile = config.profile
      if (replay && !narrow) compare.element.open = true
      availableSpeeds = ASTEROID_PLAYBACK_SPEEDS[config.profile]
      pinnedSpeeds = PINNED_SPEEDS[config.profile] ?? availableSpeeds
      speedSelect.replaceChildren(...availableSpeeds.map(rate => new Option(`${rate}×`, String(rate))))
      const quickButtons = pinnedSpeeds.map(rate => speedButtons[SPEEDS.indexOf(rate as typeof SPEEDS[number])]!)
      const extraButtons = availableSpeeds.filter(rate => !pinnedSpeeds.includes(rate))
        .map(rate => speedButtons[SPEEDS.indexOf(rate as typeof SPEEDS[number])]!)
      quickRates.replaceChildren(...quickButtons)
      moreRates.replaceChildren(...extraButtons)
      speedMenu.hidden = extraButtons.length === 0
      batch.disabled = replay
      bindLocale(batch, replay ? ['复盘使用固定反演轨迹，蒙特卡洛仅用于物理仿真', 'Replay uses a fixed trajectory. Monte Carlo is available in physics simulations.']
        : ['蒙特卡洛打靶', 'Monte Carlo'], 'title')
      arc.element.hidden = replay
      if (replay && !timeline) {
        timeline = createAsteroidRehearsalTimeline(callbacks.onSeek)
        strip.insertBefore(timeline.element, instrumentBlock)
      }
      if (timeline) timeline.element.hidden = !replay
      syncGuideControls()
    }
    setText(live, replay ? bi('复盘', 'REPLAY') : 'LIVE')
    const rate = String(config.timeScale)
    if (speedSelect.value !== rate) {
      speedSelect.querySelector('[data-current-rate]')?.remove()
      if (!availableSpeeds.includes(config.timeScale)) {
        const option = new Option(rate + '×', rate)
        option.dataset.currentRate = ''
        speedSelect.prepend(option)
      }
      speedSelect.value = rate
    }
    const inMore = !pinnedSpeeds.includes(config.timeScale)
    setText(speedReadout, inMore ? rate + '×' : bi('更多', 'More'))
    speedSummary.dataset.active = String(inMore)
    speedButtons.forEach((b, i) => {
      const selected = String(SPEEDS[i] === config.timeScale)
      if (b.getAttribute('aria-pressed') !== selected) b.setAttribute('aria-pressed', selected)
    })
    if (!control.element.hidden || force) control.update(flight)
    if (!guidance.element.hidden) guidance.update(flight, force)
    if (!strip.hidden) {
      if (replay) timeline?.update(t, state.phase)
      else arc.update(config.profile, state.phase, t, command.debug.tGo, events)
      if (!collapsed) { instruments.update(flight); readouts.update(flight) }
    }
    if (!corner.hidden) {
      if (replay) {
        const footageTime = formatRehearsalClock(t)
        setText(cornerTime, footageTime.slice(11))
        cornerTime.dateTime = footageTime.replace(' ', 'T')
      } else {
        setText(cornerTime, asteroidClock(t))
        cornerTime.removeAttribute('datetime')
      }
      setText(cornerPhase, phaseCopy)
      mini.update(flight)
      cornerReadouts.update(flight)
    }
    const hasOutcome = Boolean(outcome && !replay)
    const outcomeArrived = hasOutcome && !hadOutcome
    hadOutcome = hasOutcome
    result.hidden = !hasOutcome || visibility.clean
    if (outcomeArrived) visibility.setVisible('controlHud', false)
    if (outcome && !replay) {
      result.dataset.verdict = outcome.verdict
      const [zh, en] = ASTEROID_VERDICT_LABELS[outcome.verdict]
      setText(verdict, bi(zh, en))
      const td = outcome.touchdown
      setText(touchdown.value, td ? numberText(td.normalSpeedMs, 3) : '—')
      setText(side.value, td ? numberText(td.lateralSlipMs * 100, 2) : '—')
      setText(tilt.value, td ? numberText(td.tiltAngleDeg, 2) : '—')
      setText(siteError.value, td ? numberText(td.siteErrorM, 2) : '—')
      setText(collected.value, numberText(outcome.sampleMassG, 1))
      setText(clearance.value, numberText(outcome.minSolarArrayClearanceM, 2))
      setText(peakCompression.value, numberText(outcome.maxBoomCompressionM * 100, 1))
      setText(duration.value, numberText(outcome.contactDurationS, 1))
    } else delete result.dataset.verdict
    if (syncSidePanels()) {
      let contactTime: number | undefined
      if (config.profile === 'TW2_SAMPLING') {
        const start = events.find(event => event.phase === 'SAMPLING_CONTACT')
        const finish = start && events.find(event => event.t > start.t && event.phase !== 'SAMPLING_CONTACT')
        contactTime = start ? Math.max(0, (finish?.t ?? t) - start.t) : 0
      }
      compare.update(replay ? rehearsal : findClosestRehearsalFrame(state.phase,
        flight.derived.rangeToComM, flight.derived.surfaceAltitudeM), contactTime)
      compare.setActive(true)
    }
    if (!tumble.element.hidden && tumble.element.open) tumble.update(flight.derived.asteroid.spinRateDegMin)
    renderNav()
    autoWarp?.update(latestAutoWarp)
    alarmToast.update(latestAlarmToast, latestAutoWarp)
    drawer.update(force || (!replay && t < previousTime), latestAlarms, latestAutoWarp)
    log.update(force)
    previousTime = t
  }

  function closeTransient() {
    const opened = dialogs.find(dialog => dialog.element.open)
    if (opened) { opened.close(); return true }
    const menu = menus.find(menu => menu.open)
    if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); return true }
    if (arc.popoverOpen) { arc.closePopover(true); return true }
    return false
  }

  const unbind = onLocaleChange(() => { refreshLocalized(element); visibility.refreshLocale(); compare.refreshLocale(); drawer.refreshLocale(); refresh(true) })
  result.hidden = nav.hidden = true
  renderVisibility()
  return {
    element, selectCamera, closeTransient,
    handleShortcut(action: KeyboardAction): boolean {
      if (action === 'toggleCleanView') { visibility.setClean(!visibility.clean); return true }
      if (visibility.handleShortcut(action, false)) return true
      const cameraIndex = CAM_ACTIONS.indexOf(action)
      if (cameraIndex >= 0) selectCamera(cameraIndex)
      else switch (action) {
        case 'togglePause': if (!flight?.outcome) callbacks.onTogglePause(); break
        case 'step': if (!flight?.outcome) callbacks.onStep(); break
        case 'resetFlight': requestRestart(); break
        case 'resetView':
        case 'resetViewAlt': callbacks.onResetView(); break
        case 'nextCamera': selectCamera((camera + 1) % ASTEROID_CAMERAS.length); break
        case 'prevCamera': selectCamera((camera + ASTEROID_CAMERAS.length - 1) % ASTEROID_CAMERAS.length); break
        case 'toggleDecisionLog': if (log.element.open) log.close(); else log.open(); break
        case 'speedDown':
        case 'speedUp': {
          if (!flight) break
          const rate = flight.config.timeScale
          const available = availableSpeeds
          const target = action === 'speedUp' ? available.find(n => n > rate) : available.filter(n => n < rate).at(-1)
          if (target !== undefined || latestAutoWarp?.config.enabled) setSpeed(target ?? rate)
          break
        }
        default: return false
      }
      return true
    },
    setFlightVisible(visible: boolean) {
      element.hidden = !visible
      if (!visible) lastProfile = undefined
      else requestAnimationFrame(() => syncFooterHeight(false))
      syncSidePanels()
    },
    update(snapshot: AsteroidFlight, frameRate: number, telemetry: AsteroidNavTelemetry, frame?: typeof rehearsal,
      alarms: readonly Readonly<TimelineAlarm>[] = latestAlarms, toast?: BilingualText, warp?: AutoWarpSnapshot) {
      flight = snapshot
      fps = frameRate
      navTelemetry = telemetry
      rehearsal = frame
      latestAlarms = alarms
      latestAlarmToast = toast
      latestAutoWarp = warp
      refresh()
    },
    get modelViewCanvas() {
      if (!compare.element.hidden && compare.element.open &&
          !hiddenCanvases.has(compare.canvas)) return compare.canvas
    },
    get tumbleView() {
      if (!tumble.element.hidden && tumble.element.open &&
          !hiddenCanvases.has(tumble.canvas)) return tumble
    },
    clearTransient() {
      for (const dialog of dialogs) dialog.close()
      for (const menu of menus) menu.open = false
      arc.closePopover()
      revealControls(false)
      latestAlarmToast = undefined
      latestAutoWarp = undefined
      alarmToast.update()
      previousTime = -1
    },
    dispose() {
      resize?.disconnect()
      panelObserver?.disconnect()
      listeners.abort()
      window.clearTimeout(hideTimer)
      unbind()
      visibility.dispose()
      compare.dispose()
      arc.dispose()
      for (const dialog of dialogs) dialog.dispose()
      callbacks.onNavFilter(false, false)
      flight = undefined
      navTelemetry = undefined
      element.remove()
    },
  }
}
