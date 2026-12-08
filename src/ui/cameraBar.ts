/**
 * 广播层机位轨道。由 createUi 通过 setMode 同步当前机位与工程抽屉的下拉框。
 */

import type { CameraMode } from '@/render'
import { ariaChord } from '@/app/keybindings'
import { bi, type BilingualText } from '@/i18n'
import type { RecoveryMode, TriSplitLayout } from '@/types'
import { createIcon, SlidersHorizontal } from './icons'
import { bindLocale, el, refreshLocalized } from './localizedDom'
import { attachTooltip } from './tooltip'
import './cameraBar.css'
import './heavyCameraControls.css'

export interface CameraBarPanel {
  element: HTMLElement
  /** 高亮当前机位。不持有状态，由 createUi 每次调用告知。 */
  setMode(mode: CameraMode): void
  setRecoveryMode(mode: RecoveryMode): void
  setHudOpen(open: boolean): void
  setHudShortcut(chord: string | null): void
  setHeavyCameraState(state: HeavyCameraState | null): void
  setCompanionDirector(enabled: boolean): void
}

export interface HeavyCameraState {
  triSplitSupported: boolean
  triSplitLayout: TriSplitLayout
}

export const HEAVY_CAMERAS = [
  { mode: 'DIRECTOR', label: ['导播', 'Director'] },
  { mode: 'TWIN_PAD', label: ['双坪', 'Twin Pads'] },
  { mode: 'TRI_SPLIT', label: ['三路', 'Triple Split'] },
] as const
export const TRI_SPLIT_REQUIREMENTS: BilingualText = ['需高画质与宽屏', 'Requires High quality & wide viewport']

/** 快捷条与飞行控制共用同一组机位、画质门禁和分屏布局。 */
export function createHeavyCameraControls(
  host: HTMLElement, onSelect: (mode: CameraMode) => void,
  onLayoutChange?: (layout: TriSplitLayout) => void, before: HTMLElement | null = null,
) {
  const group = el('div', 'ui-heavy-cameras')
  const cameras = HEAVY_CAMERAS.map(({ mode, label }) => {
    const button = el('button', 'ui-button ui-camerabar__button', label)
    button.type = 'button'
    button.dataset.mode = mode
    if (mode === 'TRI_SPLIT') bindLocale(button,
      ['需高画质，视口宽度至少 1024 像素', 'Requires High quality and a viewport at least 1024 pixels wide'], 'aria-description')
    attachTooltip(button, () => button.disabled ? bi(...TRI_SPLIT_REQUIREMENTS)
      : bi(`切换至${label[0]}机位`, `Switch to ${label[1]} camera`))
    button.addEventListener('click', () => onSelect(mode))
    group.append(button)
    return button
  })
  const layouts = el('div', 'ui-heavy-cameras__layouts')
  layouts.setAttribute('role', 'group')
  bindLocale(layouts, ['三路分屏布局', 'Triple Split layout'], 'aria-label')
  const layoutButtons = ([
    ['hero-two', ['主次三路', 'Main + two']],
    ['triple-col', ['三等分', 'Three equal columns']],
  ] as const).map(([layout, label]) => {
    const button = el('button', 'ui-button ui-camerabar__button', label)
    button.type = 'button'
    button.dataset.layout = layout
    button.addEventListener('click', () => onLayoutChange?.(layout))
    layouts.append(button)
    return button
  })
  let state: HeavyCameraState | null = null
  let companionDirector = false
  let currentMode: CameraMode = 'CHASE'

  function render(): void {
    if (!state && !companionDirector) {
      group.remove()
      return
    }
    if (!group.parentElement) {
      refreshLocalized(group)
      host.insertBefore(group, before)
    }
    for (const button of cameras) {
      button.hidden = !state && button.dataset.mode !== 'DIRECTOR'
      button.disabled = button.dataset.mode === 'TRI_SPLIT' && !state?.triSplitSupported
      button.setAttribute('aria-pressed', String(!button.disabled && button.dataset.mode === currentMode))
    }
    if (currentMode === 'TRI_SPLIT' && state?.triSplitSupported) {
      if (!layouts.parentElement) {
        refreshLocalized(layouts)
        group.append(layouts)
      }
      for (const button of layoutButtons) button.setAttribute('aria-pressed', String(button.dataset.layout === state.triSplitLayout))
    } else layouts.remove()
  }
  return {
    setMode(mode: CameraMode) { currentMode = mode; render() },
    setCompanionDirector(enabled: boolean) {
      if (enabled === companionDirector) return
      companionDirector = enabled
      render()
    },
    setHeavyCameraState(next: HeavyCameraState | null) {
      if (next?.triSplitLayout === state?.triSplitLayout && next?.triSplitSupported === state?.triSplitSupported) return
      state = next && { triSplitLayout: next.triSplitLayout, triSplitSupported: next.triSplitSupported }
      render()
    },
  }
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
  onTriSplitLayoutChange?: (layout: TriSplitLayout) => void,
): CameraBarPanel {
  const element = el('div', 'ui-camerabar')
  element.setAttribute('role', 'group')
  element.dataset.deckGroup = 'camera'
  bindLocale(element, ['机位', 'Camera'], 'aria-label')
  element.setAttribute('aria-keyshortcuts', 'C Shift+C')
  const buttons = new Map<CameraMode, HTMLButtonElement>()

  for (const { mode, label, hint } of CAMERA_BUTTONS.slice(0, 2)) {
    const button = el('button', 'ui-button ui-camerabar__button')
    button.append(el('span', undefined, label), el('span', 'ui-key-hint', `(${hint})`))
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
  toggle.append(createIcon(SlidersHorizontal, { size: 14 }))
  toggle.type = 'button'
  toggle.dataset.groupToggle = 'camera'
  toggle.setAttribute('aria-expanded', 'false')
  toggle.setAttribute('aria-controls', 'ui-flight-controls')
  const toggleLabel: BilingualText = ['飞行控制（回退 / 单步 / 全部机位）', 'Flight Controls (Rewind / Step / All Cameras)']
  bindLocale(toggle, toggleLabel, 'aria-label')
  let activeCamera: CameraMode = 'CHASE'
  let recoveryMode: RecoveryMode = 'RTLS'
  function hudTooltip(): string {
    const camera = CAMERA_BUTTONS.find(({ mode }) => mode === activeCamera)
    if (!camera || buttons.has(activeCamera)) return bi(...toggleLabel)
    const label = activeCamera === 'TOWER' && recoveryMode === 'NET_CATCH' ? NET_PLATFORM_CAMERA_LABEL : camera.label
    return bi(`当前机位：${label[0]}(${camera.hint}) · 打开飞行控制`, `Current camera: ${label[1]}(${camera.hint}) · Open flight controls`)
  }
  toggle.addEventListener('click', () => onToggleExpand?.())
  element.appendChild(toggle)
  const heavy = createHeavyCameraControls(element, onSelect, onTriSplitLayoutChange, toggle)

  function setHudOpen(open: boolean): void {
    toggle.setAttribute('aria-expanded', String(open))
  }

  function setHudShortcut(chord: string | null): void {
    if (chord) toggle.setAttribute('aria-keyshortcuts', ariaChord(chord))
    else toggle.removeAttribute('aria-keyshortcuts')
    attachTooltip(toggle, hudTooltip, { placement: 'top', shortcut: chord ?? undefined })
  }

  function setMode(mode: CameraMode): void {
    activeCamera = mode
    heavy.setMode(mode)
    toggle.dataset.active = String(CAMERA_BUTTONS.some(camera => camera.mode === mode) && !buttons.has(mode))
    for (const [m, button] of buttons) button.setAttribute('aria-pressed', String(m === mode))
  }

  setHudShortcut(null)
  setMode('CHASE')
  return {
    element, setMode, setRecoveryMode(mode: RecoveryMode) { recoveryMode = mode }, setHudOpen, setHudShortcut,
    setHeavyCameraState: heavy.setHeavyCameraState,
    setCompanionDirector: heavy.setCompanionDirector,
  }
}
