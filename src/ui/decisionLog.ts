/**
 * 算法决策日志：制导器每周期输出的滚动文本流。
 *
 * `DecisionEntry.lines` 已是预格式化好的文本（sim/telemetry.ts 的
 * formatDecision 产出），本模块只负责渲染与滚动，不再做任何数值格式化——
 * "决策日志长什么样"这件事只有一个实现位置。
 */

import type { DecisionEntry } from '@/sim/telemetry'
import { createIcon, Maximize2 } from './icons'
import { bindLocale, el } from './localizedDom'
import { PHASE_COLORS, PHASE_LABELS, PHASE_LABELS_EN } from './panels'
import { attachTooltip } from './tooltip'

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
  const title = el('summary', 'ui-panel__title', ['阶段决策日志', 'Phase Decision Log'])
  details.append(title)
  element.append(details)

  if (options?.onExpand) {
    const expandButton = el('button', 'ui-button ui-button--icon-only ui-decisionlog__expand')
    expandButton.type = 'button'
    expandButton.append(createIcon(Maximize2, { size: 14 }))
    bindLocale(expandButton, ['全屏展开', 'Expand Log'], 'aria-label')
    attachTooltip(expandButton, ['全屏展开决策日志', 'Expand Full Decision Log'], { shortcut: 'L' })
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

    const header = el('div', 'ui-decisionlog__phase', [PHASE_LABELS[entry.phase], PHASE_LABELS_EN[entry.phase]])
    row.appendChild(header)

    for (const [index, line] of entry.lines.entries()) {
      row.appendChild(el('div', 'ui-decisionlog__line', [line, entry.linesEn?.[index] ?? line]))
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
