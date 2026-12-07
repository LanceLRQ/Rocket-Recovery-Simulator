import type { AsteroidSimConfig } from '@/core/asteroid/types'
import { el } from './localizedDom'
import './asteroidParamEditor.css'

/** 大厅草稿和飞行中调参共用量纲、输入范围与校验。 */
export function createAsteroidParamEditor(config: AsteroidSimConfig, onChange: (patch: Partial<AsteroidSimConfig>) => void, id: string) {
  const element = el('div', 'asteroid-param-editor')
  const fields = [
    ['thrustScale', ['推力偏差倍率', 'Thrust scale'], '×', 0.8, 1.2, 0.01],
    ['srpEnabled', ['太阳光压', 'Solar radiation pressure']],
    ['srpScale', ['光压倍率', 'SRP scale'], '×', 0, 2, 0.01],
    ['tumbleEstimateErrorPct', ['翻滚估计误差', 'Tumble estimate error'], '%', -60, 60, 0.1],
    ['siteLateralOffsetM', ['靶区横向偏差', 'Site lateral offset'], 'm', -3, 3, 0.01],
    ['boomStiffnessNm', ['采样臂刚度', 'Boom stiffness'], 'N/m', 0, undefined, 1],
    ['boomDampingNsM', ['采样臂阻尼', 'Boom damping'], 'N·s/m', 0, undefined, 1],
    ['surfaceFriction', ['表壤摩擦系数', 'Surface friction'], '', 0, undefined, 0.01],
    ['targetSampleMassG', ['目标采样量', 'Target sample mass'], 'g', 1, undefined, 1],
    ['abortEnabled', ['自主避撞 FDIR', 'Autonomous abort (FDIR)']],
    ['pwpfEnabled', ['PWPF 脉冲调制', 'PWPF modulation']],
  ] as const
  const sync = fields.map(([key, copy, unit, min, max, step]) => {
    const checkbox = step === undefined
    const row = el('div', 'lobby-field' + (checkbox ? ' lobby-field--toggle' : ''))
    row.dataset.param = key
    const label = el('label', 'lobby-field__label', copy)
    const input = el('input', 'lobby-field__control')
    input.id = id + '-' + key
    input.type = checkbox ? 'checkbox' : 'number'
    label.htmlFor = input.id
    row.append(label, input)
    if (!checkbox) {
      input.inputMode = Number.isInteger(step) ? 'numeric' : 'decimal'
      input.min = String(min)
      if (max !== undefined) input.max = String(max)
      input.step = String(step)
      if (unit) {
        const unitLabel = el('span', 'lobby-field__unit', unit)
        unitLabel.id = input.id + '-unit'
        input.setAttribute('aria-describedby', unitLabel.id)
        row.append(unitLabel)
      }
    }
    input.addEventListener('change', () => {
      if (checkbox) onChange({ [key]: input.checked })
      else if (input.validity.valid && Number.isFinite(input.valueAsNumber)) onChange({ [key]: input.valueAsNumber })
      else input.value = String(config[key])
    })
    element.append(row)
    return () => {
      if (checkbox) input.checked = Boolean(config[key])
      else if (input.valueAsNumber !== config[key]) input.value = String(config[key])
      input.disabled = key === 'srpScale' && !config.srpEnabled
    }
  })
  function update(next: AsteroidSimConfig) {
    config = next
    for (const setValue of sync) setValue()
  }
  update(config)
  return { element, update }
}
