// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { attachTooltip, hideTooltip } from './tooltip'

describe('tooltip 组件', () => {
  it('悬停延迟后显示双语提示与快捷键，移出或按 Esc 时隐藏', () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      hideTooltip()
      vi.useRealTimers()
      resetLocaleForTests()
    })
    const btn = document.body.appendChild(document.createElement('button'))
    btn.title = 'legacy'
    attachTooltip(btn, ['重置本次飞行', 'Reset Current Flight'], { shortcut: 'R' })
    onTestFinished(() => btn.remove())

    expect(btn.hasAttribute('title')).toBe(false)
    btn.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    vi.advanceTimersByTime(220)

    const tip = document.querySelector<HTMLElement>('.ui-tooltip')!
    expect(tip).not.toBeNull()
    expect(tip.dataset.open).toBe('true')
    expect(tip.querySelector('.ui-tooltip__text')?.textContent).toBe('重置本次飞行')
    expect(tip.querySelector('.ui-tooltip__kbd')?.textContent).toBe('R')
    expect(btn.getAttribute('aria-describedby')).toBe(tip.id)

    setLocale('en')
    expect(tip.querySelector('.ui-tooltip__text')?.textContent).toBe('Reset Current Flight')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(tip.dataset.open).toBe('false')
    expect(btn.hasAttribute('aria-describedby')).toBe(false)
  })

  it('位于原生打开的 dialog 内部时，将 Tooltip 挂载到该 dialog 内避免被顶层遮罩遮挡', () => {
    onTestFinished(() => hideTooltip())
    const dialog = document.body.appendChild(document.createElement('dialog'))
    dialog.open = true
    const closeBtn = dialog.appendChild(document.createElement('button'))
    attachTooltip(closeBtn, ['关闭', 'Close'], { shortcut: 'Esc' })
    onTestFinished(() => dialog.remove())

    closeBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    const tip = dialog.querySelector<HTMLElement>('.ui-tooltip')
    expect(tip).not.toBeNull()
    expect(tip?.dataset.open).toBe('true')
    expect(tip?.parentElement).toBe(dialog)
  })
})
