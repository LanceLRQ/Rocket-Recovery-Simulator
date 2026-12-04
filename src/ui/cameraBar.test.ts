// @vitest-environment jsdom
/**
 * 广播层机位按键组的行为测试。
 *
 * 组件本身不持有状态（见 cameraBar.ts 顶部注释），所以这里只验两件事：
 * 点击是否正确把机位回传给外部，以及 setMode() 是否只改高亮、不产生副作用。
 */

import { describe, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createCameraBar } from './cameraBar'
import { refreshLocalized } from './localizedDom'

describe('createCameraBar', () => {
  it('6 号机位随网系任务与语言更新名称，仍回传 TOWER', ({ onTestFinished }) => {
    onTestFinished(resetLocaleForTests)
    const onSelect = vi.fn()
    const bar = createCameraBar(onSelect)
    const platform = bar.element.querySelector<HTMLButtonElement>('[data-mode="TOWER"]')!
    bar.setRecoveryMode('NET_CATCH')
    expect(platform.textContent).toBe('6 回收平台')
    expect(platform.title).toContain('龙门架')
    setLocale('en')
    refreshLocalized(bar.element)
    expect(platform.textContent).toBe('6 Recovery Platform')
    expect(platform.title).toContain('gantry')
    platform.click()
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('TOWER')
    bar.setRecoveryMode('TOWER_CATCH')
    expect(platform.textContent).toBe('6 Tower')
  })

  it('七个机位各出一个按键（含星舰基地的塔顶机位）', () => {
    const bar = createCameraBar(vi.fn())
    expect(bar.element.querySelectorAll('.ui-camerabar__button').length).toBe(7)
    expect(bar.element.querySelector('[data-mode="TOWER"]')).not.toBeNull()
    expect(bar.element.querySelector('[data-mode="ENTRY"]')?.getAttribute('aria-keyshortcuts')).toBe('7')
    expect(bar.element.querySelector('details')).toBeNull()
    expect(bar.element.getAttribute('aria-keyshortcuts')).toBe('C Shift+C')
  })

  it('点击按键把对应机位回传给 onSelect，且只调用一次', () => {
    const onSelect = vi.fn()
    const bar = createCameraBar(onSelect)
    const button = bar.element.querySelector<HTMLButtonElement>('[data-mode="ORBIT"]')
    expect(button).not.toBeNull()

    button!.click()

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('ORBIT')
  })

  it('setMode 只高亮对应机位，不触发 onSelect', () => {
    const onSelect = vi.fn()
    const bar = createCameraBar(onSelect)

    bar.setMode('PAD')

    const active = bar.element.querySelectorAll('[aria-pressed="true"]')
    expect(active.length).toBe(1)
    expect((active[0] as HTMLElement).dataset.mode).toBe('PAD')
    expect(active[0]?.textContent).toBe('3 地面')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('setMode 切换机位时会取消旧的高亮', () => {
    const bar = createCameraBar(vi.fn())

    bar.setMode('CHASE')
    bar.setMode('SPLIT')

    const active = bar.element.querySelectorAll('[aria-pressed="true"]')
    expect(active.length).toBe(1)
    expect((active[0] as HTMLElement).dataset.mode).toBe('SPLIT')
  })
})
