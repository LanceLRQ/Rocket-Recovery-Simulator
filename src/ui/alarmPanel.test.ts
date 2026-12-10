// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { AutoWarp } from '@/sim/autoWarp'
import { createAlarmPanel } from './alarmPanel'
import { createAlarmToast } from './autoWarpControls'
import { refreshLocalized } from './localizedDom'

it('渲染时间、启用开关与状态，以节点 ID 回传操作', () => {
  const callbacks = { add: vi.fn(), toggle: vi.fn(), remove: vi.fn(), restore: vi.fn() }
  const panel = createAlarmPanel(callbacks)
  document.body.append(panel.element)
  const alarm = { id: 'a', timeS: 125, label: '再入点火', enabled: true, triggered: false }
  panel.update([alarm], 10)
  const row = panel.element.querySelector('li')!
  const toggle = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  expect(row.textContent).toContain('T+02:05')
  expect(row.textContent).toContain('再入点火')
  expect(row.textContent).toContain('等待中')
  expect(toggle.checked).toBe(true)
  toggle.click()
  expect(callbacks.toggle).toHaveBeenCalledWith('a')
  panel.update([{ ...alarm, triggered: true }], 124)
  expect(panel.element.querySelector('li')).toBe(row)
  expect(row.textContent).toContain('已触发')
  row.querySelector('button')!.click()
  expect(callbacks.remove).toHaveBeenCalledWith('a')
  panel.element.querySelector<HTMLButtonElement>('.ui-alarm__restore')!.click()
  expect(callbacks.restore).toHaveBeenCalledOnce()
  panel.update([], 0)
  expect(panel.element.querySelector('li')).toBeNull()
  panel.element.remove()
})

it('接受分:秒和秒数，拒绝无效时间且不更改节点列表', () => {
  const callbacks = { add: vi.fn(), toggle: vi.fn(), remove: vi.fn(), restore: vi.fn() }
  const panel = createAlarmPanel(callbacks)
  const form = panel.element.querySelector('form')!
  const time = form.querySelector<HTMLInputElement>('[name="time"]')!
  const label = form.querySelector<HTMLInputElement>('[name="label"]')!
  function submit(value: string, name = ''): void {
    time.value = value
    label.value = name
    form.dispatchEvent(new Event('submit', { cancelable: true }))
  }
  submit('2:09', '  观察  ')
  submit('36.5')
  submit('1:00:56', '长程节点')
  expect(callbacks.add.mock.calls).toEqual([[129, '观察'], [36.5, ''], [3656, '长程节点']])
  for (const value of ['2:60', '2:', '-3', '1e4', 'Infinity', '']) submit(value)
  expect(callbacks.add).toHaveBeenCalledTimes(3)
  expect(time.validity.customError).toBe(true)
  panel.update([{ id: 'h', timeS: 3656, label: '长程节点', enabled: true, triggered: false }], 0)
  expect(panel.element.textContent).toContain('T+01:00:56')
})

it('自动加速开关和三项设置按剖面显示，并随语言更新', () => {
  expect(createAlarmPanel().element.querySelector('.ui-alarm__autowarp')).toBeNull()
  const warp = new AutoWarp([0.5, 1, 2, 4, 8, 16], { maxRate: 4 })
  const callbacks = { onToggle: vi.fn(), onConfigChange: vi.fn(), onSkipObservation: vi.fn() }
  const panel = createAlarmPanel(undefined, callbacks)
  document.body.append(panel.element)
  const block = panel.element.querySelector('.ui-alarm__autowarp')!
  const toggle = block.querySelector<HTMLInputElement>('[role="switch"]')!
  const settings = block.querySelector<HTMLElement>('.ui-alarm__warp-settings')!
  panel.update([], 0, warp.snapshot)
  expect(block.previousElementSibling?.tagName).toBe('HEADER')
  expect(toggle.labels?.[0]?.textContent).toBe('自动加速')
  expect(settings.hidden).toBe(true)
  expect(block.textContent).toContain('已关闭')
  toggle.click()
  expect(callbacks.onToggle).toHaveBeenCalledOnce()
  warp.updateConfig({ enabled: true, watchRate: 2 })
  panel.update([], 0, warp.snapshot)
  expect(toggle.checked).toBe(true)
  expect(settings.hidden).toBe(false)
  const [max, watch, hold] = [...settings.querySelectorAll('select')]
  const options = (select: HTMLSelectElement) => [...select.options].map(option => option.textContent)
  expect(options(max)).toEqual(['自动最高', '4×', '8×', '16×'])
  expect(max.value).toBe('4')
  expect(options(watch)).toEqual(['0.5×', '1×', '2×'])
  expect(options(hold)).toEqual(['5 s', '15 s', '30 s', '60 s'])
  expect(hold.labels?.[0]?.textContent).toBe('停留')
  const help = settings.querySelector<HTMLButtonElement>('.ui-alarm__help')!
  expect(help).not.toBeNull()
  expect(help.getAttribute('aria-label')).toBe('停留时长说明')
  max.value = '8'
  max.dispatchEvent(new Event('change'))
  max.value = ''
  max.dispatchEvent(new Event('change'))
  watch.value = '0.5'
  watch.dispatchEvent(new Event('change'))
  hold.value = '5'
  hold.dispatchEvent(new Event('change'))
  expect(callbacks.onConfigChange.mock.calls).toEqual([[{ maxRate: 8 }], [{ maxRate: null }], [{ watchRate: 0.5 }], [{ holdSeconds: 5 }]])
  setLocale('en')
  refreshLocalized(panel.element)
  panel.update([], 0, warp.snapshot)
  expect(toggle.labels?.[0]?.textContent).toBe('Auto-Warp')
  expect(max.labels?.[0]?.textContent).toBe('Max')
  expect(options(max)[0]).toBe('Auto max')
  expect(block.textContent).toContain('Idle')
  warp.reset([1, 2, 4, 8, 16, 32, 64, 128, 256, 512])
  panel.update([], 0, warp.snapshot)
  expect(options(watch)).toEqual(['1×', '2×'])
  expect(options(max).at(-1)).toBe('512×')
  panel.element.remove()
  resetLocaleForTests()
})

it('近邻阶段显示双语状态并保持安静，观察时仅为可跳过的区间显示按钮', ({ onTestFinished }) => {
  onTestFinished(resetLocaleForTests)
  const callbacks = { onToggle: vi.fn(), onConfigChange: vi.fn(), onSkipObservation: vi.fn() }
  const panel = createAlarmPanel(undefined, callbacks)
  const toast = createAlarmToast(callbacks.onSkipObservation)
  const warp = new AutoWarp([1, 2, 4], { enabled: true, maxRate: 4 })
  const past = { id: 'meco', timeS: 10, label: '关机', labelEn: 'Cutoff', enabled: true, triggered: true }
  const next = { id: 'sep', timeS: 31, label: '分离', labelEn: 'Separation', enabled: true, triggered: false }
  const alarms = [past, next]
  const update = (timeS: number) => {
    warp.tick({ timeS, wallDt: 0.1, alarms })
    panel.update(alarms, timeS, warp.snapshot)
    toast.update('', warp.snapshot)
  }
  const skip = () => toast.element.querySelector<HTMLButtonElement>('.ui-alarm-toast__skip')
  warp.onAlarmTriggered(past, 7)
  update(8)
  expect(skip()?.textContent).toContain('立即加速')
  skip()!.click()
  expect(callbacks.onSkipObservation).toHaveBeenCalledOnce()
  update(16.1)
  expect(toast.element.textContent).toContain('到达节点：关机')
  expect(skip()).toBeNull()

  warp.updateConfig({ holdSeconds: 0 })
  warp.onAlarmTriggered(past, 16.1)
  update(16.1)
  expect(panel.element.querySelector('.ui-alarm__warp-status')?.textContent).toBe('临近节点')
  expect(toast.element.textContent).toBe('')
  setLocale('en')
  update(17)
  expect(panel.element.querySelector('.ui-alarm__warp-status')?.textContent).toBe('Near next')
  expect(toast.element.textContent).toBe('')
})
