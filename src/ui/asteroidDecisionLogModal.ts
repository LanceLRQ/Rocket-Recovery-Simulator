import type { AsteroidFlightEvent } from '@/core/asteroid/types'
import { formatClock } from '@/core/missionClock'
import { bi } from '@/i18n'
import { ASTEROID_PHASES, asteroidButton, type AsteroidFlight } from './asteroidUi'
import { triggerDownload } from './download'
import { createInfoModal } from './infoModal'
import { bindLocale, el, setText } from './localizedDom'

const EXPORTS = [
  ['json', ['JSON', 'JSON']], ['samples', ['采样 CSV', 'Samples CSV']], ['decisions', ['决策 CSV', 'Decisions CSV']],
] as const

export function createAsteroidExportButtons(getFlight: () => AsteroidFlight | undefined) {
  const element = el('div', 'tw2-actions')
  for (const [kind, label] of EXPORTS) {
    element.append(asteroidButton(label, () => {
      const flight = getFlight()
      if (!flight) return
      const { config, outcome, telemetry } = flight
      const name = config.profile.toLowerCase()
      if (kind === 'json') {
        triggerDownload(name + '.json', 'application/json', JSON.stringify({
          config, outcome, events: telemetry.events(), samples: telemetry.samples(),
        }))
        return
      }
      const mime = 'text/csv;charset=utf-8'
      if (kind === 'decisions') {
        const quote = (text: string) => '"' + text.replaceAll('"', '""') + '"'
        const rows = telemetry.events().map(e => [e.t, e.phase, quote(e.label), quote(e.labelEn)].join(','))
        triggerDownload(name + '-decisions.csv', mime, ['time_s,phase,decision_zh,decision_en', ...rows].join('\r\n'))
      } else {
        const header = 'time_s,phase,range_m,altitude_m,tip_clearance_m,wing_clearance_m,radial_m_s,slip_m_s,contact_N,stroke_m,sample_g'
        const rows = telemetry.samples().map(({ t, state, derived: d }) => [t, state.phase, d.rangeToComM, d.surfaceAltitudeM,
          d.samplerClearanceM, d.solarArrayMinClearanceM, d.radialSpeedMs, d.lateralSlipMs,
          d.contactForceN, d.boomCompressionM, state.sampleMassG].join(','))
        triggerDownload(name + '-samples.csv', mime, [header, ...rows].join('\r\n'))
      }
    }))
  }
  return element
}

export function createAsteroidDecisionLogModal(getFlight: () => AsteroidFlight | undefined) {
  const dialog = createInfoModal('tw2-decision-modal', ['完整决策日志', 'Full decision log'], ['制导决策', 'Guidance decisions'])
  const filters = el('div', 'tw2-decision-filters')
  const phase = el('select', 'tw2-select')
  bindLocale(phase, ['按阶段筛选', 'Filter by phase'], 'aria-label')
  const all = el('option', undefined, ['全部阶段', 'All phases'])
  all.value = ''
  phase.append(all)
  for (const [value, label] of Object.entries(ASTEROID_PHASES)) {
    const option = el('option', undefined, label)
    option.value = value
    phase.append(option)
  }
  const abortLabel = el('label')
  const abort = el('input')
  abort.type = 'checkbox'
  abortLabel.append(abort, el('span', undefined, ['仅避撞事件', 'Avoidance only']))
  const count = el('output', 'tw2-decision-count')
  filters.append(phase, abortLabel, count)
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
  footer.append(createAsteroidExportButtons(getFlight))
  dialog.body.after(footer)
  let last: AsteroidFlightEvent | undefined
  let length = -1

  function update(force = false) {
    if (!dialog.element.open) return
    const events = getFlight()?.telemetry.events() ?? []
    if (!force && events.length === length && events.at(-1) === last) return
    last = events.at(-1)
    length = events.length
    const matching = events.filter(event => (!phase.value || event.phase === phase.value) &&
      (!abort.checked || event.phase === 'ABORT_ASCENT'))
    rows.replaceChildren(...matching.map(event => {
      const row = el('tr')
      row.dataset.logPhase = event.phase
      row.append(el('td', undefined, 'T+' + formatClock(event.t)), el('td', undefined, ASTEROID_PHASES[event.phase]),
        el('td', undefined, [event.label, event.labelEn]))
      return row
    }))
    empty.hidden = matching.length > 0
    setText(count, bi(`${matching.length} / ${events.length} 条`, `${matching.length} / ${events.length} events`))
  }
  phase.onchange = abort.onchange = () => update(true)
  return { ...dialog, update, open(trigger?: HTMLElement) { dialog.open(trigger); update(true) } }
}
