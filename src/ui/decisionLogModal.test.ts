// @vitest-environment jsdom
/**
 * 决策日志全屏弹层的行为测试。
 *
 * 覆盖：open/close/isOpen 状态机与 ESC/遮罩关闭、分块渲染（默认最近 500 条 +
 * 「载入更早」批量追加 + 筛选变化重置）、三类筛选（阶段 chips / 仅看饱和 /
 * 关键字）单独与组合生效、导出按钮信号转发、以及"关闭时 update() 不做任何
 * DOM 工作"与"未变化时不重建 DOM 节点"这两条性能约束。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecisionEntry } from '@/sim/telemetry'
import { PHASES, type GuidanceDebug } from '@/types'
import { PHASE_LABELS } from './panels'
import {
  createDecisionLogModal,
  type DecisionLogModal,
  type DecisionLogModalOptions,
  type ExportKind,
} from './decisionLogModal'

const FAKE_DEBUG: GuidanceDebug = {
  tGo: NaN,
  zem: NaN,
  zev: NaN,
  ignitionMargin: NaN,
  ignitionAltitude: NaN,
  impactPointError: NaN,
  saturated: [],
  iterations: 0,
  reason: '默认原因',
}

function makeEntry(overrides: Partial<DecisionEntry> = {}): DecisionEntry {
  return {
    t: 0,
    phase: 'GRAVITY_TURN',
    debug: FAKE_DEBUG,
    lines: ['T+ 0.0  [GRAVITY_TURN]  默认原因'],
    hasSaturation: false,
    ...overrides,
  }
}

/** 生成 n 条各不相同的决策，reason 里都含"理由"这个公共词，便于测搜索不缩小集合。 */
function makeEntries(n: number): DecisionEntry[] {
  return Array.from({ length: n }, (_, i) =>
    makeEntry({
      t: i * 0.1,
      debug: { ...FAKE_DEBUG, reason: `理由${i}` },
      lines: [`T+ ${(i * 0.1).toFixed(1)}  理由${i}`],
    }),
  )
}

function entryCount(modal: DecisionLogModal): number {
  return modal.element.querySelectorAll('.ui-decisionlog-modal__entry').length
}

function findChip(modal: DecisionLogModal, label: string): HTMLButtonElement {
  const chip = Array.from(modal.element.querySelectorAll('.ui-decisionlog-modal__chip')).find(
    (b) => b.textContent === label,
  ) as HTMLButtonElement | undefined
  if (!chip) throw new Error(`未找到阶段 chip: ${label}`)
  return chip
}

function loadMoreButton(modal: DecisionLogModal): HTMLButtonElement | null {
  return modal.element.querySelector('.ui-decisionlog-modal__loadmore')
}

function searchInput(modal: DecisionLogModal): HTMLInputElement {
  return modal.element.querySelector('.ui-decisionlog-modal__search') as HTMLInputElement
}

function saturatedToggle(modal: DecisionLogModal): HTMLButtonElement {
  return modal.element.querySelector('.ui-decisionlog-modal__saturated-toggle') as HTMLButtonElement
}

function makeOptions(): DecisionLogModalOptions {
  return { onExport: vi.fn() }
}

let modal: DecisionLogModal
let options: DecisionLogModalOptions

beforeEach(() => {
  options = makeOptions()
  modal = createDecisionLogModal(options)
  document.body.appendChild(modal.element)
})

afterEach(() => {
  modal.dispose()
  modal.element.remove()
})

describe('决策日志弹层 · 打开关闭状态机', () => {
  it('构造后默认不可见、isOpen() 为 false', () => {
    expect(modal.isOpen()).toBe(false)
    expect(modal.element.classList.contains('ui-decisionlog-modal--open')).toBe(false)
  })

  it('open()/close() 切换 isOpen()', () => {
    modal.open()
    expect(modal.isOpen()).toBe(true)
    expect(modal.element.classList.contains('ui-decisionlog-modal--open')).toBe(true)

    modal.close()
    expect(modal.isOpen()).toBe(false)
    expect(modal.element.classList.contains('ui-decisionlog-modal--open')).toBe(false)
  })

  it('ESC 关闭', () => {
    modal.open()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(modal.isOpen()).toBe(false)
  })

  it('点遮罩空白处关闭', () => {
    modal.open()
    modal.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(modal.isOpen()).toBe(false)
  })

  it('点面板内部不关闭', () => {
    modal.open()
    const panel = modal.element.querySelector('.ui-decisionlog-modal__panel') as HTMLElement
    panel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(modal.isOpen()).toBe(true)
  })

  it('close 时解绑 ESC 监听：关掉再按 ESC 不报错也不重复触发', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    modal.open()
    modal.close()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))

    expect(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))).not.toThrow()
    expect(modal.isOpen()).toBe(false)
    removeSpy.mockRestore()
  })

  it('dispose() 时解绑 ESC 监听', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    modal.open()
    modal.dispose()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))).not.toThrow()
    removeSpy.mockRestore()
  })

  it('打开时焦点移到关闭按钮', () => {
    modal.open()
    const closeButton = modal.element.querySelector('.ui-decisionlog-modal__close')
    expect(document.activeElement).toBe(closeButton)
  })
})

describe('决策日志弹层 · 可访问性', () => {
  it('面板具备 dialog 语义', () => {
    const panel = modal.element.querySelector('.ui-decisionlog-modal__panel') as HTMLElement
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('aria-modal')).toBe('true')
    expect(panel.hasAttribute('aria-label')).toBe(true)
  })

  it('chips 是带 aria-pressed 的按钮', () => {
    const chip = findChip(modal, PHASE_LABELS.LANDING_BURN)
    expect(chip.tagName).toBe('BUTTON')
    expect(chip.getAttribute('type')).toBe('button')
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    chip.click()
    expect(chip.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('决策日志弹层 · 关闭状态下 update() 不做任何 DOM 工作', () => {
  it('未打开时调用 update() 不改变 DOM', () => {
    const before = modal.element.innerHTML
    modal.update(makeEntries(50))
    expect(modal.element.innerHTML).toBe(before)
    expect(entryCount(modal)).toBe(0)
  })

  it('关闭后的更新无 DOM 变更，再打开时才刷新阶段和条目', () => {
    modal.update([makeEntry({ phase: 'GRAVITY_TURN' })])
    modal.open()
    modal.close()

    const observer = new MutationObserver(() => {})
    observer.observe(modal.element, { attributes: true, childList: true, characterData: true, subtree: true })
    modal.update([makeEntry({ phase: 'LANDING_BURN' })])
    const mutations = observer.takeRecords()
    observer.disconnect()
    expect(mutations).toEqual([])

    modal.open()
    expect(findChip(modal, PHASE_LABELS.GRAVITY_TURN).hidden).toBe(true)
    expect(findChip(modal, PHASE_LABELS.LANDING_BURN).hidden).toBe(false)
    expect(modal.element.querySelector('.ui-decisionlog-modal__phase')?.textContent).toBe(PHASE_LABELS.LANDING_BURN)
  })
})

describe('决策日志弹层 · 分块渲染', () => {
  it('默认只渲染最近 500 条，超出部分隐藏在「载入更早」按钮之后', () => {
    modal.open()
    modal.update(makeEntries(1200))
    expect(entryCount(modal)).toBe(500)
    expect(loadMoreButton(modal)).not.toBeNull()
  })

  it('点击「载入更早的 500 条」按钮追加一批，直到耗尽后按钮消失', () => {
    modal.open()
    modal.update(makeEntries(1200))

    const button = loadMoreButton(modal)!
    button.click()
    expect(entryCount(modal)).toBe(1000)
    expect(modal.element.contains(button)).toBe(true)

    button.click()
    expect(entryCount(modal)).toBe(1200)
    expect(modal.element.contains(button)).toBe(false)
  })

  it('条数不超过 500 时不显示「载入更早」按钮', () => {
    modal.open()
    modal.update(makeEntries(3))
    expect(entryCount(modal)).toBe(3)
    expect(loadMoreButton(modal)).toBeNull()
  })

  it('筛选条件变化后重置回最近 500 条', () => {
    modal.open()
    modal.update(makeEntries(1200))
    loadMoreButton(modal)!.click()
    expect(entryCount(modal)).toBe(1000)

    // "理由" 是所有条目 reason 的公共前缀，搜索它不会缩小筛选后的集合，
    // 只用来验证"筛选条件一变就回到最近 500 条"这条规则本身。
    const input = searchInput(modal)
    input.value = '理由'
    input.dispatchEvent(new Event('input', { bubbles: true }))

    expect(entryCount(modal)).toBe(500)
  })

  it('未变化时不重建已渲染的条目 DOM 节点（复用同一批节点）', () => {
    const entries = makeEntries(3)
    modal.open()
    modal.update(entries)
    const firstNode = modal.element.querySelector('.ui-decisionlog-modal__entry')

    modal.update(entries)
    const secondNode = modal.element.querySelector('.ui-decisionlog-modal__entry')
    expect(secondNode).toBe(firstNode)
  })
})

describe('决策日志弹层 · 阶段筛选', () => {
  it('无日志时提示如何开始记录，全部阶段按钮仍在 DOM 中', () => {
    modal.open()
    const chips = [...modal.element.querySelectorAll<HTMLButtonElement>('.ui-decisionlog-modal__chip')]
    expect(chips).toHaveLength(PHASES.length)
    expect(chips.every(chip => chip.hidden)).toBe(true)
    expect(modal.element.querySelector<HTMLElement>('.ui-decisionlog-modal__chips')?.hidden).toBe(true)
    expect(modal.element.querySelector('.ui-decisionlog-modal__list')?.textContent).toContain('暂无决策记录')
  })

  it('仅显示全量记录出现过的阶段，已选阶段消失后仍可取消选择', () => {
    const visiblePhases = () => [...modal.element.querySelectorAll('.ui-decisionlog-modal__chip:not([hidden])')]
      .map(chip => chip.textContent)
    const gravity = makeEntry({ t: 1, phase: 'GRAVITY_TURN' })
    const landing = makeEntry({ t: 2, phase: 'LANDING_BURN' })
    modal.update([gravity, landing])
    modal.open()
    expect(visiblePhases()).toEqual([PHASE_LABELS.GRAVITY_TURN, PHASE_LABELS.LANDING_BURN])

    const selected = findChip(modal, PHASE_LABELS.LANDING_BURN)
    selected.click()
    modal.update([gravity, makeEntry({ t: 2, phase: 'GRAVITY_TURN' })])
    expect(visiblePhases()).toEqual([PHASE_LABELS.GRAVITY_TURN, PHASE_LABELS.LANDING_BURN])
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    expect(entryCount(modal)).toBe(0)

    selected.click()
    expect(visiblePhases()).toEqual([PHASE_LABELS.GRAVITY_TURN])
    expect(entryCount(modal)).toBe(2)
  })

  it('选中的阶段之外的条目被过滤掉', () => {
    const entries = [
      makeEntry({ t: 1, phase: 'GRAVITY_TURN' }),
      makeEntry({ t: 2, phase: 'LANDING_BURN' }),
      makeEntry({ t: 3, phase: 'LANDING_BURN' }),
    ]
    modal.open()
    modal.update(entries)
    expect(entryCount(modal)).toBe(3)

    findChip(modal, PHASE_LABELS.LANDING_BURN).click()
    expect(entryCount(modal)).toBe(2)
  })

  it('再次点击取消选中，恢复显示全部', () => {
    const entries = [makeEntry({ t: 1, phase: 'GRAVITY_TURN' }), makeEntry({ t: 2, phase: 'LANDING_BURN' })]
    modal.open()
    modal.update(entries)

    const chip = findChip(modal, PHASE_LABELS.LANDING_BURN)
    chip.click()
    expect(entryCount(modal)).toBe(1)
    chip.click()
    expect(entryCount(modal)).toBe(2)
  })
})

describe('决策日志弹层 · 仅看饱和', () => {
  it('开启后只保留 hasSaturation 的条目', () => {
    const entries = [
      makeEntry({ t: 1, hasSaturation: false }),
      makeEntry({ t: 2, hasSaturation: true }),
      makeEntry({ t: 3, hasSaturation: true }),
    ]
    modal.open()
    modal.update(entries)

    saturatedToggle(modal).click()
    expect(entryCount(modal)).toBe(2)
  })
})

describe('决策日志弹层 · 关键字搜索', () => {
  it('大小写不敏感匹配 debug.reason', () => {
    const entries = [
      makeEntry({ t: 1, debug: { ...FAKE_DEBUG, reason: 'Gimbal Saturated' } }),
      makeEntry({ t: 2, debug: { ...FAKE_DEBUG, reason: '正常巡航' } }),
    ]
    modal.open()
    modal.update(entries)

    const input = searchInput(modal)
    input.value = 'gimbal'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    expect(entryCount(modal)).toBe(1)
  })

  it('实时显示「筛选后 N / 全部 M 条」', () => {
    const entries = [
      makeEntry({ t: 1, debug: { ...FAKE_DEBUG, reason: '节流饱和' } }),
      makeEntry({ t: 2, debug: { ...FAKE_DEBUG, reason: '正常巡航' } }),
    ]
    modal.open()
    modal.update(entries)

    const input = searchInput(modal)
    input.value = '饱和'
    input.dispatchEvent(new Event('input', { bubbles: true }))

    const countText = modal.element.querySelector('.ui-decisionlog-modal__count')?.textContent ?? ''
    expect(countText).toContain('1')
    expect(countText).toContain('2')
  })
})

describe('决策日志弹层 · 组合筛选', () => {
  it('阶段 + 仅看饱和 + 关键字三者同时生效', () => {
    const entries = [
      makeEntry({ t: 1, phase: 'LANDING_BURN', hasSaturation: true, debug: { ...FAKE_DEBUG, reason: '节流饱和' } }),
      makeEntry({ t: 2, phase: 'LANDING_BURN', hasSaturation: false, debug: { ...FAKE_DEBUG, reason: '节流饱和' } }),
      makeEntry({ t: 3, phase: 'GRAVITY_TURN', hasSaturation: true, debug: { ...FAKE_DEBUG, reason: '节流饱和' } }),
      makeEntry({ t: 4, phase: 'LANDING_BURN', hasSaturation: true, debug: { ...FAKE_DEBUG, reason: '正常' } }),
    ]
    modal.open()
    modal.update(entries)

    findChip(modal, PHASE_LABELS.LANDING_BURN).click()
    saturatedToggle(modal).click()
    const input = searchInput(modal)
    input.value = '饱和'
    input.dispatchEvent(new Event('input', { bubbles: true }))

    // 只有第一条同时满足：LANDING_BURN + 饱和 + reason 含"饱和"
    expect(entryCount(modal)).toBe(1)
  })

  it('一键清空阶段、饱和和关键字筛选', () => {
    modal.update([makeEntry(), makeEntry({ t: 1, phase: 'LANDING_BURN', hasSaturation: true })])
    modal.open()
    const reset = modal.element.querySelector<HTMLButtonElement>('.ui-decisionlog-modal__reset')!
    expect(reset?.hidden).toBe(true)
    const chip = findChip(modal, PHASE_LABELS.LANDING_BURN)
    const saturated = saturatedToggle(modal)
    const search = searchInput(modal)
    chip.click()
    saturated.click()
    search.value = '不匹配'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    expect(reset.hidden).toBe(false)
    expect(entryCount(modal)).toBe(0)

    reset.click()
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    expect(saturated.getAttribute('aria-pressed')).toBe('false')
    expect(search.value).toBe('')
    expect(entryCount(modal)).toBe(2)
    expect(reset.hidden).toBe(true)
  })
})

describe('决策日志弹层 · 导出按钮', () => {
  it('三个按钮分别以正确的 kind 调用 onExport', () => {
    modal.open()
    const buttons = Array.from(modal.element.querySelectorAll('.ui-decisionlog-modal__export')) as HTMLButtonElement[]
    expect(buttons.map((b) => b.textContent)).toEqual(['导出 JSON 全量', '导出采样 CSV', '导出决策 CSV'])

    const expected: ExportKind[] = ['json', 'samples-csv', 'decisions-csv']
    buttons.forEach((b) => b.click())
    expected.forEach((kind, i) => {
      expect(options.onExport).toHaveBeenNthCalledWith(i + 1, kind)
    })
  })
})
