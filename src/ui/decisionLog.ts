/**
 * 算法决策日志：制导器每周期输出的滚动文本流。
 *
 * `DecisionEntry.lines` 已是预格式化好的文本（sim/telemetry.ts 的
 * formatDecision 产出），本模块只负责渲染与滚动，不再做任何数值格式化——
 * "决策日志长什么样"这件事只有一个实现位置。
 */

import type { DecisionEntry } from '@/sim/telemetry'
import { PHASE_COLORS, PHASE_LABELS } from './panels'

export interface DecisionLogPanel {
  element: HTMLElement
  update(decisions: readonly DecisionEntry[]): void
}

export interface DecisionLogPanelOptions {
  /** 点「展开」时触发。不传则不渲染展开按钮，与改动前行为完全一致。 */
  onExpand?(): void
}

/** 滚动条距底部小于该阈值 (px) 视为"仍在底部"，继续自动滚动。 */
const AUTO_SCROLL_THRESHOLD = 24

export function createDecisionLogPanel(options?: DecisionLogPanelOptions): DecisionLogPanel {
  const element = document.createElement('section')
  element.className = 'ui-panel ui-decisionlog'

  const details = document.createElement('details')
  const title = document.createElement('summary')
  title.className = 'ui-panel__title'
  title.textContent = '阶段决策日志'
  details.append(title)
  element.append(details)

  if (options?.onExpand) {
    const expandButton = document.createElement('button')
    expandButton.type = 'button'
    expandButton.className = 'ui-button ui-decisionlog__expand'
    expandButton.textContent = '全屏展开'
    expandButton.addEventListener('click', () => options.onExpand!())
    element.append(expandButton)
  }

  const scroller = document.createElement('div')
  scroller.className = 'ui-decisionlog__scroller'
  details.append(scroller)

  let autoScroll = true
  let lastRenderedT = -Infinity

  scroller.addEventListener('scroll', () => {
    const distanceFromBottom =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
    autoScroll = distanceFromBottom <= AUTO_SCROLL_THRESHOLD
  })
  details.addEventListener('toggle', () => {
    if (details.open && autoScroll) scroller.scrollTop = scroller.scrollHeight
  })

  function renderEntry(entry: DecisionEntry): HTMLElement {
    const row = document.createElement('div')
    row.className = 'ui-decisionlog__entry'
    row.classList.toggle('ui-decisionlog__entry--saturated', entry.hasSaturation)
    row.style.setProperty('--phase-color', PHASE_COLORS[entry.phase] ?? '#888')

    const header = document.createElement('div')
    header.className = 'ui-decisionlog__phase'
    header.textContent = PHASE_LABELS[entry.phase] ?? entry.phase
    row.appendChild(header)

    for (const line of entry.lines) {
      const lineEl = document.createElement('div')
      lineEl.className = 'ui-decisionlog__line'
      lineEl.textContent = line
      row.appendChild(lineEl)
    }

    return row
  }

  function clear(): void {
    scroller.textContent = ''
    lastRenderedT = -Infinity
  }

  function update(decisions: readonly DecisionEntry[]): void {
    if (decisions.length === 0) {
      if (scroller.childElementCount > 0) clear()
      return
    }

    const newestT = decisions[decisions.length - 1]!.t
    // 时间戳倒退说明发生了重跑/重置，全量重建。
    if (newestT < lastRenderedT) {
      clear()
    }

    const fragment = document.createDocumentFragment()
    let appended = false
    for (const entry of decisions) {
      if (entry.t <= lastRenderedT) continue
      fragment.appendChild(renderEntry(entry))
      lastRenderedT = entry.t
      appended = true
    }
    if (appended) scroller.appendChild(fragment)

    // 与遥测存储的保留窗口对齐，避免 DOM 节点无界增长。
    while (scroller.childElementCount > decisions.length) {
      scroller.firstElementChild?.remove()
    }

    if (appended && autoScroll) {
      scroller.scrollTop = scroller.scrollHeight
    }
  }

  return { element, update }
}
