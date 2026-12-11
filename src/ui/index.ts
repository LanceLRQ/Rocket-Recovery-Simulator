/**
 * UI 层统一出口。
 *
 * UI 是纯展示 + 事件回调，**不持有仿真状态**：每帧接收一个快照渲染，
 * 用户操作通过 UiCallbacks 回传给装配层。这样 UI 可以脱离 Simulation 单测。
 *
 * 广播层与工程抽屉的视觉基线见 design-demos/dir-ba-fusion.html。
 */

import { MISSION_PHASES } from '@/app/missionModules'
import type { CameraInputUi } from '@/app/cameraInput'
import { ariaChord, createKeybindings, installPointerFocusRelease, matchKeyboard, usesNativeActivation, type KeyboardAction, type XboxAction } from '@/app/keybindings'
import type {
  ActuatorState,
  BoosterId,
  CompanionFocusTarget,
  CompanionSnapshot,
  DerivedState,
  FlightOutcome,
  FocusTarget,
  GuidanceCommand,
  HeavyCoreRecoveryMode,
  HeavySideRecoveryMode,
  MissionId,
  MultiFlightOutcome,
  Phase,
  SimConfig,
  TriSplitLayout,
  VehicleState,
  ViewportSlotInfo,
} from '@/types'
import { bi, onLocaleChange, type BilingualText } from '@/i18n'
import { missionOf } from '@/vehicle/missions'
import type { CameraMode, RenderQuality } from '@/render'
import type { TimelineAlarm } from '@/sim/alarmClock'
import type { AutoWarpSnapshot } from '@/sim/autoWarp'
import { formatCountdownClock } from '@/sim/launchCountdown'
import type { TelemetryView } from '@/sim/telemetry'
import type { StopReason } from '@/sim/simulation'
import { createStatusBar } from './panels'
import { createControlBar, TIME_SCALES } from './controlBar'
import { playbackSpeedShortcut } from './playback'
import { createControlHud } from './controlHud'
import { createCornerHud } from './cornerHud'
import { createEventArc } from './eventArc'
import { createFlightInstruments } from './flightInstruments'
import { createBoosterBar, createCompanionBar } from './boosterBar'
import { createViewportOverlay } from './viewportOverlay'
import { createReadouts } from './readouts'
import { createDrawer } from './drawer'
import type { AlarmCallbacks } from './alarmPanel'
import { createAlarmToast, type AutoWarpCallbacks } from './autoWarpControls'
import { createMonteCarloModal, type MonteCarloCallbacks } from './monteCarloPanel'
import { createBackdrop } from './backdrop'
import { CAMERA_BUTTONS, createCameraBar } from './cameraBar'
import { createDecisionLogModal, EXPORT_DEFS, type ExportKind } from './decisionLogModal'
import { createHelpModal } from './helpModal'
import { createInfoModal } from './infoModal'
import { createDisclaimerModal } from './disclaimerModal'
import { createVehicleSpecModal } from './vehicleSpecModal'
import { createHudVisibility } from './hudVisibility'
import type { AsteroidSimConfig } from '@/core/asteroid/types'
import type { LunarSimConfig } from '@/core/lunar/types'
import { createHomeLobby, type HomeLobbyModel, type HomeLobbyOptions, type SolveStatus, type ViewPreferences } from './homeLobby'
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  createIcon,
  Crosshair,
  Download,
  Eye,
  FileText,
  Keyboard,
  Moon,
  PanelRight,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Volume2,
  VolumeX,
  Wrench,
  X,
  Zap,
} from './icons'
import { bindLocale, createLanguageToggle, el, refreshLocalized, setText } from './localizedDom'
import { attachTooltip, hideTooltip } from './tooltip'
// 本地自托管标题与工程等宽字体（仅拉取 latin 子集，零外网阻塞且离线保真）。
import '@fontsource/chakra-petch/latin-500.css'
import '@fontsource/chakra-petch/latin-600.css'
import '@fontsource/chakra-petch/latin-700.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import './ui.css'

/** 装配层每帧传给 UI 的展示快照。 */
export interface UiSnapshot {
  companion?: {
    readonly capsule: CompanionSnapshot
    readonly focusTarget: CompanionFocusTarget
    readonly viewportSlots: readonly ViewportSlotInfo[]
  }
  multiBooster?: {
    readonly sideMode?: HeavySideRecoveryMode
    readonly coreMode?: HeavyCoreRecoveryMode
    readonly coupled: boolean
    readonly focusTarget: FocusTarget
    readonly boosters: Readonly<Record<BoosterId, {
      readonly phase: Phase
      readonly altitudeM: number
      readonly speedMs: number
      readonly propRemainingKg: number
      readonly enginesFiring: number
      readonly throttleActual: number
      readonly outcome: FlightOutcome | null
      readonly touchdownTimeS: number | null
    }>>
    readonly multiOutcome: MultiFlightOutcome | null
    readonly viewportSlots: readonly ViewportSlotInfo[]
    readonly triSplitLayout: TriSplitLayout
    readonly triSplitSupported: boolean
  }
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  command: GuidanceCommand
  telemetry: TelemetryView
  outcome: FlightOutcome | null
  stopReason: StopReason
  paused: boolean
  countdownRemainingS?: number
  countdownPaused?: boolean
  /** 当前发动机总推力 (N)，倒计时阶段来自建压展示工况。 */
  thrustN: number
  /** 本次运行起始装载量 (kg)，用于计算当前余量比例。 */
  initialFuel: Readonly<Pick<VehicleState, 'mProp' | 'mRcs'>>
  /** 各助推器共用的任务时间，用于闹钟与回退。 */
  missionTimeS: number
  alarms: readonly Readonly<TimelineAlarm>[]
  alarmToast?: string | BilingualText
  autoWarp?: AutoWarpSnapshot
  /**
   * 仿真当前实际生效的配置。
   *
   * UI 不能只镜像自己发出去的 patch——Simulation 可能对入参做限幅（如 timeScale
   * 夹到 [0.25, 16]）或因 recoveryMode 变更自行重置，镜像会与真值悄悄分叉。
   * 展示与派生计算（如点火边界曲线用的着陆机数）一律读这里。
   */
  config: SimConfig
}

/** 用户操作回调。装配层（main.ts）实现，转发到 Simulation / Renderer。 */
export interface UiCallbacks {
  onFocusTargetChange?(target: FocusTarget): void
  onCompanionFocusChange?(target: CompanionFocusTarget): void
  onTriSplitLayoutChange?(layout: TriSplitLayout): void
  onSwapDirectorPip?(): void
  onTimeScaleChange(timeScale: number): void
  onReturnHome?(): void
  onSkipCountdown?(): void
  onReset(): void
  onRewindTo(targetTimeS: number): void
  onTogglePause(): void
  /** 单步推进一小段仿真时间（controlBar.STEP_SECONDS）。仅在暂停时可触发。 */
  onStep(): void
  onCameraChange(mode: CameraMode): void
  onNightModeChange(night: boolean): void
  onRenderQualityChange?(quality: RenderQuality): void
  onCameraShakeChange?(enabled: boolean): void
  onSootEnabledChange?(enabled: boolean): void
  onAudioMutedChange?(muted: boolean): void
  onAudioVolumeChange?(volume: number): void
  onTrajectoryVisibleChange?(visible: boolean): void
  alarms?: AlarmCallbacks
  autoWarp?: AutoWarpCallbacks
  /**
   * 导出本次飞行数据。
   *
   * 序列化与触发下载都由装配层做：UI 这一层不持有仿真状态，也就不该自己去
   * 拼导出内容——它手里只有每帧那份快照，而导出要的是完整的遥测视图 + 配置
   * + 终局。把动作回传出去，UI 仍然可以脱离 Simulation 单测。
   */
  onExportRun(kind: ExportKind): void
  monteCarlo?: MonteCarloCallbacks
}

export type { ExportKind }

type ViewMode = 'HOME' | 'SIMULATION' | 'ASTEROID' | 'LUNAR'
const CLEAN_CONTROLS_HIDE_MS = 3000
const TOPBAR_AUTO_HIDE_MS = 3000
const TOPBAR_HOTSPOT_PX = 60
type UiHomeOptions = Omit<HomeLobbyOptions, 'callbacks' | 'guideButton' | 'mastheadSpecsButton' | 'specsButton'> & {
  callbacks: Omit<HomeLobbyOptions['callbacks'], 'onNightModeChange' | 'onRenderQualityChange' | 'onCameraShakeChange'>
}

export interface UiRoot {
  /**
   * 3D 视口容器。UI 负责整页布局（含为视口预留的区域），装配层把它交给
   * createRenderer 挂载 canvas。这样布局只有一处实现，不会 UI 与渲染各画一半。
   */
  readonly preferences: Readonly<ViewPreferences>
  toggleQuality(): void
  readonly viewportElement: HTMLElement
  readonly cameraInput: CameraInputUi
  /** 每个渲染帧调用一次。必须是幂等的纯展示更新，不得有副作用。 */
  update(snapshot: UiSnapshot): void
  applyConfig(config: SimConfig, model?: HomeLobbyModel): void
  setView(view: ViewMode, focus?: boolean): void
  showFirstVisitDisclaimer(): void
  openDisclaimer(trigger: HTMLElement): void
  setCameraMode(mode: CameraMode): void
  setContextLost(lost: boolean): void
  setSceneFading(fading: boolean): void
  setAsteroidConfig(config: AsteroidSimConfig | null): Promise<void>
  setLunarConfig(config: LunarSimConfig | null): Promise<void>
  setLobbyLoading(loading: boolean, mission?: MissionId, error?: BilingualText): void
  setSolveStatus(status: SolveStatus | null): void
  openMonteCarlo(): void
  setFps(fps: number): void
  dispose(): void
}

/** 左上角任务名，随箭型切换 */
const TASK_NAMES: Record<SimConfig['vehicle'], string> = {
  FALCON9: 'FALCON 9 · BOOSTER RECOVERY',
  FALCON_HEAVY: 'FALCON HEAVY · TRIPLE RECOVERY',
  STARSHIP: 'STARSHIP · TOWER CATCH',
  SUPER_HEAVY: 'SUPER HEAVY · TOWER CATCH',
  zhuque3: 'ZHUQUE-3 · BOOSTER RECOVERY',
  CZ10B: 'LONG MARCH 10B · NET CATCH',
  NEW_GLENN: 'NEW GLENN · JACKLYN HOVER LANDING',
  NEW_SHEPARD: 'NEW SHEPARD · SUBORBITAL DUAL RECOVERY',
}
const SHORT_TASK_NAMES: Record<SimConfig['vehicle'], BilingualText> = {
  FALCON9: ['猎鹰 9 号', 'F9'],
  FALCON_HEAVY: ['重型猎鹰', 'FH'],
  STARSHIP: ['星舰', 'SS'],
  SUPER_HEAVY: ['超重助推器', 'SH'],
  zhuque3: ['朱雀三号', 'ZQ-3'],
  CZ10B: ['长征十号乙', 'CZ-10B'],
  NEW_GLENN: ['新格伦', 'NG'],
  NEW_SHEPARD: ['新谢泼德', 'NS'],
}

/**
 * 构建 UI。
 *
 * @param container 挂载点。实现应在其中自行创建所需 DOM，不假设已有结构。
 * @param initialConfig 参数编辑器控件的初值
 */
export function createUi(
  container: HTMLElement,
  initialConfig: SimConfig,
  callbacks: UiCallbacks,
  homeOptions?: UiHomeOptions,
  initialRenderQuality: RenderQuality = 'high',
  bindings = createKeybindings(),
): UiRoot {
  container.innerHTML = ''

  const root = el('div', 'ui-root')
  root.dataset.quality = initialRenderQuality
  document.documentElement.dataset.uiQuality = initialRenderQuality
  const stopPointerFocusRelease = installPointerFocusRelease(root)
  let view: ViewMode = homeOptions ? 'HOME' : 'SIMULATION'
  let currentConfig = initialConfig
  let lastSnapshot: UiSnapshot | undefined
  container.appendChild(root)

  // ---- 全屏底层：3D 视口 + 材质底衬 ----
  const viewportElement = el('div', 'ui-viewport')
  viewportElement.tabIndex = -1
  root.appendChild(viewportElement)

  const contextRecovery = el('div', 'ui-context-recovery')
  const contextStatus = el('span')
  contextStatus.setAttribute('role', 'status')
  const contextRefresh = el('button', 'ui-button', ['刷新页面', 'Refresh'])
  contextRefresh.type = 'button'
  contextRefresh.hidden = true
  contextRefresh.addEventListener('click', () => window.location.reload())
  contextRecovery.append(contextStatus, contextRefresh)
  root.append(contextRecovery)
  const contextLostMessage: BilingualText = [
    '3D 渲染上下文已暂停，正在尝试恢复或请刷新页面',
    '3D rendering context lost. Attempting recovery or refresh to continue',
  ]

  function setContextLost(lost: boolean): void {
    if (!lost && document.activeElement === contextRefresh) viewportElement.focus({ preventScroll: true })
    contextRecovery.dataset.lost = String(lost)
    contextRefresh.hidden = !lost
    setText(contextStatus, lost ? bi(...contextLostMessage) : '')
  }

  const backdropCanvas = el('canvas', 'ui-backdrop')
  root.appendChild(backdropCanvas)
  const backdrop = createBackdrop(backdropCanvas)

  const sceneFade = el('div', 'ui-scene-fade')
  sceneFade.setAttribute('aria-hidden', 'true')
  root.appendChild(sceneFade)
  function setSceneFading(fading: boolean): void {
    sceneFade.dataset.fading = String(fading)
  }

  // ---- 电影广播顶栏与终局播报 ----
  const top = el('header', 'ui-top ui-topbar')
  root.appendChild(top)
  const alarmToast = createAlarmToast(callbacks.autoWarp?.onSkipObservation, viewportElement)

  const topLeft = el('div', 'ui-top__left')
  const back = el('button', 'ui-button ui-button--with-icon ui-top__return')
  back.type = 'button'
  bindLocale(back, ['返回大厅', 'Return to Lobby'], 'aria-label')
  attachTooltip(back, ['返回任务大厅', 'Return to Mission Lobby'])
  back.append(createIcon(ArrowLeft, { size: 15 }), el('span', 'ui-top__return-label', ['返回大厅', 'Lobby']))
  back.addEventListener('click', () => callbacks.onReturnHome?.())
  back.hidden = !homeOptions

  const mission = el('div', 'ui-top__mission-group')
  const live = el('span', 'ui-top__live', 'LIVE')
  live.hidden = true
  const taskName = el('span', 'ui-top__mission')
  const shortTaskName = el('span', 'ui-top__mission ui-top__mission--short')
  mission.append(live, taskName, shortTaskName)

  const counters = el('div', 'ui-top__counters')
  const phaseCounter = el('span', 'ui-top__count')
  const phaseNumber = el('span')
  phaseCounter.append(el('span', 'ui-top__phase-label', 'PHASE '), phaseNumber)
  const fpsLabel = el('span', 'ui-top__fps')
  const fpsNumber = document.createTextNode('')
  fpsLabel.append(fpsNumber, el('span', 'ui-top__fps-unit', ' FPS'))
  fpsLabel.hidden = true
  counters.append(phaseCounter, fpsLabel)

  const statusBar = createStatusBar({
    onRetry() {
      resetPlayback()
      callbacks.onTogglePause()
      viewportElement.focus({ preventScroll: true })
    },
    onRewindLast() {
      rewind15s()
      viewportElement.focus({ preventScroll: true })
    },
    ...(callbacks.onReturnHome ? { onReturnHome: () => callbacks.onReturnHome?.() } : {}),
  })
  topLeft.append(back, mission, counters, statusBar.element)
  const actions = el('div', 'ui-top__actions')
  top.append(topLeft, actions)

  const toolsMenu = el('details', 'ui-top__tools')
  const toolsTrigger = el('summary', 'ui-button ui-button--icon-only')
  toolsTrigger.append(createIcon(Wrench, { size: 16 }))
  bindLocale(toolsTrigger, ['工具', 'Tools'], 'aria-label')
  attachTooltip(toolsTrigger, ['工具、参数摘要与数据导出', 'Tools, Parameters & Exports'])
  const toolsOptions = el('div', 'ui-top__tools-options')
  toolsMenu.append(toolsTrigger, toolsOptions)

  function dismissTools(): void {
    toolsMenu.open = false
    toolsTrigger.focus({ preventScroll: true })
  }

  const summaryButton = el('button', 'ui-button ui-button--with-icon ui-top__summary')
  summaryButton.type = 'button'
  summaryButton.append(createIcon(SlidersHorizontal, { size: 14 }), el('span', undefined, ['参数摘要', 'Parameters']))
  summaryButton.setAttribute('aria-haspopup', 'dialog')
  summaryButton.hidden = !homeOptions
  toolsOptions.append(summaryButton)

  const summaryDialog = el('dialog', 'ui-param-summary')
  bindLocale(summaryDialog, ['本次运行参数摘要', 'Run Parameters'], 'aria-label')
  const summaryHeader = el('header', 'ui-param-summary__header')
  const summaryTitle = el('h2')
  bindLocale(summaryTitle, ['参数摘要', 'Parameters'])
  const closeSummary = el('button', 'ui-button ui-button--icon-only ui-param-summary__close')
  closeSummary.type = 'button'
  closeSummary.append(createIcon(X, { size: 16 }))
  bindLocale(closeSummary, ['关闭', 'Close'], 'aria-label')
  attachTooltip(closeSummary, ['关闭', 'Close'], { shortcut: 'Esc' })
  closeSummary.autofocus = true
  const summaryActions = el('div', 'ui-dialog-actions')
  summaryActions.append(closeSummary, createLanguageToggle({ translateChineseOption: true }))
  summaryHeader.append(summaryTitle, summaryActions)
  const summaryBody = el('div', 'ui-param-summary__body')
  summaryDialog.append(summaryHeader, summaryBody)
  root.append(summaryDialog)
  let summaryModel = homeOptions?.model

  function dismissSummary(): void {
    if (!summaryDialog.open) return
    if (typeof summaryDialog.close === 'function') summaryDialog.close()
    else summaryDialog.removeAttribute('open')
    toolsTrigger.focus({ preventScroll: true })
  }

  closeSummary.addEventListener('click', dismissSummary)
  function renderSummary(): void {
    if (!summaryModel) return
    const { vehicle, mission, groups } = summaryModel
    const module = homeOptions?.vehicles.find(item => item.vehicle === vehicle)
    const profile = module?.profiles.find(profile => profile.id === mission)
    if (!module || !profile) return
    const missionName = el('p', 'ui-param-summary__mission')
    missionName.textContent = `${module.code} · ${profile.label}`
    summaryBody.replaceChildren(missionName)
    for (const group of groups) {
      const title = el('h3')
      title.textContent = group.title
      const rows = el('dl')
      for (const field of group.fields) {
        if (field.kind === 'solve' && field.action === 'solveEntryInterface') continue
        const label = el('dt')
        label.textContent = field.kind === 'solve' ? bi('驳船位置', 'Drone Ship Position') : field.label
        const value = el('dd')
        value.textContent = field.display
        rows.append(label, value)
      }
      summaryBody.append(title, rows)
    }
  }
  summaryButton.addEventListener('click', () => {
    if (!summaryModel || summaryDialog.open) return
    dismissTools()
    renderSummary()
    if (typeof summaryDialog.showModal === 'function') summaryDialog.showModal()
    else { summaryDialog.setAttribute('open', ''); closeSummary.focus() }
  })

  const drawerButton = el('button', 'ui-button ui-button--icon-only ui-top__drawer')
  drawerButton.type = 'button'
  drawerButton.append(createIcon(PanelRight, { size: 16 }))
  bindLocale(drawerButton, ['工程数据面板', 'Engineering Panel'], 'aria-label')
  drawerButton.addEventListener('click', () => {
    hud.setVisible('drawer', !hud.isVisible('drawer'))
  })

  const audioButton = el('button', 'ui-button ui-button--icon-only ui-top__audio')
  audioButton.type = 'button'
  const audioLabel = ['声音开关', 'Toggle Sound'] as const
  bindLocale(audioButton, audioLabel, 'aria-label')
  const soundIcon = createIcon(Volume2, { size: 16 })
  const mutedIcon = createIcon(VolumeX, { size: 16 })
  audioButton.addEventListener('click', () => onAudioMutedChange(!preferences.muted))

  const monteCarloModal = createMonteCarloModal(initialConfig.vehicle, callbacks.monteCarlo)
  const monteCarloButton = el('button', 'ui-button ui-button--with-icon')
  monteCarloButton.type = 'button'
  monteCarloButton.append(createIcon(Crosshair, { size: 14 }), el('span', undefined, ['打靶', 'Monte Carlo']))
  monteCarloButton.setAttribute('aria-haspopup', 'dialog')
  monteCarloButton.setAttribute('aria-controls', monteCarloModal.element.id)
  attachTooltip(monteCarloButton, () => currentConfig.vehicle === 'FALCON_HEAVY'
    ? bi('重型猎鹰多体蒙特卡洛暂未开放', 'Multi-booster Monte Carlo is not yet available for Falcon Heavy')
    : bi('蒙特卡洛打靶', 'Monte Carlo'))
  monteCarloButton.addEventListener('click', () => {
    if (currentConfig.vehicle === 'FALCON_HEAVY') return
    dismissTools()
    monteCarloModal.open()
  })
  toolsOptions.appendChild(monteCarloButton)

  const decisionLogModal = createDecisionLogModal({ onExport: (kind) => callbacks.onExportRun(kind) })
  const decisionLogButton = el('button', 'ui-button ui-button--with-icon')
  decisionLogButton.type = 'button'
  decisionLogButton.append(createIcon(FileText, { size: 14 }), el('span', undefined, ['决策日志', 'Decision Log']))
  decisionLogButton.setAttribute('aria-haspopup', 'dialog')
  decisionLogButton.addEventListener('click', () => {
    toolsMenu.open = false
    toolsTrigger.focus({ preventScroll: true })
    decisionLogModal.open()
  })
  toolsOptions.append(decisionLogButton)

  const quickToggles = el('div', 'ui-top__quick-toggles')
  const lightingButton = el('button', 'ui-button ui-button--with-icon ui-top__lighting-toggle')
  lightingButton.type = 'button'
  const dayIcon = createIcon(Sun, { size: 14 })
  const nightIcon = createIcon(Moon, { size: 14 })
  const lightingLabel = el('span')
  lightingButton.append(dayIcon, lightingLabel)
  attachTooltip(lightingButton, () => preferences.night
    ? bi('当前夜间光照 · 点击切换白天', 'Night Lighting · Switch to Day')
    : bi('当前白天光照 · 点击切换夜间', 'Day Lighting · Switch to Night'))
  lightingButton.addEventListener('click', () => onNightModeChange(!preferences.night))

  const qualityButton = el('button', 'ui-button ui-button--with-icon ui-top__quality-toggle')
  qualityButton.type = 'button'
  const highQualityIcon = createIcon(Sparkles, { size: 14 })
  const balancedQualityIcon = createIcon(Zap, { size: 14 })
  const qualityLabel = el('span')
  qualityButton.append(highQualityIcon, qualityLabel)
  attachTooltip(qualityButton, () => preferences.quality === 'balanced'
    ? bi('当前流畅优先 · 点击切换高画质', 'Balanced · Switch to High Quality')
    : bi('当前高画质 · 点击切换流畅优先', 'High Quality · Switch to Balanced'))
  qualityButton.addEventListener('click', () => onRenderQualityChange(preferences.quality === 'high' ? 'balanced' : 'high'))

  quickToggles.append(lightingButton, qualityButton)
  toolsOptions.append(quickToggles)

  const exportOptions = el('div', 'ui-top__export-options')
  for (const { kind, label } of EXPORT_DEFS) {
    const button = el('button', 'ui-button ui-button--with-icon')
    button.type = 'button'
    button.append(createIcon(Download, { size: 13 }), el('span', undefined, label))
    button.addEventListener('click', () => {
      dismissTools()
      callbacks.onExportRun(kind)
    })
    exportOptions.appendChild(button)
  }
  toolsOptions.appendChild(exportOptions)

  const compactTools = window.matchMedia?.('(max-width: 640px), (max-height: 460px) and (orientation: landscape)')
  const mobileInstruments = window.matchMedia?.('(max-width: 767px), (max-height: 460px) and (orientation: landscape)')
  const cinema = window.matchMedia?.('(max-height: 460px) and (orientation: landscape)')
  const isCompactDrawerViewport = () => window.innerWidth <= 900 || !!mobileInstruments?.matches
  const hud = createHudVisibility(!isCompactDrawerViewport(), renderHud, bindings)
  const help = createHelpModal(bindings)
  const keybindingsButton = el('button', 'ui-button ui-button--with-icon ui-top__keybindings')
  keybindingsButton.type = 'button'
  keybindingsButton.append(createIcon(Keyboard, { size: 14 }), el('span', undefined, ['键位设置', 'Keybindings']))
  keybindingsButton.setAttribute('aria-haspopup', 'dialog')
  keybindingsButton.setAttribute('aria-controls', help.element.id)
  keybindingsButton.addEventListener('click', () => {
    dismissTools()
    help.openTab('keyboard', toolsTrigger)
  })
  toolsOptions.insertBefore(keybindingsButton, quickToggles)
  const resetDialog = createInfoModal(
    'ui-reset-confirm', ['重置本次飞行？', 'Reset this flight?'], ['重置选项', 'Reset options'],
  )
  resetDialog.element.setAttribute('aria-describedby', `${resetDialog.element.id}-description`)
  const resetDescription = el('p', undefined, ['当前飞行进度将丢失。', 'Your current flight progress will be lost.'])
  resetDescription.id = `${resetDialog.element.id}-description`
  const resetActions = el('div', 'ui-reset-confirm__actions')
  const cancelReset = el('button', 'ui-button', ['取消', 'Cancel'])
  const confirmReset = el('button', 'ui-button ui-reset-confirm__accept', ['确认重置', 'Confirm reset'])
  cancelReset.type = confirmReset.type = 'button'
  cancelReset.addEventListener('click', resetDialog.close)
  confirmReset.addEventListener('click', acceptReset)
  resetActions.append(cancelReset, confirmReset)
  resetDialog.body.append(resetDescription, resetActions)
  root.append(resetDialog.element)
  const disclaimer = createDisclaimerModal()
  const specs = createVehicleSpecModal()
  const infoDialogs = [disclaimer, specs, help, monteCarloModal]
  const getVehicle = () => currentConfig.vehicle
  const simulatorDisclaimer = disclaimer.createTrigger('ui-button')
  const lobbyDisclaimer = homeOptions ? disclaimer.createTrigger('lobby-preview__button') : undefined
  const secondaryActions = el('div', 'ui-top__secondary-actions')
  const secondaryButtons = [
    createLanguageToggle({ translateChineseOption: true }),
    specs.createTrigger('ui-button', getVehicle),
    help.createTrigger('ui-button ui-top__help'),
    simulatorDisclaimer,
  ]
  actions.append(audioButton, drawerButton, hud.menu, toolsMenu, ...secondaryButtons)
  toolsOptions.append(secondaryActions)
  root.append(hud.hint, help.element, disclaimer.element, specs.element, monteCarloModal.element)

  const cleanControls = el('div', 'ui-clean-controls')
  cleanControls.dataset.revealed = 'false'
  cleanControls.setAttribute('inert', '')
  cleanControls.setAttribute('role', 'group')
  bindLocale(cleanControls, ['纯净画面', 'Clean View'], 'aria-label')
  const cornerToggle = el('button', 'ui-button ui-button--with-icon')
  cornerToggle.type = 'button'
  cornerToggle.append(createIcon(Activity, { size: 14 }), el('span', undefined, ['角标', 'Corner']))
  const restoreHud = el('button', 'ui-button ui-button--with-icon')
  restoreHud.type = 'button'
  restoreHud.append(createIcon(Eye, { size: 14 }), el('span', undefined, ['恢复 HUD', 'Show HUD']))
  cleanControls.append(cornerToggle, restoreHud)
  root.append(cleanControls)

  let stopCleanControls: (() => void) | undefined
  function startCleanControls(): () => void {
    const listeners = new AbortController()
    const { signal } = listeners
    const input = { signal }
    const finePointer = window.matchMedia?.('(hover: hover) and (pointer: fine)')
    let hideTimer: number | undefined
    let mouseOverControls = false
    let mouseInHotspot = false
    let focusInControls = false
    let tap: PointerEvent | undefined

    function clearHideTimer(): void {
      window.clearTimeout(hideTimer)
      hideTimer = undefined
    }

    function setRevealed(revealed: boolean): void {
      clearHideTimer()
      cleanControls.dataset.revealed = String(revealed)
      cleanControls.toggleAttribute('inert', !revealed)
    }

    function scheduleHide(): void {
      if (hideTimer !== undefined || cleanControls.dataset.revealed !== 'true' ||
          mouseOverControls || mouseInHotspot || focusInControls) return
      hideTimer = window.setTimeout(() => setRevealed(false), CLEAN_CONTROLS_HIDE_MS)
    }

    cleanControls.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse') return
      mouseOverControls = true
      clearHideTimer()
    }, input)
    cleanControls.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'mouse') return
      mouseOverControls = false
      scheduleHide()
    }, input)
    cleanControls.addEventListener('focusin', () => {
      focusInControls = true
      clearHideTimer()
    }, input)
    cleanControls.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && cleanControls.contains(event.relatedTarget)) return
      focusInControls = false
      scheduleHide()
    }, input)
    cornerToggle.addEventListener('click', event => {
      hud.setVisible('cornerOverlay', !hud.isVisible('cornerOverlay'))
      if (event instanceof PointerEvent && event.pointerType === 'touch' && focusInControls) {
        viewportElement.focus({ preventScroll: true })
      }
      clearHideTimer()
      scheduleHide()
    }, input)
    restoreHud.addEventListener('click', () => hud.setClean(false), input)

    window.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || finePointer?.matches === false) return
      const rect = viewportElement.getBoundingClientRect()
      const x = rect.right - event.clientX
      const y = event.clientY - rect.top
      mouseInHotspot = x >= 0 && x <= 220 && y >= 0 && y <= 88
      if (mouseInHotspot) setRevealed(true)
      else scheduleHide()
    }, input)
    window.addEventListener('pointerout', event => {
      if (event.pointerType !== 'mouse' || event.relatedTarget !== null) return
      mouseInHotspot = false
      scheduleHide()
    }, input)

    function tapDistance(event: PointerEvent, start: PointerEvent): number {
      return Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY)
    }

    const touchInput = { signal, capture: true }
    window.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' && !event.isPrimary) tap = undefined
    }, touchInput)
    viewportElement.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' && event.isPrimary) tap = event
    }, touchInput)
    viewportElement.addEventListener('pointermove', event => {
      if (tap?.pointerId === event.pointerId && tapDistance(event, tap) > 10) tap = undefined
    }, touchInput)
    viewportElement.addEventListener('pointerup', event => {
      if (tap?.pointerId !== event.pointerId) return
      const start = tap
      tap = undefined
      if (event.timeStamp - start.timeStamp > 350 || tapDistance(event, start) > 10) return
      setRevealed(cleanControls.dataset.revealed !== 'true')
      scheduleHide()
    }, touchInput)
    viewportElement.addEventListener('pointercancel', event => {
      if (tap?.pointerId === event.pointerId) tap = undefined
    }, touchInput)

    setRevealed(true)
    scheduleHide()
    return () => {
      listeners.abort()
      setRevealed(false)
    }
  }

  let stopTopBarAutoHide: (() => void) | undefined
  function startTopBarAutoHide(): () => void {
    const listeners = new AbortController()
    const { signal } = listeners
    const input = { signal }
    const finePointer = window.matchMedia?.('(hover: hover) and (pointer: fine)')
    let hideTimer: number | undefined
    let mouseOverTop = false
    let mouseInHotspot = false
    let focusInTop = false
    let tap: PointerEvent | undefined

    function clearHideTimer(): void {
      window.clearTimeout(hideTimer)
      hideTimer = undefined
    }

    function hasOpenMenu(): boolean {
      return hud.menu.open || toolsMenu.open
    }

    function setRevealed(revealed: boolean): void {
      clearHideTimer()
      top.dataset.revealed = String(revealed)
      top.toggleAttribute('inert', !revealed)
      if (!revealed) {
        hud.menu.open = false
        toolsMenu.open = false
        if (document.activeElement instanceof HTMLElement && top.contains(document.activeElement)) {
          viewportElement.focus({ preventScroll: true })
        }
      }
    }

    function scheduleHide(): void {
      if (hideTimer !== undefined || top.dataset.revealed !== 'true' ||
          mouseOverTop || mouseInHotspot || focusInTop || hasOpenMenu()) return
      hideTimer = window.setTimeout(() => setRevealed(false), TOPBAR_AUTO_HIDE_MS)
    }

    top.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse') return
      mouseOverTop = true
      clearHideTimer()
    }, input)
    top.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'mouse') return
      mouseOverTop = false
      scheduleHide()
    }, input)
    top.addEventListener('focusin', () => {
      focusInTop = true
      clearHideTimer()
    }, input)
    top.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && top.contains(event.relatedTarget)) return
      focusInTop = false
      scheduleHide()
    }, input)
    for (const menu of [hud.menu, toolsMenu]) {
      menu.addEventListener('toggle', () => {
        if (menu.open) clearHideTimer()
        else scheduleHide()
      }, input)
    }

    window.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || finePointer?.matches === false) return
      const rect = viewportElement.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      const inZone = x >= 0 && x <= rect.width && y >= 0 && y <= TOPBAR_HOTSPOT_PX
      mouseInHotspot = inZone && event.buttons === 0
      if (mouseInHotspot) setRevealed(true)
      else scheduleHide()
    }, input)
    window.addEventListener('pointerout', event => {
      if (event.pointerType !== 'mouse' || event.relatedTarget !== null) return
      mouseInHotspot = false
      scheduleHide()
    }, input)

    function tapDistance(event: PointerEvent, start: PointerEvent): number {
      return Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY)
    }

    const touchInput = { signal, capture: true }
    window.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' && !event.isPrimary) tap = undefined
    }, touchInput)
    viewportElement.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' && event.isPrimary) tap = event
    }, touchInput)
    viewportElement.addEventListener('pointermove', event => {
      if (tap?.pointerId === event.pointerId && tapDistance(event, tap) > 10) tap = undefined
    }, touchInput)
    viewportElement.addEventListener('pointerup', event => {
      if (tap?.pointerId !== event.pointerId) return
      const start = tap
      tap = undefined
      if (event.timeStamp - start.timeStamp > 350 || tapDistance(event, start) > 10) return
      const next = top.dataset.revealed !== 'true'
      setRevealed(next)
      if (next) scheduleHide()
    }, touchInput)
    viewportElement.addEventListener('pointercancel', event => {
      if (tap?.pointerId === event.pointerId) tap = undefined
    }, touchInput)

    top.dataset.autoHide = 'true'
    setRevealed(false)
    return () => {
      listeners.abort()
      clearHideTimer()
      delete top.dataset.autoHide
      delete top.dataset.revealed
    }
  }

  const countdown = el('div', 'ui-countdown')
  const countdownStatus = el('div', 'ui-countdown__announce')
  countdownStatus.setAttribute('role', 'status')
  const countdownClock = el('strong', 'ui-countdown__clock')
  const countdownStage = el('span', 'ui-countdown__stage')
  const skip = el('button', 'ui-button ui-button--with-icon ui-countdown__skip')
  skip.type = 'button'
  skip.append(createIcon(SkipForward, { size: 14 }), el('span', undefined, ['跳过', 'Skip']))
  bindLocale(skip, ['跳过倒计时', 'Skip Countdown'], 'aria-label')
  attachTooltip(skip, ['跳过发射倒计时', 'Skip Launch Countdown'])
  skip.addEventListener('click', () => {
    callbacks.onSkipCountdown?.()
    countdown.toggleAttribute('inert', true)
    viewportElement.focus({ preventScroll: true })
  })
  countdownStatus.append(countdownStage, countdownClock)
  countdown.append(countdownStatus, skip)
  countdown.setAttribute('inert', '')
  root.append(countdown)

  const launchPrompt = el('button', 'ui-launch-prompt')
  launchPrompt.type = 'button'
  launchPrompt.hidden = true
  const launchKeyboard = el('span', 'ui-launch-prompt__keyboard')
  launchKeyboard.append(el('span', undefined, ['按 ', 'Press ']), el('kbd', undefined, 'Space'),
    el('span', undefined, [' 键开始模拟', ' to start']))
  launchPrompt.append(launchKeyboard, el('span', 'ui-launch-prompt__touch',
    ['轻触此处或点击“开始”启动模拟', 'Tap here or press Start']))
  launchPrompt.addEventListener('click', () => {
    callbacks.onTogglePause()
    viewportElement.focus({ preventScroll: true })
  })
  root.append(launchPrompt)

  // ---- 制导遥测：制导四项 + 剖面 sparkline ----
  const overlayLeft = el('section', 'ui-overlay-left')
  overlayLeft.id = 'ui-guidance-telemetry'
  const guidanceHeader = el('header', 'ui-overlay-left__header')
  const guidanceTitle = el('h2', undefined, ['制导遥测', 'Guidance'])
  guidanceTitle.id = 'ui-guidance-telemetry-title'
  overlayLeft.setAttribute('aria-labelledby', guidanceTitle.id)
  const guidanceClose = el('button', 'ui-button ui-button--icon-only ui-overlay-left__close')
  guidanceClose.type = 'button'
  guidanceClose.append(createIcon(X, { size: 14 }))
  const guidanceCloseLabel = ['关闭制导遥测', 'Close guidance telemetry'] as const
  bindLocale(guidanceClose, guidanceCloseLabel, 'aria-label')
  guidanceClose.addEventListener('click', () => hud.setVisible('leftTelemetry', false))
  guidanceHeader.append(guidanceTitle, guidanceClose)
  const readouts = createReadouts()
  overlayLeft.append(guidanceHeader, readouts.leftElement)
  root.append(overlayLeft)

  const mobileGuidance = el('button', 'ui-button ui-button--with-icon ui-top__mobile-guidance')
  mobileGuidance.type = 'button'
  mobileGuidance.append(createIcon(Activity, { size: 14 }), el('span', undefined, ['制导遥测', 'Guidance Telemetry']))
  mobileGuidance.setAttribute('aria-controls', overlayLeft.id)
  toolsOptions.insertBefore(mobileGuidance, monteCarloButton)
  mobileGuidance.addEventListener('click', () => {
    hud.setVisible('leftTelemetry', !hud.isVisible('leftTelemetry'))
    dismissTools()
  })

  // ---- 底部广播区：控制轨道和遥测带 ----
  const broadcast = el('div', 'ui-broadcast-footer')
  const overlayBottom = el('div', 'ui-overlay-bottom')
  broadcast.append(overlayBottom)
  root.append(broadcast)

  // 机位状态只在这里存一份：抽屉设置里的下拉与广播层的按键组都是这份状态的
  // 展示面，谁改了都要经过下面两个函数之一，把另一处的显示值也带过去，
  // 不允许两处各自维护镜像（那样迟早会分叉）。
  let cameraMode: CameraMode = 'CHASE'

  function toggleControlHud(): void {
    if (view === 'HOME' || hud.clean) return
    hud.setVisible('controlHud', !hud.isVisible('controlHud'))
  }

  const controlBar = createControlBar(callbacks)
  const cameraBar = createCameraBar(selectCameraMode, toggleControlHud, callbacks.onTriSplitLayoutChange)
  const controlHud = createControlHud({
    onStep: callbacks.onStep,
    onReset: requestReset,
    onRewindTo: callbacks.onRewindTo,
    onCameraChange: selectCameraMode,
    onTriSplitLayoutChange: callbacks.onTriSplitLayoutChange,
  }, () => hud.setVisible('controlHud', false))
  root.append(controlHud.element)
  let boosterBar: ReturnType<typeof createBoosterBar> | undefined
  let companionBar: ReturnType<typeof createCompanionBar> | undefined
  let viewportOverlay: ReturnType<typeof createViewportOverlay> | undefined
  overlayBottom.append(controlBar.element, cameraBar.element)

  const menus = [hud.menu, toolsMenu]
  function dismissMenu(menu: HTMLDetailsElement): void {
    menu.open = false
    menu.querySelector('summary')?.focus({ preventScroll: true })
  }

  function closeOutsideMenus(event: MouseEvent): void {
    const target = event.target
    if (!(target instanceof Node)) return
    if (target instanceof Element && target.closest('.ui-lang-toggle')) return
    for (const menu of menus) {
      if (menu.open && !menu.contains(target)) {
        if (menu === toolsMenu && (infoDialogs.some(({ element }) => element.contains(target)) || resetDialog.element.contains(target))) continue
        menu.open = false
      }
    }
  }
  document.addEventListener('click', closeOutsideMenus)

  /**
   * 广播层按键组点击 / 机位快捷键触发：更新按键组高亮、把抽屉里下拉的显示值
   * 也带过去，再转发给装配层。
   *
   * 下拉挂在抽屉里的参数编辑器实例上，由 DrawerPanel.setCameraMode 透传过去
   * （只改显示值、不派发 change），所以不会触发下拉自己的 onChange 再调一次
   * onCameraChange 造成回环。
   */
  function setCameraMode(mode: CameraMode): void {
    cameraMode = mode
    cameraBar.setMode(mode)
    controlHud.setCameraMode(mode)
    drawerPanel.setCameraMode(mode)
  }

  function selectCameraMode(mode: CameraMode): void {
    setCameraMode(mode)
    callbacks.onCameraChange(mode)
  }

  function cycleCamera(direction: -1 | 1): void {
    if (currentConfig.vehicle === 'NEW_SHEPARD') {
      const modes: readonly CameraMode[] = ['DIRECTOR', 'CHASE', 'ONBOARD', 'PAD', 'ORBIT', 'SPLIT']
      const current = Math.max(0, modes.indexOf(cameraMode))
      selectCameraMode(modes[(current + direction + modes.length) % modes.length]!)
      return
    }
    const current = Math.max(0, CAMERA_BUTTONS.findIndex(({ mode }) => mode === cameraMode))
    const count = CAMERA_BUTTONS.length
    selectCameraMode(CAMERA_BUTTONS[(current + direction + count) % count]!.mode)
  }

  // ---- 转播带：飞行仪表、事件轴、遥测表 ----
  const arcbar = el('div', 'ui-arcbar')
  broadcast.append(arcbar)

  const eventArc = createEventArc(callbacks.onRewindTo)
  const flightInstruments = createFlightInstruments()
  const instrumentsRow = el('div', 'ui-arcbar__instruments')
  instrumentsRow.id = 'ui-bottom-instruments'
  const instrumentsContent = el('div', 'ui-arcbar__instruments-content')
  instrumentsContent.append(flightInstruments.element, readouts.telemetryElement)
  instrumentsRow.append(instrumentsContent)
  arcbar.append(eventArc.element, instrumentsRow)
  const cornerHud = createCornerHud()
  broadcast.append(cornerHud.element, alarmToast.element)

  const instrumentsToggle = el('button', 'ui-button ui-button--icon-only ui-instruments-collapse')
  instrumentsToggle.type = 'button'
  instrumentsToggle.setAttribute('aria-controls', instrumentsRow.id)
  const toggleInstrumentsLabel = ['折叠/展开底部仪表', 'Toggle Bottom Instruments'] as const
  bindLocale(instrumentsToggle, toggleInstrumentsLabel, 'aria-label')
  attachTooltip(instrumentsToggle, toggleInstrumentsLabel, { placement: 'top' })
  const collapseIcon = createIcon(ChevronDown, { size: 15 })
  const expandIcon = createIcon(ChevronUp, { size: 15 })
  let instrumentsCollapsed: boolean | undefined
  function renderInstrumentsState(): void {
    const collapsed = instrumentsCollapsed ?? cinema?.matches ?? false
    root.dataset.instrumentsCollapsed = String(collapsed)
    instrumentsToggle.setAttribute('aria-expanded', String(!collapsed))
    instrumentsRow.toggleAttribute('inert', collapsed && !!mobileInstruments?.matches)
    const icon = collapsed ? expandIcon : collapseIcon
    if (instrumentsToggle.firstElementChild !== icon) instrumentsToggle.replaceChildren(icon)
  }
  instrumentsToggle.addEventListener('click', () => {
    instrumentsCollapsed = root.dataset.instrumentsCollapsed !== 'true'
    renderInstrumentsState()
  })
  cameraBar.element.append(instrumentsToggle)

  function resetPlayback(): void {
    eventArc.closePopover()
    callbacks.onReset()
  }

  function requestReset(): void {
    if (resetDialog.element.open) return
    resetDialog.open()
    cancelReset.focus({ preventScroll: true })
  }

  function acceptReset(): void {
    if (!resetDialog.element.open) return
    resetDialog.close()
    resetPlayback()
  }

  function rewind15s(): void {
    callbacks.onRewindTo(Math.max(0, (lastSnapshot?.missionTimeS ?? 0) - 15))
  }

  function stepTimeScale(direction: -1 | 1): void {
    const current = lastSnapshot?.config.timeScale ?? currentConfig.timeScale
    const next = direction < 0 ? TIME_SCALES.filter(scale => scale < current).at(-1) : TIME_SCALES.find(scale => scale > current)
    if (next !== undefined || lastSnapshot?.autoWarp?.config.enabled) callbacks.onTimeScaleChange(next ?? current)
  }

  // ---- 工程观测抽屉 ----
  const drawer = el('aside', 'ui-drawer')
  bindLocale(drawer, ['工程数据面板', 'Engineering Panel'], 'aria-label')
  const drawerClose = el('button', 'ui-button ui-button--icon-only ui-drawer__close')
  drawerClose.type = 'button'
  drawerClose.append(createIcon(X, { size: 16 }))
  bindLocale(drawerClose, ['关闭数据面板', 'Close Engineering Panel'], 'aria-label')
  drawerClose.addEventListener('click', () => hud.setVisible('drawer', false))
  drawer.append(drawerClose)
  root.appendChild(drawer)

  // 全屏遮罩独立挂在根节点，避免受抽屉的平移变换影响。
  root.appendChild(decisionLogModal.element)

  let preferences: ViewPreferences = { night: false, quality: initialRenderQuality, shake: true, soot: false, muted: false, volume: 0.75 }
  function setPreferences(patch: Partial<ViewPreferences>): void {
    preferences = { ...preferences, ...patch }
    root.dataset.quality = preferences.quality
    document.documentElement.dataset.uiQuality = preferences.quality
    drawerPanel.setPreferences(preferences)
    home?.setPreferences(preferences)
    audioButton.setAttribute('aria-pressed', String(preferences.muted))
    const icon = preferences.muted ? mutedIcon : soundIcon
    if (audioButton.firstElementChild !== icon) audioButton.replaceChildren(icon)

    lightingButton.setAttribute('aria-pressed', String(preferences.night))
    const nextLightIcon = preferences.night ? nightIcon : dayIcon
    if (lightingButton.firstElementChild !== nextLightIcon) lightingButton.replaceChildren(nextLightIcon, lightingLabel)
    bindLocale(lightingLabel, preferences.night ? ['夜间光照', 'Night Lighting'] : ['白天光照', 'Day Lighting'])

    const balanced = preferences.quality === 'balanced'
    qualityButton.setAttribute('aria-pressed', String(balanced))
    const nextQualityIcon = balanced ? balancedQualityIcon : highQualityIcon
    if (qualityButton.firstElementChild !== nextQualityIcon) qualityButton.replaceChildren(nextQualityIcon, qualityLabel)
    bindLocale(qualityLabel, balanced ? ['流畅优先', 'Balanced'] : ['高画质', 'High Quality'])
  }

  function onNightModeChange(night: boolean): void {
    setPreferences({ night })
    callbacks.onNightModeChange(night)
  }

  function onRenderQualityChange(quality: RenderQuality): void {
    setPreferences({ quality })
    callbacks.onRenderQualityChange?.(quality)
  }

  function onCameraShakeChange(enabled: boolean): void {
    setPreferences({ shake: enabled })
    callbacks.onCameraShakeChange?.(enabled)
  }

  function onSootEnabledChange(enabled: boolean): void {
    setPreferences({ soot: enabled })
    callbacks.onSootEnabledChange?.(enabled)
  }

  function onAudioMutedChange(muted: boolean): void {
    setPreferences({ muted })
    callbacks.onAudioMutedChange?.(muted)
  }

  function onAudioVolumeChange(volume: number): void {
    setPreferences({ volume })
    callbacks.onAudioVolumeChange?.(volume)
  }

  const drawerCallbacks: UiCallbacks = {
    ...callbacks,
    onCameraChange: selectCameraMode,
    onNightModeChange,
    onRenderQualityChange,
    onCameraShakeChange,
    onSootEnabledChange,
    onAudioMutedChange,
    onAudioVolumeChange,
  }
  const drawerPanel = createDrawer(initialConfig, drawerCallbacks, {
    onExpandDecisionLog: () => decisionLogModal.open(),
  })
  drawer.appendChild(drawerPanel.element)

  const home = homeOptions && createHomeLobby({
    ...homeOptions,
    guideButton: help.createTrigger('lobby-preview__button'),
    disclaimerButton: lobbyDisclaimer,
    mastheadSpecsButton: specs.createTrigger('lobby-preview__button', getVehicle),
    specsButton: specs.createTrigger('lobby-text-button', getVehicle),
    callbacks: {
      ...homeOptions.callbacks,
      onNightModeChange,
      onRenderQualityChange,
      onCameraShakeChange,
    },
  })
  if (home) root.append(home.element)
  setPreferences({})

  const hudLayers = { topBar: top, leftTelemetry: overlayLeft, controlHud: controlHud.element,
    bottomControls: overlayBottom, eventArc: arcbar, countdown, drawer, backdrop: backdropCanvas, notifications: alarmToast.element }
  for (const layer of [top, overlayLeft, controlHud.element, overlayBottom, arcbar, drawer, countdown, alarmToast.element]) {
    layer.classList.add('ui-simulation-layer')
  }

  let lastTrajectoryVisible: boolean | undefined
  function renderHud(): void {
    const atHome = view !== 'SIMULATION'
    const focused = document.activeElement
    if (boosterBar) boosterBar.element.hidden = atHome || hud.clean
    if (companionBar) companionBar.element.hidden = atHome || hud.clean
    if (viewportOverlay) viewportOverlay.element.hidden = atHome || hud.clean
    root.dataset.cleanHud = String(hud.clean)
    const topBarVisible = hud.isVisible('topBar')
    const topBarAutoHide = !atHome && !hud.clean && !topBarVisible
    root.dataset.topbar = topBarVisible ? 'visible' : 'hidden'
    for (const module of Object.keys(hudLayers) as (keyof typeof hudLayers)[]) {
      const layer = hudLayers[module]
      const visible = hud.isVisible(module)
      const inactiveCountdown = module === 'countdown' && (countdown.dataset.active !== 'true' || skip.hasAttribute('hidden'))
      if (module === 'topBar') {
        layer.hidden = hud.clean
        if (!topBarAutoHide) layer.toggleAttribute('inert', !visible || atHome)
      } else {
        layer.hidden = module === 'drawer' ? hud.clean : !visible
        layer.toggleAttribute('inert', !visible || inactiveCountdown || atHome && module !== 'backdrop')
      }
    }
    if (topBarAutoHide) {
      stopTopBarAutoHide ??= startTopBarAutoHide()
    } else {
      stopTopBarAutoHide?.()
      stopTopBarAutoHide = undefined
    }

    const cornerVisible = hud.isVisible('cornerOverlay')
    cornerHud.element.hidden = atHome || !cornerVisible
    if (!cornerHud.element.hidden && lastSnapshot) cornerHud.update(lastSnapshot)
    cornerToggle.setAttribute('aria-pressed', String(cornerVisible))
    cleanControls.hidden = atHome || !hud.clean
    if (cleanControls.hidden) {
      stopCleanControls?.()
      stopCleanControls = undefined
    } else {
      stopCleanControls ??= startCleanControls()
    }
    const trajectoryVisible = hud.isVisible('trajectory')
    if (trajectoryVisible !== lastTrajectoryVisible) {
      lastTrajectoryVisible = trajectoryVisible
      callbacks.onTrajectoryVisibleChange?.(trajectoryVisible)
    }

    const drawerOpen = hud.isVisible('drawer')
    const arcOpen = hud.isVisible('eventArc')
    root.dataset.drawer = drawerOpen ? 'open' : 'closed'
    root.dataset.arc = arcOpen ? 'open' : 'closed'
    drawerButton.setAttribute('aria-pressed', String(drawerOpen))
    instrumentsToggle.disabled = !arcOpen
    const guidanceOpen = !atHome && hud.isVisible('leftTelemetry')
    readouts.leftElement.hidden = !guidanceOpen
    mobileGuidance.setAttribute('aria-expanded', String(guidanceOpen))
    drawerPanel.setOpen(drawerOpen && !atHome)
    eventArc.setCollapsed(!arcOpen)
    const controlOpen = !atHome && hud.isVisible('controlHud')
    controlHud.setOpen(controlOpen)
    cameraBar.setHudOpen(controlOpen)

    if ((!topBarVisible && top.dataset.revealed !== 'true') || atHome) {
      hud.menu.open = false
      toolsMenu.open = false
    }
    if (!atHome && focused instanceof HTMLElement && root.contains(focused) &&
        (document.activeElement === focused || document.activeElement === document.body) &&
        (focused.closest('[inert]') || hud.clean && focused === launchPrompt)) {
      const fallback = hud.clean || (!topBarVisible && top.dataset.revealed !== 'true')
        ? viewportElement : drawer.contains(focused) ? drawerButton : hud.trigger
      fallback.focus({ preventScroll: true })
    }
    if (drawerOpen && !atHome && !drawer.contains(focused) && drawerClose.getClientRects().length) {
      drawerClose.focus({ preventScroll: true })
    }
  }

  function setView(next: ViewMode, focus = true): void {
    const enteringSimulation = next === 'SIMULATION' && view !== 'SIMULATION'
    if (next !== view) {
      help.close()
      resetDialog.close()
      disclaimer.close()
      specs.close()
      monteCarloModal.dismiss()
      eventArc.closePopover()
    }
    view = next
    root.dataset.view = view
    const atHome = view === 'HOME'
    home?.setActive(atHome)
    if (view !== 'SIMULATION') {
      alarmToast.update()
      dismissSummary()
      decisionLogModal.close()
      countdown.dataset.active = 'false'
      launchPrompt.hidden = true
    } else if (enteringSimulation && isCompactDrawerViewport()) {
      hud.setVisible('drawer', false)
    }
    if (atHome && hud.clean) hud.setClean(false)
    else renderHud()
    if (focus) {
      if (atHome) home?.focus()
      else viewportElement.focus({ preventScroll: true })
    }
  }

  function isTypingTarget(target: EventTarget | null): boolean {
    return target instanceof HTMLElement && (target.matches('input, select, textarea') || target.isContentEditable)
  }

  function inputOverlayDismissal(): (() => void) | undefined {
    const info = infoDialogs.find(modal => modal.element.open)
    if (info) return info.dismiss
    if (summaryDialog.open) return dismissSummary
    if (decisionLogModal.isOpen()) return decisionLogModal.close
    if (eventArc.popoverOpen) return () => eventArc.closePopover(true)
    if (view === 'HOME') return home?.overlayOpen ? home.dismissOverlay : undefined
    const menu = menus.find(item => item.open)
    if (menu) return () => dismissMenu(menu)
    if (controlHud.open) return () => hud.setVisible('controlHud', false)
  }

  function toggleHelp(): void {
    if (help.element.open) help.close()
    else if (!infoDialogs.some(modal => modal.element.open)) help.open()
  }

  function toggleDecisionLog(): void {
    if (decisionLogModal.isOpen()) decisionLogModal.close()
    else if (!hud.clean) decisionLogModal.open()
  }

  function handleGamepadAction(action: XboxAction): void {
    switch (action) {
      case 'toggleHelp': toggleHelp(); break
      case 'dismissOrBack': inputOverlayDismissal()?.(); break
      case 'resetFlight': requestReset(); break
      case 'rewind15s': rewind15s(); break
      case 'toggleNightMode': onNightModeChange(!preferences.night); break
      case 'toggleMute': onAudioMutedChange(!preferences.muted); break
      case 'toggleDecisionLog':
        if (!inputOverlayDismissal() || decisionLogModal.isOpen()) toggleDecisionLog()
        break
    }
  }

  function onInfoDialogKeyDown(event: KeyboardEvent): void {
    if (root.closest('[inert]') || event.defaultPrevented || event.isComposing) return
    if (help.captureKey(event)) return
    const openModal = infoDialogs.find(modal => modal.element.open)
      ?? (resetDialog.element.open ? resetDialog : undefined)
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    if (openModal && plain && event.key === 'Tab') return
    if (openModal && plain && (event.key === 'Escape' || (openModal === resetDialog && event.key === 'Enter'))) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Escape') openModal.dismiss()
      else if (!event.repeat) acceptReset()
      return
    }
    const homeDomain = home?.element.dataset.domain
    if (view === 'ASTEROID' || view === 'LUNAR'
      || ((homeDomain === 'ASTEROID_SAMPLING' || homeDomain === 'LUNAR_LANDING') && root.querySelector('dialog[open]') && !openModal)) return
    const shortcut = matchKeyboard(event, bindings.current.keyboard)
    if (shortcut !== 'toggleHelp' && shortcut !== 'toggleHelpAlt') return
    if (usesNativeActivation(event) || (isTypingTarget(event.target) && event.key !== 'F1')) return
    if (openModal && openModal !== help && openModal !== resetDialog) return
    event.preventDefault()
    if (!event.repeat) toggleHelp()
  }

  const cameraShortcuts = {
    cameraChase: 'CHASE', cameraOnboard: 'ONBOARD', cameraPad: 'PAD', cameraOrbit: 'ORBIT',
    cameraSplit: 'SPLIT', cameraTower: 'TOWER', cameraEntry: 'ENTRY',
  } as const satisfies Partial<Record<KeyboardAction, CameraMode>>

  function onKeyDown(event: KeyboardEvent): void {
    if (view !== 'SIMULATION' || root.closest('[inert]') || resetDialog.element.open ||
      infoDialogs.some(modal => modal.element.open) || event.defaultPrevented || event.isComposing) return
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey
    if (event.key === 'Escape' && plain) {
      if (summaryDialog.open) dismissSummary()
      else if (!decisionLogModal.isOpen()) {
        const menu = menus.find(item => item.open)
        if (controlHud.open) hud.setVisible('controlHud', false)
        else if (menu) dismissMenu(menu)
        else return
      } else return
      event.preventDefault()
      return
    }
    if (summaryDialog.open || isTypingTarget(event.target)) return
    const action = matchKeyboard(event, bindings.current.keyboard) ?? playbackSpeedShortcut(event)
    if (!action) return
    if (decisionLogModal.isOpen() && action !== 'toggleDecisionLog') return
    if (hud.handleShortcut(action, event.repeat)) {
      event.preventDefault()
      return
    }

    const directMode = cameraShortcuts[action as keyof typeof cameraShortcuts]
    if ((directMode || action === 'nextCamera' || action === 'prevCamera') && menus.some(menu => menu.open)) return
    if (usesNativeActivation(event)) return

    const run = directMode ? () => selectCameraMode(directMode) : simulationShortcuts[action]
    if (!run) return
    event.preventDefault()
    if (!event.repeat || action === 'step') run()
  }

  const simulationShortcuts: Partial<Record<KeyboardAction, () => void>> = {
    togglePause: callbacks.onTogglePause,
    step: callbacks.onStep,
    resetFlight: requestReset,
    rewind15s,
    speedDown: () => stepTimeScale(-1),
    speedUp: () => stepTimeScale(1),
    nextCamera: () => cycleCamera(1),
    prevCamera: () => cycleCamera(-1),
    toggleNightMode: () => onNightModeChange(!preferences.night),
    toggleQuality: () => onRenderQualityChange(preferences.quality === 'high' ? 'balanced' : 'high'),
    toggleMute: () => onAudioMutedChange(!preferences.muted),
    toggleDecisionLog,
  }
  window.addEventListener('keydown', onInfoDialogKeyDown, true)
  window.addEventListener('keydown', onKeyDown)

  // 底衬只依赖容器尺寸，与仿真快照无关，窗口 resize 时重绘即可，不必逐帧重画。
  function onResize(): void {
    backdrop.resize()
    renderInstrumentsState()
    const destination = compactTools?.matches ? secondaryActions : actions
    if (secondaryButtons[0]!.parentElement !== destination) destination.append(...secondaryButtons)
  }
  window.addEventListener('resize', onResize)

  function update(snapshot: UiSnapshot): void {
    if (view !== 'SIMULATION') return
    if (snapshot.config.vehicle !== currentConfig.vehicle &&
        [snapshot.config.vehicle, currentConfig.vehicle].some(vehicle => vehicle === 'FALCON_HEAVY' || vehicle === 'NEW_SHEPARD')) {
      applyConfig(snapshot.config)
    }
    const leavingHeavy = !!lastSnapshot?.multiBooster && !snapshot.multiBooster
    lastSnapshot = snapshot
    const multi = snapshot.config.vehicle === 'FALCON_HEAVY' ? snapshot.multiBooster : undefined
    const companion = snapshot.companion
    if (multi || companion) {
      if (!viewportOverlay) {
        viewportOverlay = createViewportOverlay(callbacks)
        viewportElement.append(viewportOverlay.element)
        viewportOverlay.element.hidden = hud.clean
      }
      viewportOverlay.update(multi?.viewportSlots ?? companion!.viewportSlots, multi)
    }
    if (multi) {
      if (!boosterBar) {
        boosterBar = createBoosterBar(callbacks.onFocusTargetChange)
        root.append(boosterBar.element)
        boosterBar.element.hidden = hud.clean
      }
      boosterBar.update(multi)
      cameraBar.setHeavyCameraState(multi)
      controlHud.setHeavyCameraState(multi)
      drawerPanel.setTriSplitSupported(multi.triSplitSupported)
    }
    if (companion) {
      if (!companionBar) {
        companionBar = createCompanionBar(callbacks.onCompanionFocusChange)
        root.append(companionBar.element)
        companionBar.element.hidden = hud.clean
      }
      companionBar.update(snapshot, companion)
    }
    alarmToast.update(snapshot.alarmToast, snapshot.autoWarp)
    const remaining = snapshot.countdownRemainingS
    const countdownActive = (remaining ?? 0) > 0
    const countingDown = countdownActive && !snapshot.countdownPaused
    countdown.dataset.active = String(remaining !== undefined)
    countdown.dataset.paused = String(!!snapshot.countdownPaused)
    countdown.toggleAttribute('inert', !countdownActive || !hud.isVisible('countdown'))
    skip.hidden = !countdownActive
    if (remaining !== undefined) {
      const time = formatCountdownClock(remaining)
      const stage = snapshot.config.vehicle === 'STARSHIP'
        ? remaining === 0 ? bi('开始再入', 'ENTRY START') : bi('再入界面接入', 'ENTRY INTERFACE')
        : remaining === 0 ? bi('释放起飞', 'LIFTOFF') : remaining > 3
          ? bi('压紧臂锁定', 'HOLD-DOWN') : bi('点火建压', 'IGNITION')
      if (countdownClock.textContent !== time) countdownClock.textContent = time
      setText(countdownStage, snapshot.countdownPaused ? `${bi('已暂停', 'PAUSED')} · ${stage}` : stage)
    }
    // "尚未起跑"是派生的，不是仿真层的状态位：还在发射台上且仿真时间为零。
    const atStart = snapshot.state.t === 0 && (snapshot.state.phase === 'PRELAUNCH' ||
      snapshot.config.vehicle === 'STARSHIP' && snapshot.state.phase === 'HYPERSONIC_ENTRY')

    launchPrompt.hidden = !(atStart && snapshot.paused && !countingDown && !snapshot.countdownPaused && snapshot.stopReason === null)
    live.hidden = snapshot.paused || countingDown || !!snapshot.countdownPaused || snapshot.stopReason !== null
    statusBar.update({
      vehicle: snapshot.config.vehicle,
      phase: snapshot.state.phase,
      recoveryMode: snapshot.config.recoveryMode,
      paused: snapshot.paused && !countingDown,
      outcome: companion && snapshot.stopReason === null ? null : snapshot.outcome,
      multiBooster: multi,
      stopReason: snapshot.stopReason,
      atStart,
      flightTimeS: snapshot.state.t,
    })

    const mission = missionOf(snapshot.config)
    const sequence: readonly Phase[] = MISSION_PHASES[mission]
    const idx = sequence.indexOf(snapshot.state.phase)
    setText(phaseNumber, `${idx >= 0 ? idx + 1 : '—'}/${sequence.length}`)

    controlBar.update({
      paused: snapshot.paused,
      countingDown,
      countdownPaused: snapshot.countdownPaused,
      atStart,
      stopped: snapshot.stopReason !== null,
      timeScale: snapshot.config.timeScale,
      autoWarp: snapshot.autoWarp,
    })
    controlHud.update({
      t: snapshot.missionTimeS, phase: snapshot.state.phase, vehicle: snapshot.config.vehicle,
      paused: snapshot.paused, countingDown: countdownActive, stopped: snapshot.stopReason !== null,
    })

    readouts.update(snapshot.state, snapshot.derived, snapshot.command, snapshot.telemetry)
    flightInstruments.update(snapshot.config.vehicle, snapshot.derived, snapshot.actuator, multi)
    if (!cornerHud.element.hidden || leavingHeavy) cornerHud.update(snapshot)
    eventArc.update(snapshot.state.t, snapshot.telemetry.events(), snapshot.config.recoveryMode, snapshot.config.vehicle, snapshot.countdownRemainingS,
      snapshot.config.vehicle === 'FALCON_HEAVY' ? mission : undefined, companion?.capsule)
    drawerPanel.update(snapshot)
    decisionLogModal.update(snapshot.telemetry.allDecisions())
  }

  const shortcutHints = [
    [drawerButton, 'toggleEngineering', ['工程数据面板', 'Engineering Panel']],
    [drawerClose, 'toggleEngineering', ['关闭数据面板', 'Close Engineering Panel']],
    [audioButton, 'toggleMute', audioLabel],
    [guidanceClose, 'toggleGuidance', guidanceCloseLabel],
    [decisionLogButton, 'toggleDecisionLog', ['算法决策日志', 'Guidance Decision Log']],
  ] as const

  function updateShortcutHints(): void {
    cameraBar.setHudShortcut(bindings.current.keyboard.toggleControlHud)
    for (const [element, action, label] of shortcutHints) {
      const chord = bindings.current.keyboard[action]
      if (chord) element.setAttribute('aria-keyshortcuts', ariaChord(chord))
      else element.removeAttribute('aria-keyshortcuts')
      attachTooltip(element, label, { shortcut: chord ?? undefined })
    }
  }

  updateShortcutHints()
  const unsubscribeBindings = bindings.subscribe(updateShortcutHints)

  function dispose(): void {
    hideTooltip()
    stopPointerFocusRelease()
    delete document.documentElement.dataset.uiQuality
    unsubscribeLocale()
    unsubscribeBindings()
    document.removeEventListener('click', closeOutsideMenus)
    window.removeEventListener('keydown', onInfoDialogKeyDown, true)
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('resize', onResize)
    help.dispose()
    resetDialog.dispose()
    cancelReset.removeEventListener('click', resetDialog.close)
    confirmReset.removeEventListener('click', acceptReset)
    disclaimer.close()
    specs.close()
    monteCarloModal.dispose()
    stopCleanControls?.()
    stopCleanControls = undefined
    stopTopBarAutoHide?.()
    stopTopBarAutoHide = undefined
    hud.dispose()
    backdrop.dispose()
    readouts.dispose()
    eventArc.dispose()
    drawerPanel.dispose()
    decisionLogModal.dispose()
    home?.dispose()
    container.innerHTML = ''
  }

  function renderTaskName(): void {
    const module = homeOptions?.vehicles.find(vehicle => vehicle.vehicle === currentConfig.vehicle)
    const profile = module?.profiles.find(profile => profile.id === summaryModel?.mission)
    taskName.textContent = module && profile ? `${module.code.toUpperCase()} · ${profile.label}` : TASK_NAMES[currentConfig.vehicle]
    taskName.title = taskName.textContent
    shortTaskName.textContent = bi(...SHORT_TASK_NAMES[currentConfig.vehicle])
    shortTaskName.title = taskName.textContent
  }

  function applyConfig(config: SimConfig, model?: HomeLobbyModel): void {
    eventArc.closePopover()
    currentConfig = config
    const heavy = config.vehicle === 'FALCON_HEAVY'
    const suborbital = config.vehicle === 'NEW_SHEPARD'
    if (!heavy && boosterBar) {
      boosterBar.element.remove()
      boosterBar = undefined
      cameraBar.setHeavyCameraState(null)
      controlHud.setHeavyCameraState(null)
    }
    if (!suborbital && companionBar) {
      companionBar.element.remove()
      companionBar = undefined
    }
    if (!heavy && !suborbital && viewportOverlay) {
      viewportOverlay.element.remove()
      viewportOverlay = undefined
      root.style.removeProperty('--fh-pip-bottom')
    }
    if (model) { summaryModel = model; home?.update(model) }
    renderTaskName()
    cameraBar.setRecoveryMode(config.recoveryMode)
    controlHud.setRecoveryMode(config.recoveryMode)
    cameraBar.setCompanionDirector(suborbital)
    controlHud.setCompanionDirector(suborbital)
    drawerPanel.applyConfig(config)
    monteCarloButton.disabled = heavy
    if (heavy && monteCarloModal.element.open) monteCarloModal.dismiss()
    monteCarloModal.setVehicle(config.vehicle)
  }

  applyConfig(initialConfig, summaryModel)
  onResize()
  setView(view, false)
  const unsubscribeLocale = onLocaleChange(() => {
    refreshLocalized(root)
    if (!contextRefresh.hidden) setText(contextStatus, bi(...contextLostMessage))
    home?.refreshLocale()
    help.refreshLocale()
    hud.refreshLocale()
    controlHud.refreshLocale()
    renderTaskName()
    if (summaryDialog.open) renderSummary()
    drawerPanel.refreshLocale()
    monteCarloModal.refreshLocale()
    if (lastSnapshot?.config.vehicle === currentConfig.vehicle) update(lastSnapshot)
  })

  return {
    viewportElement,
    get preferences() { return preferences },
    toggleQuality: () => onRenderQualityChange(preferences.quality === 'high' ? 'balanced' : 'high'),
    cameraInput: {
      getContext(target) {
        if (view === 'ASTEROID' || view === 'LUNAR' || root.closest('[inert]')) return 'blocked'
        if (help.element.open) return view === 'HOME' ? 'lobbyOverlay' : 'overlay'
        if (resetDialog.element.open) return 'confirmReset'
        if (inputOverlayDismissal()) return view === 'HOME' ? 'lobbyOverlay' : 'overlay'
        if (isTypingTarget(target instanceof HTMLElement ? target : document.activeElement)) return 'blocked'
        return view === 'SIMULATION' ? view : home?.stage ?? 'blocked'
      },
      dismissOverlay() {
        if (resetDialog.element.open && !help.element.open) resetDialog.dismiss()
        else inputOverlayDismissal()?.()
      },
      confirmReset: acceptReset,
      handleGamepadAction,
      cycleCamera,
      stepTimeScale,
      toggleCleanView() { hud.handleShortcut('toggleCleanView', false) },
      cycleVehicle(direction) { home?.cycle(direction) },
      confirmLobby() { home?.confirm() },
      backToSelection() { home?.backToSelection() },
    },
    update,
    applyConfig,
    setView,
    showFirstVisitDisclaimer() { disclaimer.openOnFirstVisit(view === 'HOME' ? lobbyDisclaimer : simulatorDisclaimer) },
    openDisclaimer: disclaimer.open,
    setCameraMode,
    setContextLost,
    setSceneFading,
    async setAsteroidConfig(config) { await home?.setAsteroidConfig(config) },
    async setLunarConfig(config) { await home?.setLunarConfig(config) },
    setLobbyLoading(loading, mission, error) { home?.setLoading(loading, mission, error) },
    setSolveStatus(status) { home?.setSolveStatus(status) },
    openMonteCarlo: monteCarloModal.open,
    setFps(fps) {
      const text = String(fps)
      if (fpsNumber.data === text) return
      fpsNumber.data = text
      fpsLabel.hidden = false
    },
    dispose,
  }
}
