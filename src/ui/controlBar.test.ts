// @vitest-environment jsdom
/**
 * 控制栏的行为测试。
 *
 * 控制栏不持有状态，所以这里验的是两件事：三态主按钮的文案/可用性是否被
 * status 唯一决定，以及每个按钮是否触发了对应的回调。
 */

import { describe, expect, it, vi } from 'vitest'
import type { UiCallbacks } from './index'
import { createControlBar, STEP_SECONDS, type ControlBarStatus } from './controlBar'

function makeCallbacks(): UiCallbacks {
  return {
    onTimeScaleChange: vi.fn(),
    onReset: vi.fn(),
    onTogglePause: vi.fn(),
    onStep: vi.fn(),
    onCameraChange: vi.fn(),
    onNightModeChange: vi.fn(),
    onExportRun: vi.fn(),
  }
}

function status(overrides: Partial<ControlBarStatus> = {}): ControlBarStatus {
  return { paused: true, atStart: true, stopped: false, timeScale: 1, ...overrides }
}

function mount(callbacks: UiCallbacks) {
  const panel = createControlBar(callbacks)
  const play = panel.element.querySelector('.ui-controlbar__play') as HTMLButtonElement
  const buttons = Array.from(panel.element.querySelectorAll('button')) as HTMLButtonElement[]
  const step = buttons.find((b) => b.textContent?.startsWith('单步')) as HTMLButtonElement
  const reset = buttons.find((b) => b.textContent === '重跑 R') as HTMLButtonElement
  return { panel, play, step, reset }
}

describe('控制栏 · 主按钮三态', () => {
  it('倒计时时可取消，且不能单步推进', () => {
    const callbacks = makeCallbacks()
    const { panel, play, step } = mount(callbacks)
    panel.update(status({ countingDown: true }))
    expect(play.textContent).toBe('取消倒计时 SPACE')
    expect(step.disabled).toBe(true)
    play.click()
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
  })

  it('未起跑且暂停时写「开始」——不是「继续」，页面刚加载没有可继续的东西', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: true, atStart: true }))
    expect(play.textContent).toContain('开始')
  })

  it('起跑后暂停写「继续」', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: true, atStart: false }))
    expect(play.textContent).toBe('继续 SPACE')
  })

  it('运行中写「暂停」', () => {
    const { panel, play } = mount(makeCallbacks())
    panel.update(status({ paused: false, atStart: false }))
    expect(play.textContent).toBe('暂停 SPACE')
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

describe('控制栏 · 单步', () => {
  it('暂停时可用，运行时禁用', () => {
    const { panel, step } = mount(makeCallbacks())
    panel.update(status({ paused: true }))
    expect(step.disabled).toBe(false)
    panel.update(status({ paused: false, atStart: false }))
    expect(step.disabled).toBe(true)
  })

  it('停机后即便处于暂停态也禁用', () => {
    const { panel, step } = mount(makeCallbacks())
    panel.update(status({ paused: true, stopped: true }))
    expect(step.disabled).toBe(true)
  })

  it('按钮文案标出单步的时长，用户知道点一下会走多远', () => {
    const { step } = mount(makeCallbacks())
    expect(step.textContent).toBe(`单步 +${STEP_SECONDS}s`)
  })

  it('点击触发 onStep', () => {
    const callbacks = makeCallbacks()
    const { panel, step } = mount(callbacks)
    panel.update(status({ paused: true }))
    step.click()
    expect(callbacks.onStep).toHaveBeenCalledOnce()
  })
})

describe('控制栏 · 倍速与重跑', () => {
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
    expect(panel.element.querySelector('.ui-controlbar__scale-label')?.textContent).toBe('倍速 1.75×')
  })

  it('重跑按钮始终可用——停机之后唯一还有意义的动作就是它', () => {
    const callbacks = makeCallbacks()
    const { panel, reset } = mount(callbacks)
    panel.update(status({ stopped: true }))

    expect(reset.disabled).toBe(false)
    reset.click()
    expect(callbacks.onReset).toHaveBeenCalledOnce()
  })

  it('点击主按钮触发 onTogglePause', () => {
    const callbacks = makeCallbacks()
    const { panel, play } = mount(callbacks)
    panel.update(status())
    play.click()
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
  })
})
