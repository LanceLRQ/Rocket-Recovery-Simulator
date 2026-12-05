/**
 * 轻量化双语 Tooltip 组件。
 *
 * - 支持悬停（短延迟防误触）与键盘聚焦触发，点击 / Esc / 滚动自动收起。
 * - 自动探测所在原生 `<dialog open>`（顶层渲染），保证弹层内按钮的提示不被遮挡。
 * - 自动按视口边界上下翻转并做左右安全夹紧。
 */

import { bi, onLocaleChange, type BilingualText } from '@/i18n'
import './tooltip.css'

export type TooltipContent = string | BilingualText | (() => string)

export interface TooltipOptions {
  /** 可选快捷键角标，例如 'Esc'、'Space'、'R' */
  shortcut?: string
  /** 优先弹出方向，默认 'auto'（空间不足自动翻转） */
  placement?: 'auto' | 'top' | 'bottom'
}

interface TooltipBinding {
  content: TooltipContent
  shortcut?: string
  placement: 'auto' | 'top' | 'bottom'
}

const bindings = new WeakMap<HTMLElement, TooltipBinding>()
const SHOW_DELAY_MS = 180
const EDGE_GAP_PX = 8
const OFFSET_PX = 8

let tooltipEl: HTMLDivElement | null = null
let textEl: HTMLSpanElement | null = null
let kbdEl: HTMLElement | null = null
let activeTarget: HTMLElement | null = null
let showTimer: number | undefined
let listenersInstalled = false
let lastInputWasPointer = false

function ensureElement(): HTMLDivElement {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div')
    tooltipEl.className = 'ui-tooltip'
    tooltipEl.id = 'ui-global-tooltip'
    tooltipEl.setAttribute('role', 'tooltip')
    tooltipEl.dataset.open = 'false'
    textEl = document.createElement('span')
    textEl.className = 'ui-tooltip__text'
    kbdEl = document.createElement('kbd')
    kbdEl.className = 'ui-tooltip__kbd'
    tooltipEl.append(textEl, kbdEl)
  }
  return tooltipEl
}

function resolveText(content: TooltipContent): string {
  if (typeof content === 'function') return content()
  return typeof content === 'string' ? content : bi(...content)
}

function mountForTarget(target: HTMLElement, tip: HTMLDivElement): void {
  const host = target.closest('dialog[open]') ?? document.body
  if (tip.parentElement !== host) host.appendChild(tip)
}

function positionTooltip(target: HTMLElement, tip: HTMLDivElement, placement: 'auto' | 'top' | 'bottom'): void {
  const rect = target.getBoundingClientRect()
  const tipRect = tip.getBoundingClientRect()
  const host = tip.parentElement
  const modal = host?.classList.contains('ui-info-modal') ? host : null
  const bounds = modal?.getBoundingClientRect()
  const leftEdge = bounds && modal ? bounds.left + modal.clientLeft : 0
  const topEdge = bounds && modal ? bounds.top + modal.clientTop : 0
  const vw = modal?.clientWidth || window.innerWidth || 1280
  const vh = modal?.clientHeight || window.innerHeight || 720
  const targetTop = rect.top - topEdge
  const targetBottom = rect.bottom - topEdge

  const canPlaceBottom = targetBottom + OFFSET_PX + tipRect.height + EDGE_GAP_PX <= vh
  const canPlaceTop = targetTop - OFFSET_PX - tipRect.height - EDGE_GAP_PX >= 0

  let side: 'top' | 'bottom'
  if (placement === 'top') side = canPlaceTop || !canPlaceBottom ? 'top' : 'bottom'
  else if (placement === 'bottom') side = canPlaceBottom || !canPlaceTop ? 'bottom' : 'top'
  else side = targetTop > vh * 0.65 && canPlaceTop ? 'top' : canPlaceBottom ? 'bottom' : 'top'

  const top = side === 'bottom' ? targetBottom + OFFSET_PX : targetTop - OFFSET_PX - tipRect.height
  const centeredLeft = rect.left - leftEdge + rect.width / 2 - tipRect.width / 2
  const left = Math.max(EDGE_GAP_PX, Math.min(vw - tipRect.width - EDGE_GAP_PX, centeredLeft))

  tip.dataset.side = side
  tip.style.left = `${Math.round(left)}px`
  tip.style.top = `${Math.round(Math.max(EDGE_GAP_PX, Math.min(vh - tipRect.height - EDGE_GAP_PX, top)))}px`
}

function renderActive(): void {
  if (!activeTarget || !activeTarget.isConnected) {
    hideTooltip()
    return
  }
  const binding = bindings.get(activeTarget)
  if (!binding) {
    hideTooltip()
    return
  }
  const copy = resolveText(binding.content).trim()
  if (!copy) {
    hideTooltip()
    return
  }
  const tip = ensureElement()
  mountForTarget(activeTarget, tip)
  textEl!.textContent = copy
  if (binding.shortcut) {
    kbdEl!.textContent = binding.shortcut
    kbdEl!.hidden = false
  } else {
    kbdEl!.textContent = ''
    kbdEl!.hidden = true
  }
  tip.dataset.open = 'true'
  positionTooltip(activeTarget, tip, binding.placement)
  activeTarget.setAttribute('aria-describedby', tip.id)
}

export function hideTooltip(): void {
  if (showTimer !== undefined) {
    window.clearTimeout(showTimer)
    showTimer = undefined
  }
  if (activeTarget && tooltipEl && activeTarget.getAttribute('aria-describedby') === tooltipEl.id) {
    activeTarget.removeAttribute('aria-describedby')
  }
  activeTarget = null
  if (tooltipEl) tooltipEl.dataset.open = 'false'
}

function scheduleShow(target: HTMLElement, immediate: boolean): void {
  if (showTimer !== undefined) {
    window.clearTimeout(showTimer)
    showTimer = undefined
  }
  activeTarget = target
  if (immediate) {
    renderActive()
  } else {
    showTimer = window.setTimeout(() => {
      showTimer = undefined
      if (activeTarget === target) renderActive()
    }, SHOW_DELAY_MS)
  }
}

function findTooltipHost(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null
  const host = node.closest<HTMLElement>('[data-tooltip]')
  return host && bindings.has(host) ? host : null
}

function installGlobalListeners(): void {
  if (listenersInstalled || typeof document === 'undefined') return
  listenersInstalled = true
  const coarsePointer = window.matchMedia?.('(hover: none) and (pointer: coarse)')

  document.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch' || coarsePointer?.matches) return
    const host = findTooltipHost(event.target)
    if (!host) return
    if (host === activeTarget && tooltipEl?.dataset.open === 'true') return
    scheduleShow(host, false)
  }, true)

  document.addEventListener('pointerout', (event) => {
    if (!activeTarget) return
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null
    if (related && activeTarget.contains(related)) return
    const leaving = findTooltipHost(event.target)
    if (leaving === activeTarget) hideTooltip()
  }, true)

  document.addEventListener('focusin', (event) => {
    const host = findTooltipHost(event.target)
    if (!host) {
      hideTooltip()
      return
    }
    if (!lastInputWasPointer && (!coarsePointer?.matches || host.matches(':focus-visible'))) scheduleShow(host, true)
  }, true)

  document.addEventListener('focusout', () => {
    hideTooltip()
  }, true)

  document.addEventListener('pointerdown', () => {
    lastInputWasPointer = true
    hideTooltip()
  }, true)
  document.addEventListener('scroll', () => hideTooltip(), true)
  window.addEventListener('resize', () => hideTooltip())
  window.addEventListener('keydown', (event) => {
    lastInputWasPointer = false
    if (event.key === 'Escape') hideTooltip()
  }, true)

  onLocaleChange(() => {
    if (activeTarget && tooltipEl?.dataset.open === 'true') renderActive()
    else if (textEl) textEl.textContent = ''
  })
}

/**
 * 给任意交互元素挂载统一 Tooltip，并自动移除原生 `title` 避免双重弹出。
 */
export function attachTooltip<T extends HTMLElement>(
  target: T,
  content: TooltipContent,
  options: TooltipOptions = {},
): T {
  installGlobalListeners()
  target.dataset.tooltip = ''
  target.removeAttribute('title')
  bindings.set(target, {
    content,
    shortcut: options.shortcut,
    placement: options.placement ?? 'auto',
  })
  if (target === activeTarget && tooltipEl?.dataset.open === 'true') renderActive()
  return target
}
