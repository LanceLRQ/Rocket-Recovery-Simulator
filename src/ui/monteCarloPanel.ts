import { RECOVERY_GEOMETRY, TOWER } from '@/core/constants'
import type { SimConfig } from '@/types'
import type {
  MonteCarloProgress, MonteCarloRequest, MonteCarloResult, MonteCarloRunResult, MonteCarloSummary,
} from '@/sim/monteCarlo'
import { missionOf } from '@/vehicle/missions'
import './monteCarloPanel.css'

type BatchSettings = Omit<MonteCarloRequest, 'baseConfig'>
type ExportFormat = 'csv' | 'json'

export interface MonteCarloCallbacks {
  run(settings: BatchSettings, onProgress: (progress: MonteCarloProgress) => void): {
    requestId: number
    request: MonteCarloRequest
    promise: Promise<MonteCarloResult>
  }
  cancel(requestId: number): void
  load(baseConfig: SimConfig, run: MonteCarloRunResult): void
  export(format: ExportFormat, result: MonteCarloResult): void
}

const COLORS = { SUCCESS: '#63e5e4', CAUGHT: '#ffffff', HARD_LANDING: '#ff8a1e', failure: '#ff777f' }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function metric(value: number | null | undefined, unit: string, digits = 2): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}${unit}`
}

function describeRun(run: MonteCarloRunResult): string {
  return `落点 ${metric(run.radialErrorM, ' m')}（E ${metric(run.eastErrorM, ' m')}，N ${metric(run.northErrorM, ' m')}）\n`
    + `垂速 ${metric(run.verticalSpeed, ' m/s')} · 水平速 ${metric(run.horizontalSpeed, ' m/s')} · 倾角 ${metric(run.tiltDeg, '°')}\n`
    + `风速 ${metric(run.windSpeed, ' m/s')} · 方位 ${run.windDirectionDeg}°`
}

function drawScatter(
  canvas: HTMLCanvasElement,
  config: SimConfig | undefined,
  runs: readonly MonteCarloRunResult[],
  summary: MonteCarloSummary | undefined,
  selection: MonteCarloRunResult | undefined,
): { x: number; y: number; run: MonteCarloRunResult }[] {
  const { width, height } = canvas.getBoundingClientRect()
  if (!width || !height) return []
  const ctx = canvas.getContext('2d')
  if (!ctx) return []
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const w = Math.round(width * dpr)
  const h = Math.round(height * dpr)
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const ellipse = summary?.ellipse95
  const points = runs.filter(run => Number.isFinite(run.eastErrorM) && Number.isFinite(run.northErrorM))
  const bound = Math.max(5, ...points.map(run => run.radialErrorM),
    ellipse ? Math.hypot(ellipse.meanEast, ellipse.meanNorth) + ellipse.semiMajor : 0)
  const step = bound / 3
  const decade = 10 ** Math.floor(Math.log10(step))
  const spacing = [1, 2, 5, 10].find(n => n * decade >= step)! * decade
  const cx = width / 2
  const cy = height / 2
  const scale = (Math.min(cx, cy) - 21) / (3 * spacing)
  if (scale <= 0) return []
  const locate = (east: number, north: number) => ({ x: cx + east * scale, y: cy - north * scale })
  const circle = (x: number, y: number, radius: number) => {
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
  }
  const rect = (east: number, north: number, w: number, h: number) => {
    const { x, y } = locate(east, north)
    ctx.strokeRect(x, y, w * scale, h * scale)
  }

  ctx.lineWidth = 1
  ctx.strokeStyle = '#2c3540'
  ctx.beginPath()
  ctx.moveTo(10, cy)
  ctx.lineTo(width - 10, cy)
  ctx.moveTo(cx, 10)
  ctx.lineTo(cx, height - 10)
  ctx.stroke()

  ctx.font = '11px system-ui'
  ctx.fillStyle = '#aab6c5'
  ctx.fillText('N', cx + 5, 13)
  ctx.fillText('E', width - 13, cy - 5)
  for (const ring of [1, 2, 3]) {
    const distance = ring * spacing
    const radius = distance * scale
    circle(cx, cy, radius)
    ctx.stroke()
    const label = distance >= 1000 ? `${distance / 1000} km` : `${distance} m`
    ctx.fillText(label, cx + radius * Math.SQRT1_2 + 2, cy - radius * Math.SQRT1_2 - 2)
  }

  ctx.strokeStyle = '#687686'
  if (config?.recoveryMode === 'RTLS') {
    circle(cx, cy, RECOVERY_GEOMETRY.padRadiusM * scale)
    ctx.stroke()
  } else if (config?.recoveryMode === 'ASDS') {
    const { deckLengthM, deckWidthM } = RECOVERY_GEOMETRY
    rect(-deckLengthM / 2, deckWidthM / 2, deckLengthM, deckWidthM)
  } else if (config?.recoveryMode === 'TOWER_CATCH') {
    rect(-TOWER.width / 2, TOWER.faceToAxis + TOWER.width, TOWER.width, TOWER.width)
  }
  circle(cx, cy, 2)
  ctx.stroke()
  if (summary?.cep50) {
    ctx.strokeStyle = '#fff'
    ctx.setLineDash([4, 4])
    circle(cx, cy, summary.cep50 * scale)
    ctx.stroke()
    ctx.setLineDash([])
  }
  if (ellipse && ellipse.semiMajor > 0) {
    const center = locate(ellipse.meanEast, ellipse.meanNorth)
    ctx.strokeStyle = '#63e5e4'
    ctx.beginPath()
    ctx.ellipse(center.x, center.y, ellipse.semiMajor * scale, ellipse.semiMinor * scale, -ellipse.angleRad, 0, Math.PI * 2)
    ctx.stroke()
  }

  const plotted = points.map(run => ({ ...locate(run.eastErrorM, run.northErrorM), run }))
  for (const { x, y, run } of plotted) {
    if (run.verdict === 'SUCCESS' || run.verdict === 'CAUGHT' || run.verdict === 'HARD_LANDING') {
      ctx.fillStyle = COLORS[run.verdict]
      circle(x, y, 3)
      ctx.fill()
    } else {
      ctx.strokeStyle = COLORS.failure
      ctx.beginPath()
      ctx.moveTo(x - 3, y - 3)
      ctx.lineTo(x + 3, y + 3)
      ctx.moveTo(x + 3, y - 3)
      ctx.lineTo(x - 3, y + 3)
      ctx.stroke()
    }
  }
  const selected = plotted.find(point => point.run === selection)
  if (selected) {
    ctx.strokeStyle = '#fff'
    circle(selected.x, selected.y, 7)
    ctx.stroke()
  }
  return plotted
}

let panelCount = 0

export function createMonteCarloPanel(vehicle: SimConfig['vehicle'], callbacks?: MonteCarloCallbacks) {
  const element = el('section', 'ui-monte-carlo')
  element.append(el('h2', 'ui-panel__title', '蒙特卡洛打靶'))
  const id = `monte-carlo-${++panelCount}`
  const form = el('form')
  const fields = el('fieldset', 'ui-monte-carlo__fields')
  form.append(fields)
  element.append(form)

  function field<T extends HTMLInputElement | HTMLSelectElement>(control: T, name: string, label: string): T {
    control.id = `${id}-${name}`
    control.name = name
    const wrap = el('div')
    const caption = el('label', 'ui-field__label', label)
    caption.htmlFor = control.id
    wrap.append(caption, control)
    fields.append(wrap)
    return control
  }

  function number(name: string, label: string, value: string, step: string, max?: string): HTMLInputElement {
    const input = el('input', 'ui-field__number')
    input.type = 'number'
    input.required = true
    input.min = '0'
    input.step = step
    if (max) input.max = max
    input.value = value
    return field(input, name, label)
  }

  const samples = field(el('select', 'ui-field__select'), 'samples', '样本数')
  for (const count of [10, 20, 50, 100]) samples.add(new Option(String(count), String(count)))
  samples.value = '20'
  const seed = number('seed', '随机种子', '42', '1', '4294967295')
  const wind = number('windSpeedSigmaMs', '风速 σ (m/s)', '2', 'any')
  const dry = number('dryMassSigmaPct', '干重 σ (%)', '1', 'any')
  const propellant = number('propellantSigmaPct', '推进剂 σ (%)', '1', 'any')
  const propellantNote = el('span', 'ui-monte-carlo__note', '推进剂扰动仅适用星舰')
  propellantNote.id = `${id}-propellant-note`
  propellant.setAttribute('aria-describedby', propellantNote.id)
  fields.append(propellantNote)

  function button(text: string): HTMLButtonElement {
    const control = el('button', 'ui-button', text)
    control.type = 'button'
    return control
  }
  const actions = el('div', 'ui-monte-carlo__actions')
  const start = button('开始打靶')
  start.type = 'submit'
  start.classList.add('ui-button--primary')
  const cancel = button('取消')
  const csv = button('导出 CSV')
  const json = button('导出 JSON')
  actions.append(start, cancel, csv, json)
  form.append(actions)

  const progress = el('progress')
  progress.value = 0
  progress.max = 20
  progress.setAttribute('aria-label', '打靶进度')
  const progressRow = el('div', 'ui-monte-carlo__progress')
  const count = el('span', undefined, '0 / 20')
  const status = el('span')
  status.setAttribute('role', 'status')
  progressRow.append(progress, count, status)
  element.append(progressRow)

  const plotTitle = el('h2', 'ui-panel__title', '落点散点')
  const canvas = el('canvas', 'ui-monte-carlo__plot')
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', '目标点为原点的东向 E 和北向 N 落点图，单发数据可用下拉列表查看')
  const legend = el('div', 'ui-monte-carlo__legend')
  for (const [symbol, label, color] of [
    ['●', 'SUCCESS', COLORS.SUCCESS], ['●', 'CAUGHT', COLORS.CAUGHT],
    ['●', 'HARD_LANDING', COLORS.HARD_LANDING], ['×', '其他终局', COLORS.failure],
    ['┄', 'CEP50', '#fff'], ['○', '95% 椭圆', COLORS.SUCCESS],
  ]) {
    const item = el('span')
    const mark = el('span', undefined, symbol)
    mark.style.color = color
    mark.setAttribute('aria-hidden', 'true')
    item.append(mark, ` ${label}`)
    legend.append(item)
  }
  element.append(plotTitle, canvas, legend)

  const select = el('select', 'ui-field__select')
  select.name = 'run'
  select.id = `${id}-run`
  select.add(new Option('选择样本', ''))
  select.disabled = true
  const selectLabel = el('label', 'ui-field__label', '单发结果')
  selectLabel.htmlFor = select.id
  const details = el('p', 'ui-monte-carlo__details')
  const load = button('载入该发复现')
  load.disabled = true
  element.append(selectLabel, select, details, load)

  const statTitle = el('h2', 'ui-panel__title', '打靶统计')
  const stats = el('dl', 'ui-monte-carlo__stats')
  const verdicts = el('ul', 'ui-monte-carlo__verdicts')
  element.append(statTitle, stats, verdicts)

  let job: ReturnType<MonteCarloCallbacks['run']> | undefined
  let request: MonteCarloRequest | undefined
  let result: MonteCarloResult | undefined
  let runs: readonly MonteCarloRunResult[] = []
  let summary: MonteCarloSummary | undefined
  let selected: MonteCarloRunResult | undefined
  let visible = false
  let plotted: ReturnType<typeof drawScatter> = []

  function repaint(): void {
    if (visible) plotted = drawScatter(canvas, request?.baseConfig, runs, summary, selected)
  }
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(repaint) : undefined
  resize?.observe(canvas)

  function setVehicle(next: SimConfig['vehicle']): void {
    const ship = next === 'STARSHIP'
    propellant.disabled = !ship
    propellantNote.hidden = ship
  }
  setVehicle(vehicle)

  function updateActions(): void {
    fields.disabled = Boolean(job)
    start.disabled = Boolean(job) || !callbacks
    cancel.disabled = !job
    csv.disabled = json.disabled = !result?.runs.length
    select.disabled = runs.length === 0
    load.disabled = !selected
  }

  function updateStats(): void {
    const ellipse95 = summary?.ellipse95
    const rows = [
      ['成功率', metric(summary && summary.successRate * 100, '%', 1)],
      ['CEP50', metric(summary?.cep50, ' m')],
      ['CEP90', metric(summary?.cep90, ' m')],
      ['CEP95', metric(summary?.cep95, ' m')],
      ['95% 椭圆半轴', ellipse95 ? `${metric(ellipse95.semiMajor, '')} × ${metric(ellipse95.semiMinor, ' m')}` : '—'],
      ['垂速 P95', metric(summary?.verticalSpeedP95, ' m/s')],
      ['水平速 P95', metric(summary?.horizontalSpeedP95, ' m/s')],
      ['倾角 P95', metric(summary?.tiltDegP95, '°')],
      ['平均余料', metric(summary?.meanPropellantKg, ' kg', 1)],
    ]
    stats.replaceChildren(...rows.flatMap(([label, value]) => [el('dt', undefined, label), el('dd', undefined, value)]))
    verdicts.replaceChildren(...Object.entries(summary?.verdictCounts ?? {})
      .filter(([, value]) => value > 0)
      .map(([verdict, value]) => el('li', undefined, `${verdict} ${value}`)))
  }

  function showRun(run: MonteCarloRunResult | undefined): void {
    selected = run
    select.value = run ? String(run.index) : ''
    details.textContent = run ? describeRun(run) : ''
    details.hidden = !run
    updateActions()
    repaint()
  }

  function hit(event: MouseEvent) {
    const { left, top } = canvas.getBoundingClientRect()
    let best: MonteCarloRunResult | undefined
    let nearest = 9
    for (const point of plotted) {
      const distance = Math.hypot(event.clientX - left - point.x, event.clientY - top - point.y)
      if (distance < nearest) {
        nearest = distance
        best = point.run
      }
    }
    return best
  }
  canvas.addEventListener('click', event => {
    const run = hit(event)
    if (run) showRun(run)
  })
  canvas.addEventListener('mousemove', event => {
    const run = hit(event)
    canvas.title = run ? `#${run.index} · ${run.verdict}\n${describeRun(run)}` : ''
  })
  select.addEventListener('change', () => showRun(runs.find(run => String(run.index) === select.value)))
  load.addEventListener('click', () => {
    if (request && selected) callbacks?.load(request.baseConfig, selected)
  })
  cancel.addEventListener('click', () => { if (job) callbacks?.cancel(job.requestId) })
  for (const [control, format] of [[csv, 'csv'], [json, 'json']] as const) {
    control.addEventListener('click', () => { if (result) callbacks?.export(format, result) })
  }
  samples.addEventListener('change', () => {
    if (request) return
    progress.max = Number(samples.value)
    count.textContent = `0 / ${samples.value}`
  })

  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (job || !callbacks || !form.reportValidity()) return
    const settings = {
      samples: Number(samples.value),
      seed: seed.valueAsNumber,
      dispersion: {
        windSpeedSigmaMs: wind.valueAsNumber, dryMassSigmaPct: dry.valueAsNumber,
        propellantSigmaPct: propellant.disabled ? 0 : propellant.valueAsNumber,
      },
    }
    const attempts: MonteCarloRunResult[] = []
    runs = attempts
    summary = result = undefined
    select.length = 1
    progress.max = settings.samples
    progress.value = 0
    count.textContent = `0 / ${settings.samples}`
    status.textContent = '运行中'
    try {
      const started = callbacks.run(settings, update => {
        attempts.push(update.latestRun)
        summary = update.summary
        progress.value = update.completed
        count.textContent = `${update.completed} / ${update.total}`
        const { index, verdict } = update.latestRun
        select.add(new Option(`#${index} · ${verdict}`, String(index)))
        updateActions()
        updateStats()
        repaint()
      })
      job = started
      request = started.request
      plotTitle.textContent = `落点散点 · ${missionOf(request.baseConfig)}`
      showRun(undefined)
      updateStats()
      result = await started.promise
      status.textContent = '已完成'
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        if (summary && request) result = { meta: { ...request, cancelled: true }, summary, runs }
        status.textContent = '已取消'
      } else {
        status.textContent = error instanceof Error ? error.message : '打靶失败'
      }
    } finally {
      job = undefined
      updateActions()
    }
  })

  showRun(undefined)
  updateStats()
  return {
    element, setVehicle,
    setVisible(next: boolean) {
      if (visible === next) return
      visible = next
      repaint()
    },
    dispose() {
      visible = false
      resize?.disconnect()
      if (job) callbacks?.cancel(job.requestId)
    },
  }
}
