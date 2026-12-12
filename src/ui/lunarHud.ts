import { createKeybindings, type KeybindingStore, type KeyboardAction } from '@/app/keybindings'
import { LUNAR_FULL_DESCENT } from '@/core/lunar/lunarConstants'
import type { LunarProfileId, LunarRenderFrame, LunarSimConfig } from '@/core/lunar/types'
import { RAD } from '@/core/math'
import { type BilingualText, bi, onLocaleChange } from '@/i18n'
import type { TimelineAlarm } from '@/sim/alarmClock'
import type { AutoWarpSnapshot } from '@/sim/autoWarp'
import { LUNAR_OUTCOME_LABELS, LUNAR_PHASE_LABELS, lunarMotion, type LunarSimulation } from '@/sim/lunarSimulation'
import { LUNAR_RATES } from '@/sim/lunarWarp'
import { broadcastButton as button, clockText, reading, numberText } from './broadcastUi'
import { bindLocale, createLanguageToggle, el, refreshLocalized, setText } from './localizedDom'
import { createIcon, ArrowLeft, ChevronDown, ChevronUp, Crosshair, FileText, Info, PanelLeft, PanelRight,
  Pause, Play, SlidersHorizontal, Sparkles, Square, Wrench, X } from './icons'
import { createHudVisibility } from './hudVisibility'
import { createInfoModal } from './infoModal'
import { createAlarmToast, createAutoWarpToggle } from './autoWarpControls'
import { createLunarSparklines } from './lunarCharts'
import { createLunarControlHud } from './lunarControlHud'
import { createLunarDecisionLogModal, createLunarExportButtons } from './lunarDecisionLogModal'
import { createLunarEngineering } from './lunarEngineering'
import { createLunarEventArc, lunarTimeline } from './lunarEventArc'
import { createLunarHazardDock } from './lunarHazardDock'
import { createLunarInstruments, createLunarReadings } from './lunarInstruments'
import { LUNAR_STRATEGY_LABELS } from './lunarLabels'
import { createLunarSpecModal } from './lunarSpecModal'
import type { LunarHudCallbacks } from './lunarUi'
import { attachTooltip } from './tooltip'
import './asteroidHud.css'
import './lunarHud.css'

export type { LunarHudCallbacks } from './lunarUi'

const CAMERAS = [
  ['FOLLOW', ['追踪', 'Follow']], ['LCAM', ['降落相机 LCAM', 'LCAM']], ['HEATMAP', ['热力俯瞰', 'Hazards']],
  ['SURFACE', ['月面仰拍', 'Surface']], ['ORBIT', ['环绕', 'Orbit']], ['SPLIT', ['分屏', 'Split']],
] as const
const PINNED_SPEEDS = [1, 2, 4, 16, 64]
const CAM_ACTIONS: readonly KeyboardAction[] = ['cameraChase', 'cameraOnboard', 'cameraPad', 'cameraOrbit', 'cameraSplit', 'cameraTower']
let nextId = 0

function createGuidanceOverlay(onClose: () => void) {
  const element = el('aside', 'ui-overlay-left lunar-guidance')
  const header = el('header', 'ui-overlay-left__header')
  const close = button(['关闭制导遥测', 'Close guidance telemetry'], onClose, X, true)
  close.classList.add('ui-overlay-left__close')
  header.append(el('h2', undefined, ['制导遥测', 'Guidance']), close)
  const body = el('div', 'ui-readouts-left')
  const rows = el('div', 'tw2-guidance__metrics')
  const strategy = reading(rows, ['避障算法', 'Strategy'], '')
  const position = reading(rows, ['水平目标误差', 'Target error'], 'm')
  const speed = reading(rows, ['水平速度误差', 'Horizontal speed error'], 'm/s')
  const slope = reading(rows, ['下方坡度', 'Slope below'], '°')
  const roughness = reading(rows, ['粗糙度', 'Roughness'], 'm')
  const radius = reading(rows, ['可达半径', 'Reach'], 'm')
  const fuel = reading(rows, ['剩余推进剂', 'Propellant'], 'kg')
  const sparks = createLunarSparklines()
  body.append(rows, sparks.element)
  element.append(header, body)
  return { element, update(flight: LunarSimulation, frame: LunarRenderFrame, horizontalSpeed: number, force: boolean) {
    const { config, state, selection, telemetry, surfaceBelow } = flight
    const { x, y } = state.position
    const target = frame.target ?? frame.coarseTarget ?? (frame.profile ? LUNAR_FULL_DESCENT.coarseAim : { x: 0, y: 0 })
    setText(strategy.value, bi(...LUNAR_STRATEGY_LABELS[config.strategy]))
    setText(position.value, numberText(Math.hypot(target.x - x, target.y - y), 2))
    setText(speed.value, numberText(horizontalSpeed, 2))
    setText(slope.value, surfaceBelow ? numberText(surfaceBelow.slopeRad * RAD, 1) : '—')
    setText(roughness.value, surfaceBelow ? numberText(surfaceBelow.roughnessM, 3) : '—')
    setText(radius.value, selection?.reachableRadiusM === undefined ? '—' : numberText(selection.reachableRadiusM, 1))
    setText(fuel.value, numberText(state.propellantKg, 1))
    sparks.update(telemetry, force)
  } }
}

export function createLunarHud(callbacks: LunarHudCallbacks, bindings: KeybindingStore = createKeybindings(), viewport?: HTMLElement) {
  const id = 'lunar-hud-' + ++nextId
  const element = el('section', 'lunar-hud')
  bindLocale(element, ['嫦娥四号飞行直播', 'Chang’e-4 flight display'], 'aria-label')
  const listeners = new AbortController()
  const { signal } = listeners
  let flight: LunarSimulation | undefined
  let frame: LunarRenderFrame
  let latestAlarms: readonly TimelineAlarm[] = []
  let latestAlarmToast: BilingualText | undefined
  let latestAutoWarp: AutoWarpSnapshot | undefined
  let fps = 0, camera = 0, previousTime = -1
  let lastProfile: LunarProfileId | undefined
  let availableSpeeds: readonly number[] = []
  let collapsed = false
  const visibility = createHudVisibility(false, renderVisibility, bindings)
  visibility.menu.querySelector('[name="countdown"]')?.parentElement?.remove()
  visibility.menu.querySelector('[name="backdrop"]')?.parentElement?.remove()
  const hudOptions = visibility.menu.querySelector('.ui-top__hud-options')!
  function option(name: string, label: BilingualText) {
    const check = el('input')
    check.type = 'checkbox'
    check.name = name
    check.checked = true
    check.onchange = renderVisibility
    const row = el('label')
    row.append(check, el('span', undefined, label))
    hudOptions.append(row)
    return check
  }
  const dockLabel = ['避障监视小窗', 'Hazard monitor'] as const
  const hdaLabel = ['避障 3D 辅助层', '3D hazard overlay'] as const
  const dockCheck = option('hazardDock', dockLabel)
  const hdaCheck = option('hdaOverlay', hdaLabel)
  const compact = window.matchMedia?.('(max-width: 720px)')
  const singlePanel = window.matchMedia?.('(max-width: 980px)')
  const narrow = window.matchMedia?.('(max-width: 720px), (max-height: 540px)')
  const dock = createLunarHazardDock(id + '-dock', !narrow?.matches, () => {
    visibility.setVisible('drawer', true)
    drawer.openAnalysis()
  })
  const sidePanels = el('div', 'tw2-side-panels lunar-side-panels')
  sidePanels.append(dock.element)
  const log = createLunarDecisionLogModal(() => flight)
  const spec = createLunarSpecModal()
  const restart = createInfoModal('ui-reset-confirm', ['重跑本次飞行？', 'Restart this flight?'], ['重跑选项', 'Restart options'])
  let restartConfig: LunarSimConfig | undefined
  const restartCopy = el('p')
  restartCopy.id = restart.element.id + '-description'
  restart.element.setAttribute('aria-describedby', restartCopy.id)
  const restartActions = el('div', 'ui-reset-confirm__actions')
  const accept = button(['确认重跑', 'Confirm restart'], () => {
    restart.close()
    callbacks.onRestart(restartConfig)
  })
  accept.classList.add('ui-reset-confirm__accept')
  restartActions.append(button(['取消', 'Cancel'], restart.close), accept)
  restart.body.append(restartCopy, restartActions)
  function requestRestart(trigger?: HTMLElement, config?: LunarSimConfig, defaults = false) {
    restartConfig = config
    bindLocale(restartCopy, defaults ? ['恢复当前剖面的默认参数并重跑。', 'Restore the current profile defaults and restart.']
      : config ? ['应用修改后的参数并重跑。', 'Apply the edited parameters and restart.']
      : ['当前飞行进度将丢失。', 'Your current flight progress will be lost.'])
    restart.open(trigger)
  }
  const dialogs = [log, spec, restart]

  const header = el('header', 'ui-top ui-topbar lunar-top tw2-top')
  const left = el('div', 'ui-top__left tw2-top__mission')
  const back = button(['返回大厅', 'Lobby'], callbacks.onHome, ArrowLeft)
  bindLocale(back, ['返回大厅', 'Lobby'], 'aria-label')
  back.classList.add('ui-top__return')
  const live = el('span', 'ui-top__live tw2-live', 'LIVE')
  const missionName = el('strong', 'tw2-title lunar-title', "CHANG'E-4 · VON KÁRMÁN")
  const phase = el('span', 'tw2-phase lunar-phase')
  phase.dataset.phase = ''
  const count = el('span', 'tw2-phase-count')
  const fpsLabel = el('small', 'tw2-fps')
  const status = el('div', 'tw2-top__status lunar-status')
  status.append(phase, count, fpsLabel)
  left.append(back, live, missionName, status)
  const topActions = el('div', 'ui-top__actions')
  const drawerToggle = button(['工程数据面板', 'Engineering panel'], () => toggle('drawer'), PanelRight, true)
  drawerToggle.classList.add('ui-top__drawer')
  drawerToggle.setAttribute('aria-controls', id + '-drawer')
  drawerToggle.setAttribute('aria-keyshortcuts', 'E')
  attachTooltip(drawerToggle, ['工程数据面板', 'Engineering panel'], { shortcut: 'E' })
  const tools = el('details', 'ui-top__tools')
  const toolsTrigger = el('summary', 'ui-button ui-button--icon-only')
  toolsTrigger.append(createIcon(Wrench, { size: 16 }))
  bindLocale(toolsTrigger, ['任务工具', 'Mission tools'], 'aria-label')
  bindLocale(toolsTrigger, ['任务工具', 'Mission tools'], 'title')
  const toolsOptions = el('div', 'ui-top__tools-options')
  const place = button(['布放月面障碍', 'Place lunar obstacles'], () => {
    tools.open = false
    callbacks.onObstacleEditor(toolsTrigger)
  })
  place.setAttribute('aria-haspopup', 'dialog')
  const batch = button(['蒙特卡洛打靶', 'Monte Carlo'], () => { tools.open = false; callbacks.onMonteCarlo(toolsTrigger) }, Crosshair)
  batch.setAttribute('aria-haspopup', 'dialog')
  const logTool = button(['完整决策日志', 'Full decision log'], () => { tools.open = false; log.open(toolsTrigger) }, FileText)
  logTool.setAttribute('aria-keyshortcuts', 'L')
  logTool.setAttribute('aria-haspopup', 'dialog')
  const toolsExports = createLunarExportButtons(() => flight)
  toolsExports.classList.add('ui-top__export-options')
  toolsOptions.append(place, batch, logTool, button(['切换画质', 'Toggle quality'], callbacks.onToggleQuality, Sparkles), toolsExports)
  tools.append(toolsTrigger, toolsOptions)
  const specTrigger = button(['参数说明书', 'Technical dossier'], () => spec.open(specTrigger), FileText, true)
  const disclaimerTrigger = button(['免责声明', 'Disclaimer'], () => callbacks.onDisclaimer(disclaimerTrigger), Info, true)
  specTrigger.setAttribute('aria-haspopup', 'dialog')
  specTrigger.setAttribute('aria-controls', spec.element.id)
  disclaimerTrigger.setAttribute('aria-haspopup', 'dialog')
  topActions.append(drawerToggle, visibility.menu, tools, createLanguageToggle(), specTrigger, disclaimerTrigger)
  const alarmToast = createAlarmToast(callbacks.autoWarp.onSkipObservation, viewport)
  header.append(left, topActions)

  const guidance = createGuidanceOverlay(() => visibility.setVisible('leftTelemetry', false))

  const footer = el('footer', 'ui-broadcast-footer lunar-bottom')
  const rail = el('div', 'ui-overlay-bottom tw2-control-rail lunar-control-rail')
  const playback = el('div', 'tw2-playback tw2-actions lunar-playback')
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
    callbacks.onSpeed(rate)
  }
  const speedButtons = new Map<number, HTMLButtonElement>()
  const quickRates = el('div', 'tw2-rates__quick')
  playback.append(play, quickRates, speedMenu, speedSelect)
  const autoWarp = createAutoWarpToggle(callbacks.autoWarp.onToggle)
  playback.append(autoWarp.element)

  const cameras = el('div', 'tw2-cameras tw2-actions lunar-cameras')
  const cameraGrid = el('div', 'ui-controlhud__cameras')
  const cameraButtons = [cameras, cameraGrid].map(group => CAMERAS.map(([mode, name], index) => {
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
    if (!CAMERAS[index]) return
    camera = index
    for (const group of cameraButtons) group.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)))
    callbacks.onCameraChange(CAMERAS[index]![0])
  }
  const viewButtons: { trail: HTMLButtonElement; hda: HTMLButtonElement }[] = []
  function createViewOptions(engineering: boolean) {
    const view = el('div', 'tw2-actions')
    const trail = button(['飞行轨道线', 'Flight trajectory'], () => toggle('trajectory'))
    const hda = button(hdaLabel, () => hdaCheck.click())
    viewButtons.push({ trail, hda })
    view.append(trail, hda)
    if (engineering) view.append(button(['切换画质', 'Toggle quality'], callbacks.onToggleQuality))
    else {
      const obstacle = button(['布放月面障碍', 'Place lunar obstacles'], () => callbacks.onObstacleEditor(obstacle))
      obstacle.setAttribute('aria-haspopup', 'dialog')
      view.append(obstacle)
    }
    return view
  }
  const railRight = el('div', 'tw2-rail-right tw2-actions')
  const dockToggle = button(dockLabel, () => {
    const open = Boolean(dock.element.hidden) || !dock.element.open
    dockCheck.checked = dock.element.open = open
    if (open) {
      visibility.setVisible('controlHud', false)
      visibility.setVisible('leftTelemetry', false)
    }
    renderVisibility()
  }, PanelLeft, true)
  dockToggle.setAttribute('aria-controls', dock.element.id)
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
  railRight.append(cameras, dockToggle, controlToggle, collapse)
  rail.append(playback, railRight)

  const strip = el('div', 'ui-arcbar lunar-broadcast-strip')
  const instrumentBlock = el('div', 'lunar-instrument-block')
  instrumentBlock.id = id + '-instruments'
  const instruments = createLunarInstruments()
  const readouts = createLunarReadings()
  instrumentBlock.append(instruments.element, readouts.element)
  const arc = createLunarEventArc(callbacks.onRewind)
  strip.append(arc.element, instrumentBlock)
  const corner = el('div', 'ui-corner-hud tw2-corner lunar-corner')
  bindLocale(corner, ['极简角标', 'Minimal corner HUD'], 'aria-label')
  const cornerTelemetry = el('div', 'ui-corner-hud__telemetry')
  const cornerMission = el('div', 'ui-corner-hud__mission')
  const cornerTime = el('time', 'ui-corner-hud__clock')
  const cornerPhase = el('span', 'ui-corner-hud__phase')
  const cornerReadouts = createLunarReadings()
  const mini = createLunarInstruments()
  cornerMission.append(cornerTime, cornerPhase)
  cornerTelemetry.append(cornerMission, cornerReadouts.element)
  corner.append(cornerTelemetry, mini.element)
  footer.append(rail, strip, corner, alarmToast.element)

  const control = createLunarControlHud(id + '-flight-control', callbacks, requestRestart,
    () => visibility.setVisible('controlHud', false), cameraGrid, createViewOptions(false))
  const drawer = createLunarEngineering(id + '-drawer', callbacks, () => flight,
    () => { visibility.setVisible('drawer', false); drawerToggle.focus() }, log.open, requestRestart, createViewOptions(true))

  const result = el('section', 'lunar-result')
  result.dataset.result = ''
  const verdict = el('h2')
  verdict.setAttribute('role', 'status')
  const results = el('div', 'lunar-result-values tw2-result-values')
  const vertical = reading(results, ['触地垂速', 'Touchdown vertical'], 'm/s')
  const side = reading(results, ['触地横速', 'Touchdown lateral'], 'm/s')
  const tilt = reading(results, ['静止倾角', 'Final tilt'], '°')
  const clearance = reading(results, ['最小喷管净空', 'Min clearance'], 'm')
  const stroke = reading(results, ['最大腿压缩', 'Peak stroke'], 'cm')
  const fuel = reading(results, ['剩余推进剂', 'Propellant'], 'kg')
  const divert = reading(results, ['避障平移量', 'Divert'], 'm')
  const duration = reading(results, ['总历时', 'Duration'], 's')
  const resultActions = el('div', 'tw2-actions')
  const resultLog = button(['展开决策日志', 'Open decision log'], () => log.open(resultLog))
  const retry = button(['重新模拟', 'Run again'], () => requestRestart(retry))
  const obstacles = button(['布放障碍再测', 'Test with obstacles'], () => callbacks.onObstacleEditor(obstacles))
  for (const item of [resultLog, retry, obstacles]) item.setAttribute('aria-haspopup', 'dialog')
  resultActions.append(retry, button(['回退复盘', 'Review approach'], () => {
    if (!flight?.outcome) return
    const contact = flight.state.touchdown?.t
    callbacks.onRewind(Math.max(0, contact === undefined ? frame.scanStartedAt ?? frame.opticalScanStartedAt ?? frame.t - 15 : contact - 15))
  }), obstacles, button(['返回大厅', 'Lobby'], callbacks.onHome), resultLog)
  result.append(verdict, resultActions, results)

  const cleanControls = el('div', 'ui-clean-controls')
  bindLocale(cleanControls, ['纯净画面', 'Clean view'], 'aria-label')
  cleanControls.setAttribute('role', 'group')
  const cornerToggle = button(['角标', 'Corner HUD'], () => toggle('cornerOverlay'))
  const restore = button(['恢复 HUD', 'Restore HUD'], () => {
    visibility.setClean(false)
    if (!header.hidden) visibility.trigger.focus({ preventScroll: true })
  })
  cleanControls.append(cornerToggle, restore)
  const menus = [visibility.menu, tools, speedMenu]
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

  element.append(header, sidePanels, footer, guidance.element, control.element, drawer.element, result, cleanControls,
    visibility.hint, ...dialogs.map(dialog => dialog.element))
  // 结算时让主画面和分屏都落在卡片与底栏之间，沿用主程序的视口尺寸监听。
  function fitResultViewport() {
    if (!viewport) return
    const visible = !element.hidden && !result.hidden && result.offsetHeight && !(compact?.matches && !drawer.element.hidden)
    viewport.style.inset = visible
      ? `${result.offsetTop + result.offsetHeight}px ${drawer.element.offsetWidth}px ${footer.offsetHeight}px 0px` : ''
  }
  let lastFooterHeight = 0
  function syncFooterHeight(triggerRefresh = false) {
    if (element.hidden) return
    const height = Math.ceil(footer.getBoundingClientRect().height)
    if (height <= 0 || height === lastFooterHeight) return
    lastFooterHeight = height
    element.style.setProperty('--footer-h', height + 'px')
    if (triggerRefresh && !element.hidden) refresh(true)
  }
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
    if (!result.hidden) fitResultViewport()
    requestAnimationFrame(() => syncFooterHeight(true))
  })
  resize?.observe(footer)
  resize?.observe(result)
  resize?.observe(drawer.element)
  singlePanel?.addEventListener?.('change', renderVisibility, { signal })
  compact?.addEventListener?.('change', renderVisibility, { signal })
  narrow?.addEventListener?.('change', () => { dock.element.open = !narrow.matches }, { signal })
  dock.element.addEventListener('toggle', () => refresh(true), { signal })
  let trailVisible = true, hdaVisible = true
  let wasClean = false
  let hadOutcome = false
  function toggle(module: Parameters<typeof visibility.setVisible>[0]) {
    visibility.setVisible(module, !visibility.isVisible(module))
  }
  function syncDock() {
    sidePanels.hidden = dock.element.hidden = element.hidden || visibility.clean || !dockCheck.checked || !result.hidden ||
      !guidance.element.hidden || !control.element.hidden || !!compact?.matches && !drawer.element.hidden
    const expanded = String(!dock.element.hidden && dock.element.open)
    dockToggle.setAttribute('aria-pressed', expanded)
    dockToggle.setAttribute('aria-expanded', expanded)
  }

  function renderVisibility() {
    const clean = visibility.clean
    if (singlePanel?.matches && visibility.isVisible('leftTelemetry') && visibility.isVisible('controlHud')) {
      visibility.setVisible(control.element.hidden ? 'leftTelemetry' : 'controlHud', false)
      return
    }
    header.hidden = !visibility.isVisible('topBar')
    guidance.element.hidden = !visibility.isVisible('leftTelemetry')
    control.setOpen(visibility.isVisible('controlHud'))
    rail.hidden = !visibility.isVisible('bottomControls')
    strip.hidden = !visibility.isVisible('eventArc')
    instrumentBlock.hidden = collapsed
    drawer.element.hidden = !visibility.isVisible('drawer')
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
    if (trajectory !== trailVisible) callbacks.onTrajectoryVisible(trajectory)
    if (hdaCheck.checked !== hdaVisible) callbacks.onHdaOverlayVisible(hdaCheck.checked)
    trailVisible = trajectory
    hdaVisible = hdaCheck.checked
    for (const { trail, hda } of viewButtons) {
      trail.setAttribute('aria-pressed', String(trajectory))
      hda.setAttribute('aria-pressed', String(hdaVisible))
    }
    refresh(true)
    requestAnimationFrame(() => syncFooterHeight(false))
  }

  function refresh(force = false) {
    if (!flight) { syncDock(); return }
    const { state, config, paused, outcome, timeScale } = flight
    const { t } = state
    const timeline = lunarTimeline(flight)
    const phaseCopy = bi(...LUNAR_PHASE_LABELS[state.phase])
    setText(phase, phaseCopy)
    phase.dataset.phase = state.phase
    setText(count, `PHASE ${timeline.findIndex(node => node.phase === state.phase) + 1}/${timeline.length}`)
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
      availableSpeeds = LUNAR_RATES[config.profile]
      speedSelect.replaceChildren(...availableSpeeds.map(rate => new Option(rate + '×', String(rate))))
      speedButtons.clear()
      quickRates.replaceChildren()
      moreRates.replaceChildren()
      for (const rate of availableSpeeds) {
        const b = button([rate + '×', rate + '×'], () => setSpeed(rate))
        speedButtons.set(rate, b)
        const group = PINNED_SPEEDS.includes(rate) ? quickRates : moreRates
        group.append(b)
      }
      speedMenu.hidden = !moreRates.childElementCount
    }
    if (speedSelect.value !== String(timeScale)) speedSelect.value = String(timeScale)
    const inMore = !PINNED_SPEEDS.includes(timeScale)
    setText(speedReadout, inMore ? timeScale + '×' : bi('更多', 'More'))
    speedSummary.dataset.active = String(inMore)
    for (const [rate, b] of speedButtons) {
      const pressed = String(rate === timeScale)
      if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed)
    }
    if (!control.element.hidden || force) control.update(flight)
    const motion = lunarMotion(state, !!frame.profile)
    if (!guidance.element.hidden) guidance.update(flight, frame, motion.horizontalSpeed, force)
    if (!strip.hidden) {
      arc.update(flight, timeline)
      if (!collapsed) { instruments.update(state, frame, motion); readouts.update(state, frame, motion) }
    }
    if (!corner.hidden) {
      setText(cornerTime, clockText(t))
      setText(cornerPhase, phaseCopy)
      mini.update(state, frame, motion)
      cornerReadouts.update(state, frame, motion)
    }
    const changed = !!outcome !== hadOutcome
    hadOutcome = !!outcome
    if (changed && outcome) {
      visibility.setVisible('controlHud', false)
      visibility.setVisible('leftTelemetry', false)
    }
    result.hidden = !outcome || visibility.clean
    if (outcome) {
      result.dataset.verdict = outcome
      setText(verdict, bi(...LUNAR_OUTCOME_LABELS[outcome]))
      const td = state.touchdown
      setText(vertical.value, td ? numberText(td.verticalSpeed, 2) : '—')
      setText(side.value, td ? numberText(td.horizontalSpeed, 2) : '—')
      setText(tilt.value, numberText(motion.tiltRad * RAD, 2))
      setText(clearance.value, numberText(state.minNozzleClearanceM, 2))
      setText(stroke.value, numberText(Math.max(...state.legs.map(l => l.maxCompressionM)) * 100, 1))
      setText(fuel.value, numberText(state.propellantKg, 1))
      setText(divert.value, numberText(Math.hypot(state.position.x, state.position.y), 2))
      setText(duration.value, numberText(t, 1))
    } else delete result.dataset.verdict
    if (changed || outcome && force) fitResultViewport()
    syncDock()
    if (!dock.element.hidden && dock.element.open) dock.update(flight, frame, force)
    autoWarp.update(latestAutoWarp)
    autoWarp.element.disabled = !!outcome
    alarmToast.update(latestAlarmToast, outcome ? undefined : latestAutoWarp)
    drawer.update(force || t < previousTime, latestAlarms, latestAutoWarp, frame)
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

  const unbind = onLocaleChange(() => { refreshLocalized(element); visibility.refreshLocale(); drawer.refreshLocale(); refresh(true) })
  result.hidden = true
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
        case 'nextCamera': selectCamera((camera + 1) % CAMERAS.length); break
        case 'prevCamera': selectCamera((camera + CAMERAS.length - 1) % CAMERAS.length); break
        case 'toggleDecisionLog': if (log.element.open) log.close(); else log.open(); break
        case 'speedDown':
        case 'speedUp': {
          if (!flight) break
          const rate = flight.timeScale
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
      if (!visible) {
        fitResultViewport()
        flight = undefined
        lastProfile = undefined
        if (visibility.clean) visibility.setClean(false)
      } else requestAnimationFrame(() => syncFooterHeight(false))
      syncDock()
    },
    update(snapshot: LunarSimulation, current: LunarRenderFrame, frameRate: number, warp?: AutoWarpSnapshot,
      alarms: readonly TimelineAlarm[] = [], toast?: BilingualText) {
      const force = snapshot !== flight
      flight = snapshot
      frame = current
      fps = frameRate
      latestAlarms = alarms
      latestAlarmToast = toast
      latestAutoWarp = warp
      refresh(force)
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
      viewport?.style.removeProperty('inset')
      listeners.abort()
      window.clearTimeout(hideTimer)
      unbind()
      visibility.dispose()
      arc.dispose()
      for (const dialog of dialogs) dialog.dispose()
      flight = undefined
      element.remove()
    },
  }
}
