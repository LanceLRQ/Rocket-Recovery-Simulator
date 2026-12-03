// @vitest-environment jsdom
/**
 * 广播层机位按键组的行为测试。
 *
 * 组件本身不持有状态（见 cameraBar.ts 顶部注释），所以这里只验两件事：
 * 点击是否正确把机位回传给外部，以及 setMode() 是否只改高亮、不产生副作用。
 */

import { describe, expect, it, vi } from 'vitest'
import { createCameraBar } from './cameraBar'

describe('createCameraBar', () => {
  it('七个机位各出一个按键（含星舰基地的塔顶机位）', () => {
    const bar = createCameraBar(vi.fn())
    expect(bar.element.querySelectorAll('.ui-camerabar__button').length).toBe(7)
    expect(bar.element.querySelector('[data-mode="TOWER"]')).not.toBeNull()
    expect(bar.element.querySelector('[data-mode="ENTRY"]')?.getAttribute('aria-keyshortcuts')).toBe('7')
  })

  it('点击按键把对应机位回传给 onSelect，且只调用一次', () => {
    const onSelect = vi.fn()
    const bar = createCameraBar(onSelect)
    const menu = bar.element.querySelector<HTMLDetailsElement>('.ui-camerabar__menu')!
    const button = menu.querySelector<HTMLButtonElement>('[data-mode="ORBIT"]')
    expect(button).not.toBeNull()

    expect(menu.open).toBe(false)
    menu.querySelector('summary')!.click()
    expect(menu.open).toBe(true)
    button!.click()

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect).toHaveBeenCalledWith('ORBIT')
    expect(menu.open).toBe(false)
  })

  it('setMode 只高亮对应机位，不触发 onSelect', () => {
    const onSelect = vi.fn()
    const bar = createCameraBar(onSelect)

    bar.setMode('PAD')

    const active = bar.element.querySelectorAll('.ui-button--active')
    expect(active.length).toBe(1)
    expect((active[0] as HTMLElement).dataset.mode).toBe('PAD')
    expect(bar.element.querySelector('.ui-camerabar__trigger')?.textContent).toBe('机位(C) · 地面(3) ▾')
    expect(bar.element.querySelector('.ui-camerabar__trigger')?.getAttribute('aria-keyshortcuts')).toBe('C Shift+C')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('setMode 切换机位时会取消旧的高亮', () => {
    const bar = createCameraBar(vi.fn())

    bar.setMode('CHASE')
    bar.setMode('SPLIT')

    const active = bar.element.querySelectorAll('.ui-button--active')
    expect(active.length).toBe(1)
    expect((active[0] as HTMLElement).dataset.mode).toBe('SPLIT')
  })
})
