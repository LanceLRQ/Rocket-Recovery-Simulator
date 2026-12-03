/**
 * 广播层机位菜单。由 createUi 通过 setMode 同步当前机位与工程抽屉的下拉框。
 */

import type { CameraMode } from '@/render'
import './cameraBar.css'

export interface CameraBarPanel {
  element: HTMLElement
  menu: HTMLDetailsElement
  /** 高亮当前机位。不持有状态，由 createUi 每次调用告知。 */
  setMode(mode: CameraMode): void
}

/** 机位按键顺序与文案；hint 对应 ui/index.ts 的数字快捷键。 */
const CAMERA_BUTTONS: ReadonlyArray<{ mode: CameraMode; label: string; hint: string }> = [
  { mode: 'CHASE', label: '跟随', hint: '1' },
  { mode: 'ONBOARD', label: '箭载', hint: '2' },
  { mode: 'PAD', label: '地面', hint: '3' },
  { mode: 'ORBIT', label: '环绕', hint: '4' },
  { mode: 'SPLIT', label: '分屏', hint: '5' },
  // 星舰基地的塔顶机位；没有塔的布景（卡纳维拉尔角）选它回落到地面机位
  { mode: 'TOWER', label: '塔顶', hint: '6' },
  { mode: 'ENTRY', label: '再入', hint: '7' },
]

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

export function createCameraBar(onSelect: (mode: CameraMode) => void): CameraBarPanel {
  const element = el('div', 'ui-camerabar')
  const menu = el('details', 'ui-popover ui-camerabar__menu')
  const trigger = el('summary', 'ui-button ui-camerabar__trigger', '机位 ▾')
  const options = el('div', 'ui-popover__options ui-camerabar__options')

  const buttons = new Map<CameraMode, HTMLButtonElement>()

  for (const { mode, label, hint } of CAMERA_BUTTONS) {
    const button = el('button', 'ui-button ui-camerabar__button', label)
    button.type = 'button'
    button.dataset.hint = hint
    button.setAttribute('aria-keyshortcuts', hint)
    button.dataset.mode = mode
    button.addEventListener('click', () => {
      menu.open = false
      trigger.focus({ preventScroll: true })
      onSelect(mode)
    })
    options.appendChild(button)
    buttons.set(mode, button)
  }
  menu.append(trigger, options)
  element.appendChild(menu)

  function setMode(mode: CameraMode): void {
    for (const [m, button] of buttons) {
      button.classList.toggle('ui-button--active', m === mode)
      button.setAttribute('aria-pressed', String(m === mode))
    }
    const selected = buttons.get(mode)
    trigger.textContent = selected ? `机位 · ${selected.textContent} ▾` : '机位 ▾'
  }

  return { element, menu, setMode }
}
