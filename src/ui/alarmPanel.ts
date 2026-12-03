import type { TimelineAlarm } from '@/sim/alarmClock'
import { el } from './panels'
import './alarmPanel.css'

export interface AlarmCallbacks {
  add(timeS: number, label: string): void
  toggle(id: string): void
  remove(id: string): void
  restore(): void
}

function formatAlarmTime(timeS: number): string {
  const minutes = String(Math.floor(timeS / 60)).padStart(2, '0')
  const seconds = String(Math.floor(timeS % 60)).padStart(2, '0')
  return `T+${minutes}:${seconds}`
}

export function createAlarmPanel(callbacks?: AlarmCallbacks) {
  const element = el('section', 'ui-panel ui-alarm')
  const header = el('header', 'ui-alarm__header')
  const title = el('h2', 'ui-panel__title', '时间线闹钟')
  const restore = el('button', 'ui-button ui-alarm__restore', '恢复任务预设节点')
  restore.type = 'button'
  restore.disabled = !callbacks
  restore.addEventListener('click', () => callbacks?.restore())
  header.append(title, restore)

  const list = el('ul', 'ui-alarm__list')
  list.setAttribute('role', 'list')
  const empty = el('p', 'ui-alarm__empty', '暂无节点')
  const form = el('form', 'ui-alarm__form')
  const time = el('input', 'ui-field__text')
  time.name = 'time'
  time.autocomplete = 'off'
  time.required = true
  time.placeholder = '分:秒或秒数'
  time.setAttribute('aria-label', '闹钟时间（分:秒或秒数）')
  const label = el('input', 'ui-field__text')
  label.name = 'label'
  label.placeholder = '名称（可选）'
  label.setAttribute('aria-label', '闹钟名称（可选）')
  const add = el('button', 'ui-button', '添加')
  add.type = 'submit'
  time.disabled = label.disabled = add.disabled = !callbacks
  form.append(time, label, add)
  element.append(header, list, empty, form)

  time.addEventListener('input', () => time.setCustomValidity(''))
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const value = time.value.trim().replace('：', ':')
    const pair = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(value)
    const seconds = pair ? Number(pair[1]) * 60 + Number(pair[2])
      : /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN
    time.setCustomValidity(Number.isFinite(seconds) ? '' : '请输入分:秒或非负秒数，例如 2:09 或 129。')
    if (!time.reportValidity() || !callbacks) return
    callbacks.add(seconds, label.value.trim())
    form.reset()
    time.focus()
  })

  function makeRow(alarm: Readonly<TimelineAlarm>) {
    const item = el('li', 'ui-alarm__row')
    const when = formatAlarmTime(alarm.timeS)
    const timeCell = el('span', 'ui-alarm__time', when)
    const name = el('span', 'ui-alarm__name', alarm.label)
    const status = el('span', 'ui-alarm__status')
    const toggle = el('input', 'ui-alarm__toggle')
    toggle.type = 'checkbox'
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-label', `启用 ${when} ${alarm.label}`)
    toggle.disabled = !callbacks
    toggle.addEventListener('change', () => callbacks?.toggle(alarm.id))
    const remove = el('button', 'ui-button ui-alarm__remove', '删除')
    remove.type = 'button'
    remove.setAttribute('aria-label', `删除 ${when} ${alarm.label}`)
    remove.disabled = !callbacks
    remove.addEventListener('click', () => {
      callbacks?.remove(alarm.id)
      time.focus()
    })
    const control = el('label', 'ui-alarm__switch')
    control.append(toggle)
    item.append(timeCell, name, status, control, remove)
    return { item, toggle, status }
  }

  const rows = new Map<string, ReturnType<typeof makeRow>>()
  function update(alarms: readonly Readonly<TimelineAlarm>[], elapsedS: number): void {
    const ids = new Set(alarms.map(alarm => alarm.id))
    for (const [id, row] of rows) {
      if (!ids.has(id)) {
        row.item.remove()
        rows.delete(id)
      }
    }
    alarms.forEach((alarm, index) => {
      let row = rows.get(alarm.id)
      if (!row) {
        row = makeRow(alarm)
        rows.set(alarm.id, row)
      }
      const current = list.children.item(index)
      if (row.item !== current) list.insertBefore(row.item, current)
      const text = alarm.triggered ? '已触发' : !alarm.enabled ? '已停用' : elapsedS > alarm.timeS ? '已错过' : '等待中'
      if (row.status.textContent !== text) row.status.textContent = text
      row.item.toggleAttribute('data-triggered', alarm.triggered)
      row.toggle.checked = alarm.enabled
    })
    empty.hidden = alarms.length > 0
  }

  return { element, update }
}
