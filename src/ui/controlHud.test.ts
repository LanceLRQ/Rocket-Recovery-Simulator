// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createControlHud } from './controlHud'

function mount() {
  const callbacks = { onStep: vi.fn(), onReset: vi.fn(), onRewindTo: vi.fn(), onCameraChange: vi.fn() }
  const hud = createControlHud(callbacks)
  document.body.append(hud.element)
  hud.setOpen(true)
  hud.update({ t: 120, phase: 'COAST', vehicle: 'FALCON9', paused: true, countingDown: false, stopped: false })
  return { hud, callbacks }
}

afterEach(() => {
  document.body.replaceChildren()
  resetLocaleForTests()
})

describe('飞行控制 HUD', () => {
  it('仅渲染面板，关闭按钮通知外部更新打开状态', () => {
    const onClose = vi.fn()
    const hud = createControlHud({ onStep: vi.fn(), onReset: vi.fn(), onRewindTo: vi.fn(), onCameraChange: vi.fn() }, onClose)
    document.body.append(hud.element)
    const panel = hud.element.querySelector<HTMLElement>('.ui-controlhud__panel')!
    const close = panel.querySelector<HTMLButtonElement>('.ui-controlhud__close')!
    expect([...hud.element.children]).toEqual([panel])
    expect(panel.hidden).toBe(true)
    hud.setOpen(true)
    expect(panel.hidden).toBe(false)
    expect(document.activeElement).toBe(close)
    expect(onClose).not.toHaveBeenCalled()
    close.click()
    expect(onClose).toHaveBeenCalledOnce()
    hud.setOpen(false)
    expect(panel.hidden).toBe(true)
  })

  it('快捷回退按当前时间计算，超过当前时刻归零，倒计时与发射前禁用', () => {
    const { hud, callbacks } = mount()
    const status = { phase: 'LIFTOFF', vehicle: 'FALCON9', paused: false, countingDown: false, stopped: false } as const
    hud.update({ ...status, t: 20 })
    const shortcuts = [...hud.element.querySelectorAll<HTMLButtonElement>('button[data-rewind-seconds]')]
    expect(shortcuts.map(button => button.dataset.rewindSeconds)).toEqual(['5', '15', '30', '60'])
    shortcuts.forEach(button => button.click())
    expect(callbacks.onRewindTo.mock.calls).toEqual([[15], [5], [0], [0]])
    hud.update({ ...status, t: 20, countingDown: true })
    expect(shortcuts.every(button => button.disabled)).toBe(true)
    hud.update({ ...status, t: 0 })
    expect(shortcuts.every(button => button.disabled)).toBe(true)
    hud.update({ ...status, t: 20, stopped: true })
    expect(shortcuts.every(button => !button.disabled)).toBe(true)
  })

  it('校验秒数与指定时刻，接受 mm:ss 和秒数，并翻译可见错误', () => {
    const { hud, callbacks } = mount()
    const inputs = [...hud.element.querySelectorAll('input')]
    const [seconds, time] = inputs
    const submit = (input: HTMLInputElement, value: string) => {
      input.value = value
      input.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click()
    }
    submit(seconds!, '0')
    expect(seconds!.getAttribute('aria-invalid')).toBe('true')
    expect(callbacks.onRewindTo).not.toHaveBeenCalled()
    submit(seconds!, '12.5')
    expect(callbacks.onRewindTo).toHaveBeenLastCalledWith(107.5)
    for (const invalid of ['1:75', '120', '-1', 'foo', '']) submit(time!, invalid)
    expect(callbacks.onRewindTo).toHaveBeenCalledTimes(1)
    expect(time!.getAttribute('aria-invalid')).toBe('true')
    setLocale('en')
    hud.refreshLocale()
    const error = document.getElementById(time!.getAttribute('aria-describedby')!)!
    expect(error.textContent).toContain('current time')
    expect(hud.element.textContent).not.toMatch(/[\u3400-\u9fff]/)
    submit(time!, '1:45')
    submit(time!, '105')
    submit(time!, '0')
    expect(callbacks.onRewindTo.mock.calls).toEqual([[107.5], [105], [105], [0]])
    expect(time!.hasAttribute('aria-invalid')).toBe(false)
  })

  it('单步、重跑与七个机位共用回调，并更新星舰时钟和网捕机位', () => {
    const { hud, callbacks } = mount()
    const buttons = [...hud.element.querySelectorAll<HTMLButtonElement>('button[data-mode]')]
    expect(buttons).toHaveLength(7)
    buttons.forEach(button => button.click())
    expect(callbacks.onCameraChange.mock.calls.map(([mode]) => mode))
      .toEqual(['CHASE', 'ONBOARD', 'PAD', 'ORBIT', 'SPLIT', 'TOWER', 'ENTRY'])
    hud.setCameraMode('TOWER')
    hud.setRecoveryMode('NET_CATCH')
    expect(buttons[5]!.textContent).toBe('回收平台(6)')
    expect(buttons.filter(button => button.getAttribute('aria-pressed') === 'true')).toEqual([buttons[5]])
    const step = hud.element.querySelector<HTMLButtonElement>('[aria-keyshortcuts="."]')!
    step.click()
    hud.element.querySelector<HTMLButtonElement>('[aria-keyshortcuts="R"]')!.click()
    expect(callbacks.onStep).toHaveBeenCalledOnce()
    expect(callbacks.onReset).toHaveBeenCalledOnce()
    const status = { t: 120, phase: 'BELLY_FLOP', vehicle: 'STARSHIP', countingDown: false, stopped: false } as const
    hud.update({ ...status, paused: false })
    expect(step.disabled).toBe(true)
    setLocale('en')
    hud.refreshLocale()
    expect(hud.element.textContent).toContain('EI+02:00')
    expect(buttons[5]!.textContent).toBe('Recovery Platform(6)')
  })
})
