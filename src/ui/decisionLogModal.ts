/**
 * 决策日志全屏弹层：完整浏览与导出全量算法决策。
 *
 * 一次 ASDS 任务全程约有 5700 条决策，列表分批呈现。导出内容的生成与下载由
 * 调用方通过 onExport 回调负责。
 */

import type { BilingualText } from '@/i18n'
import type { DecisionEntry } from '@/sim/telemetry'
import type { Phase } from '@/types'
import { PHASES } from '@/types'
import { createIcon, Download, X } from './icons'
import { bindLocale, createLanguageToggle, el, refreshLocalized } from './localizedDom'
import { PHASE_COLORS, PHASE_LABELS, PHASE_LABELS_EN } from './panels'
import { attachTooltip } from './tooltip'
import './decisionLogModal.css'

export type ExportKind = 'json' | 'samples-csv' | 'decisions-csv'

export interface DecisionLogModalOptions {
  /** 用户点导出按钮时触发。导出内容的生成与下载由调用方负责，本模块只发信号 */
  onExport(kind: ExportKind): void
}

export interface DecisionLogModal {
  /** 遮罩层根节点，构造后即可挂进 DOM，默认不可见 */
  element: HTMLElement
  open(): void
  close(): void
  isOpen(): boolean
  /** 传入全量决策。仅在弹层打开时才做渲染工作，关闭时应尽早返回 */
  update(decisions: readonly DecisionEntry[]): void
  dispose(): void
}

/** 每批渲染/追加的条目数。5700 条全量全渲染成 DOM 会卡，默认只出最近一批。 */
const BATCH_SIZE = 500

export const EXPORT_DEFS: ReadonlyArray<{ kind: ExportKind; label: BilingualText }> = [
  { kind: 'json', label: ['导出 JSON 全量', 'Export JSON'] },
  { kind: 'samples-csv', label: ['导出采样 CSV', 'Export Samples CSV'] },
  { kind: 'decisions-csv', label: ['导出决策 CSV', 'Export Decision Log'] },
]

export function createDecisionLogModal(options: DecisionLogModalOptions): DecisionLogModal {
  const element = el('div', 'ui-decisionlog-modal')
  element.setAttribute('aria-hidden', 'true')

  const panel = el('div', 'ui-decisionlog-modal__panel')
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  bindLocale(panel, ['算法决策日志（全量）', 'Full Guidance Decision Log'], 'aria-label')
  element.appendChild(panel)

  // ---- 标题栏：标题 + 条数统计 + 关闭 ----
  const header = el('div', 'ui-decisionlog-modal__header')
  const heading = el('div')
  const headCount = el('span', 'ui-decisionlog-modal__headcount')
  heading.append(el('h2', 'ui-decisionlog-modal__title', ['算法决策日志', 'Guidance Decision Log']), headCount)
  const closeButton = el('button', 'ui-button ui-button--icon-only ui-decisionlog-modal__close')
  closeButton.type = 'button'
  closeButton.append(createIcon(X, { size: 16 }))
  bindLocale(closeButton, ['关闭', 'Close'], 'aria-label')
  attachTooltip(closeButton, ['关闭', 'Close'], { shortcut: 'Esc' })
  closeButton.addEventListener('click', () => close())
  const actions = el('div', 'ui-dialog-actions')
  actions.append(closeButton, createLanguageToggle({ translateChineseOption: true }))
  header.append(heading, actions)
  panel.appendChild(header)

  // ---- 筛选工具条 ----
  const toolbar = el('div', 'ui-decisionlog-modal__toolbar')
  panel.appendChild(toolbar)

  const chipsRow = el('div', 'ui-decisionlog-modal__chips')
  const filtersRow = el('div', 'ui-decisionlog-modal__filters')
  toolbar.append(chipsRow, filtersRow)

  const selectedPhases = new Set<Phase>()
  const chipButtons = new Map<Phase, HTMLButtonElement>()

  function setPhaseSelected(phase: Phase, active: boolean): void {
    if (active) selectedPhases.add(phase)
    else selectedPhases.delete(phase)
    const button = chipButtons.get(phase)!
    button.classList.toggle('ui-decisionlog-modal__chip--active', active)
    button.setAttribute('aria-pressed', String(active))
  }

  for (const phase of PHASES) {
    const chip = el('button', 'ui-decisionlog-modal__chip', [PHASE_LABELS[phase], PHASE_LABELS_EN[phase]])
    chip.type = 'button'
    chip.setAttribute('aria-pressed', 'false')
    chip.style.setProperty('--phase-color', PHASE_COLORS[phase] ?? '#888')
    chip.addEventListener('click', () => {
      setPhaseSelected(phase, !selectedPhases.has(phase))
      resetWindowAndRerender()
    })
    chipsRow.appendChild(chip)
    chipButtons.set(phase, chip)
  }

  let onlySaturated = false
  const saturatedToggleButton = el('button', 'ui-decisionlog-modal__saturated-toggle', ['仅看饱和', 'Saturated Only'])
  saturatedToggleButton.type = 'button'
  saturatedToggleButton.setAttribute('aria-pressed', 'false')
  saturatedToggleButton.addEventListener('click', () => {
    onlySaturated = !onlySaturated
    saturatedToggleButton.setAttribute('aria-pressed', String(onlySaturated))
    resetWindowAndRerender()
  })

  let keyword = ''
  const searchInput = el('input', 'ui-decisionlog-modal__search')
  searchInput.type = 'text'
  bindLocale(searchInput, ['搜索决策理由…', 'Search decision reasons…'], 'placeholder')
  bindLocale(searchInput, ['关键字搜索', 'Keyword Search'], 'aria-label')
  searchInput.addEventListener('input', () => {
    keyword = searchInput.value
    resetWindowAndRerender()
  })

  const resetButton = el('button', 'ui-decisionlog-modal__reset', ['清空筛选', 'Clear Filters'])
  resetButton.type = 'button'
  resetButton.hidden = true
  resetButton.addEventListener('click', () => {
    for (const phase of selectedPhases) setPhaseSelected(phase, false)
    onlySaturated = false
    saturatedToggleButton.setAttribute('aria-pressed', 'false')
    searchInput.value = keyword = ''
    searchInput.focus()
    resetWindowAndRerender()
  })

  const countText = el('span', 'ui-decisionlog-modal__count')
  filtersRow.append(saturatedToggleButton, searchInput, resetButton, countText)

  // ---- 列表：顶部可选的「载入更早」按钮 + 条目 ----
  const listEl = el('div', 'ui-decisionlog-modal__list')
  panel.appendChild(listEl)
  const emptyMessage = el('p', 'ui-decisionlog-modal__empty')

  const loadMoreButton = el('button', 'ui-decisionlog-modal__loadmore', [`载入更早的 ${BATCH_SIZE} 条`, `Load ${BATCH_SIZE} Earlier Entries`])
  loadMoreButton.type = 'button'
  loadMoreButton.addEventListener('click', () => {
    visibleCount += BATCH_SIZE
    renderIfNeeded()
  })

  // ---- 导出按钮组 ----
  const exportsRow = el('div', 'ui-decisionlog-modal__exports')
  for (const def of EXPORT_DEFS) {
    const button = el('button', 'ui-button ui-button--with-icon ui-decisionlog-modal__export')
    button.type = 'button'
    button.append(createIcon(Download, { size: 13 }), el('span', undefined, def.label))
    attachTooltip(button, def.label)
    button.addEventListener('click', () => options.onExport(def.kind))
    exportsRow.appendChild(button)
  }
  panel.appendChild(exportsRow)

  // ---- 渲染状态 ----
  let currentDecisions: readonly DecisionEntry[] = []
  let visibleCount = BATCH_SIZE
  let lastSignature: string | null = null

  function renderEntry(entry: DecisionEntry): HTMLElement {
    const row = el('div', 'ui-decisionlog-modal__entry')
    row.classList.toggle('ui-decisionlog-modal__entry--saturated', entry.hasSaturation)
    row.style.setProperty('--phase-color', PHASE_COLORS[entry.phase] ?? '#888')

    row.appendChild(el('div', 'ui-decisionlog-modal__phase', [PHASE_LABELS[entry.phase], PHASE_LABELS_EN[entry.phase]]))
    for (const [index, line] of entry.lines.entries()) {
      const english = entry.linesEn?.[index] ?? line
      row.appendChild(el('div', 'ui-decisionlog-modal__line', [line, /\p{Script=Han}/u.test(english) ? 'Translation unavailable' : english]))
    }
    return row
  }

  /** 当前筛选条件下的过滤结果。keyword 大小写不敏感匹配 debug.reason。 */
  function applyFilters(all: readonly DecisionEntry[]): DecisionEntry[] {
    const kw = keyword.trim().toLowerCase()
    return all.filter((entry) => {
      if (selectedPhases.size > 0 && !selectedPhases.has(entry.phase)) return false
      if (onlySaturated && !entry.hasSaturation) return false
      if (kw && !entry.debug.reason.toLowerCase().includes(kw) && !entry.debug.reasonEn?.toLowerCase().includes(kw)) return false
      return true
    })
  }

  /**
   * 渲染签名：把"会影响渲染结果"的全部状态拼成一个字符串。update() 每帧调用，
   * 但决策条数与筛选条件通常帧间不变——签名不变就直接跳过整批 DOM 重建，
   * 这是"打开时也不要每帧重建列表"这条约束的具体落地机制。
   */
  function computeSignature(): string {
    return [
      currentDecisions.length,
      // 光有条数不够：全量缓冲涨到 MAX_DECISIONS_FULL 之后长度就恒定了，内容
      // 却仍在 FIFO 滚动，只看长度会让弹层从那一刻起再也不刷新。末条时间戳是
      // 最省的补充判据——它单调递增，滚掉一条就变一次。
      currentDecisions[currentDecisions.length - 1]?.t ?? -1,
      visibleCount,
      onlySaturated ? '1' : '0',
      keyword,
      Array.from(selectedPhases).sort().join(','),
    ].join(' ')
  }

  function doRender(): void {
    const empty = currentDecisions.length === 0
    const availablePhases = new Set<Phase>()
    for (const { phase } of currentDecisions) availablePhases.add(phase)
    for (const [phase, chip] of chipButtons) {
      const hidden = empty || (!availablePhases.has(phase) && !selectedPhases.has(phase))
      if (chip.hidden !== hidden) chip.hidden = hidden
    }
    chipsRow.hidden = empty
    resetButton.hidden = selectedPhases.size === 0 && !onlySaturated && !keyword.trim()

    const filtered = applyFilters(currentDecisions)
    const windowStart = Math.max(0, filtered.length - visibleCount)
    const windowed = filtered.slice(windowStart)

    bindLocale(countText, [`筛选后 ${filtered.length} / 全部 ${currentDecisions.length} 条`,
      `${filtered.length} shown / ${currentDecisions.length} total`])
    bindLocale(headCount, [`共 ${currentDecisions.length} 条`, `${currentDecisions.length} entries`])

    listEl.textContent = ''
    if (filtered.length === 0) {
      bindLocale(emptyMessage, empty
        ? ['暂无决策记录，启动飞行后将实时记录制导决策', 'No decisions recorded yet. Start a flight to capture guidance decisions.']
        : ['没有符合当前筛选条件的决策记录', 'No decisions match the current filters.'])
      listEl.appendChild(emptyMessage)
      return
    }
    if (windowStart > 0) {
      refreshLocalized(loadMoreButton)
      listEl.appendChild(loadMoreButton)
    }

    const fragment = document.createDocumentFragment()
    for (const entry of windowed) fragment.appendChild(renderEntry(entry))
    listEl.appendChild(fragment)
  }

  function renderIfNeeded(): void {
    if (!isOpenState) return
    const signature = computeSignature()
    if (signature === lastSignature) return
    lastSignature = signature
    doRender()
  }

  /** 阶段/饱和/关键字任一筛选条件变化：回到最近一批，避免继续停在深层旧窗口里。 */
  function resetWindowAndRerender(): void {
    visibleCount = BATCH_SIZE
    renderIfNeeded()
  }

  function update(decisions: readonly DecisionEntry[]): void {
    const replaced = currentDecisions !== decisions
    currentDecisions = decisions
    // 关闭时仅缓存数据，重新打开时再更新标签和列表。
    if (!isOpenState) return
    if (replaced) lastSignature = null
    renderIfNeeded()
  }

  // ---- 打开 / 关闭 ----
  let isOpenState = false
  let previouslyFocused: HTMLElement | null = null

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') close()
  }

  function onOverlayClick(event: MouseEvent): void {
    // 只有直接点在遮罩本体（而非冒泡自面板内部）才关闭。
    if (event.target === element) close()
  }
  element.addEventListener('click', onOverlayClick)

  function open(): void {
    if (isOpenState) return
    isOpenState = true
    element.classList.add('ui-decisionlog-modal--open')
    element.setAttribute('aria-hidden', 'false')
    previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.addEventListener('keydown', onKeyDown)
    closeButton.focus()
    // 关闭期间可能已经收到过新数据（currentDecisions 一直在被 update() 刷新），
    // 强制下一次渲染检查视为"变化"，把已有数据立刻画出来，不必等下一帧 update()。
    lastSignature = null
    renderIfNeeded()
  }

  function close(): void {
    if (!isOpenState) return
    isOpenState = false
    element.classList.remove('ui-decisionlog-modal--open')
    element.setAttribute('aria-hidden', 'true')
    window.removeEventListener('keydown', onKeyDown)
    previouslyFocused?.focus()
  }

  function isOpen(): boolean {
    return isOpenState
  }

  function dispose(): void {
    window.removeEventListener('keydown', onKeyDown)
    element.removeEventListener('click', onOverlayClick)
  }

  return { element, open, close, isOpen, update, dispose }
}
