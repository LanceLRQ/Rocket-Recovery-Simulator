/**
 * 带 tick 的标尺仪表。
 *
 * doc 10 §1 症状 3：「没有仪表，只有文本行」——姿态与节流此前是纯文本行，
 * 航天界面的科技感恰恰来自刻度（标尺 / 方位环 / tick），这里补上。
 *
 * update() 每帧调用，只挪指针位置（style.left）与切换 className，不重建
 * 刻度 DOM——刻度只在构造与 setLimit() 时重建一次。
 */

const PLACEHOLDER = '—'

/** 数值格式化：与 panels.ts 的 formatNumber 语义一致，但不引入跨模块依赖
 *  （gauges.ts 被 panels.ts 引用，反向引用会成环）。 */
function fmt(value: number, digits: number): string {
  if (!Number.isFinite(value)) return PLACEHOLDER
  return value.toFixed(digits)
}

export interface TickScale {
  element: HTMLElement
  /** 超出 [min,max] 时指针夹到端点；alert=true 时指针转橙。 */
  set(value: number, alert?: boolean): void
  /** 重建限值刻度；null 表示清除限值。 */
  setLimit(limit: number | null): void
}

export interface TickScaleOptions {
  label: string
  min: number
  max: number
  unit?: string
  /** 节流下限一类可由用户改的限值；undefined/null 表示不画限值区。 */
  limit?: number | null
  limitLabel?: string
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

/** 把 value 映射到 [0,100] 的轨道百分比，超界夹紧；NaN 时退回轨道中点，
 *  保证指针位置永远是合法数字（不会把 NaN 写进 style.left）。 */
function toPercent(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 50
  const span = max - min
  if (!Number.isFinite(span) || span === 0) return 50
  const raw = ((value - min) / span) * 100
  return Math.max(0, Math.min(100, raw))
}

export function createTickScale(opts: TickScaleOptions): TickScale {
  const { label, min, max, unit = '' } = opts

  const element = el('div', 'ui-gauge')

  const header = el('div', 'ui-gauge__header')
  header.appendChild(Object.assign(el('span', 'ui-gauge__label'), { textContent: label }))
  const valueEl = el('span', 'ui-gauge__value')
  valueEl.textContent = PLACEHOLDER
  header.appendChild(valueEl)
  element.appendChild(header)

  const track = el('div', 'ui-gauge__track')
  element.appendChild(track)

  // 刻度：21 条等分线，每 5 条一组画主刻度（0/25/50/75/100%）。
  for (let i = 0; i <= 20; i++) {
    const tick = el('div', i % 5 === 0 ? 'ui-gauge__tick ui-gauge__tick--major' : 'ui-gauge__tick')
    tick.style.left = `${(i / 20) * 100}%`
    track.appendChild(tick)
  }

  // 端点标注（min/max），标尺没有坐标轴时读者仍能知道量程。
  const minLabel = el('span', 'ui-gauge__endlabel ui-gauge__endlabel--min')
  minLabel.textContent = `${fmt(min, 0)}${unit}`
  const maxLabel = el('span', 'ui-gauge__endlabel ui-gauge__endlabel--max')
  maxLabel.textContent = `${fmt(max, 0)}${unit}`
  track.appendChild(minLabel)
  track.appendChild(maxLabel)

  // 限值区（斜线禁区）与限值标签，单独包一层容器方便重建。
  let limitBand: HTMLElement | null = null
  let limitLabelEl: HTMLElement | null = null

  function rebuildLimit(limit: number | null | undefined): void {
    if (limitBand) {
      track.removeChild(limitBand)
      limitBand = null
    }
    if (limitLabelEl) {
      track.removeChild(limitLabelEl)
      limitLabelEl = null
    }
    if (limit === null || limit === undefined || !Number.isFinite(limit)) return
    const pct = toPercent(limit, min, max)
    limitBand = el('div', 'ui-gauge__limit-band')
    limitBand.style.left = '0%'
    limitBand.style.width = `${pct}%`
    track.appendChild(limitBand)

    limitLabelEl = el('span', 'ui-gauge__limit-label')
    limitLabelEl.style.left = `${pct}%`
    limitLabelEl.textContent = opts.limitLabel ?? `MIN ${fmt(limit, 0)}`
    track.appendChild(limitLabelEl)
  }

  rebuildLimit(opts.limit)

  const needle = el('div', 'ui-gauge__needle')
  track.appendChild(needle)

  function set(value: number, alert = false): void {
    const pct = toPercent(value, min, max)
    needle.style.left = `${pct}%`
    needle.classList.toggle('ui-gauge__needle--alert', alert)
    valueEl.textContent = Number.isFinite(value) ? `${fmt(value, 1)}${unit}` : PLACEHOLDER
    valueEl.classList.toggle('ui-gauge__value--alert', alert)
  }

  function setLimit(limit: number | null): void {
    rebuildLimit(limit)
  }

  return { element, set, setLimit }
}
