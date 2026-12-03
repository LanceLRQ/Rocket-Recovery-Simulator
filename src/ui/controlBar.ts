/**
 * 飞行控制栏。
 *
 * 页面加载后仿真处于暂停态（装配层的策略，见 main.ts），所有推进动作都要用户
 * 主动触发，这里是唯一入口：开始/暂停、单步、重跑、倍速。
 *
 * **每个控件在整个界面里只出现一处**——这些控件原先散在参数编辑器底部，与编辑器
 * 里的倍速滑块并存，两处各持一份状态很容易分叉。控制栏不持有任何状态，三态按钮
 * 的文案完全由每帧传入的 status 决定。
 */

import type { UiCallbacks } from './index'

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
  menu: HTMLDetailsElement
  update(status: ControlBarStatus): void
}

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

function button(className: string, text: string): HTMLButtonElement {
  const node = el('button', className, text)
  node.type = 'button'
  return node
}

export function createControlBar(callbacks: UiCallbacks): ControlBarPanel {
  const element = el('div', 'ui-controlbar')

  // data-hint 供样式显示键位，aria-keyshortcuts 为辅助技术保留同一提示。
  const playButton = button('ui-button ui-button--primary ui-controlbar__play', '▶ 开始')
  playButton.dataset.hint = 'SPACE'
  playButton.setAttribute('aria-keyshortcuts', 'Space')
  playButton.addEventListener('click', () => callbacks.onTogglePause())

  const stepButton = button('ui-button', `单步 +${STEP_SECONDS}s`)
  stepButton.dataset.hint = '→'
  stepButton.setAttribute('aria-keyshortcuts', 'ArrowRight')
  stepButton.addEventListener('click', () => callbacks.onStep())

  const resetButton = button('ui-button', '重跑')
  resetButton.dataset.hint = 'R'
  resetButton.setAttribute('aria-keyshortcuts', 'R')
  resetButton.addEventListener('click', () => callbacks.onReset())

  element.appendChild(playButton)
  element.appendChild(stepButton)
  element.appendChild(resetButton)

  const menu = el('details', 'ui-popover ui-controlbar__scale-menu')
  const trigger = el('summary', 'ui-button ui-controlbar__scale-trigger', '倍速 1× ▾')
  const scaleGroup = el('div', 'ui-popover__options ui-controlbar__scales')
  const scaleButtons = TIME_SCALES.map((scale) => {
    const node = button('ui-button ui-button--scale', `${scale}×`)
    node.addEventListener('click', () => {
      menu.open = false
      trigger.focus({ preventScroll: true })
      callbacks.onTimeScaleChange(scale)
    })
    scaleGroup.appendChild(node)
    return { scale, node }
  })
  menu.append(trigger, scaleGroup)
  element.appendChild(menu)

  function update(status: ControlBarStatus): void {
    if (status.stopped) {
      playButton.textContent = '已结束'
      playButton.disabled = true
    } else {
      playButton.disabled = false
      playButton.textContent = status.countingDown ? '取消倒计时' : !status.paused ? '⏸ 暂停' : status.atStart ? '▶ 开始' : '▶ 继续'
    }
    playButton.classList.toggle('ui-button--active', status.paused && !status.countingDown && !status.stopped)

    // 单步只在暂停时开放：运行中每帧都在推进，再叠一个 0.5 s 只会让画面跳一下，
    // 用户无从判断到底是自己点的还是仿真跑的。
    stepButton.disabled = !status.paused || !!status.countingDown || status.stopped

    const scaleText = `倍速 ${status.timeScale}× ▾`
    if (trigger.textContent !== scaleText) trigger.textContent = scaleText
    for (const { scale, node } of scaleButtons) {
      const active = Math.abs(status.timeScale - scale) < 1e-9
      node.classList.toggle('ui-button--active', active)
      node.setAttribute('aria-pressed', String(active))
    }
  }

  return { element, menu, update }
}
