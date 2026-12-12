import { LUNAR_HDA_STRATEGIES, LUNAR_TERRAIN_PRESETS, type LunarSimConfig } from '@/core/lunar/types'
import { lunarRandom } from '@/core/lunar/lunarTerrain'
import { onLocaleChange, type BilingualText } from '@/i18n'
import { lunarBatchTrials, startLunarMonteCarlo, summarizeLunarTrials, type LunarTrialResult } from '@/sim/lunarMonteCarlo'
import { LUNAR_OUTCOME_LABELS } from '@/sim/lunarSimulation'
import { createInfoModal } from './infoModal'
import { bindLocale, el, refreshLocalized } from './localizedDom'
import { LUNAR_PRESET_LABELS, LUNAR_STRATEGY_LABELS } from './lunarLabels'
import './monteCarloPanel.css'

const LABELS = { ...LUNAR_OUTCOME_LABELS, TIMEOUT: ['超时', 'Time limit'] as const }

export function createLunarMonteCarloPanel(onReplay: (config: LunarSimConfig) => void) {
  const modal = createInfoModal('lunar-monte-carlo', ['月球蒙特卡洛打靶', 'Lunar Monte Carlo'], ['批次参数与对比结果', 'Batch settings and comparison'], stop)
  const form = el('form', 'ui-monte-carlo__column ui-doc-card')
  const fields = el('fieldset', 'ui-monte-carlo__fields')
  form.append(fields)
  function number(name: string, copy: BilingualText, value: number, min: number, max: number) {
    const label = el('label', 'ui-field')
    const input = el('input', 'ui-field__number')
    Object.assign(input, { type: 'number', name, value: String(value), min: String(min), max: String(max), step: '1', required: true })
    label.append(el('span', 'ui-field__label', copy), input)
    fields.append(label)
    return input
  }
  const count = number('count', ['每套地形的种子数', 'Seeds per terrain'], 20, 1, 100)
  const seed = number('seed', ['批次 Seed', 'Batch seed'], 42, 0, 0xffffffff)

  function choices<T extends string>(copy: BilingualText, values: readonly T[], labels: Record<T, BilingualText>) {
    const field = el('fieldset')
    field.append(el('legend', undefined, copy))
    const inputs = values.map(value => {
      const input = el('input')
      Object.assign(input, { type: 'checkbox', value, checked: true })
      const label = el('label', 'lunar-monte-carlo__choice')
      label.append(input, el('span', undefined, labels[value]))
      field.append(label)
      return input
    })
    fields.append(field)
    return () => values.filter((_, i) => inputs[i].checked)
  }
  const presets = choices(['地形预设', 'Terrain presets'], LUNAR_TERRAIN_PRESETS, LUNAR_PRESET_LABELS)
  const strategies = choices(['避障算法', 'HDA strategies'], LUNAR_HDA_STRATEGIES, LUNAR_STRATEGY_LABELS)

  const controls = el('div', 'ui-monte-carlo__actions')
  const start = el('button', 'ui-button ui-button--primary', ['开始打靶', 'Run batch'])
  start.type = 'submit'
  const cancel = el('button', 'ui-button', ['取消', 'Cancel'])
  cancel.type = 'button'
  controls.append(start, cancel)
  form.append(controls)
  const result = el('section', 'ui-monte-carlo__column ui-doc-card')
  const progress = el('progress')
  bindLocale(progress, ['打靶进度', 'Batch progress'], 'aria-label')
  const status = el('output')
  const table = el('table', 'lunar-monte-carlo__table')
  const columns = el('tr')
  for (const copy of [
    ['地形', 'Terrain'], ['算法', 'Strategy'], ['安全', 'Safe'], ['平均耗油', 'Mean fuel'],
    ['复扫改道', 'Retargets'], ['倾翻', 'Tip-overs'], ['耗尽', 'Depleted'],
  ] satisfies BilingualText[]) {
    const cell = el('th', undefined, copy)
    cell.scope = 'col'
    columns.append(cell)
  }
  table.createTHead().append(columns)
  const rows = table.createTBody()
  const selection = el('select', 'ui-field__select')
  bindLocale(selection, ['单发结果', 'Individual run'], 'aria-label')
  const replay = el('button', 'ui-button', ['复现单发', 'Replay run'])
  replay.type = 'button'
  const resultTools = el('div', 'ui-monte-carlo__actions')
  resultTools.append(selection, replay)
  result.append(progress, status, table, resultTools)
  const grid = el('div', 'ui-monte-carlo')
  grid.append(form, result)
  modal.body.append(grid)
  const unsubscribe = onLocaleChange(() => refreshLocalized(modal.element))
  let config: LunarSimConfig
  let cancelPool: (() => void) | undefined
  const runs: LunarTrialResult[] = []

  function stop() {
    cancelPool?.()
    cancelPool = undefined
    fields.disabled = start.disabled = false
    cancel.disabled = true
  }

  function reset() {
    runs.length = 0
    rows.replaceChildren()
    selection.replaceChildren()
    selection.disabled = replay.disabled = true
    progress.value = 0
    bindLocale(status, ['', ''])
  }
  cancel.addEventListener('click', () => {
    stop()
    renderResults()
    bindLocale(status, ['已取消', 'Cancelled'])
  })
  function renderResults() {
    runs.sort((a, b) => a.index - b.index)
    rows.replaceChildren()
    selection.replaceChildren()
    for (const group of summarizeLunarTrials(runs)) {
      const row = rows.insertRow()
      bindLocale(row.insertCell(), LUNAR_PRESET_LABELS[group.terrainPreset])
      bindLocale(row.insertCell(), LUNAR_STRATEGY_LABELS[group.strategy])
      for (const data of [
        `${group.counts.SAFE_TOUCHDOWN}/${group.total}`, group.fuelMeanKg.toFixed(1) + ' kg', group.retargets,
        group.counts.TIP_OVER, group.counts.PROPELLANT_EXHAUSTED,
      ]) row.insertCell().textContent = String(data)
    }
    for (const run of runs) {
      const label = LABELS[run.outcome]
      const prefix = `#${run.index} · Seed ${run.config.seed} · `
      const option = el('option', undefined, [prefix + label[0], prefix + label[1]])
      option.value = String(run.index)
      selection.append(option)
    }
    selection.disabled = replay.disabled = !runs.length
  }
  replay.addEventListener('click', () => {
    const run = runs.find(entry => entry.index === Number(selection.value))
    if (run) { modal.dismiss(); onReplay(run.config) }
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!form.reportValidity() || cancelPool) return
    const random = lunarRandom(seed.valueAsNumber)
    const seeds = Array.from({ length: count.valueAsNumber }, () => Math.floor(random() * 0x100000000))
    const trials = lunarBatchTrials({ baseConfig: config, seeds, presets: presets(), strategies: strategies() })
    if (!trials.length) {
      bindLocale(status, ['请选择地形和算法', 'Select terrain and strategy'])
      return
    }
    reset()
    progress.max = trials.length
    fields.disabled = start.disabled = true
    cancel.disabled = false
    cancelPool = startLunarMonteCarlo(trials,
      () => new Worker(new URL('../sim/lunarMonteCarloWorker.ts', import.meta.url), { type: 'module' }),
      run => {
        runs.push(run)
        progress.value = runs.length
        status.textContent = `${runs.length} / ${trials.length}`
        if (runs.length === trials.length) { stop(); renderResults() }
      },
      () => {
        stop()
        renderResults()
        bindLocale(status, ['批次计算失败', 'Batch computation failed'])
      },
    )
  })
  modal.element.addEventListener('close', () => { if (!modal.element.open) stop() })

  return {
    element: modal.element, dismiss: modal.dismiss,
    open(next: LunarSimConfig, trigger?: HTMLElement) {
      config = next
      seed.value = String(next.seed)
      reset()
      stop()
      modal.open(trigger)
    },
    dispose() { stop(); unsubscribe(); modal.dispose() },
  }
}
