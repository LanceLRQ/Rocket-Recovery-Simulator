/** 底栏主播控与倍速。更多播控通过飞行控制 HUD 提供。 */

import { bi, type BilingualText } from '@/i18n'
import type { AutoWarpSnapshot } from '@/sim/autoWarp'
import {
  ChevronLeft,
  ChevronRight,
  createIcon,
  FastForward,
  Pause,
  Play,
  Square,
} from './icons'
import type { UiCallbacks } from './index'
import { createAutoWarpToggle } from './autoWarpControls'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'

export { STEP_SECONDS } from './playback'

export const TIME_SCALES: readonly number[] = [0.25, 0.5, 0.75, 1, 2, 4, 8, 16]
const COMPACT_TIME_SCALES = new Set([1, 2, 4])

export interface ControlBarStatus {
  paused: boolean
  countingDown?: boolean
  countdownPaused?: boolean
  /**
   * 尚未起跑（还在发射台上且仿真时间为零）。
   *
   * 只用来决定主按钮写"开始"还是"继续"——这是纯派生量，不需要在仿真层新增
   * 一个"是否已启动"的状态位，多一个状态位就多一处可能与真值分叉的地方。
   */
  atStart: boolean
  /** 已停机（触地或失败）。此时推进无意义，只剩重跑可用。 */
  stopped: boolean
  timeScale: number
  autoWarp?: AutoWarpSnapshot
}

export interface ControlBarPanel {
  element: HTMLElement
  update(status: ControlBarStatus): void
}

function button(className: string, text: string | BilingualText): HTMLButtonElement {
  const node = el('button', className, text)
  node.type = 'button'
  return node
}

function createGroupToggle(
  group: 'scales',
  label: BilingualText,
  onToggle: () => void,
): { button: HTMLButtonElement; setOpen(open: boolean): void } {
  const toggle = button('ui-button ui-button--icon-only ui-deck-toggle', '')
  const openIcon = createIcon(ChevronLeft, { size: 14 })
  const closedIcon = createIcon(ChevronRight, { size: 14 })
  toggle.append(closedIcon)
  toggle.dataset.groupToggle = group
  toggle.setAttribute('aria-expanded', 'false')
  bindLocale(toggle, label, 'aria-label')
  attachTooltip(toggle, label, { placement: 'top' })
  toggle.addEventListener('click', onToggle)
  return {
    button: toggle,
    setOpen(open: boolean) {
      toggle.setAttribute('aria-expanded', String(open))
      const icon = open ? openIcon : closedIcon
      if (toggle.firstElementChild !== icon) toggle.replaceChildren(icon)
    },
  }
}

export function createControlBar(
  callbacks: Pick<UiCallbacks, 'onTogglePause' | 'onTimeScaleChange' | 'autoWarp'>,
): ControlBarPanel {
  const element = el('div', 'ui-controlbar')
  const playback = el('div', 'ui-controlbar__playback')
  playback.setAttribute('role', 'group')
  playback.dataset.deckGroup = 'playback'
  bindLocale(playback, ['播控', 'Playback'], 'aria-label')

  const playIcon = createIcon(Play, { size: 14 })
  const pauseIcon = createIcon(Pause, { size: 14 })
  const stopIcon = createIcon(Square, { size: 13 })
  const playLabelSpan = el('span', 'ui-controlbar__play-label', ['开始', 'Start'])
  const playButton = button('ui-button ui-button--with-icon ui-controlbar__play', '')
  playButton.append(playIcon, playLabelSpan)
  playButton.setAttribute('aria-keyshortcuts', 'Space')
  let playTooltipCopy: BilingualText = ['开始模拟', 'Start Simulation']
  attachTooltip(playButton, () => bi(...playTooltipCopy), { shortcut: 'Space', placement: 'top' })
  playButton.addEventListener('click', () => callbacks.onTogglePause())

  playback.append(playButton)

  const scaleGroup = el('div', 'ui-controlbar__scales')
  scaleGroup.setAttribute('role', 'group')
  scaleGroup.dataset.deckGroup = 'scales'
  bindLocale(scaleGroup, ['倍速', 'Playback Speed'], 'aria-label')
  const scaleLabel = el('span', 'ui-controlbar__scale-label ui-deck-label ui-button--with-icon')
  const scaleCustomText = el('span', 'ui-controlbar__scale-custom')
  scaleLabel.append(createIcon(FastForward, { size: 14 }), scaleCustomText)
  attachTooltip(scaleLabel, ['仿真倍速（快进 / 慢放）', 'Simulation Speed (Fast Forward / Slow Motion)'], { placement: 'top' })
  scaleGroup.append(scaleLabel)
  const speedOptions = el('div', 'ui-controlbar__speed-options')
  scaleGroup.append(speedOptions)
  const scaleButtons = TIME_SCALES.map((scale) => {
    const slot = el('span', 'ui-controlbar__scale-slot')
    const node = button('ui-button ui-button--scale', `${scale}×`)
    node.dataset.speed = String(scale)
    node.setAttribute('aria-pressed', String(scale === 1))
    const speedHint: BilingualText = scale < 1
      ? [`${scale}× 慢放`, `${scale}× Slow Motion`]
      : scale === 1
        ? ['1× 实时速度', '1× Real-Time']
        : [`${scale}× 快进`, `${scale}× Fast Forward`]
    attachTooltip(node, speedHint, { placement: 'top' })
    node.addEventListener('click', () => callbacks.onTimeScaleChange(scale))
    slot.append(node)
    speedOptions.append(slot)
    return { scale, node, slot }
  })
  let expanded = false
  const scalesToggle = createGroupToggle('scales', ['展开或收起全部倍速', 'Expand or collapse all playback speeds'], () => {
    expanded = !expanded
    scalesToggle.setOpen(expanded)
    updateScales()
  })
  scaleGroup.append(scalesToggle.button)
  const autoWarp = callbacks.autoWarp && createAutoWarpToggle(callbacks.autoWarp.onToggle)
  if (autoWarp) scaleGroup.append(autoWarp.element)
  element.append(playback, scaleGroup)

  let timeScale = 1
  function updateScales(): void {
    let onPreset = false
    for (const { scale, node, slot } of scaleButtons) {
      const active = Math.abs(timeScale - scale) < 1e-9
      const visible = expanded || active || COMPACT_TIME_SCALES.has(scale)
      onPreset ||= active
      if (node.getAttribute('aria-pressed') !== String(active)) node.setAttribute('aria-pressed', String(active))
      slot.toggleAttribute('inert', !visible)
      node.tabIndex = visible ? 0 : -1
      slot.dataset.visible = String(visible)
    }
    const customText = onPreset ? '' : `${timeScale}×`
    if (scaleCustomText.textContent !== customText) scaleCustomText.textContent = customText
  }
  updateScales()

  function update(status: ControlBarStatus): void {
    const running = status.countingDown || !status.paused
    const ready = status.atStart && !status.countdownPaused
    const nextIcon = status.stopped ? stopIcon : running ? pauseIcon : playIcon
    if (playButton.firstElementChild !== nextIcon) playButton.replaceChild(nextIcon, playButton.firstElementChild!)

    const playLabel = status.stopped ? bi('已结束', 'Ended')
      : running ? bi('暂停', 'Pause')
      : ready ? bi('开始', 'Start') : bi('继续', 'Resume')
    if (playLabelSpan.textContent !== playLabel) playLabelSpan.textContent = playLabel

    playTooltipCopy = status.stopped ? ['本次飞行已结束，请点重跑', 'Flight ended — reset to fly again']
      : status.countingDown ? ['暂停倒计时', 'Pause Countdown']
      : running ? ['暂停模拟', 'Pause Simulation']
      : status.countdownPaused ? ['继续倒计时', 'Resume Countdown']
      : ready ? ['开始模拟', 'Start Simulation'] : ['继续模拟', 'Resume Simulation']

    playButton.disabled = status.stopped
    playButton.classList.toggle('ui-button--active', running && !status.stopped)

    if (timeScale !== status.timeScale) {
      timeScale = status.timeScale
      updateScales()
    }
    autoWarp?.update(status.autoWarp)
  }

  return { element, update }
}
