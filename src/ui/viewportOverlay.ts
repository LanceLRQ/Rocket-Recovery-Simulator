import { bi } from '@/i18n'
import type { ViewportSlotInfo } from '@/types'
import type { UiCallbacks, UiSnapshot } from './index'
import { boosterLabelsFor, boosterReadout } from './boosterBar'
import { createIcon, Maximize2 } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import { attachTooltip } from './tooltip'

export function createViewportOverlay(callbacks: Pick<UiCallbacks, 'onFocusTargetChange' | 'onSwapDirectorPip'>) {
  const element = el('div', 'ui-viewport-overlay')
  const swapLabel = ['切换主副画面', 'Swap main & PiP'] as const

  function createSlot(slot: ViewportSlotInfo) {
    const frame = el('div', 'ui-viewport-slot')
    frame.dataset.role = slot.role
    const badge = el('span', 'ui-viewport-slot__badge')
    const entry = { frame, badge, target: slot.boosterId, geometry: '' }
    frame.append(badge)
    if (slot.role !== 'tri-hero') {
      const pip = slot.role === 'pip'
      const button = el('button', pip ? 'ui-viewport-slot__swap' : 'ui-viewport-slot__select')
      button.type = 'button'
      if (pip) {
        button.append(createIcon(Maximize2))
        bindLocale(button, swapLabel, 'aria-label')
        attachTooltip(button, swapLabel)
        button.addEventListener('click', () => callbacks.onSwapDirectorPip?.())
      } else {
        button.append(badge)
        button.addEventListener('click', () => callbacks.onFocusTargetChange?.(entry.target))
      }
      frame.append(button)
    }
    frame.dataset.target = slot.boosterId
    element.append(frame)
    return entry
  }

  const slots = new Map<ViewportSlotInfo['role'], ReturnType<typeof createSlot>>()
  return { element, update(multi: NonNullable<UiSnapshot['multiBooster']>) {
    const labels = boosterLabelsFor(multi)
    const active = multi.viewportSlots
    for (const [key, { frame }] of slots) {
      if (!active.some(slot => key === slot.role)) {
        frame.remove()
        slots.delete(key)
      }
    }
    for (const slot of active) {
      if (slot.role === 'main') continue
      let entry = slots.get(slot.role)
      if (!entry) {
        entry = createSlot(slot)
        slots.set(slot.role, entry)
      }
      const { left, top, width, height, boosterId } = slot
      if (entry.target !== boosterId) {
        entry.target = boosterId
        entry.frame.dataset.target = boosterId
      }
      const geometry = `left:${left}px;top:${top}px;width:${width}px;height:${height}px`
      if (geometry !== entry.geometry) {
        entry.frame.style.cssText = geometry
        entry.frame.dataset.topEdge = String(top === 0)
        if (slot.role === 'pip') element.closest<HTMLElement>('.ui-root')?.style.setProperty('--fh-pip-bottom', `${top + height}px`)
        entry.geometry = geometry
      }
      const name = bi(...labels[boosterId])
      if (slot.role === 'pip' || boosterId === 'twin') setText(entry.badge, name)
      else {
        const { status, altitude } = boosterReadout(multi.boosters[boosterId])
        setText(entry.badge, `${name} · ${altitude} · ${status}`)
      }
    }
  } }
}
