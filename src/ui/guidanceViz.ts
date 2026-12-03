import type { GuidanceDebug } from '@/types'
import { clamp } from '@/core/math'
import { el, formatDegrees, formatNumber, section } from './panels'
import './guidanceViz.css'

const PROJECTION_LABELS = {
  impact: '预测落点',
  zem: 'ZEM 水平投影',
  flip: '翻转入口预报',
  capture: '捕获面零控外推',
} as const

function reading(value: number, unit: string): string {
  return Number.isFinite(value) ? `${formatNumber(value, 1)} ${unit}` : '—'
}

function metric(parent: HTMLElement, title: string, unit: string, scale: number) {
  const row = el('div', 'ui-guidance__metric')
  const label = el('span', 'ui-guidance__label', title)
  const value = el('span', 'ui-guidance__value', '—')
  const track = el('div', 'ui-guidance__track')
  track.title = `满量程 ${scale} ${unit}`
  const fill = el('div', 'ui-guidance__fill')
  track.append(fill)
  row.append(label, value, track)
  parent.append(row)
  return (number: number) => {
    value.textContent = reading(number, unit)
    fill.style.width = `${Number.isFinite(number) ? clamp(number / scale, 0, 1) * 100 : 0}%`
  }
}

export function createGuidanceViz() {
  const { element, body } = section('制导观测')
  element.classList.add('ui-guidance')
  const radar = el('figure', 'ui-guidance__radar')
  radar.innerHTML = `<svg viewBox="0 0 160 160" aria-hidden="true">
    <g class="ui-guidance__grid">
      <circle cx="80" cy="80" r="18" /><circle cx="80" cy="80" r="37" /><circle cx="80" cy="80" r="56" />
      <path d="M18 80h124M80 18v124" />
    </g>
    <circle class="ui-guidance__origin" cx="80" cy="80" r="2" />
    <text x="76" y="14">N</text><text x="145" y="84">E</text>
    <g visibility="hidden" class="ui-guidance__vector">
      <line x1="80" y1="80" /><circle class="ui-guidance__point" r="3.5" />
    </g>
  </svg>`
  const vector = radar.querySelector('.ui-guidance__vector')!
  const line = vector.querySelector('line')!
  const point = vector.querySelector('circle')!
  const caption = el('figcaption', 'ui-guidance__caption')
  const source = el('span', 'ui-guidance__label', '落点 / ZEM')
  const distance = el('strong', 'ui-guidance__distance', '—')
  const coordinates = el('span', 'ui-guidance__coordinates')
  const status = el('span', 'ui-guidance__status', '暂无预报')
  const extent = el('span', 'ui-guidance__extent')
  caption.append(source, distance, coordinates, status, extent)
  radar.append(caption)

  const metrics = el('div', 'ui-guidance__metrics')
  const tGo = metric(metrics, 't_go', 's', 60)
  const zem = metric(metrics, 'ZEM', 'm', 1000)
  const zev = metric(metrics, 'ZEV', 'm/s', 500)

  const margin = el('div', 'ui-guidance__metric ui-guidance__margin')
  const marginValue = el('span', 'ui-guidance__value', '—')
  const marginTrack = el('div', 'ui-guidance__track ui-guidance__track--signed')
  const marginFill = el('div', 'ui-guidance__margin-fill')
  const marginScale = el('div', 'ui-guidance__margin-scale')
  marginScale.append(el('span', undefined, '−100 准备'), el('span', undefined, '0 点火参考'), el('span', undefined, '+100 偏晚'))
  marginTrack.append(marginFill)
  margin.append(el('span', 'ui-guidance__label', '点火余量'), marginValue, marginTrack, marginScale)

  const entry = el('div', 'ui-guidance__entry')
  entry.hidden = true
  const heat = metric(entry, '驻点热流', 'kW/m²', 1000)
  const aero = el('div', 'ui-guidance__aero')
  entry.append(aero)
  body.append(radar, metrics, margin, entry)

  function update(debug: GuidanceDebug, heatFlux?: number): void {
    const projection = debug.projection
    const horizontal = projection ? Math.hypot(projection.offset.x, projection.offset.y) : NaN
    if (projection && Number.isFinite(horizontal)) {
      const { x, y } = projection.offset
      const decade = 10 ** Math.floor(Math.log10(Math.max(10, horizontal)))
      const range = [decade, 2 * decade, 5 * decade, 10 * decade].find(limit => limit >= horizontal)!
      const cx = String(80 + (x / range) * 56)
      const cy = String(80 - (y / range) * 56)
      line.setAttribute('x2', cx)
      line.setAttribute('y2', cy)
      point.setAttribute('cx', cx)
      point.setAttribute('cy', cy)
      vector.removeAttribute('visibility')
      source.textContent = PROJECTION_LABELS[projection.kind]
      distance.textContent = reading(horizontal, 'm')
      coordinates.textContent = `E ${formatNumber(x, 1)} · N ${formatNumber(y, 1)} m`
      extent.textContent = `外圈 ${formatNumber(range, 0)} m`
      const mode = projection.kind === 'zem' ? 't_go ' : ''
      status.textContent = projection.converged === undefined
        ? '预报更新中'
        : `${mode}${projection.converged ? '已收敛' : '尚未收敛'}`
    } else {
      vector.setAttribute('visibility', 'hidden')
      source.textContent = '落点 / ZEM'
      distance.textContent = '—'
      coordinates.textContent = extent.textContent = ''
      status.textContent = '暂无预报'
    }
    status.toggleAttribute('data-converged', projection?.converged === true && Number.isFinite(horizontal))

    tGo(debug.tGo)
    zem(debug.zem)
    zev(debug.zev)
    marginValue.textContent = reading(debug.ignitionMargin, 'm/s')
    const ratio = Number.isFinite(debug.ignitionMargin) ? clamp(debug.ignitionMargin / 100, -1, 1) : 0
    marginFill.style.left = `${50 + Math.min(ratio, 0) * 50}%`
    marginFill.style.width = `${Math.abs(ratio) * 50}%`
    marginFill.toggleAttribute('data-late', ratio > 0)

    entry.hidden = heatFlux === undefined
    if (heatFlux !== undefined) {
      heat(heatFlux / 1000)
      const prediction = debug.entryPrediction
      aero.textContent = prediction
        ? `气动控制 · ${prediction.reachable ? '范围内' : '受限'} · 倾侧 ${formatDegrees(prediction.bank)}° → ${formatDegrees(prediction.targetBank)}°`
        : '气动控制 · 未启用'
    }
  }

  return { element, update }
}
