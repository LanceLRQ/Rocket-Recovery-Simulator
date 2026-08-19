/**
 * 参数实时编辑面板。
 *
 * UI 不持有配置真值：本模块只维护一份用于渲染控件当前值的本地镜像
 * （初值取自 initialConfig），每次改动都整份通过 callbacks.onConfigChange
 * 回传给装配层，由装配层决定如何应用（例如 recoveryMode 触发的重置）。
 */

import type { RecoveryMode, SimConfig } from '@/types'
import type { CameraMode } from '@/render'
import type { UiCallbacks } from './index'
import { DEG } from '@/core/math'

export interface ParamEditorPanel {
  element: HTMLElement
  /** 每帧调用，用于同步暂停/继续按钮文案等随仿真状态变化的展示。 */
  update(paused: boolean): void
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function field(parent: HTMLElement, label: string): HTMLElement {
  const wrap = el('div', 'ui-field')
  wrap.appendChild(el('label', 'ui-field__label', label))
  parent.appendChild(wrap)
  return wrap
}

function addSelect<T extends string>(
  parent: HTMLElement,
  label: string,
  options: ReadonlyArray<{ value: T; label: string }>,
  initial: T,
  onChange: (value: T) => void,
): HTMLSelectElement {
  const wrap = field(parent, label)
  const select = el('select', 'ui-field__select')
  for (const opt of options) {
    const optionEl = el('option', undefined, opt.label)
    optionEl.value = opt.value
    select.appendChild(optionEl)
  }
  select.value = initial
  select.addEventListener('change', () => onChange(select.value as T))
  wrap.appendChild(select)
  return select
}

function addRange(
  parent: HTMLElement,
  label: string,
  options: { min: number; max: number; step: number; initial: number; format?: (v: number) => string },
  onChange: (value: number) => void,
): { input: HTMLInputElement; setValue: (v: number) => void } {
  const wrap = field(parent, label)
  const header = el('div', 'ui-field__row')
  const valueText = el('span', 'ui-field__value', (options.format ?? String)(options.initial))
  header.appendChild(valueText)
  wrap.appendChild(header)

  const input = el('input', 'ui-field__range')
  input.type = 'range'
  input.min = String(options.min)
  input.max = String(options.max)
  input.step = String(options.step)
  input.value = String(options.initial)
  input.addEventListener('input', () => {
    const value = Number(input.value)
    valueText.textContent = (options.format ?? String)(value)
    onChange(value)
  })
  wrap.appendChild(input)

  return {
    input,
    setValue: (v: number) => {
      input.value = String(v)
      valueText.textContent = (options.format ?? String)(v)
    },
  }
}

function addNumber(
  parent: HTMLElement,
  label: string,
  options: { min?: number; max?: number; step?: number; initial: number },
  onChange: (value: number) => void,
): HTMLInputElement {
  const wrap = field(parent, label)
  const input = el('input', 'ui-field__number')
  input.type = 'number'
  if (options.min !== undefined) input.min = String(options.min)
  if (options.max !== undefined) input.max = String(options.max)
  if (options.step !== undefined) input.step = String(options.step)
  input.value = String(options.initial)
  input.addEventListener('change', () => {
    const value = Number(input.value)
    if (Number.isFinite(value)) onChange(value)
  })
  wrap.appendChild(input)
  return input
}

function addCheckbox(
  parent: HTMLElement,
  label: string,
  initial: boolean,
  onChange: (value: boolean) => void,
): HTMLInputElement {
  const wrap = el('div', 'ui-field ui-field--checkbox')
  const labelEl = el('label', 'ui-field__label')
  const input = el('input')
  input.type = 'checkbox'
  input.checked = initial
  labelEl.appendChild(input)
  labelEl.appendChild(document.createTextNode(label))
  wrap.appendChild(labelEl)
  parent.appendChild(wrap)
  input.addEventListener('change', () => onChange(input.checked))
  return input
}

const RECOVERY_OPTIONS: ReadonlyArray<{ value: RecoveryMode; label: string }> = [
  { value: 'RTLS', label: '返场着陆 (RTLS)' },
  { value: 'ASDS', label: '海上驳船 (ASDS)' },
]

const LANDING_ENGINE_OPTIONS: ReadonlyArray<{ value: '1' | '3'; label: string }> = [
  { value: '1', label: '1 台（中心机）' },
  { value: '3', label: '3 台' },
]

const CAMERA_OPTIONS: ReadonlyArray<{ value: CameraMode; label: string }> = [
  { value: 'CHASE', label: '跟随视角' },
  { value: 'ONBOARD', label: '箭载视角' },
  { value: 'PAD', label: '发射台固定机位' },
  { value: 'ORBIT', label: '自由环绕' },
  { value: 'SPLIT', label: '分屏' },
]

export function createParamEditorPanel(
  initialConfig: SimConfig,
  callbacks: UiCallbacks,
): ParamEditorPanel {
  const element = el('section', 'ui-panel ui-paramEditor')
  element.appendChild(el('h2', 'ui-panel__title', '▸ 参数编辑器'))
  const body = el('div', 'ui-panel__body ui-paramEditor__body')
  element.appendChild(body)

  // 本地配置镜像，只用于渲染控件当前值，不作为仿真真值。
  let config: SimConfig = {
    ...initialConfig,
    gains: {
      ...initialConfig.gains,
      attitudeKp: { ...initialConfig.gains.attitudeKp },
      attitudeKd: { ...initialConfig.gains.attitudeKd },
    },
  }

  function emit(patch: Partial<SimConfig>): void {
    config = { ...config, ...patch }
    callbacks.onConfigChange(patch)
  }

  addSelect(body, '回收剖面', RECOVERY_OPTIONS, config.recoveryMode, (value) => {
    emit({ recoveryMode: value })
  })

  addSelect(body, '着陆发动机台数', LANDING_ENGINE_OPTIONS, config.landingEngineCount === 3 ? '3' : '1', (value) => {
    emit({ landingEngineCount: value === '3' ? 3 : 1 })
  })

  addRange(
    body,
    '节流下限',
    { min: 0.3, max: 0.7, step: 0.01, initial: config.throttleMin, format: (v) => `${Math.round(v * 100)}%` },
    (value) => emit({ throttleMin: value }),
  )

  addNumber(body, '一级干质量 (kg)', { min: 15_000, max: 35_000, step: 100, initial: config.dryMass }, (value) => {
    emit({ dryMass: value })
  })

  addRange(
    body,
    '推力偏差系数',
    { min: 0.8, max: 1.2, step: 0.01, initial: config.thrustScale, format: (v) => v.toFixed(2) },
    (value) => emit({ thrustScale: value }),
  )

  const windSpeedControl = addRange(
    body,
    '地面风速 (m/s)',
    { min: 0, max: 30, step: 0.5, initial: config.windSpeed, format: (v) => v.toFixed(1) },
    (value) => emit({ windSpeed: value }),
  )
  windSpeedControl.input.disabled = !config.windEnabled

  addCheckbox(body, '启用风场扰动', config.windEnabled, (checked) => {
    windSpeedControl.input.disabled = !checked
    emit({ windEnabled: checked })
  })

  addCheckbox(body, '启用 J2 摄动', config.j2Enabled, (checked) => {
    emit({ j2Enabled: checked })
  })

  addRange(
    body,
    '仿真倍速',
    { min: 0.25, max: 4, step: 0.25, initial: config.timeScale, format: (v) => `${v.toFixed(2)}x` },
    (value) => emit({ timeScale: value }),
  )

  // ---- 上升段弹道整定 ----
  // 这两个门限决定 MECO 时的飞行路径角、高度与余料，是上升段弹道形状的主控参数。
  // 改动只在下次飞行生效（本次飞行的 PITCH_KICK 阶段可能已经过去），点重跑即可。
  const ascentHeader = el('div', 'ui-paramEditor__subheading', '上升段弹道（重跑后生效）')
  body.appendChild(ascentHeader)

  addRange(
    body,
    'Pitch Kick 偏置',
    { min: 1, max: 15, step: 0.5, initial: config.pitchKickAngle / DEG, format: (v) => `${v.toFixed(1)}°` },
    (value) => emit({ pitchKickAngle: value * DEG }),
  )

  addRange(
    body,
    '引力转弯触发',
    { min: 1, max: 25, step: 0.5, initial: config.gravityTurnTrigger / DEG, format: (v) => `${v.toFixed(1)}°` },
    (value) => emit({ gravityTurnTrigger: value * DEG }),
  )

  const gainsHeader = el('div', 'ui-paramEditor__subheading', '姿态控制增益（default，实时生效）')
  body.appendChild(gainsHeader)

  addRange(
    body,
    '比例增益 Kp',
    { min: 0, max: 10, step: 0.1, initial: config.gains.attitudeKp.default, format: (v) => v.toFixed(1) },
    (value) => {
      emit({
        gains: {
          ...config.gains,
          attitudeKp: { ...config.gains.attitudeKp, default: value },
        },
      })
    },
  )

  addRange(
    body,
    '微分增益 Kd',
    { min: 0, max: 15, step: 0.1, initial: config.gains.attitudeKd.default, format: (v) => v.toFixed(1) },
    (value) => {
      emit({
        gains: {
          ...config.gains,
          attitudeKd: { ...config.gains.attitudeKd, default: value },
        },
      })
    },
  )

  addSelect(body, '相机视角', CAMERA_OPTIONS, 'CHASE', (value) => {
    callbacks.onCameraChange(value)
  })

  const actions = el('div', 'ui-paramEditor__actions')
  const resetButton = el('button', 'ui-button', '重跑')
  resetButton.type = 'button'
  resetButton.addEventListener('click', () => callbacks.onReset())

  const pauseButton = el('button', 'ui-button ui-button--primary', '暂停')
  pauseButton.type = 'button'
  pauseButton.addEventListener('click', () => callbacks.onTogglePause())

  actions.appendChild(resetButton)
  actions.appendChild(pauseButton)
  body.appendChild(actions)

  function update(paused: boolean): void {
    pauseButton.textContent = paused ? '继续' : '暂停'
    pauseButton.classList.toggle('ui-button--active', paused)
  }

  return { element, update }
}
