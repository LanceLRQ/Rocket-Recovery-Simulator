import type { AsteroidSimConfig } from '@/core/asteroid/types'
import { onLocaleChange, type BilingualText } from '@/i18n'
import type { AsteroidMonteCarloRequest } from '@/sim/asteroidMonteCarlo'
import type { AsteroidBatchProgress } from '@/sim/asteroidMonteCarloWorker'
import { ASTEROID_VERDICT_LABELS } from './asteroidVerdicts'
import { createInfoModal } from './infoModal'
import { bindLocale, el, refreshLocalized } from './localizedDom'
import './monteCarloPanel.css'
import './asteroidMonteCarloPanel.css'

const verdictLabels = { ...ASTEROID_VERDICT_LABELS, TIMEOUT: ['超时', 'Time limit'] as const }

export function createAsteroidMonteCarloPanel(onReplay: (config: AsteroidSimConfig) => void) {
  const modal = createInfoModal('ui-asteroid-monte', ['蒙特卡洛打靶', 'Monte Carlo'], ['打靶参数与结果', 'Batch parameters and results'], stop)
  const { element, body } = modal
  const form = el('form', 'ui-monte-carlo__column ui-doc-card')
  const fields = el('fieldset', 'ui-monte-carlo__fields')
  function number(name: string, label: BilingualText, value: number, min: number, step: string, max?: number) {
    const field = el('label', 'ui-field')
    const input = el('input', 'ui-field__number')
    Object.assign(input, { type: 'number', name, value: String(value), min: String(min), step, required: true })
    if (max !== undefined) input.max = String(max)
    field.append(el('span', 'ui-field__label', label), input)
    fields.append(field)
    return input
  }
  const samples = number('samples', ['样本数', 'Samples'], 12, 4, '1', 50)
  const seed = number('seed', ['随机种子', 'Seed'], 42, 0, '1', 0xffffffff)
  const tumble = number('tumble', ['翻滚估计误差 σ (%)', 'Tumbling estimate σ (%)'], 5, 0, 'any')
  const site = number('site', ['靶区横向偏差 σ (m)', 'Lateral offset σ (m)'], 0.3, 0, 'any')
  const thrust = number('thrust', ['推力偏差 σ (%)', 'Thrust σ (%)'], 3, 0, 'any')
  const srp = number('srp', ['光压偏差 σ (%)', 'Radiation pressure σ (%)'], 10, 0, 'any')
  const actions = el('div', 'ui-monte-carlo__actions')
  const start = el('button', 'ui-button ui-button--primary', ['开始打靶', 'Run batch'])
  const cancel = el('button', 'ui-button', ['取消打靶', 'Cancel batch'])
  start.type = 'submit'
  cancel.type = 'button'
  actions.append(start, cancel)
  form.append(fields, actions)

  const progressRow = el('div', 'ui-monte-carlo__progress')
  const progress = el('progress')
  bindLocale(progress, ['打靶进度', 'Batch progress'], 'aria-label')
  const counter = el('output')
  const status = el('span')
  status.setAttribute('role', 'status')
  progressRow.append(progress, counter, status)
  const metrics = el('dl', 'asteroid-batch__metrics')
  function metric(name: BilingualText) {
    const value = el('dd')
    metrics.append(el('dt', undefined, name), value)
    return value
  }
  const success = metric(['成功率', 'Success rate'])
  const cep50 = metric(['CEP50', 'CEP50'])
  const cep90 = metric(['CEP90', 'CEP90'])
  const mass = metric(['平均采样量', 'Mean sample mass'])
  const counts = el('dl', 'asteroid-batch__counts')
  const runs = el('div', 'asteroid-batch__runs')
  const results = el('section', 'ui-monte-carlo__column ui-doc-card')
  results.append(progressRow, metrics, counts, runs)
  const panel = el('div', 'ui-monte-carlo')
  panel.append(form, results)
  body.append(panel)

  let baseConfig: AsteroidSimConfig
  let worker: Worker | undefined
  const unsubscribe = onLocaleChange(() => refreshLocalized(element))

  function resetResults() {
    progress.max = samples.valueAsNumber || 12
    progress.value = 0
    counter.textContent = '0 / ' + progress.max
    bindLocale(status, ['', ''])
    for (const node of [success, cep50, cep90, mass]) node.textContent = '—'
    counts.replaceChildren()
    runs.replaceChildren()
  }

  function stop() {
    if (worker) {
      worker.terminate()
      worker = undefined
    }
    fields.disabled = start.disabled = false
    cancel.disabled = true
  }

  cancel.addEventListener('click', () => {
    stop()
    bindLocale(status, ['已取消', 'Cancelled'])
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!form.reportValidity() || worker) return
    resetResults()
    const request: AsteroidMonteCarloRequest = {
      baseConfig: { ...baseConfig }, samples: samples.valueAsNumber, seed: seed.valueAsNumber,
      dispersion: {
        tumbleEstimateErrorPct: tumble.valueAsNumber, siteLateralOffsetM: site.valueAsNumber,
        thrustScale: thrust.valueAsNumber / 100, srpScale: srp.valueAsNumber / 100,
      },
    }
    const job = new Worker(new URL('../sim/asteroidMonteCarloWorker.ts', import.meta.url), { type: 'module' })
    worker = job
    fields.disabled = start.disabled = true
    cancel.disabled = false
    job.onerror = () => {
      if (worker !== job) return
      stop()
      bindLocale(status, ['计算失败', 'Batch failed'])
    }
    job.onmessage = ({ data }: MessageEvent<AsteroidBatchProgress>) => {
      if (worker !== job) return
      const { run, summary } = data
      progress.value = summary.total
      counter.textContent = summary.total + ' / ' + request.samples
      success.textContent = (summary.successRate * 100).toFixed(1) + '%'
      cep50.textContent = summary.cep50M === null ? '—' : summary.cep50M.toFixed(2) + ' m'
      cep90.textContent = summary.cep90M === null ? '—' : summary.cep90M.toFixed(2) + ' m'
      mass.textContent = summary.sampleMassG ? summary.sampleMassG.mean.toFixed(1) + ' g' : '—'
      counts.replaceChildren()
      for (const [key, label] of Object.entries(verdictLabels)) {
        counts.append(el('dt', undefined, label), el('dd', undefined, String(summary.verdictCounts[key as keyof typeof verdictLabels])))
      }
      const label = verdictLabels[run.verdict]
      const replay = el('button', 'ui-button', ['#' + run.index + ' · ' + label[0], '#' + run.index + ' · ' + label[1]])
      bindLocale(replay, ['复现第 ' + run.index + ' 发 · ' + label[0], 'Replay run ' + run.index + ' · ' + label[1]], 'aria-label')
      replay.type = 'button'
      replay.addEventListener('click', () => {
        modal.dismiss()
        onReplay({ ...request.baseConfig, ...run.dispersionValues })
      })
      runs.append(replay)
      if (summary.total === request.samples) {
        stop()
        bindLocale(status, ['已完成', 'Complete'])
      }
    }
    job.postMessage(request)
  })
  element.addEventListener('close', () => { if (!element.open) stop() })

  return {
    element,
    open(config: AsteroidSimConfig) {
      stop()
      baseConfig = { ...config }
      resetResults()
      modal.open()
    },
    dismiss: modal.dismiss,
    dispose() {
      stop()
      unsubscribe()
      modal.dispose()
      element.remove()
    },
  }
}
