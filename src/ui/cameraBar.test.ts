// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createCameraBar } from './cameraBar'
import { refreshLocalized } from './localizedDom'

describe('createCameraBar', () => {
  it('显示两个常用机位，控制图标打开飞行控制面板', () => {
    const onSelect = vi.fn()
    const onToggle = vi.fn()
    const bar = createCameraBar(onSelect, onToggle)
    const buttons = [...bar.element.querySelectorAll<HTMLButtonElement>('button[data-mode]')]
    expect(buttons.map(button => button.dataset.mode)).toEqual(['CHASE', 'ONBOARD'])
    expect(buttons.map(button => button.textContent)).toEqual(['跟随(1)', '箭载(2)'])
    buttons[1]!.click()
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('ONBOARD')
    bar.setMode('ONBOARD')
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false')
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')

    const toggle = bar.element.querySelector<HTMLButtonElement>('[data-group-toggle="camera"]')!
    bar.setHudShortcut('F')
    expect(toggle.getAttribute('aria-keyshortcuts')).toBe('F')
    toggle.click()
    expect(onToggle).toHaveBeenCalledOnce()
    bar.setHudOpen(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('扩展机位由控制按钮高亮并提示当前机位，网捕和语言切换同步更新', ({ onTestFinished }) => {
    const onSelect = vi.fn()
    const bar = createCameraBar(onSelect)
    const toggle = bar.element.querySelector<HTMLButtonElement>('[data-group-toggle="camera"]')!
    document.body.append(bar.element)
    onTestFinished(() => { bar.element.remove(); resetLocaleForTests() })
    bar.setMode('TOWER')
    bar.setRecoveryMode('NET_CATCH')
    bar.setHudShortcut('F')
    expect(toggle.dataset.active).toBe('true')
    expect(bar.element.querySelector('[aria-pressed="true"]')).toBeNull()
    toggle.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(document.querySelector('.ui-tooltip')?.textContent).toContain('回收平台(6)')
    expect(document.querySelector('.ui-tooltip kbd')?.textContent).toBe('F')
    bar.setHudShortcut('Ctrl+K')
    expect(toggle.getAttribute('aria-keyshortcuts')).toBe('Control+K')
    expect(document.querySelector('.ui-tooltip kbd')?.textContent).toBe('Ctrl+K')
    bar.setHudShortcut(null)
    expect(toggle.hasAttribute('aria-keyshortcuts')).toBe(false)
    setLocale('en')
    refreshLocalized(bar.element)
    expect(document.querySelector('.ui-tooltip')?.textContent).toContain('Recovery Platform(6)')
    toggle.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    bar.setMode('CHASE')
    expect(toggle.dataset.active).toBe('false')
    expect(bar.element.querySelector('[aria-pressed="true"]')?.textContent).toBe('Chase(1)')
    expect(onSelect).not.toHaveBeenCalled()
  })
})
