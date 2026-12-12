import { heavyMissionForRecovery, heavyRecoveryForMission, type MissionModule } from '@/app/missionModules'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import { LUNAR_PROFILES, type LunarProfileId, type LunarSimConfig } from '@/core/lunar/types'
import type { createLunarLobby } from './lunarLobby'
import type { createAsteroidLobby } from './asteroidLobby'
import { bi, CONFIGURE_MISSION_LABEL, type BilingualText } from '@/i18n'
import type { RenderQuality, ShowcaseStage } from '@/render'
import type { MissionDomain, MissionId, SimConfig, VehicleId } from '@/types'
import { createCountryFlag } from './countryFlag'
import { createUpcomingStage, lobbySvg, vehicleArtwork } from './homeLobbyArtwork'
import { ASTEROID_PROFILES, ASTEROID_VEHICLE, LOBBY_DOMAINS, LOBBY_FILTERS, LUNAR_PROFILE_DETAILS, LUNAR_VEHICLE, PLANNED, VISIBLE_LOBBY_DOMAINS,
  type HangarVehicle, type LobbyFilter, type ReadyLobbyDomain } from './homeLobbyDomains'
import { PROJECT_GITHUB_URL } from './disclaimerModal'
import {
  ArrowLeft,
  ChevronDown,
  Layers,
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
import { bindLocale, createLanguageToggle, el, refreshLocalized, setText } from './localizedDom'
import { createBrandWordmarkSvg } from './brandWordmark'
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

export interface HomeLobbyOptions {
  model: HomeLobbyModel
  vehicles: readonly MissionModule[]
  guideButton?: HTMLButtonElement
  disclaimerButton?: HTMLButtonElement
  mastheadSpecsButton?: HTMLButtonElement
  specsButton?: HTMLButtonElement
  callbacks: {
    onDomainChange?(domain: ReadyLobbyDomain): void
    onAsteroidProfileChange?(profile: AsteroidProfileId): void
    onLunarProfileChange?(profile: LunarProfileId): void
    onAsteroidConfigChange?(patch: Partial<AsteroidSimConfig>): void
    onLunarConfigChange?(patch: Partial<LunarSimConfig>): void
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

function bindTabArrows(list: HTMLElement, tabs: readonly HTMLButtonElement[]): void {
  const focusTab = (index: number) => {
    tabs.forEach((tab, i) => { tab.tabIndex = i === index ? 0 : -1 })
    tabs[index]?.focus()
  }
  list.addEventListener('keydown', event => {
    const current = tabs.findIndex(tab => tab === event.target)
    if (current < 0) return
    const count = tabs.length
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (current - 1 + count) % count; break
      case 'ArrowRight': next = (current + 1) % count; break
      case 'Home': next = 0; break
      case 'End': next = count - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    focusTab(next)
  })
  list.addEventListener('focusout', event => {
    if (list.contains(event.relatedTarget as Node | null)) return
    tabs.forEach(tab => { tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1 })
  })
}

export function createHomeLobby({ model, vehicles, guideButton, disclaimerButton, mastheadSpecsButton, specsButton, callbacks }: HomeLobbyOptions) {
  const id = `lobby-${++nextLobbyId}`
  const element = el('section', 'home-lobby')
  bindLocale(element, ['任务大厅', 'Mission Lobby'], 'aria-label')

  const masthead = el('header', 'lobby-masthead')
  const title = el('h1', 'lobby-title')
  title.append(createBrandWordmarkSvg(), el('span', 'lobby-title__sr', 'TouchdownLab'))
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
  qualityDisplay.append(createIcon(Layers, { size: 16, className: 'lobby-preview__quality-icon' }), qualityLabel, createIcon(ChevronDown, { size: 13 }))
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
  const languageToggle = createLanguageToggle({ translateChineseOption: true })
  const more = button('lobby-masthead__more-toggle ui-button--icon-only', '', () => setMenuOpen(masthead.dataset.menuOpen !== 'true'))
  more.append(createIcon(SlidersHorizontal, { size: 16 }))
  more.setAttribute('aria-controls', secondary.id)
  bindLocale(more, ['更多设置', 'More Settings'], 'aria-label')
  preview.append(light, more, secondary, languageToggle)

  const domains = el('nav', 'lobby-domains')
  domains.setAttribute('role', 'tablist')
  bindLocale(domains, ['天体任务域', 'Mission Domain'], 'aria-label')
  const domainIds = [...VISIBLE_LOBBY_DOMAINS]
  const domainTabs = domainIds.map(domainId => {
    const info = LOBBY_DOMAINS[domainId]
    const tab = button('lobby-domain', '', () => selectDomain(domainId))
    tab.id = `${id}-${domainId}-tab`
    tab.dataset.domain = domainId
    tab.dataset.status = info.status
    tab.style.setProperty('--tab-accent', info.accent)
    const icon = lobbySvg('0 0 24 24', info.icon)
    icon.classList.add('lobby-domain__icon')
    const count = info.status === 'upcoming' ? ['规划中', 'Soon'] as const
      : String(domainId === 'EARTH_ROCKET' ? vehicles.length : 1)
    tab.append(icon, el('span', undefined, info.label), el('span', 'lobby-domain__count', count))
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', `${id}-${domainId}-panel`)
    domains.append(tab)
    return tab
  })
  bindTabArrows(domains, domainTabs)
  masthead.append(title, domains, preview)

  const horizon = el('div', 'lobby-horizon')
  const horizonSite = el('p', 'lobby-horizon__site')
  const horizonCoordinates = el('p', 'lobby-horizon__coords')
  horizon.append(horizonSite, horizonCoordinates)

  const marsStage = createUpcomingStage('MARS_EDL')
  const plannedSelection = {
    MARS_EDL: LOBBY_DOMAINS.MARS_EDL.vehicles[0]!,
  }

  const rail = el('aside', 'lobby-rail')
  rail.id = `${id}-rail`
  const railHeader = el('header', 'lobby-rail__head')
  const railHeadingRow = el('div', 'lobby-rail__heading')
  const railTitle = el('h2', 'lobby-rail__title')
  railTitle.id = `${id}-rail-title`
  rail.setAttribute('aria-labelledby', railTitle.id)
  const railStatus = el('span', 'lobby-rail__status')
  const railClose = button('lobby-rail__close', '', () => setSheet(false))
  railClose.append(createIcon(X, { size: 17 }))
  bindLocale(railClose, ['收起机库名录', 'Close Hangar'], 'aria-label')
  const railHeadTools = el('div', 'lobby-rail__head-tools')
  railHeadTools.append(railStatus, railClose)
  railHeadingRow.append(railTitle, railHeadTools)

  const railList = el('div', 'lobby-rail__list')
  const rows = el('div', 'lobby-rail__vehicles')
  rows.id = `${id}-vehicles`
  const filters = el('div', 'lobby-rail__filters')
  filters.setAttribute('role', 'tablist')
  bindLocale(filters, ['按回收方式筛选', 'Filter by Recovery'], 'aria-label')
  const filterTabs = LOBBY_FILTERS.map(([value, copy]) => {
    const tab = button('lobby-filter', copy, () => setFilter(value))
    tab.dataset.filter = value
    tab.id = `${id}-filter-${value}`
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', rows.id)
    filters.append(tab)
    return tab
  })
  bindTabArrows(filters, filterTabs)
  railHeader.append(railHeadingRow, filters)

  const roadmap = el('div', 'lobby-roadmap')
  railList.append(rows, roadmap)
  const railFooter = el('footer', 'lobby-rail__foot')
  const summary = el('div', 'lobby-rail__summary')
  const summarySpecs = el('p')
  const summaryTarget = el('p')
  summary.append(summarySpecs, summaryTarget)
  const profileSeg = el('div', 'lobby-profile-seg')
  profileSeg.setAttribute('role', 'group')
  bindLocale(profileSeg, ['任务剖面', 'Mission Profiles'], 'aria-label')

  const railActions = el('div', 'lobby-rail__actions')
  const mobileActions = el('div', 'lobby-rail__actions')
  const actionButtons = [railActions, mobileActions].map(actions => {
    const direct = button('lobby-launch-direct', '', launchSelected)
    const icon = createIcon(Rocket, { size: 16 })
    const label = el('span')
    direct.append(icon, label)
    const prepare = button('lobby-select lobby-prepare-trigger', '', () => {
      if (stage !== 'select' || !canUseSelection()) return
      prepareOrigin = prepare
      setStage('prepare')
    })
    prepare.append(createIcon(SlidersHorizontal, { size: 15 }), el('span', undefined, CONFIGURE_MISSION_LABEL))
    prepare.setAttribute('aria-haspopup', 'dialog')
    prepare.setAttribute('aria-expanded', 'false')
    actions.append(direct, prepare)
    return { actions, direct, icon, label, prepare }
  })
  const railPrepare = actionButtons[0]!.prepare
  const mobilePrepare = actionButtons[1]!.prepare
  railFooter.append(summary, profileSeg, railActions)
  rail.append(railHeader, railList, railFooter)

  const sheetScrim = el('div', 'lobby-sheet-scrim')
  sheetScrim.setAttribute('aria-hidden', 'true')
  sheetScrim.addEventListener('click', () => setSheet(false))

  const mobile = el('section', 'lobby-mobile-dock')
  bindLocale(mobile, ['当前载具', 'Selected Vehicle'], 'aria-label')
  const switchVehicle = button('lobby-mobile-dock__pick', '', () => setSheet(!sheetOpen))
  switchVehicle.setAttribute('aria-controls', rail.id)
  switchVehicle.setAttribute('aria-haspopup', 'dialog')
  switchVehicle.setAttribute('aria-expanded', 'false')
  const mobileThumb = el('span', 'lobby-mobile-dock__thumb')
  const mobileIdentity = el('span', 'lobby-mobile-dock__identity')
  const mobileName = el('span', 'lobby-mobile-dock__name')
  const mobileSub = el('span', 'lobby-mobile-dock__sub')
  const mobileSwitch = el('span', 'lobby-mobile-dock__switch')
  mobileIdentity.append(mobileName, mobileSub)
  switchVehicle.append(mobileThumb, mobileIdentity, mobileSwitch)
  mobile.append(switchVehicle, mobileActions)

  const lastProfile = new Map<VehicleId, MissionId>()
  function createVehicleRow(vehicle: HangarVehicle, onClick: () => void) {
    const row = button('lobby-vehicle', '', () => {
      onClick()
      if (sheetOpen) setSheet(false)
    })
    row.dataset.vehicle = vehicle.id
    bindLocale(row, vehicle.name, 'aria-label')
    const thumb = el('span', 'lobby-vehicle__thumb')
    thumb.append(vehicleArtwork(vehicle.artwork))
    const info = el('span', 'lobby-vehicle__info')
    const manufacturer = el('span', 'lobby-vehicle__origin')
    manufacturer.append(createCountryFlag(vehicle.manufacturer.country), el('span', 'lobby-vehicle__manufacturer', vehicle.manufacturer.name))
    const mode = el('span', 'lobby-vehicle__mode')
    mode.id = `${id}-${vehicle.id}-mode`
    const annotation = el('span', undefined, vehicle.annotation)
    const busy = el('span', 'lobby-vehicle__loading')
    busy.append(createIcon(Loader2, { size: 13, className: 'lobby-spinner' }), el('span', undefined, ['加载中…', 'Loading…']))
    busy.hidden = true
    row.setAttribute('aria-describedby', mode.id)
    mode.append(annotation, busy)
    info.append(el('span', 'lobby-vehicle__name', vehicle.name), manufacturer)
    row.append(thumb, info, mode)
    return { vehicle, row, annotation, busy }
  }

  const earthRows = vehicles.map(module => ({
    module,
    ...createVehicleRow({
      id: module.vehicle, name: module.titleCopy, artwork: { src: module.thumbnail },
      manufacturer: module.manufacturer, annotation: module.hangar.annotation,
    }, () => chooseRocket(module)),
  }))
  const asteroidRow = createVehicleRow(ASTEROID_VEHICLE, () => {})
  const lunarRows = LOBBY_DOMAINS.LUNAR_LANDING.vehicles.map(vehicle => {
    const entry = createVehicleRow(vehicle, () => {})
    entry.row.disabled = vehicle.id !== LUNAR_VEHICLE.id
    return entry
  })
  const marsRows = LOBBY_DOMAINS.MARS_EDL.vehicles.map(vehicle =>
    createVehicleRow(vehicle, () => { plannedSelection.MARS_EDL = vehicle; renderSelection() }))
  const rosters = { EARTH_ROCKET: earthRows, ASTEROID_SAMPLING: [asteroidRow], LUNAR_LANDING: lunarRows, MARS_EDL: marsRows }

  const setup = el('aside', 'lobby-setup')
  setup.id = `${id}-setup`
  const setupHeader = el('header', 'lobby-setup__header')
  const setupTitle = el('h2', 'lobby-setup__title')
  setupTitle.id = `${id}-title`
  setup.setAttribute('role', 'dialog')
  setup.setAttribute('aria-labelledby', setupTitle.id)
  const reset = button('lobby-text-button ui-button--icon-only', '', callbacks.onRestoreDefaults)
  reset.append(createIcon(RotateCcw, { size: 15 }))
  bindLocale(reset, ['恢复默认', 'Restore Defaults'], 'aria-label')
  attachTooltip(reset, ['恢复默认参数', 'Restore Defaults'])
  const back = button('lobby-back lobby-text-button ui-button--with-icon', '', () => setStage('select'))
  back.append(createIcon(ArrowLeft, { size: 16 }), el('span', undefined, ['返回机库', 'Back']))
  attachTooltip(back, ['返回机库', 'Back'], { shortcut: 'Esc' })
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
    if (domain === 'EARTH_ROCKET' && stage === 'prepare') launchSelected()
  })
  const launchText = el('span', 'lobby-launch__text')
  launchText.append(el('span', 'lobby-launch__main', ['启动模拟', 'Launch Simulation']))
  launch.append(createIcon(Rocket, { size: 16 }), launchText)
  attachTooltip(launch, ['启动模拟', 'Launch Simulation'])
  const monteCarlo = button('lobby-monte-carlo ui-button--with-icon', '', () => {
    if (domain === 'EARTH_ROCKET' && stage === 'prepare' && !loading && currentModel.vehicle !== 'FALCON_HEAVY') callbacks.onMonteCarlo()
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
  const panels = new Map(domainIds.map(domainId => {
    const panel = el('div')
    panel.id = `${id}-${domainId}-panel`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', `${id}-${domainId}-tab`)
    return [domainId, panel] as const
  }))
  const upcomingStages = [
    ...(domainIds.includes('MARS_EDL') ? [marsStage.element] : []),
  ]
  element.append(...upcomingStages, el('div', 'lobby-scrim'), horizon, masthead,
    ...panels.values(), sheetScrim, setup, popup, notice)

  let helpTrigger: HTMLButtonElement | undefined
  let currentMission: MissionId | undefined
  let currentModel = model
  let stage: ShowcaseStage = 'select'
  let domain: MissionDomain = 'EARTH_ROCKET'
  let sceneDomain: ReadyLobbyDomain = 'EARTH_ROCKET'
  let requestedSceneDomain: ReadyLobbyDomain = sceneDomain
  let filter: LobbyFilter = 'all'
  let sheetOpen = false
  let focusMission = model.mission
  let mobileVehicle: HangarVehicle | undefined
  let asteroidConfig: AsteroidSimConfig | null = null
  let asteroidProfile: AsteroidProfileId = 'TW2_SAMPLING'
  let asteroidLobby: ReturnType<typeof createAsteroidLobby> | undefined
  let lunarConfig: LunarSimConfig | null = null
  let lunarLobby: ReturnType<typeof createLunarLobby> | undefined
  let loading = false
  let prepareOrigin: HTMLButtonElement | undefined
  let solveStatus: SolveStatus | null = null
  let updateSolveRow: (() => void) | undefined
  let refreshMissionCopy: ((next: HomeLobbyModel) => void) | undefined
  const fieldSync = new Map<string, (field: LobbyField, localeOnly: boolean) => void>()

  function setMenuOpen(open: boolean): void {
    masthead.dataset.menuOpen = String(open)
    more.setAttribute('aria-expanded', String(open))
  }

  function onOutsideSettings(event: Event): void {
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
    } else if (sheetOpen) setSheet(false)
    else return false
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

  function isSheetViewport(): boolean {
    return window.innerWidth <= 820 && !(window.innerHeight <= 460 && window.innerWidth > window.innerHeight)
  }

  function onResize(): void {
    if (masthead.dataset.menuOpen === 'true') setMenuOpen(false)
    const compact = isSheetViewport()
    const focus = document.activeElement
    if (!compact && sheetOpen) setSheet(false, false)
    syncStage()
    if (stage === 'select' && (compact && !sheetOpen && rail.contains(focus) || !compact && mobile.contains(focus))) {
      focusSelection()
    }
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
    onOutsideSettings(event)
    const target = event.target as Node
    if (helpTrigger && !popup.contains(target) && !helpTrigger.contains(target) && !languageToggle.contains(target)) {
      closeHelp(popup.contains(document.activeElement))
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (element.dataset.active !== 'true' || element.closest('[inert]') || event.defaultPrevented || event.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return
    const menuOpen = masthead.dataset.menuOpen === 'true'
    if (event.key === 'Escape') {
      if (dismissOverlay()) event.preventDefault()
      else if (stage === 'prepare') {
        event.preventDefault()
        setStage('select')
      }
      return
    }
    if (sheetOpen && event.key === 'Tab') {
      const focusable = Array.from(rail.querySelectorAll<HTMLButtonElement>('button:enabled'))
        .filter(button => button.tabIndex >= 0 && !button.closest('[hidden]'))
      const edge = event.shiftKey ? focusable[0] : focusable.at(-1)
      if (document.activeElement === edge || !rail.contains(document.activeElement)) {
        event.preventDefault()
        const next = event.shiftKey ? focusable.at(-1) : focusable[0]
        next?.focus()
      }
      return
    }
    if (stage !== 'select' || helpTrigger || menuOpen || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
    if (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable]')) return
    const row = cycle(event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1)
    if (!row) return
    event.preventDefault()
    if (event.target instanceof Node && rows.contains(event.target)) row.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: 'nearest' })
  }

  function syncStage(): void {
    const preparing = stage === 'prepare'
    const earthSetup = preparing && domain === 'EARTH_ROCKET'
    setup.hidden = !earthSetup
    setup.toggleAttribute('inert', !earthSetup)
    if (asteroidLobby) {
      const asteroidSetup = preparing && domain === 'ASTEROID_SAMPLING'
      asteroidLobby.element.hidden = !asteroidSetup
      asteroidLobby.element.toggleAttribute('inert', !asteroidSetup)
    }
    if (lunarLobby) {
      const lunarSetup = preparing && domain === 'LUNAR_LANDING'
      lunarLobby.element.hidden = !lunarSetup
      lunarLobby.element.toggleAttribute('inert', !lunarSetup)
      if (!lunarSetup) lunarLobby.dismiss()
    }
    const compact = isSheetViewport()
    rail.toggleAttribute('inert', preparing || (compact && !sheetOpen))
    mobile.toggleAttribute('inert', preparing || sheetOpen || !compact)
    masthead.toggleAttribute('inert', sheetOpen)
    horizon.setAttribute('aria-hidden', String(preparing))
    railClose.hidden = !sheetOpen
    switchVehicle.setAttribute('aria-expanded', String(sheetOpen))
    for (const { prepare } of actionButtons) {
      prepare.setAttribute('aria-expanded', String(preparing))
      prepare.setAttribute('aria-controls', domain === 'ASTEROID_SAMPLING' ? `${id}-asteroid-setup` : domain === 'LUNAR_LANDING' ? `${id}-lunar-setup` : setup.id)
    }
  }

  function setSheet(open: boolean, restoreFocus = true): void {
    if (open === sheetOpen || (open && (!isSheetViewport() || stage !== 'select'))) return
    sheetOpen = open
    element.dataset.sheet = open ? 'open' : 'closed'
    if (open) {
      setMenuOpen(false)
      rail.setAttribute('role', 'dialog')
      rail.setAttribute('aria-modal', 'true')
      currentRow()?.scrollIntoView?.({ block: 'nearest' })
    } else {
      rail.removeAttribute('role')
      rail.removeAttribute('aria-modal')
    }
    syncStage()
    if (open) railClose.focus({ preventScroll: true })
    else if (restoreFocus) switchVehicle.focus({ preventScroll: true })
  }

  function currentRow(): HTMLButtonElement | null {
    return rows.querySelector<HTMLButtonElement>('[aria-current="true"]')
  }

  function focusSelection(): void {
    const compact = isSheetViewport()
    const preferred = compact ? mobilePrepare : railPrepare
    const target = !preferred.disabled && !preferred.hidden ? preferred
      : compact ? switchVehicle : currentRow()
    target?.focus({ preventScroll: true })
  }

  function setStage(next: ShowcaseStage, focus = true): void {
    const changed = next !== stage
    const wasSheetOpen = sheetOpen
    stage = next
    closeHelp()
    setMenuOpen(false)
    setSheet(false, false)
    element.dataset.stage = stage
    syncStage()
    if (changed) callbacks.onShowcaseStageChange?.(next)
    if (!focus) return
    if (next === 'prepare') {
      const trigger = domain === 'ASTEROID_SAMPLING' ? asteroidLobby?.back : domain === 'LUNAR_LANDING' ? lunarLobby?.back : back
      trigger?.focus({ preventScroll: true })
      if (wasSheetOpen) prepareOrigin = undefined
    } else if (prepareOrigin && !prepareOrigin.disabled && !prepareOrigin.hidden && !prepareOrigin.closest('[inert]')) {
      prepareOrigin.focus({ preventScroll: true })
    } else focusSelection()
  }

  function selectDomain(next: MissionDomain): void {
    if (next === domain && stage === 'select') return
    showDomain(next)
    if (next !== 'MARS_EDL' && next !== requestedSceneDomain) {
      requestedSceneDomain = next
      callbacks.onDomainChange?.(next)
    }
  }

  function showDomain(next: MissionDomain): void {
    domain = next
    const info = LOBBY_DOMAINS[next]
    element.dataset.domain = next
    element.dataset.status = info.status
    element.style.setProperty('--domain-accent', info.accent)
    for (const [i, tab] of domainTabs.entries()) {
      const selected = domainIds[i] === next
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      panels.get(domainIds[i]!)!.hidden = !selected
    }
    marsStage.element.dataset.active = String(next === 'MARS_EDL')
    light.hidden = shake.hidden = next !== 'EARTH_ROCKET'
    if (mastheadSpecsButton) mastheadSpecsButton.hidden = next !== 'EARTH_ROCKET'
    rows.replaceChildren(...rosters[next].map(entry => entry.row))
    roadmap.replaceChildren()
    if (next === 'ASTEROID_SAMPLING') roadmap.append(...LOBBY_DOMAINS[next].brief.map(line => el('p', undefined, line)))
    if (info.status === 'upcoming') {
      const items = el('ul')
      items.append(...info.roadmap.map(line => el('li', undefined, line)))
      roadmap.append(items)
    }
    roadmap.hidden = !roadmap.childElementCount
    filters.hidden = next !== 'EARTH_ROCKET' || vehicles.length < 5
    if (filters.hidden) {
      rows.removeAttribute('role')
      rows.removeAttribute('aria-labelledby')
    } else rows.setAttribute('role', 'tabpanel')
    filter = 'all'
    railList.scrollTop = 0
    panels.get(next)!.append(rail, mobile)
    refreshLocalized(rail)
    setStage('select', false)
    renderSelection()
  }

  async function setAsteroidConfig(config: AsteroidSimConfig | null) {
    asteroidConfig = config
    if (!config && lunarConfig) return
    sceneDomain = requestedSceneDomain = config ? 'ASTEROID_SAMPLING' : 'EARTH_ROCKET'
    if (config) asteroidProfile = config.profile
    if (LOBBY_DOMAINS[domain].status === 'ready' && domain !== sceneDomain) showDomain(sceneDomain)
    else renderSelection()
    if (!config) return
    if (!asteroidLobby) {
      const { createAsteroidLobby } = await import('./asteroidLobby')
      if (!asteroidConfig) return
      if (!asteroidLobby) {
        asteroidLobby = createAsteroidLobby(asteroidConfig, callbacks, id, () => setStage('select'))
        element.insertBefore(asteroidLobby.element, popup)
      }
    }
    if (!asteroidConfig) return
    asteroidLobby.update(asteroidConfig)
    asteroidLobby.setLoading(loading)
    syncStage()
  }

  async function setLunarConfig(config: LunarSimConfig | null) {
    lunarConfig = config
    if (!config && asteroidConfig) return
    sceneDomain = requestedSceneDomain = config ? 'LUNAR_LANDING' : 'EARTH_ROCKET'
    if (LOBBY_DOMAINS[domain].status === 'ready' && domain !== sceneDomain) showDomain(sceneDomain)
    else renderSelection()
    if (!config) return
    if (!lunarLobby) {
      const { createLunarLobby } = await import('./lunarLobby')
      if (!lunarConfig) return
      if (!lunarLobby) {
        lunarLobby = createLunarLobby(lunarConfig, callbacks, id, () => setStage('select'))
        element.insertBefore(lunarLobby.element, popup)
      }
    }
    if (!lunarConfig) return
    lunarLobby.update(lunarConfig)
    lunarLobby.setLoading(loading)
    syncStage()
  }

  function canUseSelection(): boolean {
    return !loading && domain === sceneDomain
  }

  function launchSelected(): void {
    if (canUseSelection()) callbacks.onLaunch()
  }

  function chooseRocket(vehicle: MissionModule): void {
    if (domain !== 'EARTH_ROCKET' || stage !== 'select') return
    callbacks.onMissionChange(lastProfile.get(vehicle.vehicle) ?? vehicle.profiles[0]!.id)
  }

  function visibleEarthRows() {
    return earthRows.filter(({ module }) => filter === 'all' || module.hangar.recovery.includes(filter))
  }

  function setFilter(next: LobbyFilter): void {
    if (domain !== 'EARTH_ROCKET') return
    filter = next
    const visible = visibleEarthRows()
    const focus = earthRows.find(({ module }) => module.profiles.some(profile => profile.id === focusMission))
    if (focus && !visible.includes(focus) && visible[0]) chooseRocket(visible[0].module)
    renderSelection()
    railList.scrollTop = 0
  }

  function cycle(direction: number): HTMLButtonElement | undefined {
    if (stage !== 'select') return
    const visible = Array.from(rows.querySelectorAll<HTMLButtonElement>('[data-vehicle]:not([hidden]):not(:disabled)'))
    if (visible.length < 2) return
    const index = visible.findIndex(row => row.getAttribute('aria-current') === 'true')
    const next = visible[(index + direction + visible.length) % visible.length]!
    if (domain === 'EARTH_ROCKET') chooseRocket(earthRows.find(entry => entry.row === next)!.module)
    return next
  }

  function syncProfiles<ProfileId extends string>(
    profiles: readonly { id: ProfileId; label: string }[], selected: ProfileId, onChange: (id: ProfileId) => void,
  ): void {
    profileSeg.hidden = profiles.length < 2
    profileSeg.dataset.rows = profiles.length > 3 ? '2' : '1'
    if (profileSeg.hidden) {
      profileSeg.replaceChildren()
      return
    }
    if ((profileSeg.firstElementChild as HTMLElement | null)?.dataset.profile !== profiles[0]?.id) {
      profileSeg.replaceChildren(...profiles.map(({ id, label }) => {
        const choice = button('lobby-profile-seg__option', label, () => {
          if (stage === 'select') onChange(id)
        })
        choice.dataset.profile = id
        return choice
      }))
    }
    for (const [index, choice] of Array.from(profileSeg.children).entries()) {
      const profile = profiles[index]!
      setText(choice, profile.label)
      choice.setAttribute('aria-pressed', String(profile.id === selected))
    }
  }

  function renderSelection(): void {
    const info = LOBBY_DOMAINS[domain]
    const entries = rosters[domain]
    let vehicle: HangarVehicle
    let site: string, coordinates: string, specsText: string, target: string, profile: string
    if (domain === 'EARTH_ROCKET') {
      const entry = earthRows.find(({ module }) => module.profiles.some(profile => profile.id === focusMission))!
      const module = entry.module
      const profiles = module.profiles
      const selected = profiles.find(profile => profile.id === focusMission)!
      vehicle = entry.vehicle
      site = module.site.name
      coordinates = siteCoordinates(module.site.latitude, module.site.longitude)
      specsText = bi(...module.hangar.summary)
      target = selected.target
      profile = selected.cardLabel
      syncProfiles(profiles.map(option => ({ id: option.id, label: option.cardLabel })), focusMission, next => callbacks.onMissionChange(next))
      const visible = visibleEarthRows()
      for (const entry of earthRows) entry.row.hidden = !visible.includes(entry)
      for (const tab of filterTabs) {
        const selected = tab.dataset.filter === filter
        tab.tabIndex = selected ? 0 : -1
        tab.setAttribute('aria-selected', String(selected))
        if (selected && !filters.hidden) rows.setAttribute('aria-labelledby', tab.id)
      }
    } else if (domain === 'ASTEROID_SAMPLING') {
      const selected = ASTEROID_PROFILES.find(profile => profile.id === asteroidProfile)!
      vehicle = ASTEROID_VEHICLE
      site = bi(...ASTEROID_VEHICLE.site)
      coordinates = bi(...ASTEROID_VEHICLE.coordinates)
      specsText = bi(...ASTEROID_VEHICLE.summary)
      target = bi(...selected.target(asteroidConfig?.targetSampleMassG ?? 100))
      profile = bi(selected.label[0], selected.label[1])
      syncProfiles(ASTEROID_PROFILES.map(option => ({ id: option.id, label: bi(option.label[0], option.label[1]) })), asteroidProfile, next => {
        if (next === asteroidProfile) return
        asteroidProfile = next
        renderSelection()
        callbacks.onAsteroidProfileChange?.(next)
      })
    } else if (domain === 'LUNAR_LANDING') {
      const selected = lunarConfig?.profile ?? LUNAR_PROFILES[0]
      const details = LUNAR_PROFILE_DETAILS[selected]
      vehicle = LUNAR_VEHICLE
      site = bi(...LUNAR_VEHICLE.site)
      coordinates = LUNAR_VEHICLE.coordinates
      specsText = bi(...LUNAR_VEHICLE.summary)
      target = bi(...details.description)
      profile = bi(...details.label)
      syncProfiles(LUNAR_PROFILES.map(id => ({ id, label: bi(...LUNAR_PROFILE_DETAILS[id].label) })), selected,
        next => { if (next !== lunarConfig?.profile) callbacks.onLunarProfileChange?.(next) })
    } else {
      const planned = plannedSelection.MARS_EDL
      vehicle = planned
      site = bi(...planned.site)
      coordinates = planned.coordinates
      specsText = bi(...planned.summary)
      target = bi(...planned.target)
      profile = bi(...planned.profile)
      profileSeg.hidden = true
      profileSeg.replaceChildren()
      const preview = marsStage.vehicle
      if (preview.dataset.previewVehicle !== planned.id) {
        preview.dataset.previewVehicle = planned.id
        preview.replaceChildren(vehicleArtwork(planned.artwork))
      }
    }

    const upcoming = info.status === 'upcoming'
    const busy = !upcoming && !canUseSelection()
    for (const entry of entries) {
      const selected = entry.vehicle.id === vehicle.id
      entry.row.setAttribute('aria-current', String(selected))
      entry.row.setAttribute('aria-busy', String(selected && busy))
      entry.annotation.hidden = selected && busy
      entry.busy.hidden = !selected || !busy
    }
    const count = entries.length
    const readyCount = domain === 'LUNAR_LANDING' ? 1 : count
    setText(railTitle, bi(info.heading[0], info.heading[1]))
    setText(railStatus, upcoming ? bi(...PLANNED) : bi(`${readyCount} 款已就绪`, domain === 'EARTH_ROCKET' ? `${count} vehicles` : '1 spacecraft'))
    setText(summarySpecs, specsText)
    setText(summaryTarget, target)
    const name = bi(...vehicle.name)
    setText(horizonSite, `${name} · ${site}`)
    setText(horizonCoordinates, coordinates)
    if (mobileVehicle?.id !== vehicle.id) {
      mobileThumb.replaceChildren(vehicleArtwork(vehicle.artwork))
      mobileVehicle = vehicle
    }
    setText(mobileName, name)
    setText(mobileSub, `${profile} · ${bi(...vehicle.manufacturer.name)}`)
    setText(mobileSwitch, bi(`切换 (${count}) ▴`, `Switch (${count}) ▴`))

    const label = upcoming ? bi('规划中 · 暂未开放', 'Planned · Coming soon')
      : domain === 'ASTEROID_SAMPLING' && asteroidProfile === 'TW2_REHEARSAL_REPLAY'
        ? bi('开始 4h 实拍复盘', 'Start 4h Replay') : bi('启动模拟', 'Launch Simulation')
    for (const action of actionButtons) {
      action.actions.dataset.single = String(upcoming)
      action.icon.toggleAttribute('hidden', upcoming)
      action.prepare.hidden = upcoming
      action.direct.disabled = action.prepare.disabled = busy || upcoming
      action.direct.setAttribute('aria-busy', String(busy))
      action.prepare.setAttribute('aria-busy', String(busy))
      setText(action.label, label)
    }
  }

  function updateFocus(mission: MissionId): void {
    focusMission = mission
    if (domain === 'EARTH_ROCKET' && !visibleEarthRows().some(({ module }) => module.profiles.some(profile => profile.id === mission))) {
      filter = 'all'
    }
    renderSelection()
  }

  function setLoading(busy: boolean, mission = currentModel.mission, error?: BilingualText): void {
    loading = busy
    updateFocus(mission)
    setupLoading.hidden = !busy
    launch.disabled = busy
    monteCarlo.disabled = busy || currentModel.vehicle === 'FALCON_HEAVY'
    launch.setAttribute('aria-busy', String(busy))
    monteCarlo.setAttribute('aria-busy', String(busy))
    reset.disabled = busy
    scroll.toggleAttribute('inert', busy)
    asteroidLobby?.setLoading(busy)
    lunarLobby?.setLoading(busy)
    notice.hidden = !error
    bindLocale(notice, error ?? ['', ''])
  }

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
  document.addEventListener('pointerdown', onOutsideSettings)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('resize', onResize)
  element.addEventListener('scroll', positionHelp, true)
  element.dataset.sheet = 'closed'
  showDomain('EARTH_ROCKET')
  update(model)
  setLoading(false)

  return {
    element,
    get stage() { return stage },
    get overlayOpen() { return !!helpTrigger || masthead.dataset.menuOpen === 'true' || sheetOpen },
    dismissOverlay,
    cycle,
    confirm: launchSelected,
    backToSelection() { if (stage === 'prepare') setStage('select') },
    setAsteroidConfig, setLunarConfig,
    update,
    refreshLocale() {
      refreshLocalized(element)
      updateLighting(light.getAttribute('aria-pressed') === 'true')
      syncQualityLabel()
      update(currentModel, true)
      renderSelection()
    },
    setActive(active: boolean) {
      if (element.dataset.active === String(active)) return
      element.dataset.active = String(active)
      element.toggleAttribute('inert', !active)
      if (active && LOBBY_DOMAINS[domain].status === 'upcoming') showDomain(sceneDomain)
      else setStage('select', false)
    },
    focus() {
      const focused = document.activeElement
      if (focused?.closest('.home-lobby') === element && !focused.closest('[hidden], [inert]')) return
      if (stage === 'prepare') (domain === 'ASTEROID_SAMPLING' ? asteroidLobby?.back : domain === 'LUNAR_LANDING' ? lunarLobby?.back : back)?.focus({ preventScroll: true })
      else focusSelection()
    },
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
      lunarConfig = null
      lunarLobby?.dispose()
      document.removeEventListener('click', onOutsideClick)
      document.removeEventListener('pointerdown', onOutsideSettings)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
      element.removeEventListener('scroll', positionHelp, true)
    },
  }
}
