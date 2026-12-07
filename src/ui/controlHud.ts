import { formatMissionClock } from '@/core/missionClock'
import { bi, NET_CATCH_LABEL, NET_RECOVERY_BURN_LABEL, type BilingualText } from '@/i18n'
import type { CameraMode } from '@/render'
import type { Phase, RecoveryMode, VehicleId } from '@/types'
import { CAMERA_BUTTONS, createHeavyCameraControls, NET_PLATFORM_CAMERA_HINT, NET_PLATFORM_CAMERA_LABEL } from './cameraBar'
import { STEP_SECONDS } from './controlBar'
import { ChevronLeft, createIcon, Rewind, RotateCcw, SlidersHorizontal, StepForward, X } from './icons'
import type { UiCallbacks } from './index'
import { bindLocale, el, refreshLocalized, setText } from './localizedDom'
import { phaseLabel } from './panels'
import { attachTooltip } from './tooltip'
import './controlHud.css'

export const REWIND_PAUSE_HINT: BilingualText = ['回退后将暂停，需重新实时演算', 'Pauses on rewind; future flight re-simulates']
export const REWIND_PRESETS = [5, 15, 30, 60] as const

interface ControlHudStatus {
  t: number
  phase: Phase
  vehicle: VehicleId
  paused: boolean
  countingDown: boolean
  stopped: boolean
}

function parseRewindTime(value: string): number {
  const text = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text)
  const match = /^(\d+):([0-5]\d(?:\.\d+)?)$/.exec(text)
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN
}

export function createControlHud(
  callbacks: Pick<UiCallbacks, 'onStep' | 'onReset' | 'onRewindTo' | 'onCameraChange' | 'onTriSplitLayoutChange'>,
  onOpenChange?: (open: boolean) => void,
) {
  const element = el('aside', 'ui-controlhud')
  const label: BilingualText = ['飞行控制', 'Controls']
  bindLocale(element, label, 'aria-label')
  const trigger = el('button', 'ui-button ui-button--with-icon ui-controlhud__trigger')
  trigger.type = 'button'
  trigger.append(createIcon(ChevronLeft, { size: 14 }), el('span', undefined, label))
  attachTooltip(trigger, ['打开飞行控制面板', 'Open flight controls'])
  const panel = el('div', 'ui-controlhud__panel')
  panel.id = 'ui-flight-controls'
  trigger.setAttribute('aria-controls', panel.id)
  const header = el('header', 'ui-controlhud__header')
  const title = el('h2')
  title.append(createIcon(SlidersHorizontal), el('span', undefined, label))
  const close = el('button', 'ui-button ui-button--icon-only ui-controlhud__close')
  close.type = 'button'
  close.append(createIcon(X))
  bindLocale(close, ['关闭飞行控制', 'Close flight controls'], 'aria-label')
  attachTooltip(close, ['关闭飞行控制', 'Close flight controls'], { shortcut: 'Esc' })
  header.append(title, close)
  panel.append(header)
  element.append(trigger, panel)

  let returnFocus: HTMLElement | undefined
  function setOpen(open: boolean): void {
    if (trigger.getAttribute('aria-expanded') === String(open)) return
    trigger.setAttribute('aria-expanded', String(open))
    panel.hidden = !open
    trigger.hidden = open
    if (open) {
      const focused = document.activeElement
      returnFocus = focused instanceof HTMLElement ? focused : undefined
      close.focus({ preventScroll: true })
    } else if (element.contains(document.activeElement) || document.activeElement === document.body) {
      ;(returnFocus ?? trigger).focus({ preventScroll: true })
    }
    onOpenChange?.(open)
  }
  trigger.setAttribute('aria-expanded', 'false')
  panel.hidden = true
  trigger.addEventListener('click', () => setOpen(true))
  close.addEventListener('click', () => setOpen(false))

  const playback = el('section', 'ui-controlhud__section')
  const summary = el('div', 'ui-controlhud__summary')
  const clock = el('time')
  const phase = el('span')
  summary.append(clock, phase)
  const actions = el('div', 'ui-controlhud__actions')
  const stepLabel: BilingualText = [`单步 +${STEP_SECONDS}s`, `Step +${STEP_SECONDS}s`]
  const step = el('button', 'ui-button ui-button--with-icon')
  step.type = 'button'
  step.append(createIcon(StepForward), el('span', undefined, stepLabel))
  step.setAttribute('aria-keyshortcuts', '.')
  attachTooltip(step, ['暂停时推进半秒', 'Advance half a second while paused'], { shortcut: '.' })
  step.addEventListener('click', callbacks.onStep)
  const reset = el('button', 'ui-button ui-button--with-icon')
  reset.type = 'button'
  reset.append(createIcon(RotateCcw), el('span', undefined, ['重跑', 'Reset']))
  reset.setAttribute('aria-keyshortcuts', 'R')
  attachTooltip(reset, ['重置本次飞行', 'Reset current flight'], { shortcut: 'R' })
  reset.addEventListener('click', callbacks.onReset)
  actions.append(step, reset)
  playback.append(el('h3', undefined, ['播控', 'Playback']), summary, actions)

  const rewind = el('section', 'ui-controlhud__section')
  const shortcuts = el('div', 'ui-controlhud__shortcuts')
  const rewindButtons = REWIND_PRESETS.map(seconds => {
    const button = el('button', 'ui-button', `-${seconds}s`)
    button.type = 'button'
    button.dataset.rewindSeconds = String(seconds)
    button.addEventListener('click', () => callbacks.onRewindTo(Math.max(0, status.t - seconds)))
    shortcuts.append(button)
    return button
  })
  const fields = el('div', 'ui-controlhud__fields')
  const rewindFields = (['seconds', 'time'] as const).map(kind => {
    const relative = kind === 'seconds'
    const form = el('form', 'ui-controlhud__form')
    form.noValidate = true
    const label = el('label', undefined, relative ? ['回退秒数', 'Seconds to rewind'] : ['指定时刻 (mm:ss 或秒数)', 'Target time (mm:ss or seconds)'])
    const input = el('input')
    input.id = `ui-rewind-${kind}`
    input.type = relative ? 'number' : 'text'
    input.inputMode = relative ? 'decimal' : 'text'
    input.required = true
    if (relative) {
      input.step = 'any'
      input.min = '0'
    }
    label.htmlFor = input.id
    const submit = el('button', 'ui-button ui-button--with-icon')
    submit.type = 'submit'
    submit.append(createIcon(Rewind, { size: 13 }), el('span', undefined, ['回退', 'Rewind']))
    attachTooltip(submit, relative ? ['按秒数回退', 'Rewind by seconds'] : ['回退到指定时刻', 'Rewind to target time'])
    const error = el('p', 'ui-controlhud__error')
    error.id = `${input.id}-error`
    error.hidden = true
    error.setAttribute('aria-live', 'polite')
    function clearError(): void {
      if (error.hidden) return
      error.hidden = true
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-describedby')
    }
    form.append(label, input, submit, error)
    fields.append(form)
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (submit.disabled) return
      const value = relative ? input.valueAsNumber : parseRewindTime(input.value)
      const valid = Number.isFinite(value) && (relative ? value > 0 : value >= 0 && value < status.t)
      if (!valid) {
        bindLocale(error, relative ? ['请输入大于 0 的秒数。', 'Enter a number of seconds greater than 0.']
          : ['请输入早于当前时刻的非负时间，例如 1:45 或 105。', 'Enter a time before the current time, such as 1:45 or 105.'])
        error.hidden = false
        input.setAttribute('aria-invalid', 'true')
        input.setAttribute('aria-describedby', error.id)
        input.focus()
        return
      }
      clearError()
      callbacks.onRewindTo(relative ? Math.max(0, status.t - value) : value)
    })
    input.addEventListener('input', clearError)
    return { input, submit, clearError }
  })
  rewind.append(el('h3', undefined, ['进度回退', 'Rewind']), shortcuts, fields,
    el('p', 'ui-controlhud__hint', REWIND_PAUSE_HINT))

  const cameras = el('section', 'ui-controlhud__section')
  const cameraGrid = el('div', 'ui-controlhud__cameras')
  const cameraButtons = CAMERA_BUTTONS.map(({ mode, label, hint }) => {
    const button = el('button', 'ui-button')
    button.type = 'button'
    button.dataset.mode = mode
    button.setAttribute('aria-keyshortcuts', hint)
    button.setAttribute('aria-pressed', String(mode === 'CHASE'))
    const nameSpan = el('span', undefined, label)
    button.append(nameSpan, el('span', 'ui-key-hint', `(${hint})`))
    button.addEventListener('click', () => callbacks.onCameraChange(mode))
    cameraGrid.append(button)
    return { mode, label, hint, button, nameSpan }
  })
  cameras.append(el('h3', undefined, ['观测机位', 'Cameras']), cameraGrid)
  const heavy = createHeavyCameraControls(cameraGrid, callbacks.onCameraChange, callbacks.onTriSplitLayoutChange)
  panel.append(playback, rewind, cameras)

  function setRecoveryMode(recoveryMode: RecoveryMode): void {
    for (const { mode, label, hint, button, nameSpan } of cameraButtons) {
      const platform = mode === 'TOWER' && recoveryMode === 'NET_CATCH'
      const name = platform ? NET_PLATFORM_CAMERA_LABEL : label
      bindLocale(nameSpan, name)
      attachTooltip(button, platform ? NET_PLATFORM_CAMERA_HINT
        : [`切换至${name[0]}机位`, `Switch to ${name[1]} camera`], { shortcut: hint })
    }
  }
  setRecoveryMode('RTLS')

  let status: ControlHudStatus = { t: 0, phase: 'PRELAUNCH', vehicle: 'FALCON9', paused: true, countingDown: false, stopped: false }
  let recoveryMode: RecoveryMode = 'RTLS'
  function update(next: ControlHudStatus): void {
    status = next
    setText(clock, formatMissionClock(next.t, next.vehicle, true))
    const phaseText = recoveryMode !== 'NET_CATCH' ? undefined
      : next.phase === 'CATCH' ? NET_CATCH_LABEL
      : next.phase === 'LANDING_BURN' ? NET_RECOVERY_BURN_LABEL : undefined
    setText(phase, phaseText ? bi(phaseText[0], phaseText[1]) : phaseLabel(next.phase))
    step.disabled = !next.paused || next.countingDown || next.stopped
    const disabled = next.t <= 0 || next.countingDown
    for (const button of rewindButtons) button.disabled = disabled
    for (const field of rewindFields) {
      field.input.disabled = field.submit.disabled = disabled
      if (disabled) field.clearError()
    }
  }
  update(status)

  return {
    element, update, setOpen, get open() { return !panel.hidden },
    setCameraMode(mode: CameraMode) {
      for (const camera of cameraButtons) camera.button.setAttribute('aria-pressed', String(camera.mode === mode))
      heavy.setMode(mode)
    },
    setHeavyCameraState: heavy.setHeavyCameraState,
    setRecoveryMode(mode: RecoveryMode) {
      recoveryMode = mode
      setRecoveryMode(mode)
      update(status)
    },
    refreshLocale() { refreshLocalized(element); update(status) },
  }
}
