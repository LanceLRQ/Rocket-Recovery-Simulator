// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import type { AsteroidMonteCarloRun } from '@/sim/asteroidMonteCarlo'
import { summarizeAsteroidRuns } from '@/sim/asteroidMonteCarlo'
import type { AsteroidBatchProgress } from '@/sim/asteroidMonteCarloWorker'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import { createAsteroidMonteCarloPanel } from './asteroidMonteCarloPanel'

class BatchWorker {
  static instances: BatchWorker[] = []
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage?: (message: { data: AsteroidBatchProgress }) => void
  constructor() { BatchWorker.instances.push(this) }
  send(runs: AsteroidMonteCarloRun[]) {
    this.onmessage?.({ data: { run: runs.at(-1)!, summary: summarizeAsteroidRuns(runs) } })
  }
}

const run: AsteroidMonteCarloRun = {
  index: 1, seed: 100, verdict: 'SAMPLING_SUCCESS',
  dispersionValues: { thrustScale: 1.08, srpScale: 0.93, tumbleEstimateErrorPct: 2, siteLateralOffsetM: 0.1 },
  outcome: {
    verdict: 'SAMPLING_SUCCESS', durationS: 440, contactDurationS: 2,
    touchdown: { t: 403, normalSpeedMs: 0.1, lateralSlipMs: 0.03, tiltAngleDeg: 0.1, siteErrorM: 0.22 },
    maxBoomCompressionM: 0.02, minSolarArrayClearanceM: 2, minSurfaceAltitudeM: 2, finalSurfaceAltitudeM: 5,
    sampleMassG: 102, propellantUsedKg: 1,
  },
}

beforeEach(() => {
  BatchWorker.instances.length = 0
  vi.stubGlobal('Worker', BatchWorker)
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetLocaleForTests()
})

function mount() {
  const replay = vi.fn()
  const panel = createAsteroidMonteCarloPanel(replay)
  document.body.append(panel.element)
  const config = { ...defaultAsteroidSimConfig(), surfaceFriction: 0.35 }
  panel.open(config)
  const start = panel.element.querySelector<HTMLButtonElement>('[type="submit"]')!
  const samples = panel.element.querySelector<HTMLInputElement>('[name="samples"]')!
  return { ...panel, replay, config, start, samples }
}

it('校验样本数，转换百分比，逐发显示统计并用原始批次配置复现', () => {
  const panel = mount()
  expect(panel.samples.valueAsNumber).toBe(12)
  panel.samples.value = '51'
  panel.start.click()
  expect(BatchWorker.instances).toHaveLength(0)
  panel.samples.value = '4'
  panel.start.click()
  const worker = BatchWorker.instances[0]!
  expect(worker.postMessage).toHaveBeenCalledWith({
    samples: 4, seed: 42, baseConfig: panel.config,
    dispersion: { tumbleEstimateErrorPct: 5, siteLateralOffsetM: 0.3, thrustScale: 0.03, srpScale: 0.1 },
  })
  panel.config.surfaceFriction = 0.7
  worker.send([run])
  expect(panel.element.querySelector('progress')?.value).toBe(1)
  expect([...panel.element.querySelectorAll('.asteroid-batch__metrics dd')].map(node => node.textContent))
    .toEqual(['100.0%', '0.22 m', '0.22 m', '102.0 g'])
  setLocale('en')
  const replay = panel.element.querySelector<HTMLButtonElement>('.asteroid-batch__runs button')!
  expect(replay.getAttribute('aria-label')).toContain('Replay run 1')
  replay.click()
  expect(panel.replay).toHaveBeenCalledExactlyOnceWith({ ...panel.config, surfaceFriction: 0.35, ...run.dispersionValues })
  expect(worker.terminate).toHaveBeenCalledOnce()
  expect(panel.element.open).toBe(false)
  panel.dispose()
})

it('可以取消未完成批次，屏蔽旧进度，完成、关闭及释放时终止计算', () => {
  const panel = mount()
  panel.samples.value = '4'
  panel.start.click()
  const [first] = BatchWorker.instances
  panel.element.querySelector<HTMLButtonElement>('.ui-monte-carlo__actions [type="button"]')!.click()
  expect(first!.terminate).toHaveBeenCalledOnce()
  panel.start.click()
  first!.send([run])
  expect(panel.element.querySelector('progress')?.value).toBe(0)
  const second = BatchWorker.instances[1]!
  const batch = Array.from({ length: 4 }, (_, index) => ({ ...run, index: index + 1 }))
  for (let i = 1; i <= batch.length; i++) second.send(batch.slice(0, i))
  expect(panel.element.querySelector('[role="status"]')?.textContent).toBe('已完成')
  expect(panel.element.querySelectorAll('.asteroid-batch__runs button')).toHaveLength(4)
  expect(second.terminate).toHaveBeenCalledOnce()
  panel.start.click()
  panel.dismiss()
  expect(BatchWorker.instances[2]!.terminate).toHaveBeenCalledOnce()
  panel.open(panel.config)
  panel.start.click()
  panel.dispose()
  expect(BatchWorker.instances[3]!.terminate).toHaveBeenCalledOnce()
  expect(panel.element.isConnected).toBe(false)
})

it('CEP 使用有触地记录的单发，演练无触地时保留空值', () => {
  const outcomes = [0.1, 0.3, 0.8, 1.2].map(siteErrorM => ({
    ...run, outcome: { ...run.outcome!, touchdown: { ...run.outcome!.touchdown!, siteErrorM } },
  }))
  expect(summarizeAsteroidRuns(outcomes)).toMatchObject({ cep50M: 0.55, cep90M: 1.2, touchdownCount: 4 })
  expect(summarizeAsteroidRuns([{ ...run, outcome: { ...run.outcome!, touchdown: null } }])).toMatchObject({
    cep50M: null, cep90M: null, touchdownCount: 0,
  })
})
