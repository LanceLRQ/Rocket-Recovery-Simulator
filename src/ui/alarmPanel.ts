import { bi } from '@/i18n'
import type { TimelineAlarm } from '@/sim/alarmClock'
import { createIcon, Plus, RotateCcw, Trash2 } from './icons'
import { bindLocale } from './localizedDom'
import { el } from './panels'
import { attachTooltip } from './tooltip'
import './alarmPanel.css'

export interface AlarmCallbacks {
  add(timeS: number, label: string): void
  toggle(id: string): void
  remove(id: string): void
  restore(): void
}

const TIME_ERROR = ['请输入时:分:秒、分:秒或非负秒数，例如 2:09 或 129。', 'Enter h:m:s, min:sec, or non-negative seconds, such as 2:09 or 129.'] as const

function formatAlarmTime(timeS: number): string {
  const total = Math.floor(timeS)
  const hours = Math.floor(total / 3600)
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0 ? `T+${String(hours).padStart(2, '0')}:${minutes}:${seconds}` : `T+${minutes}:${seconds}`
}

export function createAlarmPanel(callbacks?: AlarmCallbacks) {
  const element = el('section', 'ui-panel ui-alarm')
  const header = el('header', 'ui-alarm__header')
  const title = el('h2', 'ui-panel__title', ['时间线闹钟', 'Timeline Alarms'])
  const restore = el('button', 'ui-button ui-button--icon-only ui-alarm__restore')
  restore.type = 'button'
  restore.append(createIcon(RotateCcw, { size: 14 }))
  bindLocale(restore, ['恢复任务预设节点', 'Restore Mission Presets'], 'aria-label')
  attachTooltip(restore, ['恢复任务预设节点', 'Restore Mission Presets'])
  restore.disabled = !callbacks
  restore.addEventListener('click', () => callbacks?.restore())
  header.append(title, restore)

  const list = el('ul', 'ui-alarm__list')
  list.setAttribute('role', 'list')
  const empty = el('p', 'ui-alarm__empty', ['暂无节点', 'No alarms'])
  const form = el('form', 'ui-alarm__form')
  const time = el('input', 'ui-field__text')
  time.name = 'time'
  time.autocomplete = 'off'
  time.required = true
  bindLocale(time, ['分:秒或秒数', 'min:sec or seconds'], 'placeholder')
  bindLocale(time, ['闹钟时间（分:秒或秒数）', 'Alarm time (min:sec or seconds)'], 'aria-label')
  const label = el('input', 'ui-field__text')
  label.name = 'label'
  bindLocale(label, ['名称（可选）', 'Name (optional)'], 'placeholder')
  bindLocale(label, ['闹钟名称（可选）', 'Alarm name (optional)'], 'aria-label')
  const add = el('button', 'ui-button ui-button--with-icon')
  add.type = 'submit'
  add.append(createIcon(Plus, { size: 14 }), el('span', undefined, ['添加', 'Add']))
  attachTooltip(add, ['添加自定义时间线闹钟', 'Add Custom Timeline Alarm'])
  time.disabled = label.disabled = add.disabled = !callbacks
  form.append(time, label, add)
  element.append(header, list, empty, form)

  time.addEventListener('input', () => time.setCustomValidity(''))
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const value = time.value.trim().replaceAll('：', ':')
    const triple = /^(\d+):([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/.exec(value)
    const pair = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(value)
    const seconds = triple ? Number(triple[1]) * 3600 + Number(triple[2]) * 60 + Number(triple[3])
      : pair ? Number(pair[1]) * 60 + Number(pair[2])
      : /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN
    time.setCustomValidity(Number.isFinite(seconds) ? '' : bi(...TIME_ERROR))
    if (!time.reportValidity() || !callbacks) return
    callbacks.add(seconds, label.value.trim())
    form.reset()
    time.focus()
  })

  function makeRow(alarm: Readonly<TimelineAlarm>) {
    const item = el('li', 'ui-alarm__row')
    const when = formatAlarmTime(alarm.timeS)
    const timeCell = el('span', 'ui-alarm__time', when)
    const labelEn = alarm.labelEn ?? alarm.label
    const name = el('span', 'ui-alarm__name', [alarm.label, labelEn])
    const status = el('span', 'ui-alarm__status')
    const toggle = el('input', 'ui-alarm__toggle')
    toggle.type = 'checkbox'
    toggle.setAttribute('role', 'switch')
    bindLocale(toggle, [`启用 ${when} ${alarm.label}`, `Enable ${when} ${labelEn}`], 'aria-label')
    toggle.disabled = !callbacks
    toggle.addEventListener('change', () => callbacks?.toggle(alarm.id))
    const remove = el('button', 'ui-button ui-button--icon-only ui-alarm__remove')
    remove.type = 'button'
    remove.append(createIcon(Trash2, { size: 13 }))
    bindLocale(remove, [`删除 ${when} ${alarm.label}`, `Remove ${when} ${labelEn}`], 'aria-label')
    attachTooltip(remove, ['删除闹钟', 'Remove Alarm'])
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
      const text = alarm.triggered ? bi('已触发', 'Triggered') : !alarm.enabled ? bi('已停用', 'Disabled')
        : elapsedS > alarm.timeS ? bi('已错过', 'Missed') : bi('等待中', 'Pending')
      if (row.status.textContent !== text) row.status.textContent = text
      row.item.toggleAttribute('data-triggered', alarm.triggered)
      row.toggle.checked = alarm.enabled
    })
    empty.hidden = alarms.length > 0
  }

  return {
    element, update,
    refreshLocale() {
      if (time.validity.customError) time.setCustomValidity(bi(...TIME_ERROR))
    },
  }
}
