// @vitest-environment jsdom
/**
 * 决策日志小面板的行为测试。
 *
 * 此前这个模块没有单测——本文件补上基础渲染行为，并覆盖新增的「展开」入口：
 * 不传 options 必须与改动前完全一致（drawer.ts 现有调用点 createDecisionLogPanel()
 * 不能因为这次改动而变化任何可观察行为）。
 */

import { describe, expect, it, vi } from 'vitest'
import type { DecisionEntry } from '@/sim/telemetry'
import type { GuidanceDebug } from '@/types'
import { createDecisionLogPanel } from './decisionLog'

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
    t: 1,
    phase: 'GRAVITY_TURN',
    debug: FAKE_DEBUG,
    lines: ['T+ 1.0  [GRAVITY_TURN]  重力转弯阶段', '          → 保持标称姿态'],
    hasSaturation: false,
    ...overrides,
  }
}

describe('决策日志面板 · 渲染', () => {
  it('按条目渲染阶段名与逐行文本', () => {
    const panel = createDecisionLogPanel()
    panel.update([makeEntry()])

    const entry = panel.element.querySelector('.ui-decisionlog__entry') as HTMLElement
    expect(entry).not.toBeNull()
    expect(entry.querySelector('.ui-decisionlog__phase')?.textContent).toBe('重力转弯')
    const lines = Array.from(entry.querySelectorAll('.ui-decisionlog__line')).map((l) => l.textContent)
    expect(lines).toEqual(['T+ 1.0  [GRAVITY_TURN]  重力转弯阶段', '          → 保持标称姿态'])
  })

  it('饱和条目带有 saturated 修饰类', () => {
    const panel = createDecisionLogPanel()
    panel.update([makeEntry({ hasSaturation: true })])
    const entry = panel.element.querySelector('.ui-decisionlog__entry') as HTMLElement
    expect(entry.classList.contains('ui-decisionlog__entry--saturated')).toBe(true)
  })

  it('空数组清空已渲染内容', () => {
    const panel = createDecisionLogPanel()
    panel.update([makeEntry()])
    panel.update([])
    expect(panel.element.querySelectorAll('.ui-decisionlog__entry').length).toBe(0)
  })
})

describe('决策日志面板 · 展开入口（向后兼容）', () => {
  it('不传 options 时不渲染展开按钮，行为与改动前一致', () => {
    const panel = createDecisionLogPanel()
    const buttons = Array.from(panel.element.querySelectorAll('button'))
    expect(buttons.length).toBe(0)
  })

  it('传入 onExpand 时渲染展开按钮，点击触发回调', () => {
    const onExpand = vi.fn()
    const panel = createDecisionLogPanel({ onExpand })

    const buttons = Array.from(panel.element.querySelectorAll('button')) as HTMLButtonElement[]
    expect(buttons.length).toBe(1)
    expect(buttons[0]?.querySelector('svg')).not.toBeNull()
    expect(buttons[0]?.getAttribute('aria-label')).toContain('展开')
    expect(buttons[0]?.type).toBe('button')

    buttons[0]?.click()
    expect(onExpand).toHaveBeenCalledOnce()
  })

  it('展开按钮不影响 update() 的既有渲染行为', () => {
    const panel = createDecisionLogPanel({ onExpand: vi.fn() })
    panel.update([makeEntry()])
    expect(panel.element.querySelectorAll('.ui-decisionlog__entry').length).toBe(1)
  })
})
