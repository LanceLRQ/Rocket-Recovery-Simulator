import type { LunarDecision } from '@/core/lunar/types'
import { LUNAR_PHASE_LABELS, type LunarSimulation } from '@/sim/lunarSimulation'
import { bi } from '@/i18n'
import { broadcastButton as button, clockText } from './broadcastUi'
import { lunarDecisions } from './lunarEventArc'
import { triggerDownload } from './download'
import { createInfoModal } from './infoModal'
import { bindLocale, el, setText } from './localizedDom'

const EXPORTS = [
  ['json', ['JSON', 'JSON']], ['samples', ['采样 CSV', 'Samples CSV']], ['decisions', ['决策 CSV', 'Decisions CSV']],
] as const

export function createLunarExportButtons(getFlight: () => LunarSimulation | undefined) {
  const element = el('div', 'tw2-actions')
  for (const [kind, label] of EXPORTS) {
    element.append(button(label, () => {
      const flight = getFlight()
      if (!flight) return
      const { config, outcome, telemetry } = flight
      const name = `change4-${config.seed}-${config.strategy}`
      if (kind === 'json') {
        triggerDownload(name + '.json', 'application/json', JSON.stringify({ config, outcome, events: flight.events, telemetry }))
        return
      }
      const mime = 'text/csv;charset=utf-8'
      if (kind === 'decisions') {
        const quote = (text: string) => '"' + text.replaceAll('"', '""') + '"'
        const rows = lunarDecisions(flight).map(e => [e.t, e.phase, e.code, ...e.reason.map(quote)].join(','))
        triggerDownload(name + '-decisions.csv', mime, ['time_s,phase,code,decision_zh,decision_en', ...rows].join('\r\n'))
      } else {
        const header = 'time_s,phase,altitude_m,vz_m_s,vh_m_s,tilt_rad,propellant_kg,thrust_N,clearance_m,leg1_m,leg2_m,leg3_m,leg4_m'
        const rows = telemetry.map(s => [s.t, s.phase, s.altitudeM, s.verticalSpeed, s.horizontalSpeed, s.tiltRad,
          s.propellantKg, s.thrustN, s.nozzleClearanceM, ...s.legCompression].join(','))
        triggerDownload(name + '-samples.csv', mime, [header, ...rows].join('\r\n'))
      }
    }))
  }
  return element
}

export function createLunarDecisionLogModal(getFlight: () => LunarSimulation | undefined) {
  const dialog = createInfoModal('lunar-decision-modal', ['完整决策日志', 'Full decision log'], ['制导决策', 'Guidance decisions'])
  dialog.element.classList.add('tw2-decision-modal')
  const filters = el('div', 'tw2-decision-filters')
  const phase = el('select', 'tw2-select')
  bindLocale(phase, ['按阶段筛选', 'Filter by phase'], 'aria-label')
  const all = el('option', undefined, ['全部阶段', 'All phases'])
  all.value = ''
  phase.append(all)
  for (const [value, label] of Object.entries(LUNAR_PHASE_LABELS)) {
    const option = el('option', undefined, label)
    option.value = value
    phase.append(option)
  }
  const avoidanceLabel = el('label')
  const avoidance = el('input')
  avoidance.type = 'checkbox'
  avoidanceLabel.append(avoidance, el('span', undefined, ['仅避障事件', 'Avoidance only']))
  const count = el('output', 'tw2-decision-count')
  filters.append(phase, avoidanceLabel, count)
  dialog.body.before(filters)
  const table = el('table')
  const head = table.createTHead().insertRow()
  for (const label of [['时间戳', 'Time'], ['阶段', 'Phase'], ['制导决策', 'Guidance decision']] as const) {
    const th = el('th', undefined, label)
    th.scope = 'col'
    head.append(th)
  }
  const rows = table.createTBody()
  const empty = el('p', undefined, ['没有匹配的事件', 'No matching events'])
  dialog.body.append(table, empty)
  const footer = el('footer', 'tw2-decision-footer')
  footer.append(createLunarExportButtons(getFlight))
  dialog.body.after(footer)
  let last: LunarDecision | undefined
  let length = -1

  function update(force = false) {
    if (!dialog.element.open) return
    const flight = getFlight()
    if (!flight) return
    const { events } = flight
    if (!force && events.length === length && events.at(-1) === last) return
    last = events.at(-1)
    length = events.length
    const matching = lunarDecisions(flight).filter(event => (!phase.value || event.phase === phase.value) &&
      (!avoidance.checked || /SCAN|TARGET/.test(event.code)))
    rows.replaceChildren(...matching.map(event => {
      const row = el('tr')
      row.dataset.logPhase = event.phase
      row.append(el('td', undefined, clockText(event.t) + '.' + Math.floor(event.t * 100 % 100).toString().padStart(2, '0')), el('td', undefined, LUNAR_PHASE_LABELS[event.phase]),
        el('td', undefined, event.reason))
      return row
    }))
    empty.hidden = matching.length > 0
    setText(count, bi(`${matching.length} / ${events.length} 条`, `${matching.length} / ${events.length} events`))
  }
  phase.onchange = avoidance.onchange = () => update(true)
  return { ...dialog, update, open(trigger?: HTMLElement) { dialog.open(trigger); update(true) } }
}
