import type { RenderQuality } from '@/render'
import type { MissionId, SimConfig, VehicleId } from '@/types'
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
export interface SolveStatus { busy: boolean; message: string }

type LobbyField = { id: string; label: string; help: HelpText; display: string } & (
  | { kind: 'number' | 'range'; value: number; min?: number; max?: number; step: number; unit?: string;
    disabled: boolean; format(value: number): string; patch(value: number): Partial<SimConfig> }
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
  silhouette: string
  site: { name: string; latitude: number; longitude: number; description: string }
  profiles: readonly { id: MissionId; label: string; recovery: string; target: string }[]
  specs: readonly { label: string; value: string }[]
}

export interface HomeLobbyOptions {
  model: HomeLobbyModel
  vehicles: readonly LobbyVehicle[]
  guideButton?: HTMLButtonElement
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

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function button(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

export function createHomeLobby({ model, vehicles, guideButton, callbacks }: HomeLobbyOptions) {
  const id = `lobby-${++nextLobbyId}`
  const element = el('section', 'home-lobby')
  element.setAttribute('aria-label', '任务大厅')

  const masthead = el('header', 'lobby-masthead')
  const title = el('h1', 'lobby-title')
  title.append(el('span', undefined, 'ORBITAL'), document.createTextNode(' '), el('span', undefined, 'RECOVERY'))
  const site = el('p', 'lobby-site')
  const preview = el('div', 'lobby-preview')
  preview.setAttribute('role', 'group')
  preview.setAttribute('aria-label', '场景预览设置')
  const light = button('lobby-preview__button', '白天', () => callbacks.onNightModeChange(light.getAttribute('aria-pressed') !== 'true'))
  const shake = button('lobby-preview__button', '镜头微震', () => callbacks.onCameraShakeChange(shake.getAttribute('aria-pressed') !== 'true'))
  light.setAttribute('aria-label', '夜间光照')
  const quality = el('select', 'lobby-preview__select')
  quality.setAttribute('aria-label', '渲染画质')
  quality.add(new Option('高画质', 'high'))
  quality.add(new Option('流畅优先', 'balanced'))
  quality.addEventListener('change', () => callbacks.onRenderQualityChange(quality.value as RenderQuality))
  preview.append(light, quality, shake)
  const mastheadActions = el('div', 'lobby-masthead__actions')
  mastheadActions.append(preview)
  if (guideButton) mastheadActions.append(guideButton)
  masthead.append(title, el('p', 'lobby-subtitle', '火箭回收三维仿真系统'), site, mastheadActions)

  const dock = el('nav', 'lobby-dock')
  dock.setAttribute('aria-label', '选择载具')
  const vehicleButtons = new Map<VehicleId, HTMLButtonElement>()
  const lastProfile = new Map<VehicleId, MissionId>()
  for (const vehicle of vehicles) {
    const item = button('lobby-vehicle', '', () => callbacks.onMissionChange(lastProfile.get(vehicle.vehicle) ?? vehicle.profiles[0]!.id))
    item.dataset.vehicle = vehicle.vehicle
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 48 100')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(svg.namespaceURI, 'path')
    path.setAttribute('d', vehicle.silhouette)
    svg.append(path)
    const name = el('span', 'lobby-vehicle__name', vehicle.code)
    item.setAttribute('aria-label', vehicle.code)
    item.append(svg, name, el('span', 'lobby-vehicle__badge', vehicle.badge))
    dock.append(item)
    vehicleButtons.set(vehicle.vehicle, item)
  }

  const setup = el('aside', 'lobby-setup')
  setup.id = `${id}-setup`
  const setupHeader = el('header', 'lobby-setup__header')
  const setupTitle = el('h2', 'lobby-setup__title')
  setupTitle.id = `${id}-title`
  setup.setAttribute('aria-labelledby', setupTitle.id)
  const reset = button('lobby-text-button', '恢复默认', callbacks.onRestoreDefaults)
  const collapse = button('lobby-text-button lobby-collapse', '收起整备', () => setCollapsed(true))
  collapse.setAttribute('aria-controls', setup.id)
  const expand = button('lobby-text-button lobby-expand', '展开整备', () => setCollapsed(false))
  expand.setAttribute('aria-controls', setup.id)
  const heading = el('div', 'lobby-setup__heading')
  const headingTools = el('div', 'lobby-setup__tools')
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
  const launch = button('lobby-launch', '启动模拟', callbacks.onLaunch)
  launch.append(document.createTextNode(' · '), el('span', undefined, 'LAUNCH'))
  actions.append(launch, button('lobby-monte-carlo', '蒙特卡洛打靶', callbacks.onMonteCarlo))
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
  const close = button('lobby-text-button', '关闭', () => closeHelp(true))
  popupHeader.append(popupTitle, close)
  const popupSummary = el('p')
  const popupDetails = el('dl')
  const helpValues = ['增大 / 启用', '减小 / 关闭', '标称设置'].map(label => {
    const value = el('dd')
    popupDetails.append(el('dt', undefined, label), value)
    return value
  })
  popup.append(popupHeader, popupSummary, popupDetails)
  element.append(masthead, dock, setup, expand, popup)

  let helpTrigger: HTMLButtonElement | undefined
  let currentMission: MissionId | undefined
  let solveStatus: SolveStatus | null = null
  let updateSolveRow: (() => void) | undefined
  const fieldSync = new Map<string, (field: LobbyField) => void>()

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

  function helpButton(help: HelpText, label = help.title): HTMLButtonElement {
    const trigger = button('lobby-help-button', '?', () => {
      if (trigger === helpTrigger) { closeHelp(true); return }
      closeHelp()
      helpTrigger = trigger
      trigger.setAttribute('aria-expanded', 'true')
      popupTitle.textContent = help.title
      popupSummary.textContent = help.summary
      for (const [index, value] of [help.effectUp, help.effectDown, help.nominal].entries()) helpValues[index]!.textContent = value
      popup.hidden = false
      positionHelp()
      popup.focus({ preventScroll: true })
    })
    trigger.setAttribute('aria-label', `${label}说明`)
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-controls', popup.id)
    trigger.setAttribute('aria-haspopup', 'dialog')
    return trigger
  }

  function onOutsideClick(event: MouseEvent): void {
    const target = event.target as Node
    if (helpTrigger && !popup.contains(target) && !helpTrigger.contains(target)) closeHelp(popup.contains(document.activeElement))
  }

  function onEscape(event: KeyboardEvent): void {
    if (event.key === 'Escape' && helpTrigger) { event.preventDefault(); closeHelp(true) }
  }

  function setCollapsed(collapsed: boolean, focus = true): void {
    closeHelp()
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
    heading.append(label, helpButton(field.help, field.label))
    row.append(heading)
    parent.append(row)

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
        status.textContent = solveStatus?.message ?? idleStatus
      }
      fieldSync.set(field.id, next => { idleStatus = next.display; updateSolveRow?.() })
      return
    }

    if (field.kind === 'select') {
      const select = el('select', 'lobby-field__control')
      select.id = controlId
      let current = field
      for (const option of field.options) select.add(new Option(option.label, String(option.value)))
      select.addEventListener('change', () => callbacks.onConfigChange(current.patch(Number(select.value))))
      row.append(select)
      fieldSync.set(field.id, next => { if (next.kind === 'select') { current = next; select.value = String(next.value) } })
      return
    }

    const input = el('input', 'lobby-field__control')
    input.id = controlId
    row.append(input)
    if (field.kind === 'toggle') {
      input.type = 'checkbox'
      let current = field
      input.addEventListener('change', () => callbacks.onConfigChange(current.patch(input.checked)))
      fieldSync.set(field.id, next => { if (next.kind === 'toggle') { current = next; input.checked = next.value } })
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
    } else if (field.unit) {
      row.append(el('span', 'lobby-field__unit', field.unit))
      input.setAttribute('aria-label', `${field.label} (${field.unit})`)
    }
    input.addEventListener('change', () => {
      const value = input.valueAsNumber
      if (!Number.isFinite(value) || input.validity.rangeUnderflow || input.validity.rangeOverflow) {
        input.value = String(current.value)
        return
      }
      callbacks.onConfigChange(current.patch(value))
    })
    fieldSync.set(field.id, next => {
      if (next.kind !== 'number' && next.kind !== 'range') return
      current = next
      input.value = String(next.value)
      input.disabled = next.disabled
      readout.textContent = next.display
    })
  }

  function update(next: HomeLobbyModel): void {
    if (currentMission !== next.mission) {
      const focusWasProfile = profileRow.contains(document.activeElement)
      closeHelp()
      currentMission = next.mission
      solveStatus = null
      updateSolveRow = undefined
      fieldSync.clear()
      lastProfile.set(next.vehicle, next.mission)
      for (const [vehicle, item] of vehicleButtons) item.setAttribute('aria-pressed', String(vehicle === next.vehicle))
      const vehicle = vehicles.find(vehicle => vehicle.vehicle === next.vehicle)!
      const profile = vehicle.profiles.find(profile => profile.id === next.mission)!
      const { latitude, longitude, name, description } = vehicle.site
      site.textContent = `${name} · ${Math.abs(latitude).toFixed(3)}°${latitude < 0 ? 'S' : 'N'} ${Math.abs(longitude).toFixed(3)}°${longitude < 0 ? 'W' : 'E'}`
      setupTitle.textContent = vehicle.title
      siteDescription.textContent = `${description} → ${profile.target}`
      profileRow.replaceChildren()
      if (vehicle.profiles.length === 1) {
        profileRow.append(el('span', 'lobby-profile__badge', profile.label))
      } else {
        for (const option of vehicle.profiles) {
          const choice = button('lobby-profile__choice', option.label, () => callbacks.onMissionChange(option.id))
          choice.dataset.mission = option.id
          choice.setAttribute('aria-pressed', String(option.id === next.mission))
          profileRow.append(choice)
          if (focusWasProfile && option.id === next.mission) choice.focus({ preventScroll: true })
        }
      }
      profileRow.append(helpButton(next.recoveryHelp))
      specs.replaceChildren(...vehicle.specs.map(spec => {
        const row = el('div')
        row.append(el('dt', undefined, spec.label), el('dd', undefined, spec.value))
        return row
      }))
      groups.replaceChildren()
      for (const group of next.groups) {
        const block = el(group.advanced ? 'details' : 'section', 'lobby-group')
        block.append(el(group.advanced ? 'summary' : 'h3', 'lobby-group__title', group.title))
        for (const field of group.fields) addField(block, field)
        groups.append(block)
      }
      scroll.scrollTop = 0
    }
    for (const group of next.groups) for (const field of group.fields) fieldSync.get(field.id)?.(field)
  }

  document.addEventListener('click', onOutsideClick)
  document.addEventListener('keydown', onEscape)
  window.addEventListener('resize', positionHelp)
  scroll.addEventListener('scroll', positionHelp)
  update(model)
  setCollapsed(false, false)

  return {
    element,
    update,
    setActive(active: boolean) {
      element.dataset.active = String(active)
      element.toggleAttribute('inert', !active)
      if (!active) closeHelp()
    },
    focus() { (expand.hidden ? launch : expand).focus({ preventScroll: true }) },
    setPreferences(preferences: ViewPreferences) {
      light.textContent = preferences.night ? '夜间' : '白天'
      light.setAttribute('aria-pressed', String(preferences.night))
      shake.setAttribute('aria-pressed', String(preferences.shake))
      quality.value = preferences.quality
    },
    setSolveStatus(status: SolveStatus | null) { solveStatus = status; updateSolveRow?.() },
    dispose() {
      document.removeEventListener('click', onOutsideClick)
      document.removeEventListener('keydown', onEscape)
      window.removeEventListener('resize', positionHelp)
    },
  }
}
