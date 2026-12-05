import { bi, toggleLocale, type BilingualText } from '@/i18n'
import { createIcon, Languages } from './icons'
import { attachTooltip } from './tooltip'

const translations = new WeakMap<Element, Map<string | undefined, BilingualText>>()

export function setText(node: Element, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

function writeCopy(node: Element, text: BilingualText, attribute?: string): void {
  const copy = bi(...text)
  if (attribute === undefined) node.textContent = copy
  else node.setAttribute(attribute, copy)
}

/** Keep localized labels on their original nodes when the language changes. */
export function bindLocale(node: Element, text: BilingualText, attribute?: string): void {
  let copy = translations.get(node)
  if (!copy) {
    copy = new Map()
    translations.set(node, copy)
    node.setAttribute('data-localized', '')
  }
  copy.set(attribute, text)
  writeCopy(node, text, attribute)
}

export function refreshLocalized(root: Element): void {
  for (const node of [root, ...root.querySelectorAll('[data-localized]')]) {
    for (const [attribute, text] of translations.get(node) ?? []) writeCopy(node, text, attribute)
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string | BilingualText,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (typeof text === 'string') node.textContent = text
  else if (text !== undefined) bindLocale(node, text)
  return node
}

export function createLanguageToggle({ translateChineseOption = false } = {}): HTMLButtonElement {
  const button = el('button', 'ui-button ui-button--with-icon ui-lang-toggle')
  button.type = 'button'
  const label = el('span', undefined, ['EN', translateChineseOption ? 'ZH' : '中文'])
  button.append(createIcon(Languages, { size: 14 }), label)
  const action: BilingualText = ['Switch to English', translateChineseOption ? 'Switch to Chinese' : '切换为中文']
  bindLocale(button, action, 'aria-label')
  bindLocale(button, ['en', translateChineseOption ? 'en' : 'zh-CN'], 'lang')
  attachTooltip(button, action)
  button.addEventListener('click', toggleLocale)
  return button
}
