import { LUNAR_HDA_STRATEGIES, LUNAR_TERRAIN_PRESETS, type LunarSimConfig } from '@/core/lunar/types'
import type { BilingualText } from '@/i18n'
import { LUNAR_PROFILE_DETAILS } from './homeLobbyDomains'
import { LUNAR_PRESET_LABELS, LUNAR_STRATEGY_LABELS } from './lunarLabels'
import { el } from './localizedDom'
import './drawer.css'

export function createLunarParamEditor(onChange: (patch: Partial<LunarSimConfig>) => void) {
  const controls = el('div', 'ui-paramEditor__body lunar-params')
  let config: LunarSimConfig
  function field<T extends HTMLElement>(copy: BilingualText, control: T): T {
    const label = el('label', 'ui-field')
    label.append(el('span', 'ui-field__label', copy), control)
    controls.append(label)
    return control
  }
  function select<T extends string>(name: string, label: BilingualText, keys: readonly T[], copies: Record<T, BilingualText>, onChange: (key: T) => void) {
    const input = field(label, el('select', 'ui-field__select'))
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
    const input = field(copy, el('input', 'ui-field__number'))
    Object.assign(input, { name, type: 'number', min: String(min), max: String(max), step: String(step), required: true })
    input.addEventListener('change', () => {
      if (input.checkValidity()) onChange({ [name]: input.valueAsNumber })
      else input.value = String(config[name])
    })
    return input
  }
  const terrain = select('terrainPreset', ['地形预设', 'Terrain preset'], LUNAR_TERRAIN_PRESETS, LUNAR_PRESET_LABELS,
    terrainPreset => onChange({ terrainPreset }))
  const seed = numeric('seed', ['地形 Seed', 'Terrain seed'], 0, 0xffffffff, 1)
  const strategy = select('strategy', ['避障算法', 'HDA strategy'], LUNAR_HDA_STRATEGIES, LUNAR_STRATEGY_LABELS,
    strategy => onChange({ strategy }))
  const fuel = numeric('initialPropellantKg', ['起始推进剂 (kg)', 'Initial propellant (kg)'],
    0, 0, 1)
  const noise = numeric('lidarNoiseSigmaM', ['激光测距噪声 σ (m)', 'LiDAR range noise σ (m)'], 0, 0.3, 0.005)

  function update(next: LunarSimConfig) {
    config = next
    const details = LUNAR_PROFILE_DETAILS[next.profile]
    terrain.value = next.terrainPreset
    strategy.value = next.strategy
    seed.value = String(next.seed)
    fuel.min = String(details.propellantRangeKg[0])
    fuel.max = String(details.propellantRangeKg[1])
    fuel.value = String(next.initialPropellantKg)
    noise.value = String(next.lidarNoiseSigmaM)
  }
  return { element: controls, update }
}
