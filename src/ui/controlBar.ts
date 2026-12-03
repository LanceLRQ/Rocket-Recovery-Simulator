/**
 * 飞行控制栏。
 *
 * 页面加载后仿真处于暂停态（装配层的策略，见 main.ts），所有推进动作都要用户
 * 主动触发，这里是唯一入口：开始/暂停、单步、重跑、倍速。
 *
 * 播控和倍速共用一份快照，按钮文案与选中档位由每帧传入的 status 决定。
 */

import { bi, type BilingualText } from '@/i18n'
import type { UiCallbacks } from './index'
import { bindLocale, el } from './localizedDom'

/** 单步一次推进的仿真时间。取 0.5 s：看得见姿态变化，又不会一步跨过一个阶段切换。 */
export const STEP_SECONDS = 0.5

const TIME_SCALES: readonly number[] = [0.25, 0.5, 0.75, 1, 2, 4, 8, 16]

export interface ControlBarStatus {
  paused: boolean
  countingDown?: boolean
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

export function createControlBar(callbacks: UiCallbacks): ControlBarPanel {
  const element = el('div', 'ui-controlbar')
  const playback = el('div', 'ui-controlbar__playback')
  playback.setAttribute('role', 'group')
  bindLocale(playback, ['播控', 'Playback'], 'aria-label')

  const playButton = button('ui-button ui-controlbar__play', ['开始 SPACE', 'Launch SPACE'])
  playButton.setAttribute('aria-keyshortcuts', 'Space')
  playButton.addEventListener('click', () => callbacks.onTogglePause())

  const stepButton = button('ui-button', [`单步 +${STEP_SECONDS}s`, `Step +${STEP_SECONDS}s`])
  stepButton.setAttribute('aria-keyshortcuts', 'ArrowRight')
  stepButton.addEventListener('click', () => callbacks.onStep())

  const resetButton = button('ui-button', ['重跑 R', 'Reset R'])
  resetButton.setAttribute('aria-keyshortcuts', 'R')
  resetButton.addEventListener('click', () => callbacks.onReset())

  playback.append(playButton, stepButton, resetButton)

  const scaleGroup = el('div', 'ui-controlbar__scales')
  scaleGroup.setAttribute('role', 'group')
  bindLocale(scaleGroup, ['倍速', 'Playback Speed'], 'aria-label')
  const scaleLabel = el('span', 'ui-controlbar__scale-label ui-deck-label', ['倍速', 'SPEED'])
  scaleGroup.append(scaleLabel)
  const scaleButtons = TIME_SCALES.map((scale) => {
    const node = button('ui-button ui-button--scale', `${scale}×`)
    node.dataset.speed = String(scale)
    node.setAttribute('aria-pressed', String(scale === 1))
    node.addEventListener('click', () => callbacks.onTimeScaleChange(scale))
    scaleGroup.append(node)
    return { scale, node }
  })
  element.append(playback, scaleGroup)

  function update(status: ControlBarStatus): void {
    const playLabel = status.stopped ? bi('已结束', 'Ended')
      : status.countingDown ? bi('取消倒计时 SPACE', 'Cancel SPACE')
      : !status.paused ? bi('暂停 SPACE', 'Pause SPACE')
      : status.atStart ? bi('开始 SPACE', 'Launch SPACE') : bi('继续 SPACE', 'Resume SPACE')
    if (playButton.textContent !== playLabel) playButton.textContent = playLabel
    playButton.disabled = status.stopped
    playButton.classList.toggle('ui-button--active', !status.paused && !status.countingDown && !status.stopped)

    // 单步只在暂停时开放：运行中每帧都在推进，再叠一个 0.5 s 只会让画面跳一下，
    // 用户无从判断到底是自己点的还是仿真跑的。
    stepButton.disabled = !status.paused || !!status.countingDown || status.stopped

    let onPreset = false
    for (const { scale, node } of scaleButtons) {
      const active = Math.abs(status.timeScale - scale) < 1e-9
      onPreset ||= active
      if (node.getAttribute('aria-pressed') !== String(active)) node.setAttribute('aria-pressed', String(active))
    }
    const scaleText = bi('倍速', 'SPEED') + (onPreset ? '' : ` ${status.timeScale}×`)
    if (scaleLabel.textContent !== scaleText) scaleLabel.textContent = scaleText
  }

  return { element, update }
}
