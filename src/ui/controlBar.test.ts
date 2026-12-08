// @vitest-environment jsdom
/**
 * 控制栏的行为测试。
 *
 * 控制栏不持有状态，所以这里验的是两件事：三态主按钮的文案/可用性是否被
 * status 唯一决定，以及每个按钮是否触发了对应的回调。
 */

import { describe, expect, it, vi } from 'vitest'
import { AutoWarp } from '@/sim/autoWarp'
import { createControlBar, type ControlBarStatus } from './controlBar'

function makeCallbacks() {
  return { onTimeScaleChange: vi.fn(), onTogglePause: vi.fn() }
}

function status(overrides: Partial<ControlBarStatus> = {}): ControlBarStatus {
  return { paused: true, atStart: true, stopped: false, timeScale: 1, ...overrides }
}

function mount(callbacks = makeCallbacks()) {
  const panel = createControlBar(callbacks)
  const play = panel.element.querySelector<HTMLButtonElement>('.ui-controlbar__play')!
  return { panel, play }
}

describe('控制栏 · 主按钮三态', () => {
  it('倒计时进行中主按钮显示高亮的暂停，暂停后显示继续', () => {
    const callbacks = makeCallbacks()
    const { panel, play } = mount(callbacks)
    panel.update(status({ countingDown: true }))
    expect(play.textContent).toBe('暂停')
    expect(play.classList.contains('ui-button--active')).toBe(true)
    const pauseIcon = play.querySelector('svg')
    play.click()
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
    panel.update(status({ countdownPaused: true }))
    expect(play.textContent).toBe('继续')
    expect(play.classList.contains('ui-button--active')).toBe(false)
    expect(play.querySelector('svg')).not.toBe(pauseIcon)
  })

  it('未起跑且暂停时写「开始」——不是「继续」，页面刚加载没有可继续的东西', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: true, atStart: true }))
    expect(play.textContent).toContain('开始')
    expect(play.querySelector('svg')).not.toBeNull()
  })

  it('起跑后暂停写「继续」', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: true, atStart: false }))
    expect(play.textContent).toBe('继续')
  })

  it('运行中写「暂停」', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: false, atStart: false }))
    expect(play.textContent).toBe('暂停')
  })

  it('已停机时主按钮禁用——触地之后再点「继续」什么也不会发生，不给这个误导', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: false, atStart: false, stopped: true }))
    expect(play.disabled).toBe(true)
    expect(play.textContent).toContain('已结束')
  })

  it('状态回到运行态时按钮重新启用（禁用不是单向的）', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ stopped: true }))
    panel.update(status({ paused: false, atStart: false, stopped: false }))
    expect(play.disabled).toBe(false)
  })
})

describe('控制栏 · 精简操作和倍速', () => {
  it('自动加速按钮紧邻手动倍速，显示当前状态并独立回调', () => {
    const warp = new AutoWarp([1, 2, 4, 8, 16])
    const callbacks = { ...makeCallbacks(), autoWarp: { onToggle: vi.fn(), onConfigChange: vi.fn(), onSkipObservation: vi.fn() } }
    const { panel } = mount(callbacks)
    document.body.append(panel.element)
    const toggle = panel.element.querySelector<HTMLButtonElement>('.ui-controlbar__scales .ui-autowarp-toggle')!
    panel.update(status({ autoWarp: warp.snapshot }))
    expect(toggle.textContent).toBe('自动')
    expect(toggle.querySelector('svg')).not.toBeNull()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    toggle.click()
    expect(callbacks.autoWarp.onToggle).toHaveBeenCalledOnce()
    expect(callbacks.onTimeScaleChange).not.toHaveBeenCalled()
    warp.setEnabled(true)
    const alarms = [{ id: '1', label: '节点', timeS: 100, enabled: true, triggered: false }]
    let timeS = 0
    for (let frame = 0; frame < 20; frame++) {
      const rate = warp.tick({ timeS, wallDt: 0.1, alarms }) ?? 1
      timeS += 0.1 * rate
    }
    panel.update(status({ timeScale: warp.snapshot.rate, autoWarp: warp.snapshot }))
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    toggle.focus()
    expect(document.querySelector('.ui-tooltip__text')?.textContent).toContain('巡航 16×')
    panel.element.querySelector<HTMLButtonElement>('[data-speed="4"]')!.click()
    expect(callbacks.onTimeScaleChange).toHaveBeenCalledExactlyOnceWith(4)
    panel.element.remove()
  })

  it('播控区只保留主按钮，不重复提供 HUD 开关', () => {
    const { panel } = mount()
    const group = panel.element.querySelector('[data-deck-group="playback"]')!
    expect(group.querySelectorAll('button')).toHaveLength(1)
    expect(group.querySelector('[data-group-toggle="playback"]')).toBeNull()
  })

  it('其余倍速收起时不可聚焦，当前扩展档始终显示', () => {
    const { panel } = mount()
    const visible = () => [...panel.element.querySelectorAll('[data-visible="true"] [data-speed]')]
      .map(button => button.textContent)
    const toggle = panel.element.querySelector<HTMLButtonElement>('[data-group-toggle="scales"]')!
    expect(visible()).toEqual(['1×', '2×', '4×'])
    expect(panel.element.querySelector('[data-speed="0.25"]')?.getAttribute('tabindex')).toBe('-1')
    panel.update(status({ timeScale: 8 }))
    expect(visible()).toEqual(['1×', '2×', '4×', '8×'])
    toggle.click()
    expect(visible()).toHaveLength(8)
    toggle.click()
    expect(visible()).toEqual(['1×', '2×', '4×', '8×'])
  })

  it('提供 0.25× 到 16× 的八档倍速', () => {
    const { panel } = mount(makeCallbacks())
    const buttons = Array.from(panel.element.querySelectorAll<HTMLButtonElement>('button[data-speed]'))
    expect(buttons.map(button => button.textContent)).toEqual(['0.25×', '0.5×', '0.75×', '1×', '2×', '4×', '8×', '16×'])
    expect(buttons.map(button => Number(button.dataset.speed))).toEqual([0.25, 0.5, 0.75, 1, 2, 4, 8, 16])
    expect(panel.element.querySelector('details')).toBeNull()
  })

  it('直接点击倍速按钮把选中值写回配置', () => {
    const callbacks = makeCallbacks()
    const { panel } = mount(callbacks)
    const scale4 = panel.element.querySelector<HTMLButtonElement>('[data-speed="4"]')!
    scale4.click()

    expect(callbacks.onTimeScaleChange).toHaveBeenCalledExactlyOnceWith(4)
  })

  it('当前倍速高亮，且只高亮一个', () => {
    const { panel } = mount(makeCallbacks())
    panel.update(status({ timeScale: 2 }))

    const active = Array.from(panel.element.querySelectorAll('[data-speed][aria-pressed="true"]'))
    expect(active.map((b) => b.textContent)).toEqual(['2×'])
    expect(panel.element.querySelector('[data-speed="1"]')?.getAttribute('aria-pressed')).toBe('false')
  })

  it('配置里的倍速不在按钮档位上时（滑块曾能设 1.75），一个都不高亮而非乱高亮', () => {
    const { panel } = mount(makeCallbacks())
    panel.update(status({ timeScale: 1.75 }))
    expect(panel.element.querySelectorAll('[data-speed][aria-pressed="true"]').length).toBe(0)
    expect(panel.element.querySelector('.ui-controlbar__scale-label svg')).not.toBeNull()
    expect(panel.element.querySelector('.ui-controlbar__scale-label')?.textContent).toBe('1.75×')
  })

  it('点击主按钮触发 onTogglePause', () => {
    const callbacks = makeCallbacks()
    const { panel, play } = mount(callbacks)
    panel.update(status())
    play.click()
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
  })
})
