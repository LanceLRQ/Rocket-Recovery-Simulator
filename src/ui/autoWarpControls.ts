import { bi, type BilingualText } from '@/i18n'
import type { TimelineAlarm } from '@/sim/alarmClock'
import type { AutoWarpConfig, AutoWarpSnapshot } from '@/sim/autoWarp'
import { createIcon, X, Zap } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import { attachTooltip } from './tooltip'

export interface AutoWarpCallbacks {
  onToggle(): void
  onConfigChange(patch: Partial<AutoWarpConfig>): void
  onSkipObservation(): void
}

export const MANUAL_WARP_EXIT_TOAST: BilingualText =
  ['已手动调整倍速，自动加速已关闭', 'Manual speed selected — Auto-Warp off']

function remainingSeconds(warp: AutoWarpSnapshot): number {
  return Math.ceil(warp.holdRemainingS - 1e-9)
}

export function autoWarpStatus(warp?: AutoWarpSnapshot): string {
  switch (warp?.phase) {
    case 'ACCELERATING': return bi(`加速中 ${warp.rate}×`, `Ramping ${warp.rate}×`)
    case 'CRUISING': return bi(`巡航 ${warp.rate}×`, `Cruising ${warp.rate}×`)
    case 'DECELERATING': return bi('减速中', 'Decelerating')
    case 'HOLD_GAP': return bi('临近节点', 'Near next')
    case 'OBSERVING': {
      const seconds = remainingSeconds(warp)
      return seconds > 0 ? bi(`观察 ${seconds}s`, `Holding ${seconds}s`) : bi('观察中', 'Observing')
    }
    case 'HOLD_FINAL': return bi('终段保持', 'Final hold')
    case 'IDLE': return bi('待机', 'Idle')
    default: return bi('已关闭', 'Off')
  }
}

export function createAutoWarpToggle(onToggle: () => void) {
  const element = el('button', 'ui-button ui-button--with-icon ui-autowarp-toggle')
  element.type = 'button'
  element.append(createIcon(Zap, { size: 14 }), el('span', undefined, ['自动', 'Auto']))
  bindLocale(element, ['自动加速', 'Auto-Warp'], 'aria-label')
  element.addEventListener('click', onToggle)
  let previousTooltip = ''
  function update(warp?: AutoWarpSnapshot) {
    const pressed = String(warp?.config.enabled ?? false)
    if (element.getAttribute('aria-pressed') !== pressed) element.setAttribute('aria-pressed', pressed)
    const tooltip = `${bi('自动加速', 'Auto-Warp')} · ${autoWarpStatus(warp)}`
    if (tooltip !== previousTooltip) {
      attachTooltip(element, tooltip, { placement: 'top' })
      previousTooltip = tooltip
    }
  }
  update()
  return { element, update }
}

export function alarmReachedText(alarm: Readonly<TimelineAlarm>, rate: number, autoWarp: boolean): BilingualText {
  const labelEn = alarm.labelEn ?? alarm.label
  return autoWarp ? [`到达节点：${alarm.label} · ${rate}×`, `Reached ${labelEn} · ${rate}×`]
    : [`到达闹钟节点：${alarm.label}（已自动降回 1×）`, `Alarm reached: ${labelEn} (speed returned to 1×)`]
}

export function createAlarmToast(onSkipObservation?: () => void, focusTarget?: HTMLElement) {
  const element = el('div', 'ui-alarm-toast')
  element.setAttribute('role', 'status')
  element.setAttribute('aria-atomic', 'true')
  const message = el('span', 'ui-alarm-toast__message')
  const skipLabel = el('span')
  const timer = el('span', 'ui-alarm-toast__timer')
  timer.setAttribute('role', 'timer')
  const skip = el('button', 'ui-button ui-alarm-toast__skip')
  skip.type = 'button'
  skip.append(skipLabel, timer)
  if (onSkipObservation) skip.addEventListener('click', onSkipObservation)

  const dismiss = el('button', 'ui-button ui-button--icon-only ui-alarm-toast__dismiss')
  dismiss.type = 'button'
  dismiss.append(createIcon(X, { size: 13 }))
  bindLocale(dismiss, ['隐藏提示', 'Dismiss notification'], 'aria-label')
  bindLocale(dismiss, ['隐藏提示', 'Dismiss notification'], 'title')

  let currentKey: string | undefined
  let dismissedKey: string | undefined

  function clearToast() {
    if (element.contains(document.activeElement)) focusTarget?.focus({ preventScroll: true })
    element.removeAttribute('data-interactive')
    delete element.dataset.tone
    if (element.childNodes.length) element.replaceChildren()
  }

  dismiss.addEventListener('click', () => {
    if (!currentKey) return
    dismissedKey = currentKey
    clearToast()
  })

  function show(tone: 'observe' | 'alert' | 'cruise' | 'brake', text: string, withSkip = false) {
    setText(message, text)
    element.dataset.tone = tone
    if (withSkip) {
      element.dataset.interactive = ''
      if (skip.parentElement !== element || dismiss.parentElement !== element) {
        element.replaceChildren(message, skip, dismiss)
      }
    } else {
      if (skip.parentElement === element && document.activeElement === skip) {
        focusTarget?.focus({ preventScroll: true })
      }
      element.removeAttribute('data-interactive')
      if (skip.parentElement === element || message.parentElement !== element || dismiss.parentElement !== element) {
        element.replaceChildren(message, dismiss)
      }
    }
  }

  function update(fallback: string | BilingualText = '', warp?: AutoWarpSnapshot) {
    const alarm = warp?.observedAlarm
    const canSkip = !!onSkipObservation && !!warp?.canSkipObservation
    if (warp?.phase === 'OBSERVING' && warp.nextAlarm && (alarm || canSkip)) {
      const key = `observe:${alarm?.id ?? 'liftoff'}`
      currentKey = key
      if (dismissedKey === key) { clearToast(); return }
      dismissedKey = undefined
      const seconds = remainingSeconds(warp)
      setText(skipLabel, bi('立即加速', 'Skip wait'))
      setText(timer, `(${seconds}s)`)
      show('observe', alarm ? bi(`到达节点：${alarm.label} · ${warp.rate}× 观察中`,
        `Reached ${alarm.labelEn ?? alarm.label} · ${warp.rate}× holding`) : bi('起飞观察', 'Watching liftoff'), canSkip)
      return
    }
    const fallbackText = typeof fallback === 'string' ? fallback : bi(...fallback)
    if (fallbackText) {
      const key = `alert:${fallbackText}`
      currentKey = key
      if (dismissedKey === key) { clearToast(); return }
      dismissedKey = undefined
      show('alert', fallbackText)
      return
    }
    const next = warp?.nextAlarm
    if (warp && next && warp.rate > warp.config.watchRate &&
        (warp.phase === 'ACCELERATING' || warp.phase === 'CRUISING' || warp.phase === 'DECELERATING')) {
      const isBrake = warp.phase === 'DECELERATING'
      const key = `${isBrake ? 'brake' : 'cruise'}:${next.id}`
      currentKey = key
      if (dismissedKey === key) { clearToast(); return }
      dismissedKey = undefined
      const nextLabel = bi(next.label, next.labelEn ?? next.label)
      if (isBrake) {
        show('brake', bi(`减速靠近：${nextLabel} · ${warp.rate}×`, `Slowing for ${nextLabel} · ${warp.rate}×`))
      } else {
        show('cruise', bi(`自动加速 ${warp.rate}× · 下一节点：${nextLabel}`, `Auto-Warp ${warp.rate}× · Next: ${nextLabel}`))
      }
      return
    }
    currentKey = undefined
    dismissedKey = undefined
    clearToast()
  }
  return { element, update }
}
