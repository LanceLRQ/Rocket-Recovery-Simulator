import { heavyMissionForRecovery, heavyRecoveryForMission } from '@/app/missionModules'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import type { createAsteroidLobby } from './asteroidLobby'
import { bi, SELECT_ROCKET_LABEL, type BilingualText } from '@/i18n'
import type { RenderQuality, ShowcaseStage } from '@/render'
import type { MissionId, SimConfig, VehicleId } from '@/types'
import { createCountryFlag, type CountryCode } from './countryFlag'
import { PROJECT_GITHUB_URL } from './disclaimerModal'
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  createIcon,
  Crosshair,
  Moon,
  Loader2,
  Rocket,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Vibrate,
  X,
} from './icons'
import { bindLocale, createLanguageToggle, el, refreshLocalized } from './localizedDom'
import { attachTooltip } from './tooltip'
import './homeLobby.css'

interface HelpText {
  title: string
  summary: string
  effectUp: string
  effectDown: string
  nominal: string
}

export interface ViewPreferences {
  night: boolean
  quality: RenderQuality
  shake: boolean
  soot?: boolean
  muted: boolean
  volume: number
}

export type LobbySolver = 'solveDroneShipSite' | 'solveEntryInterface'
export interface SolveStatus { busy: boolean; message: string | BilingualText }

type LobbyField = { id: string; label: string; help: HelpText; display: string } & (
  | { kind: 'number' | 'range'; value: number; min?: number; max?: number; step: number; unit?: string;
    disabled: boolean; format(value: number): string; patch(value: number): Partial<SimConfig> }
  | { kind: 'text'; value: string; patch(value: string): Partial<SimConfig> | null }
  | { kind: 'select'; value: number; options: readonly { value: number; label: string }[]; patch(value: number): Partial<SimConfig> }
  | { kind: 'toggle'; value: boolean; patch(value: boolean): Partial<SimConfig> }
  | { kind: 'solve'; action: LobbySolver; button: string }
)

export interface HomeLobbyModel {
  vehicle: VehicleId
  mission: MissionId
  recoveryHelp: HelpText
  targetSite?: { latitude: number; longitude: number }
  groups: readonly { title: string; advanced?: boolean; fields: readonly LobbyField[] }[]
}

interface LobbyVehicle {
  vehicle: VehicleId
  title: string
  code: string
  badge: string
  thumbnail: string
  manufacturer: { country: CountryCode; name: BilingualText }
  site: { name: string; latitude: number; longitude: number; description: string }
  cardSummaryPill?: string
  profiles: readonly { id: MissionId; label: string; cardLabel: string; recovery: string; target: string }[]
  specs: readonly { label: string; value: string }[]
}

export interface HomeLobbyOptions {
  model: HomeLobbyModel
  vehicles: readonly LobbyVehicle[]
  guideButton?: HTMLButtonElement
  disclaimerButton?: HTMLButtonElement
  mastheadSpecsButton?: HTMLButtonElement
  specsButton?: HTMLButtonElement
  callbacks: {
    onDomainChange?(domain: 'EARTH_ROCKET' | 'ASTEROID_SAMPLING'): void
    onAsteroidProfileChange?(profile: AsteroidProfileId): void
    onAsteroidConfigChange?(patch: Partial<AsteroidSimConfig>): void
    onMissionChange(mission: MissionId): void
    onShowcaseStageChange?(stage: ShowcaseStage): void
    onConfigChange(patch: Partial<SimConfig>): void
    onRestoreDefaults(): void
    onLaunch(): void
    onMonteCarlo(): void
    onSolve(action: LobbySolver): void
    onNightModeChange(night: boolean): void
    onRenderQualityChange(quality: RenderQuality): void
    onCameraShakeChange(enabled: boolean): void
  }
}

function siteCoordinates(latitude: number, longitude: number): string {
  return `${Math.abs(latitude).toFixed(3)}°${latitude < 0 ? 'S' : 'N'} ${Math.abs(longitude).toFixed(3)}°${longitude < 0 ? 'W' : 'E'}`
}

let nextLobbyId = 0

function button(className: string, label: string | BilingualText, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

export function createHomeLobby({ model, vehicles, guideButton, disclaimerButton, mastheadSpecsButton, specsButton, callbacks }: HomeLobbyOptions) {
  const id = `lobby-${++nextLobbyId}`
  const element = el('section', 'home-lobby')
  bindLocale(element, ['任务大厅', 'Mission Lobby'], 'aria-label')

  const masthead = el('header', 'lobby-masthead')
  const identity = el('div', 'lobby-masthead__identity')
  const title = el('h1', 'lobby-title')
  const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  mark.setAttribute('class', 'lobby-title__mark')
  mark.setAttribute('viewBox', '0 0 40 40')
  mark.setAttribute('fill', 'none')
  mark.setAttribute('aria-hidden', 'true')
  mark.innerHTML = '<polygon points="20,4 35,12.5 35,27.5 20,36 5,27.5 5,12.5" stroke="rgba(244,247,252,0.28)" stroke-width="1.4"/><path d="M20 10 L24 23 L20 20.5 L16 23 Z" fill="#f4f7fc"/><path d="M18 24.5 L20 31 L22 24.5 Z" fill="#ff9a5c"/>'
  title.append(mark, el('span', 'lobby-title__word', 'Touchdown'), el('span', 'lobby-title__accent', 'Lab'))
  const site = el('p', 'lobby-site')
  identity.append(title, el('p', 'lobby-subtitle', ['航天着陆实验室 · 航天器着陆与回收三维仿真系统', 'Spacecraft Landing & Recovery Simulator']), site)
  const preview = el('div', 'lobby-masthead__actions lobby-preview')
  preview.setAttribute('role', 'group')
  bindLocale(preview, ['场景预览设置', 'Scene Preview Settings'], 'aria-label')
  const light = button('lobby-preview__button ui-button--icon-only', '', () => callbacks.onNightModeChange(light.getAttribute('aria-pressed') !== 'true'))
  const sunIcon = createIcon(Sun, { size: 16 })
  const moonIcon = createIcon(Moon, { size: 16 })
  light.append(sunIcon)
  bindLocale(light, ['夜间光照', 'Night Mode'], 'aria-label')
  attachTooltip(light, () => light.getAttribute('aria-pressed') === 'true'
    ? bi('当前夜间光照 · 点击切换白天', 'Night Lighting · Switch to Day')
    : bi('当前白天光照 · 点击切换夜间', 'Day Lighting · Switch to Night'))

  const shake = button('lobby-preview__button ui-button--icon-only', '', () => callbacks.onCameraShakeChange(shake.getAttribute('aria-pressed') !== 'true'))
  shake.append(createIcon(Vibrate, { size: 16 }))
  bindLocale(shake, ['镜头微震', 'Camera Shake'], 'aria-label')
  attachTooltip(shake, () => shake.getAttribute('aria-pressed') === 'true'
    ? bi('镜头微震：已开启', 'Camera Shake: On')
    : bi('镜头微震：已关闭', 'Camera Shake: Off'))

  const quality = el('select', 'lobby-preview__select')
  bindLocale(quality, ['渲染画质', 'Quality'], 'aria-label')
  attachTooltip(quality, ['渲染画质设置', 'Render Quality'])
  const high = el('option', undefined, ['高画质', 'High Quality'])
  high.value = 'high'
  const balanced = el('option', undefined, ['流畅优先', 'Balanced'])
  balanced.value = 'balanced'
  quality.append(high, balanced)
  const qualityDisplay = el('span', 'lobby-preview__select-display')
  qualityDisplay.setAttribute('aria-hidden', 'true')
  const qualityLabel = el('span', 'lobby-preview__select-label')
  qualityDisplay.append(qualityLabel, createIcon(ChevronDown, { size: 13 }))
  function syncQualityLabel(): void {
    qualityLabel.textContent = quality.value === 'balanced' ? balanced.textContent : high.textContent
  }
  syncQualityLabel()
  quality.addEventListener('change', () => {
    syncQualityLabel()
    callbacks.onRenderQualityChange(quality.value as RenderQuality)
  })
  const qualityWrap = el('div', 'lobby-preview__select-wrap')
  qualityWrap.append(qualityDisplay, quality)
  const secondary = el('div', 'lobby-masthead__secondary')
  secondary.id = `${id}-settings`
  secondary.append(qualityWrap, shake)
  if (mastheadSpecsButton) secondary.append(mastheadSpecsButton)
  if (guideButton) secondary.append(guideButton)
  if (disclaimerButton) secondary.append(disclaimerButton)
  if (PROJECT_GITHUB_URL) {
    const github = el('a', 'lobby-preview__button lobby-masthead__github ui-button--icon-only')
    github.href = PROJECT_GITHUB_URL
    github.target = '_blank'
    github.rel = 'noopener noreferrer'
    // GitHub mark from Primer Octicons.
    github.innerHTML = '<svg class="ui-icon" width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 2 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>'
    bindLocale(github, ['GitHub 仓库', 'GitHub Repository'], 'aria-label')
    attachTooltip(github, ['GitHub 仓库', 'GitHub Repository'])
    secondary.append(github)
  }
  const languageToggle = createLanguageToggle()
  const more = button('lobby-masthead__more-toggle ui-button--icon-only', '', () => setMenuOpen(masthead.dataset.menuOpen !== 'true'))
  more.append(createIcon(SlidersHorizontal, { size: 16 }))
  more.setAttribute('aria-controls', secondary.id)
  bindLocale(more, ['更多设置', 'More Settings'], 'aria-label')
  preview.append(light, languageToggle, more, secondary)
  masthead.append(preview)

  const selection = el('div', 'lobby-selection')
  const controls = el('div', 'lobby-selection__controls')
  const dock = el('nav', 'lobby-dock')
  bindLocale(dock, ['选择载具', 'Select a Vehicle'], 'aria-label')
  const track = el('div', 'lobby-dock__track')
  const previous = button('lobby-arrow lobby-prev ui-button--icon-only', '', () => cycle(-1))
  const next = button('lobby-arrow lobby-next ui-button--icon-only', '', () => cycle(1))
  previous.append(createIcon(ChevronLeft, { size: 22 }))
  next.append(createIcon(ChevronRight, { size: 22 }))
  bindLocale(previous, ['上一款火箭', 'Previous Rocket'], 'aria-label')
  bindLocale(next, ['下一款火箭', 'Next Rocket'], 'aria-label')
  attachTooltip(previous, ['上一款火箭', 'Previous Rocket'], { shortcut: '←' })
  attachTooltip(next, ['下一款火箭', 'Next Rocket'], { shortcut: '→' })
  dock.append(track, previous, next)
  const dots = el('nav', 'lobby-dots')
  bindLocale(dots, ['载具导航', 'Vehicle Navigation'], 'aria-label')

  const select = button('lobby-select ui-button--with-icon', '', () => {
    if (!loading && stage === 'select') setStage('prepare')
  })
  select.setAttribute('aria-controls', `${id}-setup`)
  const selectLabel = el('span', undefined, SELECT_ROCKET_LABEL)
  const selectBusyLabel = el('span', undefined, ['正在加载载具…', 'Loading Vehicle…'])
  const selectIcon = createIcon(Rocket, { size: 18 })
  const selectSpinner = el('span', 'lobby-select__spinner')
  selectSpinner.append(createIcon(Loader2, { size: 18, className: 'lobby-spinner' }))
  select.append(selectIcon, selectLabel, selectSpinner, selectBusyLabel)
  attachTooltip(select, SELECT_ROCKET_LABEL)
  controls.append(dock, dots, select)
  selection.append(identity, controls)

  const vehicleButtons = new Map<VehicleId, { card: HTMLElement; item: HTMLButtonElement; name: HTMLElement; badge: HTMLElement; dot: HTMLButtonElement }>()
  const summaryPills = new Map<VehicleId, HTMLElement>()
  const profileBadges = new Map<MissionId, HTMLElement>()
  const lastProfile = new Map<VehicleId, MissionId>()
  for (const vehicle of vehicles) {
    const card = el('div', 'lobby-card')
    const item = button('lobby-vehicle', '', () => focusVehicle(vehicle))
    item.dataset.vehicle = vehicle.vehicle
    const artwork = el('span', 'lobby-vehicle__artwork')
    const thumbnail = el('img', 'lobby-vehicle__thumbnail')
    thumbnail.src = vehicle.thumbnail
    thumbnail.alt = ''
    artwork.append(thumbnail)
    const info = el('span', 'lobby-vehicle__info')
    const origin = el('span', 'lobby-vehicle__origin')
    origin.id = `${id}-${vehicle.vehicle}-origin`
    origin.append(createCountryFlag(vehicle.manufacturer.country), el('span', 'lobby-vehicle__manufacturer', vehicle.manufacturer.name))
    const name = el('span', 'lobby-vehicle__name', vehicle.title)
    const badge = el('span', 'lobby-vehicle__badge', vehicle.badge)
    item.setAttribute('aria-label', vehicle.title)
    item.setAttribute('aria-describedby', origin.id)
    info.append(origin, name, badge)
    item.append(artwork, info)
    const choices = el('div', 'lobby-card__profiles')
    if (vehicle.cardSummaryPill !== undefined) {
      const summary = el('span', 'lobby-card__profile', vehicle.cardSummaryPill)
      summary.dataset.summaryPill = 'true'
      choices.append(summary)
      summaryPills.set(vehicle.vehicle, summary)
    } else {
      for (const profile of vehicle.profiles) {
        const choice = el('span', 'lobby-card__profile', profile.cardLabel)
        choice.dataset.profile = profile.id
        choices.append(choice)
        profileBadges.set(profile.id, choice)
      }
    }
    card.append(item, choices)
    track.append(card)
    const dot = button('lobby-dot', '', () => focusVehicle(vehicle))
    dot.setAttribute('aria-label', vehicle.title)
    dots.append(dot)
    vehicleButtons.set(vehicle.vehicle, { card, item, name, badge, dot })
  }

  const setup = el('aside', 'lobby-setup')
  setup.id = `${id}-setup`
  const setupHeader = el('header', 'lobby-setup__header')
  const setupTitle = el('h2', 'lobby-setup__title')
  setupTitle.id = `${id}-title`
  setup.setAttribute('aria-labelledby', setupTitle.id)
  const reset = button('lobby-text-button ui-button--icon-only', '', callbacks.onRestoreDefaults)
  reset.append(createIcon(RotateCcw, { size: 15 }))
  bindLocale(reset, ['恢复默认', 'Restore Defaults'], 'aria-label')
  attachTooltip(reset, ['恢复默认参数', 'Restore Defaults'])
  const back = button('lobby-back lobby-text-button ui-button--with-icon', '', () => setStage('select'))
  back.append(createIcon(ArrowLeft, { size: 16 }), el('span', undefined, ['重选', 'Back']))
  bindLocale(back, ['重选火箭', 'Change Rocket'], 'aria-label')
  attachTooltip(back, ['重选火箭', 'Change Rocket'], { shortcut: 'Esc' })
  const heading = el('div', 'lobby-setup__heading')
  const headingTools = el('div', 'lobby-setup__tools')
  if (specsButton) headingTools.append(specsButton)
  headingTools.append(reset)

  const setupOrigin = el('div', 'lobby-vehicle__origin')
  const profileRow = el('div', 'lobby-profile')
  profileRow.dataset.param = 'recoveryMode'
  heading.append(setupOrigin, setupTitle)
  setupHeader.append(back, heading, headingTools, profileRow)

  const body = el('div', 'lobby-setup__body')
  const dossier = el('div', 'lobby-dossier')
  const setupThumbnail = el('img', 'lobby-dossier__thumbnail')
  setupThumbnail.alt = ''
  const specs = el('dl', 'lobby-specs')
  const placement = el('div', 'lobby-placement')
  const launchSite = el('p', 'lobby-placement__launch')
  const launchCoordinates = el('span', 'lobby-placement__coordinates')
  const landingSite = el('p', 'lobby-placement__target')
  const landingCoordinates = el('span', 'lobby-placement__coordinates')
  placement.append(launchSite, launchCoordinates, landingSite, landingCoordinates)
  dossier.append(setupThumbnail, specs, placement)
  const scroll = el('div', 'lobby-setup__scroll')
  const groups = el('div', 'lobby-groups')
  scroll.append(groups)
  body.append(dossier, scroll)

  const actions = el('footer', 'lobby-actions')
  const launch = button('lobby-launch ui-button--with-icon', '', () => {
    if (!loading && stage === 'prepare') callbacks.onLaunch()
  })
  launch.append(createIcon(Rocket, { size: 16 }), el('span', undefined, ['启动模拟 · LAUNCH', 'LAUNCH']))
  attachTooltip(launch, ['启动模拟', 'Launch Simulation'])
  const monteCarlo = button('lobby-monte-carlo ui-button--with-icon', '', () => {
    if (!loading && stage === 'prepare' && currentModel.vehicle !== 'FALCON_HEAVY') callbacks.onMonteCarlo()
  })
  monteCarlo.setAttribute('aria-haspopup', 'dialog')
  monteCarlo.append(createIcon(Crosshair, { size: 15 }), el('span', undefined, ['蒙特卡洛打靶', 'Monte Carlo']))
  attachTooltip(monteCarlo, () => currentModel.vehicle === 'FALCON_HEAVY'
    ? bi('重型猎鹰多体蒙特卡洛暂未开放', 'Multi-booster Monte Carlo is not yet available for Falcon Heavy')
    : bi('蒙特卡洛打靶', 'Monte Carlo'))
  const setupLoading = el('span', 'lobby-actions__loading')
  setupLoading.append(createIcon(Loader2, { size: 14, className: 'lobby-spinner' }), el('span', undefined, ['加载 3D 模型…', 'Loading 3D…']))
  actions.append(setupLoading, launch, monteCarlo)
  setup.append(setupHeader, body, actions)

  const loadBadge = el('span', 'lobby-card__loading', ['加载 3D 模型…', 'Loading 3D…'])
  const notice = el('p', 'lobby-notice')
  notice.setAttribute('role', 'status')
  notice.hidden = true

  const popup = el('aside', 'lobby-help')
  popup.id = `${id}-help`
  popup.hidden = true
  popup.tabIndex = -1
  popup.setAttribute('role', 'dialog')
  const popupTitle = el('h3')
  popupTitle.id = `${id}-help-title`
  popup.setAttribute('aria-labelledby', popupTitle.id)
  const popupHeader = el('div', 'lobby-help__header')
  const close = button('lobby-text-button ui-button--icon-only', '', () => closeHelp(true))
  close.append(createIcon(X, { size: 15 }))
  bindLocale(close, ['关闭', 'Close'], 'aria-label')
  attachTooltip(close, ['关闭', 'Close'], { shortcut: 'Esc' })
  popupHeader.append(popupTitle, close)
  const popupSummary = el('p')
  const popupDetails = el('dl')
  const helpValues = ([
    ['增大 / 启用', 'Increase / Enable'],
    ['减小 / 关闭', 'Decrease / Disable'],
    ['标称设置', 'Nominal Settings'],
  ] as const).map(label => {
    const value = el('dd')
    popupDetails.append(el('dt', undefined, label), value)
    return value
  })
  popup.append(popupHeader, popupSummary, popupDetails)
  const earthPanel = el('div')
  const asteroidPanel = el('div')
  earthPanel.append(selection, setup)
  const domains = el('div', 'lobby-domains')
  domains.setAttribute('role', 'tablist')
  bindLocale(domains, ['天体任务域', 'Mission domain'], 'aria-label')
  const tabs = ([
    ['EARTH_ROCKET', ['地球 · 火箭回收', 'Earth · Rocket Recovery'], earthPanel],
    ['ASTEROID_SAMPLING', ['小行星 · 天问二号', 'Asteroid · Tianwen-2'], asteroidPanel],
  ] as const).map(([domain, copy, panel]) => {
    const tab = button('lobby-domain', copy, () => callbacks.onDomainChange?.(domain))
    tab.dataset.domain = domain
    tab.id = `${id}-${domain}-tab`
    panel.id = `${id}-${domain}-panel`
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', panel.id)
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    domains.append(tab)
    return tab
  })
  domains.addEventListener('keydown', event => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : Number(event.target === tabs[0])
    for (const [i, tab] of tabs.entries()) tab.tabIndex = i === index ? 0 : -1
    tabs[index]!.focus()
  })
  domains.addEventListener('focusout', event => {
    if (domains.contains(event.relatedTarget as Node | null)) return
    for (const tab of tabs) tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1
  })
  element.append(masthead, domains, earthPanel, asteroidPanel, popup, notice)

  let asteroidConfig: AsteroidSimConfig | null = null
  let asteroidLobby: ReturnType<typeof createAsteroidLobby> | undefined

  async function setAsteroidConfig(config: AsteroidSimConfig | null) {
    const domainChanged = !!config !== !!asteroidConfig
    asteroidConfig = config
    const domain = config ? 'ASTEROID_SAMPLING' : 'EARTH_ROCKET'
    element.dataset.domain = domain
    for (const tab of tabs) {
      const selected = tab.dataset.domain === domain
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
    }
    earthPanel.hidden = !!config
    asteroidPanel.hidden = !config
    // 地球光照、镜头微震和火箭档案只作用于地球展台。
    light.hidden = shake.hidden = !!config
    if (mastheadSpecsButton) mastheadSpecsButton.hidden = !!config
    if (domainChanged) setStage('select', false)
    if (!config) return
    if (!asteroidLobby) {
      const { createAsteroidLobby } = await import('./asteroidLobby')
      if (!asteroidConfig) return
      if (!asteroidLobby) {
        asteroidLobby = createAsteroidLobby(asteroidConfig, callbacks, id)
        asteroidPanel.append(asteroidLobby.element)
        return
      }
    }
    if (asteroidConfig) asteroidLobby.update(asteroidConfig)
  }

  let helpTrigger: HTMLButtonElement | undefined
  let currentMission: MissionId | undefined
  let currentModel = model
  let stage: ShowcaseStage = 'select'
  let activeIndex = 0
  let focusMission = model.mission
  let loading = false
  let loadError: BilingualText | undefined
  let solveStatus: SolveStatus | null = null
  let updateSolveRow: (() => void) | undefined
  let refreshMissionCopy: ((next: HomeLobbyModel) => void) | undefined
  const fieldSync = new Map<string, (field: LobbyField, localeOnly: boolean) => void>()

  function setMenuOpen(open: boolean): void {
    masthead.dataset.menuOpen = String(open)
    more.setAttribute('aria-expanded', String(open))
  }

  function onOutsidePointerDown(event: PointerEvent): void {
    const target = event.target as Node
    if (masthead.dataset.menuOpen === 'true' && !more.contains(target) && !secondary.contains(target)) setMenuOpen(false)
  }

  function closeHelp(restoreFocus = false): void {
    if (!helpTrigger) return
    helpTrigger.setAttribute('aria-expanded', 'false')
    if (restoreFocus) helpTrigger.focus({ preventScroll: true })
    helpTrigger = undefined
    popup.hidden = true
  }

  function dismissOverlay(): boolean {
    if (helpTrigger) closeHelp(true)
    else if (masthead.dataset.menuOpen === 'true') {
      setMenuOpen(false)
      more.focus({ preventScroll: true })
    } else return false
    return true
  }

  function positionHelp(): void {
    if (!helpTrigger) return
    const anchor = helpTrigger.getBoundingClientRect()
    const { width, height } = popup.getBoundingClientRect()
    const left = Math.max(10, Math.min(anchor.right - width, window.innerWidth - width - 10))
    const below = anchor.bottom + 8
    const top = Math.max(10, below + height <= window.innerHeight - 10 ? below : anchor.top - height - 8)
    popup.style.left = `${left}px`
    popup.style.top = `${top}px`
  }

  function onResize(): void {
    if (window.innerWidth > 767 && masthead.dataset.menuOpen === 'true') setMenuOpen(false)
    positionHelp()
  }

  function helpButton(help: HelpText, label = help.title) {
    function render(): void {
      popupTitle.textContent = help.title
      popupSummary.textContent = help.summary
      for (const [index, value] of [help.effectUp, help.effectDown, help.nominal].entries()) helpValues[index]!.textContent = value
      positionHelp()
    }

    const trigger = button('lobby-help-button ui-button--icon-only', '', () => {
      if (trigger === helpTrigger) { closeHelp(true); return }
      closeHelp()
      helpTrigger = trigger
      trigger.setAttribute('aria-expanded', 'true')
      popup.hidden = false
      render()
      popup.focus({ preventScroll: true })
    })
    trigger.append(createIcon(CircleHelp, { size: 14 }))
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-controls', popup.id)
    trigger.setAttribute('aria-haspopup', 'dialog')
    let currentName = label
    attachTooltip(trigger, () => bi(`${currentName}说明`, `Help for ${currentName}`))
    function update(next: HelpText, name = next.title): void {
      help = next
      currentName = name
      trigger.setAttribute('aria-label', bi(`${name}说明`, `Help for ${name}`))
      if (trigger === helpTrigger) render()
    }
    update(help, label)
    return { trigger, update }
  }

  function onOutsideClick(event: MouseEvent): void {
    const target = event.target as Node
    if (helpTrigger && !popup.contains(target) && !helpTrigger.contains(target) && !languageToggle.contains(target)) {
      closeHelp(popup.contains(document.activeElement))
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (element.dataset.active !== 'true' || element.closest('[inert]') || event.defaultPrevented || event.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return
    const menuOpen = masthead.dataset.menuOpen === 'true'
    if (event.key === 'Escape' && (helpTrigger || stage === 'prepare' || menuOpen)) {
      event.preventDefault()
      if (!dismissOverlay()) setStage('select')
      return
    }
    if (asteroidConfig || stage !== 'select' || helpTrigger || menuOpen || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable]')) return
    event.preventDefault()
    cycle(event.key === 'ArrowLeft' ? -1 : 1)
  }

  function setStage(next: ShowcaseStage, focus = true): void {
    const changed = next !== stage
    stage = next
    closeHelp()
    setMenuOpen(false)
    element.dataset.stage = next
    const preparing = next === 'prepare'
    setup.hidden = !preparing
    setup.toggleAttribute('inert', !preparing)
    selection.hidden = preparing
    select.setAttribute('aria-expanded', String(preparing))
    if (changed) callbacks.onShowcaseStageChange?.(next)
    if (focus) (preparing ? back : select.disabled ? vehicleButtons.get(vehicles[activeIndex]!.vehicle)!.item : select).focus({ preventScroll: true })
  }

  function focusVehicle(vehicle: LobbyVehicle): void {
    if (!asteroidConfig && stage === 'select') callbacks.onMissionChange(lastProfile.get(vehicle.vehicle) ?? vehicle.profiles[0]!.id)
  }

  function cycle(direction: number): void {
    focusVehicle(vehicles[(activeIndex + direction + vehicles.length) % vehicles.length]!)
  }

  function updateFocus(mission: MissionId): void {
    focusMission = mission
    activeIndex = vehicles.findIndex(vehicle => vehicle.profiles.some(profile => profile.id === mission))
    const count = vehicles.length
    const middle = Math.floor(count / 2)
    vehicles.forEach((vehicle, index) => {
      const { card, item, dot } = vehicleButtons.get(vehicle.vehicle)!
      const offset = ((index - activeIndex + count + middle) % count) - middle
      const previousOffset = Number(card.dataset.offset)
      card.toggleAttribute('data-wrap', Math.abs(previousOffset - offset) > middle)
      card.style.setProperty('--offset', String(offset))
      card.dataset.offset = String(offset)
      const hidden = Math.abs(offset) > 2
      card.toggleAttribute('inert', hidden)
      if (hidden) {
        card.dataset.hidden = 'true'
        card.setAttribute('aria-hidden', 'true')
      } else {
        delete card.dataset.hidden
        card.removeAttribute('aria-hidden')
      }
      item.setAttribute('aria-pressed', String(offset === 0))
      if (offset === 0) dot.setAttribute('aria-current', 'true')
      else dot.removeAttribute('aria-current')
      if (offset === 0) card.append(loadBadge)
      summaryPills.get(vehicle.vehicle)?.toggleAttribute('data-current', offset === 0)
      for (const profile of vehicle.profiles) {
        profileBadges.get(profile.id)?.toggleAttribute('data-current', profile.id === mission || profile.id === lastProfile.get(vehicle.vehicle) && offset !== 0)
      }
    })
    const { name, latitude, longitude } = vehicles[activeIndex]!.site
    site.textContent = `${name} · ${siteCoordinates(latitude, longitude)}`
  }

  function setLoading(busy: boolean, mission = currentModel.mission, error?: BilingualText): void {
    loading = busy
    loadError = error
    updateFocus(mission)
    loadBadge.hidden = !busy
    selectIcon.classList.toggle('lobby-icon--hidden', busy)
    selectLabel.hidden = busy
    selectSpinner.hidden = !busy
    selectBusyLabel.hidden = !busy
    setupLoading.hidden = !busy
    for (const action of [select, launch]) {
      action.disabled = busy
      action.setAttribute('aria-busy', String(busy))
    }
    monteCarlo.disabled = busy || currentModel.vehicle === 'FALCON_HEAVY'
    monteCarlo.setAttribute('aria-busy', String(busy))
    reset.disabled = busy
    scroll.toggleAttribute('inert', busy)
    notice.hidden = !error
    notice.textContent = error ? bi(...error) : ''
  }

  let swipeStart: Touch | undefined
  track.addEventListener('touchstart', event => { swipeStart = event.touches.length === 1 ? event.touches[0] : undefined }, { passive: true })
  track.addEventListener('touchend', event => {
    const start = swipeStart
    swipeStart = undefined
    const end = Array.from(event.changedTouches).find(touch => touch.identifier === start?.identifier)
    if (!start || !end) return
    const dx = end.clientX - start.clientX
    if (Math.abs(dx) < 35 || Math.abs(dx) < Math.abs(end.clientY - start.clientY)) return
    if (event.cancelable) event.preventDefault()
    cycle(dx < 0 ? 1 : -1)
  }, { passive: false })
  let wheelDelta = 0
  let wheelHandled = false
  let lastWheelMs = -Infinity
  track.addEventListener('wheel', event => {
    if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
    if (event.cancelable) event.preventDefault()
    if (event.timeStamp - lastWheelMs > 200) {
      wheelHandled = false
      wheelDelta = 0
    }
    lastWheelMs = event.timeStamp
    if (wheelHandled) return
    wheelDelta += event.deltaX * (event.deltaMode === 1 ? 16 : 1)
    if (Math.abs(wheelDelta) < 35) return
    wheelHandled = true
    cycle(wheelDelta > 0 ? 1 : -1)
  }, { passive: false })

  function addField(parent: HTMLElement, field: LobbyField): void {
    const row = el('div', `lobby-field lobby-field--${field.kind}`)
    row.dataset.param = field.id
    const label = el('label', 'lobby-field__label', field.label)
    const controlId = `${id}-${field.id}`
    label.htmlFor = controlId
    const heading = el('div', 'lobby-field__heading')
    const help = helpButton(field.help, field.label)
    heading.append(label, help.trigger)
    row.append(heading)
    parent.append(row)

    function sync(render: (next: LobbyField, localeOnly: boolean) => void): void {
      fieldSync.set(field.id, (next, localeOnly) => {
        if (localeOnly) {
          label.textContent = next.label
          help.update(next.help, next.label)
        }
        render(next, localeOnly)
      })
    }

    if (field.kind === 'solve') {
      const solve = button('lobby-solve', field.button, () => callbacks.onSolve(field.action))
      solve.id = controlId
      const status = el('p', 'lobby-solve-status')
      status.setAttribute('role', 'status')
      status.id = `${controlId}-status`
      solve.setAttribute('aria-describedby', status.id)
      row.append(solve, status)
      let idleStatus = field.display
      updateSolveRow = () => {
        solve.disabled = solveStatus?.busy ?? false
        const message = solveStatus?.message ?? idleStatus
        status.textContent = typeof message === 'string' ? message : bi(...message)
      }
      sync(next => {
        if (next.kind !== 'solve') return
        solve.textContent = next.button
        idleStatus = next.display
        updateSolveRow?.()
      })
      return
    }

    if (field.kind === 'select') {
      const select = el('select', 'lobby-field__control')
      select.id = controlId
      let current = field
      for (const option of field.options) select.add(new Option(option.label, String(option.value)))
      select.addEventListener('change', () => callbacks.onConfigChange(current.patch(Number(select.value))))
      row.append(select)
      sync((next, localeOnly) => {
        if (next.kind !== 'select') return
        current = next
        if (localeOnly) next.options.forEach((option, i) => { select.options[i].text = option.label })
        else select.value = String(next.value)
      })
      return
    }

    const input = el('input', 'lobby-field__control')
    input.id = controlId
    row.append(input)
    if (field.kind === 'text') {
      input.type = 'text'
      if (field.id === 'countdownDurationS') input.inputMode = 'numeric'
      input.spellcheck = false
      let current = field
      input.addEventListener('change', () => {
        const patch = current.patch(input.value)
        if (patch) callbacks.onConfigChange(patch)
        else input.value = current.value
      })
      sync((next, localeOnly) => {
        if (next.kind !== 'text') return
        current = next
        if (!localeOnly) input.value = next.value
      })
      return
    }
    if (field.kind === 'toggle') {
      input.type = 'checkbox'
      let current = field
      input.addEventListener('change', () => callbacks.onConfigChange(current.patch(input.checked)))
      sync((next, localeOnly) => {
        if (next.kind === 'toggle') {
          current = next
          if (!localeOnly) input.checked = next.value
        }
      })
      return
    }

    input.type = field.kind
    if (field.kind === 'number') input.inputMode = Number.isInteger(field.step) ? 'numeric' : 'decimal'
    input.step = String(field.step)
    if (field.min !== undefined) input.min = String(field.min)
    if (field.max !== undefined) input.max = String(field.max)
    let current = field
    const readout = el('output', 'lobby-field__value')
    readout.htmlFor = controlId
    if (field.kind === 'range') {
      row.append(readout)
      input.addEventListener('input', () => { readout.textContent = current.format(input.valueAsNumber) })
    } else if (field.unit) row.append(el('span', 'lobby-field__unit', field.unit))
    input.addEventListener('change', () => {
      const value = input.valueAsNumber
      if (!Number.isFinite(value) || input.validity.rangeUnderflow || input.validity.rangeOverflow) {
        input.value = String(current.value)
        return
      }
      callbacks.onConfigChange(current.patch(value))
    })
    sync((next, localeOnly) => {
      if (next.kind !== 'number' && next.kind !== 'range') return
      current = next
      if (!localeOnly) input.value = String(next.value)
      if (next.kind === 'number' && next.unit) input.setAttribute('aria-label', `${next.label} (${next.unit})`)
      input.disabled = next.disabled
      readout.textContent = next.kind === 'range' && localeOnly ? next.format(input.valueAsNumber) : next.display
    })
  }

  function renderHeavySelector(mission: MissionId, focusedOption?: string): void {
    const { side, core } = heavyRecoveryForMission(mission)!
    const land = ['陆地 RTLS', 'Land RTLS'] as const
    const sea = ['海上 ASDS', 'Sea ASDS'] as const
    const expendable = ['一次性弃用', 'Expendable'] as const
    const groups = [
      ['side', ['双侧', 'Sides'], [
        ['RTLS', land, side === 'RTLS', heavyMissionForRecovery('RTLS', core)],
        ['ASDS', sea, side === 'ASDS', heavyMissionForRecovery('ASDS', core)],
      ]],
      ['core', ['芯级', 'Core'], [
        ['ASDS', sea, core === 'ASDS', heavyMissionForRecovery(side, 'ASDS')],
        ['EXPENDABLE', expendable, core === 'EXPENDABLE', heavyMissionForRecovery(side, 'EXPENDABLE')],
      ]],
    ] as const
    profileRow.dataset.layout = 'heavy-matrix'
    for (const [key, label, options] of groups) {
      const group = el('div', 'lobby-profile__group')
      group.dataset.heavyGroup = key
      group.setAttribute('role', 'group')
      bindLocale(group, label, 'aria-label')
      group.append(el('span', 'lobby-profile__group-label', label))
      profileRow.append(group)
      for (const [mode, copy, pressed, nextMission] of options) {
        const choice = button('lobby-profile__choice', copy, () => {
          if (stage === 'prepare') callbacks.onMissionChange(nextMission)
        })
        choice.dataset.heavyOption = `${key}:${mode}`
        choice.setAttribute('aria-pressed', String(pressed))
        group.append(choice)
        if (choice.dataset.heavyOption === focusedOption) choice.focus({ preventScroll: true })
      }
    }
  }

  function update(next: HomeLobbyModel, localeOnly = false): void {
    currentModel = next
    const nextGroups = next.groups
    const missionChanged = currentMission !== next.mission
    if (missionChanged) {
      const focusWasProfile = profileRow.contains(document.activeElement)
      closeHelp()
      currentMission = next.mission
      solveStatus = null
      updateSolveRow = undefined
      fieldSync.clear()
      lastProfile.set(next.vehicle, next.mission)
      if (!loading) updateFocus(next.mission)
      const vehicle = vehicles.find(vehicle => vehicle.vehicle === next.vehicle)!
      const profiles = vehicle.profiles
      const focusedOption = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.heavyOption : undefined
      profileRow.replaceChildren()
      const profileLabels: HTMLElement[] = []
      if (next.vehicle === 'FALCON_HEAVY') {
        renderHeavySelector(next.mission, focusedOption)
      } else {
        delete profileRow.dataset.layout
        for (const option of profiles) {
          const choice = profiles.length === 1 ? el('span', 'lobby-profile__badge')
            : button('lobby-profile__choice', '', () => { if (stage === 'prepare') callbacks.onMissionChange(option.id) })
          if (choice instanceof HTMLButtonElement) {
            choice.dataset.mission = option.id
            choice.setAttribute('aria-pressed', String(option.id === next.mission))
          }
          profileRow.append(choice)
          if (focusWasProfile && option.id === next.mission && choice instanceof HTMLButtonElement) choice.focus({ preventScroll: true })
          profileLabels.push(choice)
        }
      }
      const recoveryHelp = helpButton(next.recoveryHelp)
      profileRow.append(recoveryHelp.trigger)

      groups.replaceChildren()
      const groupTitles = nextGroups.map(group => {
        const block = el(group.advanced ? 'details' : 'section', 'lobby-group')
        const title = el(group.advanced ? 'summary' : 'h3', 'lobby-group__title')
        block.append(title)
        const fields = el('div', 'lobby-group__fields')
        for (const field of group.fields) addField(fields, field)
        block.append(fields)
        groups.append(block)
        return title
      })
      scroll.scrollTop = 0
      refreshMissionCopy = model => {
        const localizedProfiles = vehicle.profiles
        const profile = localizedProfiles.find(profile => profile.id === model.mission)!
        const { latitude, longitude, description } = vehicle.site
        setupTitle.textContent = vehicle.title
        setupOrigin.replaceChildren(createCountryFlag(vehicle.manufacturer.country), bi(...vehicle.manufacturer.name))
        setupThumbnail.src = vehicle.thumbnail
        launchSite.textContent = description
        launchCoordinates.textContent = siteCoordinates(latitude, longitude)
        landingSite.textContent = profile.target
        profileLabels.forEach((choice, i) => { choice.textContent = localizedProfiles[i].label })
        recoveryHelp.update(model.recoveryHelp)
        specs.replaceChildren(...vehicle.specs.map(spec => {
          const row = el('div')
          row.append(el('dt', undefined, spec.label), el('dd', undefined, spec.value.replace(/(\d) (m|MN)\b/g, '$1\u00a0$2')))
          return row
        }))
        model.groups.forEach((group, i) => { groupTitles[i].textContent = group.title })
      }
    }
    if (missionChanged || localeOnly) refreshMissionCopy?.(next)
    monteCarlo.disabled = loading || next.vehicle === 'FALCON_HEAVY'
    landingCoordinates.textContent = next.targetSite ? siteCoordinates(next.targetSite.latitude, next.targetSite.longitude) : ''
    for (const group of nextGroups) for (const field of group.fields) fieldSync.get(field.id)?.(field, localeOnly)
  }

  function updateLighting(night: boolean): void {
    const icon = night ? moonIcon : sunIcon
    if (light.firstElementChild !== icon) light.replaceChildren(icon)
    light.setAttribute('aria-pressed', String(night))
  }

  document.addEventListener('click', onOutsideClick)
  document.addEventListener('pointerdown', onOutsidePointerDown)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('resize', onResize)
  element.addEventListener('scroll', positionHelp, true)
  void setAsteroidConfig(null)
  update(model)
  setStage('select', false)
  setLoading(false)

  return {
    element,
    get stage() { return asteroidConfig ? 'prepare' as const : stage },
    get overlayOpen() { return !!helpTrigger || masthead.dataset.menuOpen === 'true' },
    dismissOverlay,
    cycle,
    confirm() { (asteroidConfig ? asteroidLobby?.launch : stage === 'select' ? select : launch)?.click() },
    backToSelection() { if (!asteroidConfig) back.click() },
    setAsteroidConfig,
    update,
    refreshLocale() {
      refreshLocalized(element)
      notice.textContent = loadError ? bi(...loadError) : ''
      updateFocus(focusMission)
      updateLighting(light.getAttribute('aria-pressed') === 'true')
      syncQualityLabel()
      for (const vehicle of vehicles) {
        const { item, name, badge, dot } = vehicleButtons.get(vehicle.vehicle)!
        item.setAttribute('aria-label', vehicle.title)
        dot.setAttribute('aria-label', vehicle.title)
        name.textContent = vehicle.title
        badge.textContent = vehicle.badge
        const summary = summaryPills.get(vehicle.vehicle)
        if (summary) summary.textContent = vehicle.cardSummaryPill!
        for (const profile of vehicle.profiles) {
          const choice = profileBadges.get(profile.id)
          if (choice) choice.textContent = profile.cardLabel
        }
      }
      update(currentModel, true)
    },
    setActive(active: boolean) {
      element.dataset.active = String(active)
      element.toggleAttribute('inert', !active)
      setStage('select', false)
    },
    focus() { (asteroidConfig ? tabs[1]! : select.disabled ? vehicleButtons.get(vehicles[activeIndex]!.vehicle)!.item : select).focus({ preventScroll: true }) },
    setLoading,
    setPreferences(preferences: ViewPreferences) {
      updateLighting(preferences.night)
      shake.setAttribute('aria-pressed', String(preferences.shake))
      quality.value = preferences.quality
      syncQualityLabel()
    },
    setSolveStatus(status: SolveStatus | null) { solveStatus = status; updateSolveRow?.() },
    dispose() {
      asteroidConfig = null
      document.removeEventListener('click', onOutsideClick)
      document.removeEventListener('pointerdown', onOutsidePointerDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
      element.removeEventListener('scroll', positionHelp, true)
    },
  }
}
