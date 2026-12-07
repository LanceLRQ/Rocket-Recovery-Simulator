// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createAlarmPanel } from './alarmPanel'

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
