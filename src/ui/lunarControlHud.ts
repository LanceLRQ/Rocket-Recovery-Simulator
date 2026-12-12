import { bi } from '@/i18n'
import { parseRewindTime, REWIND_PAUSE_HINT, REWIND_PRESETS, STEP_SECONDS } from './playback'
import './controlHud.css'
import { X, RotateCcw, StepForward } from './icons'
import { LUNAR_PHASE_LABELS, type LunarSimulation } from '@/sim/lunarSimulation'
import { broadcastButton as button, clockText } from './broadcastUi'
import type { LunarHudCallbacks } from './lunarUi'
import { bindLocale, el, setText } from './localizedDom'

export function createLunarControlHud(id: string, callbacks: Pick<LunarHudCallbacks, 'onStep' | 'onRewind' | 'onResetView'>,
  requestRestart: (trigger: HTMLElement) => void, onClose: () => void, cameras: HTMLElement, view: HTMLElement) {
  const element = el('aside', 'ui-controlhud lunar-flight-control')
  element.id = id
  element.hidden = true
  const panel = el('section', 'ui-controlhud__panel')
  bindLocale(panel, ['飞行控制', 'Flight controls'], 'aria-label')
  const close = button(['关闭飞行控制', 'Close flight controls'], onClose, X, true)
  const header = el('header', 'ui-controlhud__header')
  header.append(el('h2', undefined, ['飞行控制', 'Flight controls']), close)
  const playback = el('section', 'ui-controlhud__section')
  const summary = el('div', 'ui-controlhud__summary')
  const time = el('time'), phase = el('span')
  summary.append(time, phase)
  const actions = el('div', 'ui-controlhud__actions')
  const step = button([`单步 +${STEP_SECONDS}s`, `Step +${STEP_SECONDS}s`], callbacks.onStep, StepForward)
  step.setAttribute('aria-keyshortcuts', '.')
  const restart = button(['重跑', 'Restart'], () => requestRestart(restart), RotateCcw)
  restart.setAttribute('aria-keyshortcuts', 'R')
  restart.setAttribute('aria-haspopup', 'dialog')
  actions.append(step, restart)
  playback.append(summary, actions)

  let currentTime = 0
  let scrubbing = false
  let returnFocus: HTMLElement | undefined
  const rewind = el('section', 'ui-controlhud__section')
  const presets = el('div', 'ui-controlhud__shortcuts')
  const presetButtons = REWIND_PRESETS.map(seconds => {
    const label = `−${seconds}s`
    const preset = button([label, label], () => callbacks.onRewind(Math.max(0, currentTime - seconds)))
    presets.append(preset)
    return preset
  })
  const fields = el('div', 'ui-controlhud__fields')
  const inputs = [
    [['回退秒数', 'Seconds back'], ['秒数', 'Seconds'], true],
    [['指定时刻', 'Mission time'], ['mm:ss 或秒数', 'mm:ss or seconds'], false],
  ] as const
  const fieldControls = inputs.map(([copy, placeholder, relative], i) => {
    const form = el('form', 'ui-controlhud__form')
    const label = el('label', undefined, copy)
    const input = el('input')
    input.id = `${id}-time-${i}`
    input.inputMode = relative ? 'decimal' : 'text'
    label.htmlFor = input.id
    bindLocale(input, placeholder, 'placeholder')
    const submit = el('button', 'ui-button', ['回退', 'Rewind'])
    submit.type = 'submit'
    const error = el('p', 'ui-controlhud__error')
    error.id = `${input.id}-error`
    error.hidden = true
    error.setAttribute('aria-live', 'polite')
    const clear = () => {
      error.hidden = true
      input.removeAttribute('aria-invalid')
      input.removeAttribute('aria-describedby')
    }
    input.addEventListener('input', clear)
    form.addEventListener('submit', event => {
      event.preventDefault()
      const seconds = relative && input.value.includes(':') ? NaN : parseRewindTime(input.value)
      const target = relative ? Math.max(0, currentTime - seconds) : seconds
      if (!Number.isFinite(target) || target >= currentTime) {
        bindLocale(error, relative ? ['请输入大于 0 的秒数', 'Enter a positive number of seconds']
          : ['请输入早于当前时刻的时间', 'Enter a time earlier than the current clock'])
        error.hidden = false
        input.setAttribute('aria-invalid', 'true')
        input.setAttribute('aria-describedby', error.id)
        return
      }
      clear()
      callbacks.onRewind(target)
    })
    form.append(label, input, submit, error)
    fields.append(form)
    return { input, submit }
  })
  const slider = el('input', 'tw2-rewind lunar-rewind')
  slider.type = 'range'
  slider.min = '0'
  slider.step = '0.005'
  slider.dataset.rewind = ''
  bindLocale(slider, ['时间轴回退', 'Rewind timeline'], 'aria-label')
  const preview = el('output', 'tw2-rewind-time')
  slider.oninput = () => { scrubbing = true; setText(preview, clockText(slider.valueAsNumber)) }
  slider.onchange = () => {
    scrubbing = false
    if (slider.valueAsNumber < currentTime) callbacks.onRewind(slider.valueAsNumber)
  }
  slider.onblur = slider.onpointercancel = () => { scrubbing = false }
  const timeline = el('div', 'tw2-rewind-slider')
  timeline.append(slider, preview)
  rewind.append(el('h3', undefined, ['进度回退', 'Rewind']), presets, fields, timeline,
    el('p', 'ui-controlhud__hint', REWIND_PAUSE_HINT))

  const cameraControls = el('section', 'ui-controlhud__section')
  const reset = button(['视角复位', 'Reset view'], callbacks.onResetView, RotateCcw)
  reset.setAttribute('aria-keyshortcuts', '0 Home')
  view.prepend(reset)
  cameraControls.append(el('h3', undefined, ['机位与显示', 'Cameras & view']), cameras, view)
  panel.append(header, playback, rewind, cameraControls)
  element.append(panel)
  return {
    element,
    setOpen(open: boolean) {
      if (open === !element.hidden) return
      if (open) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
        element.hidden = false
        close.focus({ preventScroll: true })
      } else {
        element.hidden = true
        if (element.contains(document.activeElement) || document.activeElement === document.body) returnFocus?.focus({ preventScroll: true })
      }
    },
    update({ state, paused, outcome }: LunarSimulation) {
      currentTime = state.t
      setText(time, clockText(currentTime))
      const [zh, en] = LUNAR_PHASE_LABELS[state.phase]
      setText(phase, paused && !outcome ? bi(`${zh} · 已暂停`, `${en} · Paused`) : bi(zh, en))
      step.disabled = Boolean(outcome)
      slider.disabled = currentTime <= 0
      if (!scrubbing) {
        slider.max = String(currentTime)
        slider.value = String(currentTime)
        setText(preview, clockText(currentTime))
      }
      for (const button of presetButtons) button.disabled = slider.disabled
      for (const { input, submit } of fieldControls) input.disabled = submit.disabled = slider.disabled
    },
  }
}
