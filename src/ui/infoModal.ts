import type { BilingualText } from '@/i18n'
import { createIcon, X } from './icons'
import { bindLocale, createLanguageToggle, el } from './localizedDom'
import { attachTooltip } from './tooltip'
import './helpModal.css'

let nextDialogId = 0

export function createInfoModal(className: string, titleCopy: BilingualText, contentLabel: BilingualText, onDismiss?: () => void) {
  const element = el('dialog', `ui-info-modal ${className}`)
  element.id = `${className}-${++nextDialogId}`
  element.setAttribute('role', 'dialog')
  element.setAttribute('aria-modal', 'true')
  element.setAttribute('aria-labelledby', `${element.id}-title`)
  element.setAttribute('closedby', 'any')

  const header = el('header', 'ui-info-modal__header')
  const title = el('h2', undefined, titleCopy)
  title.id = `${element.id}-title`
  title.tabIndex = -1
  title.autofocus = true
  const closeButton = el('button', 'ui-button ui-button--icon-only ui-info-modal__close')
  closeButton.type = 'button'
  closeButton.append(createIcon(X, { size: 16 }))
  bindLocale(closeButton, ['关闭', 'Close'], 'aria-label')
  attachTooltip(closeButton, ['关闭', 'Close'], { shortcut: 'Esc' })
  const actions = el('div', 'ui-dialog-actions')
  actions.append(closeButton, createLanguageToggle({ translateChineseOption: true }))
  header.append(title, actions)

  const body = el('div', 'ui-info-modal__body')
  body.tabIndex = 0
  body.setAttribute('role', 'region')
  bindLocale(body, contentLabel, 'aria-label')
  element.append(header, body)

  const listeners = new AbortController()
  const { signal } = listeners
  const native = typeof element.showModal === 'function'
  let previousFocus: HTMLElement | null = null

  function open(trigger?: HTMLElement): void {
    if (element.open) return
    trigger?.focus({ preventScroll: true })
    if (native) element.showModal()
    else {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      element.open = true
      title.focus({ preventScroll: true })
    }
    body.scrollTop = 0
  }

  function close(): void {
    if (!element.open) return
    if (native) element.close()
    else {
      element.open = false
      previousFocus?.focus({ preventScroll: true })
      previousFocus = null
    }
  }

  function dismiss(): void {
    if (!element.open) return
    close()
    onDismiss?.()
  }

  closeButton.addEventListener('click', dismiss, { signal })
  if (onDismiss) element.addEventListener('cancel', event => {
    event.preventDefault()
    dismiss()
  }, { signal })
  if (!Reflect.has(element, 'closedBy')) {
    let pressedOutside = false
    function outside(event: PointerEvent): boolean {
      if (event.target !== element) return false
      const { left, right, top, bottom } = element.getBoundingClientRect()
      return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
    }
    element.addEventListener('pointerdown', event => { pressedOutside = outside(event) }, { signal })
    element.addEventListener('pointerup', event => {
      if (pressedOutside && outside(event)) dismiss()
      pressedOutside = false
    }, { signal })
  }

  function createTrigger(label: string | BilingualText, className: string): HTMLButtonElement {
    const trigger = el('button', className, label)
    trigger.type = 'button'
    trigger.setAttribute('aria-haspopup', 'dialog')
    trigger.setAttribute('aria-controls', element.id)
    trigger.addEventListener('click', () => open(trigger), { signal })
    return trigger
  }

  return { element, body, open, close, dismiss, createTrigger, dispose() { listeners.abort(); close() } }
}
