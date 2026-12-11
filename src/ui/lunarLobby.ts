import { LUNAR_HDA_STRATEGIES, LUNAR_PROFILES, LUNAR_TERRAIN_PRESETS, type LunarSimConfig } from '@/core/lunar/types'
import type { BilingualText } from '@/i18n'
import type { HomeLobbyOptions } from './homeLobby'
import { createCountryFlag } from './countryFlag'
import { LUNAR_PROFILE_DETAILS, LUNAR_VEHICLE } from './homeLobbyDomains'
import { ArrowLeft, Crosshair, Rocket, RotateCcw, createIcon } from './icons'
import { bindLocale, el } from './localizedDom'
import { createLunarObstacleEditor } from './lunarObstacleEditor'
import { LUNAR_PRESET_LABELS, LUNAR_STRATEGY_LABELS } from './lunarLabels'
import './lunarLobby.css'

export function createLunarLobby(initial: LunarSimConfig, callbacks: HomeLobbyOptions['callbacks'], id: string, onBack: () => void) {
  let config = initial
  const element = el('aside', 'lobby-setup lunar-lobby')
  element.id = id + '-lunar-setup'
  element.setAttribute('role', 'dialog')
  const heading = el('header', 'lobby-setup__header')
  function action(className: string, copy: BilingualText, callback: (button: HTMLButtonElement) => void) {
    const button = el('button', className, copy)
    button.type = 'button'
    button.addEventListener('click', () => callback(button))
    return button
  }
  const back = action('lobby-back lobby-text-button ui-button--with-icon', ['返回机库', 'Back'], onBack)
  back.prepend(createIcon(ArrowLeft, { size: 16 }))
  const identity = el('div', 'lobby-setup__heading')
  const title = el('h2', 'lobby-setup__title', LUNAR_VEHICLE.name)
  title.id = id + '-ce4-title'
  const origin = el('div', 'lobby-vehicle__origin')
  origin.append(createCountryFlag(LUNAR_VEHICLE.manufacturer.country), el('span', undefined, LUNAR_VEHICLE.manufacturer.name))
  identity.append(origin, title)
  const tools = el('div', 'lobby-setup__tools')
  const reset = action('lobby-text-button ui-button--icon-only', ['', ''], callbacks.onRestoreDefaults)
  bindLocale(reset, ['恢复默认参数', 'Restore defaults'], 'aria-label')
  reset.append(createIcon(RotateCcw, { size: 16 }))
  tools.append(reset)
  heading.append(back, identity, tools)
  element.setAttribute('aria-labelledby', title.id)

  const body = el('div', 'lobby-setup__body')
  const dossier = el('div', 'lobby-dossier')
  const thumbnail = el('img', 'lobby-dossier__thumbnail')
  thumbnail.src = LUNAR_VEHICLE.artwork.src
  thumbnail.alt = ''
  dossier.append(thumbnail, el('p', undefined, LUNAR_VEHICLE.site), el('p', undefined, LUNAR_VEHICLE.coordinates))
  const controls = el('div', 'lobby-setup__scroll lunar-lobby__controls')
  const profiles = el('div', 'lobby-profile')
  profiles.setAttribute('role', 'group')
  bindLocale(profiles, ['任务剖面', 'Mission profile'], 'aria-label')
  const profileButtons = LUNAR_PROFILES.map(profile => {
    const button = action('lobby-profile__choice', LUNAR_PROFILE_DETAILS[profile].label, () => {
      if (profile !== config.profile) callbacks.onLunarProfileChange?.(profile)
    })
    button.dataset.profile = profile
    profiles.append(button)
    return button
  })
  const description = el('p', 'lunar-lobby__profile')
  controls.append(profiles, description)
  function field<T extends HTMLElement>(copy: BilingualText, control: T): T {
    const label = el('label', 'lunar-lobby__field')
    label.append(el('span', 'lobby-field__label', copy), control)
    controls.append(label)
    return control
  }
  function select<T extends string>(name: string, label: BilingualText, keys: readonly T[], copies: Record<T, BilingualText>, onChange: (key: T) => void) {
    const input = field(label, el('select'))
    input.name = name
    for (const value of keys) {
      const option = el('option', undefined, copies[value])
      option.value = value
      input.append(option)
    }
    input.addEventListener('change', () => onChange(input.value as T))
    return input
  }
  function numeric(name: keyof Pick<LunarSimConfig, 'seed' | 'initialPropellantKg' | 'lidarNoiseSigmaM'>, copy: BilingualText,
    min: number, max: number, step: number) {
    const input = field(copy, el('input'))
    Object.assign(input, { name, type: 'number', min: String(min), max: String(max), step: String(step), required: true })
    input.addEventListener('change', () => {
      if (input.checkValidity()) callbacks.onLunarConfigChange?.({ [name]: input.valueAsNumber })
      else input.value = String(config[name])
    })
    return input
  }
  const terrain = select('terrainPreset', ['地形预设', 'Terrain preset'], LUNAR_TERRAIN_PRESETS, LUNAR_PRESET_LABELS,
    terrainPreset => callbacks.onLunarConfigChange?.({ terrainPreset }))
  const seed = numeric('seed', ['地形 Seed', 'Terrain seed'], 0, 0xffffffff, 1)
  const strategy = select('strategy', ['避障算法', 'HDA strategy'], LUNAR_HDA_STRATEGIES, LUNAR_STRATEGY_LABELS,
    strategy => callbacks.onLunarConfigChange?.({ strategy }))
  const fuel = numeric('initialPropellantKg', ['起始推进剂 (kg)', 'Initial propellant (kg)'], 35, 200, 1)
  const noise = numeric('lidarNoiseSigmaM', ['激光测距噪声 σ (m)', 'LiDAR range noise σ (m)'], 0, 0.3, 0.005)
  const editor = createLunarObstacleEditor(customObstacles => callbacks.onLunarConfigChange?.({ customObstacles }))
  const edit = action('ui-button', ['布放月面障碍', 'Place obstacles'], button => editor.open(config, button))
  edit.setAttribute('aria-haspopup', 'dialog')
  edit.setAttribute('aria-controls', editor.element.id)
  const obstacleCount = el('output')
  const obstacleRow = el('div', 'lunar-lobby__obstacles')
  obstacleRow.append(edit, obstacleCount)
  controls.append(obstacleRow)
  body.append(dossier, controls)

  const actions = el('footer', 'lobby-actions')
  const launch = action('lobby-launch ui-button--with-icon', ['启动模拟', 'Launch simulation'], callbacks.onLaunch)
  launch.prepend(createIcon(Rocket, { size: 16 }))
  const batch = action('lobby-monte-carlo ui-button--with-icon', ['蒙特卡洛打靶', 'Monte Carlo'], callbacks.onMonteCarlo)
  batch.prepend(createIcon(Crosshair, { size: 16 }))
  batch.setAttribute('aria-haspopup', 'dialog')
  actions.append(launch, batch)
  element.append(heading, body, actions, editor.element)

  function update(next: LunarSimConfig) {
    config = next
    const details = LUNAR_PROFILE_DETAILS[next.profile]
    for (const button of profileButtons) button.setAttribute('aria-pressed', String(button.dataset.profile === next.profile))
    bindLocale(description, details.description)
    terrain.value = next.terrainPreset
    strategy.value = next.strategy
    seed.value = String(next.seed)
    fuel.min = String(details.propellantRangeKg[0])
    fuel.max = String(details.propellantRangeKg[1])
    fuel.value = String(next.initialPropellantKg)
    noise.value = String(next.lidarNoiseSigmaM)
    bindLocale(obstacleCount, [`${next.customObstacles.length} 个自定义障碍`, `${next.customObstacles.length} custom obstacles`])
  }
  update(initial)
  return {
    element, back, update, dismiss: editor.dismiss, dispose: editor.dispose,
    setLoading(loading: boolean) {
      launch.disabled = batch.disabled = reset.disabled = loading
      controls.toggleAttribute('inert', loading)
      launch.setAttribute('aria-busy', String(loading))
    },
  }
}
