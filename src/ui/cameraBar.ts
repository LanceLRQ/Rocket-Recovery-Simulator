/**
 * 广播层机位切换按键组。
 *
 * 原来的机位下拉埋在工程抽屉「03 设置」里，抽屉收起（广播态）后完全够不着。
 * 这里补一份挂在 `.ui-overlay-bottom` 的方形基座小键，与传输控制栏同一视觉
 * 语言（`.ui-button`，见 ui.css / controlBar.ts），保证收起抽屉也能切机位。
 *
 * 组件本身不持有"当前机位"这份状态——状态只在 createUi 里存一份，这里
 * 每次高亮都由外部调用 setMode() 告知。这样与抽屉里的下拉才能保证镜像同一
 * 状态源，不会出现"点了按键组，下拉还显示旧值"这种分叉。
 */

import type { CameraMode } from '@/render'
import './cameraBar.css'

export interface CameraBarPanel {
  element: HTMLElement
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

  const buttons = new Map<CameraMode, HTMLButtonElement>()

  for (const { mode, label, hint } of CAMERA_BUTTONS) {
    const button = el('button', 'ui-button ui-camerabar__button', label)
    button.type = 'button'
    // data-hint 复用 drawer.css 里 `.ui-button[data-hint]::after` 的角标样式
    // （全局选择器，controlBar.ts 的三个按钮也是这么接的，不必在这里重新画一遍）。
    button.dataset.hint = hint
    // data-mode 只给测试与外部按机位定位按钮用，不参与展示。
    button.dataset.mode = mode
    button.addEventListener('click', () => onSelect(mode))
    element.appendChild(button)
    buttons.set(mode, button)
  }

  function setMode(mode: CameraMode): void {
    for (const [m, button] of buttons) {
      button.classList.toggle('ui-button--active', m === mode)
    }
  }

  return { element, setMode }
}
