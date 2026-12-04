/**
 * 广播层机位轨道。由 createUi 通过 setMode 同步当前机位与工程抽屉的下拉框。
 */

import type { CameraMode } from '@/render'
import type { BilingualText } from '@/i18n'
import type { RecoveryMode } from '@/types'
import { bindLocale, el } from './localizedDom'
import './cameraBar.css'

export interface CameraBarPanel {
  element: HTMLElement
  /** 高亮当前机位。不持有状态，由 createUi 每次调用告知。 */
  setMode(mode: CameraMode): void
  setRecoveryMode(mode: RecoveryMode): void
  setExpanded(expanded: boolean): void
}

const COMPACT_CAMERA_MODES = new Set<CameraMode>(['CHASE', 'ONBOARD'])
export const NET_PLATFORM_CAMERA_LABEL = ['回收平台', 'Recovery Platform'] as const
const NET_PLATFORM_CAMERA_HINT = ['从“领航者”号船桥看向龙门架', 'Bridge view of the gantry on Linghangzhe'] as const

/** 轨道按钮、数字直达与 C 键循环共用此顺序。 */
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

export function createCameraBar(
  onSelect: (mode: CameraMode) => void,
  onToggleExpand?: () => void,
): CameraBarPanel {
  const element = el('div', 'ui-camerabar')
  element.setAttribute('role', 'group')
  element.dataset.deckGroup = 'camera'
  bindLocale(element, ['机位', 'Camera'], 'aria-label')
  element.setAttribute('aria-keyshortcuts', 'C Shift+C')
  element.append(el('span', 'ui-deck-label', 'CAM(C)'))

  const buttons = new Map<CameraMode, HTMLButtonElement>()

  for (const { mode, label, hint } of CAMERA_BUTTONS) {
    const button = el('button', 'ui-button ui-camerabar__button', [`${hint} ${label[0]}`, `${hint} ${label[1]}`])
    button.type = 'button'
    button.setAttribute('aria-keyshortcuts', hint)
    button.dataset.mode = mode
    if (!COMPACT_CAMERA_MODES.has(mode)) button.dataset.secondary = 'true'
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => onSelect(mode))
    element.appendChild(button)
    buttons.set(mode, button)
  }

  const toggle = el('button', 'ui-button ui-deck-toggle', '▸')
  toggle.type = 'button'
  toggle.dataset.groupToggle = 'camera'
  toggle.setAttribute('aria-expanded', 'false')
  bindLocale(toggle, ['展开或收起全部机位', 'Expand or collapse all cameras'], 'aria-label')
  bindLocale(toggle, ['展开或收起全部机位', 'Expand or collapse all cameras'], 'title')
  toggle.addEventListener('click', () => onToggleExpand?.())
  element.appendChild(toggle)

  function setExpanded(expanded: boolean): void {
    element.dataset.expanded = String(expanded)
    toggle.setAttribute('aria-expanded', String(expanded))
    toggle.textContent = expanded ? '◂' : '▸'
  }
  setExpanded(false)

  function setMode(mode: CameraMode): void {
    for (const [m, button] of buttons) {
      button.setAttribute('aria-pressed', String(m === mode))
    }
  }

  function setRecoveryMode(mode: RecoveryMode): void {
    const tower = CAMERA_BUTTONS.find(camera => camera.mode === 'TOWER')!
    const button = buttons.get(tower.mode)!
    const label = mode === 'NET_CATCH' ? NET_PLATFORM_CAMERA_LABEL : tower.label
    bindLocale(button, [`${tower.hint} ${label[0]}`, `${tower.hint} ${label[1]}`])
    bindLocale(button, mode === 'NET_CATCH' ? NET_PLATFORM_CAMERA_HINT : tower.label, 'title')
  }

  return { element, setMode, setRecoveryMode, setExpanded }
}
