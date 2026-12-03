/**
 * 广播层机位菜单。由 createUi 通过 setMode 同步当前机位与工程抽屉的下拉框。
 */

import type { CameraMode } from '@/render'
import { bi, type BilingualText } from '@/i18n'
import { el } from './localizedDom'
import './cameraBar.css'

export interface CameraBarPanel {
  element: HTMLElement
  menu: HTMLDetailsElement
  /** 高亮当前机位。不持有状态，由 createUi 每次调用告知。 */
  setMode(mode: CameraMode): void
}

/** 下拉文案、数字直达与 C 键循环共用此顺序。 */
export const CAMERA_BUTTONS: ReadonlyArray<{ mode: Exclude<CameraMode, 'SHOWCASE'>; label: BilingualText; hint: string }> = [
  { mode: 'CHASE', label: ['跟随', 'Chase'], hint: '1' },
  { mode: 'ONBOARD', label: ['箭载', 'Onboard'], hint: '2' },
  { mode: 'PAD', label: ['地面', 'Pad'], hint: '3' },
  { mode: 'ORBIT', label: ['环绕', 'Orbit'], hint: '4' },
  { mode: 'SPLIT', label: ['分屏', 'Split'], hint: '5' },
  // 星舰基地的塔顶机位；没有塔的布景（卡纳维拉尔角）选它回落到地面机位
  { mode: 'TOWER', label: ['塔顶', 'Tower'], hint: '6' },
  { mode: 'ENTRY', label: ['再入', 'Entry'], hint: '7' },
]

export function createCameraBar(onSelect: (mode: CameraMode) => void): CameraBarPanel {
  const element = el('div', 'ui-camerabar')
  const menu = el('details', 'ui-popover ui-camerabar__menu')
  const trigger = el('summary', 'ui-button ui-camerabar__trigger')
  trigger.setAttribute('aria-keyshortcuts', 'C Shift+C')
  const options = el('div', 'ui-popover__options ui-camerabar__options')

  const buttons = new Map<CameraMode, HTMLButtonElement>()

  for (const { mode, label, hint } of CAMERA_BUTTONS) {
    const button = el('button', 'ui-button ui-camerabar__button', [`${label[0]}(${hint})`, `${label[1]}(${hint})`])
    button.type = 'button'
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
    const label = bi('机位(C)', 'Cam(C)')
    trigger.textContent = selected ? `${label} · ${selected.textContent} ▾` : `${label} ▾`
  }

  return { element, menu, setMode }
}
