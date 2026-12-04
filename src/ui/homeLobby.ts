import { bi, type BilingualText } from '@/i18n'
import type { RenderQuality } from '@/render'
import type { MissionId, SimConfig, VehicleId } from '@/types'
import { createCountryFlag, type CountryCode } from './countryFlag'
import {
  CircleHelp,
  createIcon,
  Crosshair,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Rocket,
  RotateCcw,
  Sun,
  Vibrate,
  X,
} from './icons'
import { bindLocale, createLanguageToggle, el } from './localizedDom'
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
  profiles: readonly { id: MissionId; label: string; cardLabel: string; recovery: string; target: string }[]
  specs: readonly { label: string; value: string }[]
}

export interface HomeLobbyOptions {
  model: HomeLobbyModel
  vehicles: readonly LobbyVehicle[]
  guideButton?: HTMLButtonElement
  disclaimerButton?: HTMLButtonElement
  specsButton?: HTMLButtonElement
  callbacks: {
    onMissionChange(mission: MissionId): void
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

let nextLobbyId = 0

function button(className: string, label: string | BilingualText, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

export function createHomeLobby({ model, vehicles, guideButton, disclaimerButton, specsButton, callbacks }: HomeLobbyOptions) {
  const id = `lobby-${++nextLobbyId}`
  const element = el('section', 'home-lobby')
  bindLocale(element, ['任务大厅', 'Mission Lobby'], 'aria-label')

  const masthead = el('header', 'lobby-masthead ui-topbar')
  const identity = el('div', 'lobby-masthead__identity')
  const title = el('h1', 'lobby-title', 'ROCKET RECOVERY SIMULATOR')
  const site = el('p', 'lobby-site')
  identity.append(title, site)
  const preview = el('div', 'lobby-preview')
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
  quality.addEventListener('change', () => callbacks.onRenderQualityChange(quality.value as RenderQuality))
  preview.append(light, quality, shake)
  const mastheadActions = el('div', 'lobby-masthead__actions')
  const expand = button('lobby-expand ui-button--icon-only', '', () => setCollapsed(false))
  expand.append(createIcon(PanelRightOpen, { size: 16 }))
  bindLocale(expand, ['展开整备', 'Expand Setup'], 'aria-label')
  attachTooltip(expand, ['展开整备面板', 'Expand Setup Panel'])
  expand.setAttribute('aria-controls', `${id}-setup`)
  mastheadActions.append(preview, expand)
  if (guideButton) mastheadActions.append(guideButton)
  const languageToggle = createLanguageToggle()
  mastheadActions.append(languageToggle)
  if (disclaimerButton) mastheadActions.append(disclaimerButton)
  masthead.append(identity, mastheadActions)

  const dock = el('nav', 'lobby-dock')
  bindLocale(dock, ['选择载具', 'Select a Vehicle'], 'aria-label')
  const vehicleButtons = new Map<VehicleId, { item: HTMLButtonElement; name: HTMLElement; badge: HTMLElement }>()
  const profileButtons = new Map<MissionId, HTMLButtonElement>()
  const lastProfile = new Map<VehicleId, MissionId>()
  for (const vehicle of vehicles) {
    const card = el('div', 'lobby-card')
    const item = button('lobby-vehicle', '', () => callbacks.onMissionChange(lastProfile.get(vehicle.vehicle) ?? vehicle.profiles[0]!.id))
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
    for (const profile of vehicle.profiles) {
      const choice = button('lobby-card__profile', profile.cardLabel, () => callbacks.onMissionChange(profile.id))
      choice.dataset.profile = profile.id
      choices.append(choice)
      profileButtons.set(profile.id, choice)
    }
    card.append(item, choices)
    dock.append(card)
    vehicleButtons.set(vehicle.vehicle, { item, name, badge })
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
  const collapse = button('lobby-text-button lobby-collapse ui-button--icon-only', '', () => setCollapsed(true))
  collapse.append(createIcon(PanelRightClose, { size: 16 }))
  bindLocale(collapse, ['收起整备', 'Collapse Setup'], 'aria-label')
  attachTooltip(collapse, ['收起整备面板', 'Collapse Setup Panel'])
  collapse.setAttribute('aria-controls', setup.id)
  const heading = el('div', 'lobby-setup__heading')
  const headingTools = el('div', 'lobby-setup__tools')
  if (specsButton) headingTools.append(specsButton)
  headingTools.append(reset, collapse)
  heading.append(setupTitle, headingTools)
  const profileRow = el('div', 'lobby-profile')
  profileRow.dataset.param = 'recoveryMode'
  const siteDescription = el('p', 'lobby-placement')
  const scroll = el('div', 'lobby-setup__scroll')
  const specs = el('dl', 'lobby-specs')
  const groups = el('div', 'lobby-groups')
  scroll.append(specs, groups)
  setupHeader.append(heading, profileRow, siteDescription)
  const actions = el('footer', 'lobby-actions')
  const launch = button('lobby-launch ui-button--with-icon', '', callbacks.onLaunch)
  const launchPrefix = document.createTextNode(bi('启动模拟 · ', ''))
  launch.append(createIcon(Rocket, { size: 16 }), launchPrefix, el('span', undefined, ['LAUNCH', 'Launch']))
  const monteCarlo = button('lobby-monte-carlo ui-button--with-icon', '', callbacks.onMonteCarlo)
  monteCarlo.append(createIcon(Crosshair, { size: 15 }), el('span', undefined, ['蒙特卡洛打靶', 'Monte Carlo']))
  actions.append(launch, monteCarlo)
  setup.append(setupHeader, scroll, actions)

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
  element.append(masthead, dock, setup, popup)

  let helpTrigger: HTMLButtonElement | undefined
  let currentMission: MissionId | undefined
  let currentModel = model
  let solveStatus: SolveStatus | null = null
  let updateSolveRow: (() => void) | undefined
  let refreshMissionCopy: ((next: HomeLobbyModel) => void) | undefined
  const fieldSync = new Map<string, (field: LobbyField, localeOnly: boolean) => void>()

  function closeHelp(restoreFocus = false): void {
    if (!helpTrigger) return
    helpTrigger.setAttribute('aria-expanded', 'false')
    if (restoreFocus) helpTrigger.focus({ preventScroll: true })
    helpTrigger = undefined
    popup.hidden = true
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

  function onEscape(event: KeyboardEvent): void {
    if (event.key === 'Escape' && helpTrigger) { event.preventDefault(); closeHelp(true) }
  }

  function setCollapsed(collapsed: boolean, focus = true): void {
    closeHelp()
    element.dataset.setup = collapsed ? 'collapsed' : 'open'
    setup.dataset.collapsed = String(collapsed)
    setup.toggleAttribute('inert', collapsed)
    expand.hidden = !collapsed
    expand.setAttribute('aria-expanded', String(!collapsed))
    collapse.setAttribute('aria-expanded', String(!collapsed))
    if (focus) (collapsed ? expand : collapse).focus({ preventScroll: true })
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
      for (const [vehicle, { item }] of vehicleButtons) item.setAttribute('aria-pressed', String(vehicle === next.vehicle))
      for (const [mission, choice] of profileButtons) choice.setAttribute('aria-pressed', String(mission === next.mission))
      const vehicle = vehicles.find(vehicle => vehicle.vehicle === next.vehicle)!
      const profiles = vehicle.profiles
      profileRow.replaceChildren()
      const profileLabels = profiles.map(option => {
        const choice = profiles.length === 1 ? el('span', 'lobby-profile__badge')
          : button('lobby-profile__choice', '', () => callbacks.onMissionChange(option.id))
        if (choice instanceof HTMLButtonElement) {
          choice.dataset.mission = option.id
          choice.setAttribute('aria-pressed', String(option.id === next.mission))
        }
        profileRow.append(choice)
        if (focusWasProfile && option.id === next.mission && choice instanceof HTMLButtonElement) choice.focus({ preventScroll: true })
        return choice
      })
      const recoveryHelp = helpButton(next.recoveryHelp)
      profileRow.append(recoveryHelp.trigger)

      groups.replaceChildren()
      const groupTitles = nextGroups.map(group => {
        const block = el(group.advanced ? 'details' : 'section', 'lobby-group')
        const title = el(group.advanced ? 'summary' : 'h3', 'lobby-group__title')
        block.append(title)
        for (const field of group.fields) addField(block, field)
        groups.append(block)
        return title
      })
      scroll.scrollTop = 0
      refreshMissionCopy = model => {
        const localizedProfiles = vehicle.profiles
        const profile = localizedProfiles.find(profile => profile.id === model.mission)!
        const { latitude, longitude, name, description } = vehicle.site
        site.textContent = `${name} · ${Math.abs(latitude).toFixed(3)}°${latitude < 0 ? 'S' : 'N'} ${Math.abs(longitude).toFixed(3)}°${longitude < 0 ? 'W' : 'E'}`
        setupTitle.textContent = vehicle.title
        siteDescription.textContent = `${description} → ${profile.target}`
        localizedProfiles.forEach((option, i) => { profileLabels[i].textContent = option.label })
        recoveryHelp.update(model.recoveryHelp)
        specs.replaceChildren(...vehicle.specs.map(spec => {
          const row = el('div')
          row.append(el('dt', undefined, spec.label), el('dd', undefined, spec.value))
          return row
        }))
        model.groups.forEach((group, i) => { groupTitles[i].textContent = group.title })
      }
    }
    if (missionChanged || localeOnly) refreshMissionCopy?.(next)
    for (const group of nextGroups) for (const field of group.fields) fieldSync.get(field.id)?.(field, localeOnly)
  }

  function updateLighting(night: boolean): void {
    const icon = night ? moonIcon : sunIcon
    if (light.firstElementChild !== icon) light.replaceChildren(icon)
    light.setAttribute('aria-pressed', String(night))
  }

  document.addEventListener('click', onOutsideClick)
  document.addEventListener('keydown', onEscape)
  window.addEventListener('resize', positionHelp)
  element.addEventListener('scroll', positionHelp)
  scroll.addEventListener('scroll', positionHelp)
  update(model)
  setCollapsed(false, false)

  return {
    element,
    update,
    refreshLocale() {
      launchPrefix.data = bi('启动模拟 · ', '')
      updateLighting(light.getAttribute('aria-pressed') === 'true')
      for (const vehicle of vehicles) {
        const { item, name, badge } = vehicleButtons.get(vehicle.vehicle)!
        item.setAttribute('aria-label', vehicle.title)
        name.textContent = vehicle.title
        badge.textContent = vehicle.badge
        for (const profile of vehicle.profiles) {
          const choice = profileButtons.get(profile.id)
          if (choice) choice.textContent = profile.cardLabel
        }
      }
      update(currentModel, true)
    },
    setActive(active: boolean) {
      element.dataset.active = String(active)
      element.toggleAttribute('inert', !active)
      if (!active) closeHelp()
    },
    focus() { (expand.hidden ? launch : expand).focus({ preventScroll: true }) },
    setPreferences(preferences: ViewPreferences) {
      updateLighting(preferences.night)
      shake.setAttribute('aria-pressed', String(preferences.shake))
      quality.value = preferences.quality
    },
    setSolveStatus(status: SolveStatus | null) { solveStatus = status; updateSolveRow?.() },
    dispose() {
      document.removeEventListener('click', onOutsideClick)
      document.removeEventListener('keydown', onEscape)
      window.removeEventListener('resize', positionHelp)
      element.removeEventListener('scroll', positionHelp)
      scroll.removeEventListener('scroll', positionHelp)
    },
  }
}
