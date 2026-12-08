import { RECOVERY_GEOMETRY, TOWER } from '@/core/constants'
import { JACKLYN_DECK, targetSiteFor } from '@/core/sites'
import { bi, NET_CATCH_VERDICT_LABELS, type BilingualText } from '@/i18n'
import type { SimConfig } from '@/types'
import type {
  MonteCarloProgress, MonteCarloRequest, MonteCarloResult, MonteCarloRunResult, MonteCarloSummary,
} from '@/sim/monteCarlo'
import { missionOf } from '@/vehicle/missions'
import { createInfoModal } from './infoModal'
import { bindLocale, el } from './localizedDom'
import { VERDICT_LABELS } from './panels'
import { workerErrorText } from './workerError'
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

const BATCH_VERDICTS: Record<MonteCarloRunResult['verdict'], BilingualText> = {
  ...VERDICT_LABELS,
  FAILED: ['任务失败', 'Mission Failed'],
  NUMERICAL: ['数值发散', 'Numerical Divergence'],
  TIMEOUT: ['超时', 'Timeout'],
}
const NET_BATCH_VERDICTS = { ...BATCH_VERDICTS, ...NET_CATCH_VERDICT_LABELS }

function metric(value: number | null | undefined, unit: string, digits = 2): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}${unit}`
}

function describeRun(run: MonteCarloRunResult, netCatch: boolean): string {
  const east = metric(run.eastErrorM, ' m')
  const north = metric(run.northErrorM, ' m')
  const label = netCatch ? bi('目标偏差', 'Target Offset') : bi('落点', 'Landing Error')
  return `${label} ${metric(run.radialErrorM, ' m')}${bi(`（E ${east}，N ${north}）`, ` (E ${east}, N ${north})`)}\n`
    + `${bi('垂速', 'Vertical Speed')} ${metric(run.verticalSpeed, ' m/s')} · ${bi('水平速', 'Horizontal Speed')} ${metric(run.horizontalSpeed, ' m/s')} · ${bi('倾角', 'Tilt')} ${metric(run.tiltDeg, '°')}\n`
    + `${bi('风速', 'Wind Speed')} ${metric(run.windSpeed, ' m/s')} · ${bi('方位', 'Bearing')} ${run.windDirectionDeg}°`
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
  const site = config ? targetSiteFor(config) : undefined
  if (site?.padShape === 'square' && site.padHalfSize !== undefined) {
    const half = site.padHalfSize
    rect(-half, half, half * 2, half * 2)
  } else if (config?.recoveryMode === 'RTLS') {
    circle(cx, cy, RECOVERY_GEOMETRY.padRadiusM * scale)
    ctx.stroke()
  } else if (config?.recoveryMode === 'ASDS') {
    const [deckLengthM, deckWidthM] = config.vehicle === 'NEW_GLENN'
      ? [JACKLYN_DECK.length, JACKLYN_DECK.width] : [RECOVERY_GEOMETRY.deckLengthM, RECOVERY_GEOMETRY.deckWidthM]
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
  const left = el('div', 'ui-monte-carlo__column')
  const right = el('div', 'ui-monte-carlo__column')
  element.append(left, right)
  const id = `monte-carlo-${++panelCount}`
  const form = el('form', 'ui-doc-card')
  const fields = el('fieldset', 'ui-monte-carlo__fields')
  form.append(fields)
  left.append(form)

  function field<T extends HTMLInputElement | HTMLSelectElement>(control: T, name: string, label: BilingualText): T {
    control.id = `${id}-${name}`
    control.name = name
    const wrap = el('div')
    const caption = el('label', 'ui-field__label', label)
    caption.htmlFor = control.id
    wrap.append(caption, control)
    fields.append(wrap)
    return control
  }

  function number(name: string, label: BilingualText, value: string, step: string, max?: string): HTMLInputElement {
    const input = el('input', 'ui-field__number')
    input.type = 'number'
    input.required = true
    input.min = '0'
    input.step = step
    if (max) input.max = max
    input.value = value
    return field(input, name, label)
  }

  const samples = field(el('select', 'ui-field__select'), 'samples', ['样本数', 'Sample Count'])
  for (const count of [10, 20, 50, 100]) samples.add(new Option(String(count), String(count)))
  samples.value = '20'
  const seed = number('seed', ['随机种子', 'Random Seed'], '42', '1', '4294967295')
  const wind = number('windSpeedSigmaMs', ['风速 σ (m/s)', 'Wind Speed σ (m/s)'], '2', 'any')
  const dry = number('dryMassSigmaPct', ['干重 σ (%)', 'Dry Mass σ (%)'], '1', 'any')
  const propellant = number('propellantSigmaPct', ['推进剂 σ (%)', 'Propellant σ (%)'], '1', 'any')
  const propellantNote = el('span', 'ui-monte-carlo__note', ['推进剂扰动仅适用星舰', 'Propellant variation applies to Starship only'])
  propellantNote.id = `${id}-propellant-note`
  propellant.setAttribute('aria-describedby', propellantNote.id)
  fields.append(propellantNote)

  function button(text: BilingualText): HTMLButtonElement {
    const control = el('button', 'ui-button', text)
    control.type = 'button'
    return control
  }
  const actions = el('div', 'ui-monte-carlo__actions')
  const start = button(['开始打靶', 'Run Batch'])
  start.type = 'submit'
  start.classList.add('ui-button--primary')
  const cancel = button(['取消', 'Cancel'])
  const csv = button(['导出 CSV', 'Export CSV'])
  const json = button(['导出 JSON', 'Export JSON'])
  actions.append(start, cancel, csv, json)
  form.append(actions)

  const progress = el('progress')
  progress.value = 0
  progress.max = 20
  bindLocale(progress, ['打靶进度', 'Batch Progress'], 'aria-label')
  const progressRow = el('div', 'ui-monte-carlo__progress')
  const count = el('span', undefined, '0 / 20')
  const status = el('span')
  status.setAttribute('role', 'status')
  progressRow.append(progress, count, status)
  form.append(progressRow)

  const plotCopy = ['落点散点', 'Landing Scatter'] as const
  const plotTitle = el('h2', 'ui-panel__title', plotCopy)
  const canvas = el('canvas', 'ui-monte-carlo__plot')
  canvas.setAttribute('role', 'img')
  bindLocale(canvas, ['目标点为原点的东向 E 和北向 N 落点图，单发数据可用下拉列表查看',
    'Landing locations east and north of the target. Use the list to inspect an individual run.'], 'aria-label')
  const legend = el('div', 'ui-monte-carlo__legend')
  for (const [symbol, label, color] of [
    ['●', BATCH_VERDICTS.SUCCESS, COLORS.SUCCESS], ['●', ['捕获成功', 'Successful Catch'], COLORS.CAUGHT],
    ['●', BATCH_VERDICTS.HARD_LANDING, COLORS.HARD_LANDING], ['×', ['其他终局', 'Other Outcomes'], COLORS.failure],
    ['┄', 'CEP50', '#fff'], ['○', ['95% 椭圆', '95% Ellipse'], COLORS.SUCCESS],
  ] as const) {
    const item = el('span')
    const mark = el('span', undefined, symbol)
    mark.style.color = color
    mark.setAttribute('aria-hidden', 'true')
    item.append(mark, ' ', el('span', undefined, label))
    legend.append(item)
  }
  const plot = el('section', 'ui-doc-card')
  plot.append(plotTitle, canvas, legend)
  right.append(plot)

  const select = el('select', 'ui-field__select')
  select.name = 'run'
  select.id = `${id}-run`
  const runPrompt = el('option', undefined, ['选择样本', 'Select a Run'])
  runPrompt.value = ''
  select.add(runPrompt)
  select.disabled = true
  const selectLabel = el('label', 'ui-field__label', ['单发结果', 'Individual Run'])
  selectLabel.htmlFor = select.id
  const details = el('p', 'ui-monte-carlo__details')
  const load = button(['载入该发复现', 'Replay Selected Run'])
  load.disabled = true
  const run = el('div', 'ui-doc-card ui-monte-carlo__run')
  run.append(selectLabel, select, details, load)
  right.append(run)

  const statTitle = el('h2', 'ui-panel__title', ['打靶统计', 'Batch Statistics'])
  const stats = el('dl', 'ui-monte-carlo__stats')
  const verdicts = el('ul', 'ui-monte-carlo__verdicts')
  const statistics = el('section', 'ui-doc-card')
  statistics.append(statTitle, stats, verdicts)
  left.append(statistics)

  let job: ReturnType<MonteCarloCallbacks['run']> | undefined
  let request: MonteCarloRequest | undefined
  let currentVehicle = vehicle
  let result: MonteCarloResult | undefined
  let runs: readonly MonteCarloRunResult[] = []
  let summary: MonteCarloSummary | undefined
  let selected: MonteCarloRunResult | undefined
  let hovered: MonteCarloRunResult | undefined
  let visible = false
  let plotted: ReturnType<typeof drawScatter> = []

  function repaint(): void {
    if (visible) plotted = drawScatter(canvas, request?.baseConfig, runs, summary, selected)
  }
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(repaint) : undefined
  resize?.observe(canvas)

  function setVehicle(next: SimConfig['vehicle']): void {
    currentVehicle = next
    const ship = next === 'STARSHIP'
    propellant.disabled = !ship
    propellantNote.hidden = ship
  }
  setVehicle(vehicle)

  function netCatchBatch(): boolean {
    return (request?.baseConfig.vehicle ?? currentVehicle) === 'CZ10B'
  }

  function batchVerdictLabel(verdict: MonteCarloRunResult['verdict']): BilingualText {
    return (netCatchBatch() ? NET_BATCH_VERDICTS : BATCH_VERDICTS)[verdict]
  }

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
    const rows: [string | BilingualText, string][] = [
      [['成功率', 'Success Rate'], metric(summary && summary.successRate * 100, '%', 1)],
      ['CEP50', metric(summary?.cep50, ' m')],
      ['CEP90', metric(summary?.cep90, ' m')],
      ['CEP95', metric(summary?.cep95, ' m')],
      [['95% 椭圆半轴', '95% Ellipse Semi-axes'], ellipse95 ? `${metric(ellipse95.semiMajor, '')} × ${metric(ellipse95.semiMinor, ' m')}` : '—'],
      [['垂速 P95', 'Vertical Speed P95'], metric(summary?.verticalSpeedP95, ' m/s')],
      [['水平速 P95', 'Horizontal Speed P95'], metric(summary?.horizontalSpeedP95, ' m/s')],
      [['倾角 P95', 'Tilt P95'], metric(summary?.tiltDegP95, '°')],
      [['平均余料', 'Mean Propellant Remaining'], metric(summary?.meanPropellantKg, ' kg', 1)],
    ]
    stats.replaceChildren(...rows.flatMap(([label, value]) => [el('dt', undefined, label), el('dd', undefined, value)]))
    const counts = summary?.verdictCounts
    verdicts.replaceChildren(...(Object.keys(BATCH_VERDICTS) as MonteCarloRunResult['verdict'][])
      .filter(verdict => (counts?.[verdict] ?? 0) > 0)
      .map(verdict => {
        const [zh, en] = batchVerdictLabel(verdict)
        return el('li', undefined, [`${zh} ${counts![verdict]}`, `${en} ${counts![verdict]}`])
      }))
  }

  function showRun(run: MonteCarloRunResult | undefined): void {
    selected = run
    select.value = run ? String(run.index) : ''
    details.textContent = run ? describeRun(run, netCatchBatch()) : ''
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
  function renderTooltip(): void {
    canvas.title = hovered ? `#${hovered.index} · ${bi(...batchVerdictLabel(hovered.verdict))}\n${describeRun(hovered, netCatchBatch())}` : ''
  }
  canvas.addEventListener('mousemove', event => { hovered = hit(event); renderTooltip() })
  canvas.addEventListener('mouseleave', () => { hovered = undefined; renderTooltip() })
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
    request = undefined
    runs = attempts
    summary = result = undefined
    select.length = 1
    progress.max = settings.samples
    progress.value = 0
    count.textContent = `0 / ${settings.samples}`
    bindLocale(status, ['运行中', 'Running'])
    hovered = undefined
    renderTooltip()
    try {
      const started = callbacks.run(settings, update => {
        attempts.push(update.latestRun)
        summary = update.summary
        progress.value = update.completed
        count.textContent = `${update.completed} / ${update.total}`
        const { index, verdict } = update.latestRun
        const [zh, en] = batchVerdictLabel(verdict)
        const option = el('option', undefined, [`#${index} · ${zh}`, `#${index} · ${en}`])
        option.value = String(index)
        select.add(option)
        updateActions()
        updateStats()
        repaint()
      })
      job = started
      request = started.request
      const mission = missionOf(request.baseConfig)
      bindLocale(plotTitle, [`${plotCopy[0]} · ${mission}`, `${plotCopy[1]} · ${mission}`])
      showRun(undefined)
      updateStats()
      result = await started.promise
      bindLocale(status, ['已完成', 'Completed'])
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        if (summary && request) result = { meta: { ...request, cancelled: true }, summary, runs }
        bindLocale(status, ['已取消', 'Cancelled'])
      } else {
        bindLocale(status, workerErrorText(error, ['打靶失败', 'Batch Failed']))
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
    refreshLocale() {
      if (selected) details.textContent = describeRun(selected, netCatchBatch())
      renderTooltip()
    },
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

export function createMonteCarloModal(vehicle: SimConfig['vehicle'], callbacks?: MonteCarloCallbacks) {
  const modal = createInfoModal(
    'ui-monte-carlo-modal',
    ['蒙特卡洛打靶', 'Monte Carlo'],
    ['打靶参数与结果', 'Batch Parameters and Results'],
    () => panel.setVisible(false),
  )
  const panel = createMonteCarloPanel(vehicle, callbacks && {
    ...callbacks,
    load(baseConfig, run) {
      modal.dismiss()
      callbacks.load(baseConfig, run)
    },
  })
  modal.body.append(panel.element)

  return {
    element: modal.element,
    open() {
      modal.open()
      panel.setVisible(true)
    },
    dismiss: modal.dismiss,
    setVehicle: panel.setVehicle,
    refreshLocale: panel.refreshLocale,
    dispose() {
      modal.dismiss()
      panel.dispose()
    },
  }
}
