import type { GuidanceDebug } from '@/types'
import { bi, type BilingualText } from '@/i18n'
import { clamp } from '@/core/math'
import { createIcon, FileText } from './icons'
import { bindLocale } from './localizedDom'
import { el, formatDegrees, formatNumber, section } from './panels'
import { attachTooltip } from './tooltip'
import './guidanceViz.css'

const PROJECTION_LABELS: Record<NonNullable<GuidanceDebug['projection']>['kind'], BilingualText> = {
  impact: ['预测落点', 'Predicted Landing Point'],
  zem: ['ZEM 水平投影', 'Horizontal ZEM'],
  flip: ['翻转入口预报', 'Predicted Flip Entry'],
  capture: ['捕获面零控外推', 'Zero-control Catch Projection'],
}

function reading(value: number, unit: string): string {
  return Number.isFinite(value) ? `${formatNumber(value, 1)} ${unit}` : '—'
}

function metric(parent: HTMLElement, title: string | BilingualText, unit: string, scale: number) {
  const row = el('div', 'ui-guidance__metric')
  const label = el('span', 'ui-guidance__label', title)
  const value = el('span', 'ui-guidance__value', '—')
  const track = el('div', 'ui-guidance__track')
  bindLocale(track, [`满量程 ${scale} ${unit}`, `Full scale ${scale} ${unit}`], 'title')
  const fill = el('div', 'ui-guidance__fill')
  track.append(fill)
  row.append(label, value, track)
  parent.append(row)
  return (number: number) => {
    value.textContent = reading(number, unit)
    fill.style.width = `${Number.isFinite(number) ? clamp(number / scale, 0, 1) * 100 : 0}%`
  }
}

export function createGuidanceViz({ onOpenDecisionLog }: { onOpenDecisionLog?(): void } = {}) {
  const { element, heading, body } = section(['制导观测', 'Guidance Diagnostics'])
  element.classList.add('ui-guidance')
  if (onOpenDecisionLog) {
    const header = el('div', 'ui-guidance__header')
    const button = el('button', 'ui-guidance__log-btn ui-button--icon-only')
    button.type = 'button'
    button.append(createIcon(FileText, { size: 14 }))
    button.setAttribute('aria-haspopup', 'dialog')
    button.setAttribute('aria-keyshortcuts', 'L')
    bindLocale(button, ['打开算法决策日志', 'Open Guidance Decision Log'], 'aria-label')
    attachTooltip(button, ['算法决策日志', 'Guidance Decision Log'], { shortcut: 'L' })
    button.addEventListener('click', () => onOpenDecisionLog())
    header.append(heading, button)
    element.prepend(header)
  }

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
  const source = el('span', 'ui-guidance__label', ['落点 / ZEM', 'Landing Point / ZEM'])
  const distance = el('strong', 'ui-guidance__distance', '—')
  const coordinates = el('span', 'ui-guidance__coordinates')
  const status = el('span', 'ui-guidance__status', ['暂无预报', 'No Prediction'])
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
  marginScale.append(el('span', undefined, ['−100 准备', '−100 Prepare']),
    el('span', undefined, ['0 点火参考', '0 Ignition Reference']), el('span', undefined, ['+100 偏晚', '+100 Late']))
  marginTrack.append(marginFill)
  margin.append(el('span', 'ui-guidance__label', ['点火余量', 'Ignition Margin']), marginValue, marginTrack, marginScale)

  const entry = el('div', 'ui-guidance__entry')
  entry.hidden = true
  const heat = metric(entry, ['驻点热流', 'Stagnation Heat Flux'], 'kW/m²', 1000)
  const aero = el('div', 'ui-guidance__aero')
  entry.append(aero)
  const reason = el('p', 'ui-guidance__reason')
  reason.hidden = true
  body.append(reason, radar, metrics, margin, entry)

  function update(debug: GuidanceDebug, heatFlux?: number): void {
    reason.hidden = debug.hoverLandingStage === undefined
    if (!reason.hidden) bindLocale(reason, [debug.reason, debug.reasonEn ?? debug.reason])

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
      source.textContent = bi(...PROJECTION_LABELS[projection.kind])
      distance.textContent = reading(horizontal, 'm')
      coordinates.textContent = `E ${formatNumber(x, 1)} · N ${formatNumber(y, 1)} m`
      extent.textContent = `${bi('外圈', 'Outer ring')} ${formatNumber(range, 0)} m`
      const mode = projection.kind === 'zem' ? 't_go ' : ''
      status.textContent = projection.converged === undefined
        ? bi('预报更新中', 'Updating Prediction')
        : `${mode}${projection.converged ? bi('已收敛', 'Converged') : bi('尚未收敛', 'Awaiting Convergence')}`
    } else {
      vector.setAttribute('visibility', 'hidden')
      source.textContent = bi('落点 / ZEM', 'Landing Point / ZEM')
      distance.textContent = '—'
      coordinates.textContent = extent.textContent = ''
      status.textContent = bi('暂无预报', 'No Prediction')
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
        ? `${bi('气动控制', 'Aerodynamic Control')} · ${prediction.reachable ? bi('范围内', 'In Range') : bi('受限', 'Limited')} · ` +
          `${bi('倾侧', 'Bank')} ${formatDegrees(prediction.bank)}° → ${formatDegrees(prediction.targetBank)}°`
        : bi('气动控制 · 未启用', 'Aerodynamic Control · Inactive')
    }
  }

  return { element, update }
}
