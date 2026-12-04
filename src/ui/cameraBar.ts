/**
 * 广播层机位轨道。由 createUi 通过 setMode 同步当前机位与工程抽屉的下拉框。
 */

import type { CameraMode } from '@/render'
import { bi, type BilingualText } from '@/i18n'
import type { RecoveryMode } from '@/types'
import { ChevronLeft, ChevronRight, createIcon } from './icons'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'
import './cameraBar.css'

export interface CameraBarPanel {
  element: HTMLElement
  /** 高亮当前机位。不持有状态，由 createUi 每次调用告知。 */
  setMode(mode: CameraMode): void
  setRecoveryMode(mode: RecoveryMode): void
  setHudOpen(open: boolean): void
}

export const NET_PLATFORM_CAMERA_LABEL = ['回收平台', 'Recovery Platform'] as const
export const NET_PLATFORM_CAMERA_HINT = ['从“领航者”号船桥看向龙门架', 'Bridge view of the gantry on Linghangzhe'] as const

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
  const buttons = new Map<CameraMode, HTMLButtonElement>()

  for (const { mode, label, hint } of CAMERA_BUTTONS.slice(0, 2)) {
    const button = el('button', 'ui-button ui-camerabar__button', [`${hint} ${label[0]}`, `${hint} ${label[1]}`])
    button.type = 'button'
    button.setAttribute('aria-keyshortcuts', hint)
    button.dataset.mode = mode
    button.setAttribute('aria-pressed', 'false')
    attachTooltip(button, [`切换至${label[0]}机位`, `Switch to ${label[1]} camera`], { shortcut: hint, placement: 'top' })
    button.addEventListener('click', () => onSelect(mode))
    element.appendChild(button)
    buttons.set(mode, button)
  }

  const toggle = el('button', 'ui-button ui-button--icon-only ui-deck-toggle')
  const openIcon = createIcon(ChevronRight, { size: 14 })
  const closedIcon = createIcon(ChevronLeft, { size: 14 })
  toggle.append(closedIcon)
  toggle.type = 'button'
  toggle.dataset.groupToggle = 'camera'
  toggle.setAttribute('aria-expanded', 'false')
  toggle.setAttribute('aria-controls', 'ui-flight-controls')
  const toggleLabel: BilingualText = ['展开或收起全部机位', 'Open or close all cameras']
  bindLocale(toggle, toggleLabel, 'aria-label')
  let activeCamera: CameraMode = 'CHASE'
  let recoveryMode: RecoveryMode = 'RTLS'
  attachTooltip(toggle, () => {
    const camera = CAMERA_BUTTONS.find(({ mode }) => mode === activeCamera)
    if (!camera || buttons.has(activeCamera)) return bi(...toggleLabel)
    const label = activeCamera === 'TOWER' && recoveryMode === 'NET_CATCH' ? NET_PLATFORM_CAMERA_LABEL : camera.label
    return bi(`当前机位：${camera.hint} ${label[0]}`, `Current camera: ${camera.hint} ${label[1]}`)
  }, { placement: 'top' })
  toggle.addEventListener('click', () => onToggleExpand?.())
  element.appendChild(toggle)

  function setHudOpen(open: boolean): void {
    toggle.setAttribute('aria-expanded', String(open))
    const icon = open ? openIcon : closedIcon
    if (toggle.firstElementChild !== icon) toggle.replaceChildren(icon)
  }

  function setMode(mode: CameraMode): void {
    activeCamera = mode
    toggle.dataset.active = String(mode !== 'SHOWCASE' && !buttons.has(mode))
    for (const [m, button] of buttons) button.setAttribute('aria-pressed', String(m === mode))
  }

  setMode('CHASE')
  return { element, setMode, setRecoveryMode(mode: RecoveryMode) { recoveryMode = mode }, setHudOpen }
}
