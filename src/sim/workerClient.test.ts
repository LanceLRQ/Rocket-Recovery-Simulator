import { afterEach, expect, it, vi } from 'vitest'
import { SITES } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { starshipCatchConfig } from '@/vehicle/starship'
import { computeMonteCarloSummary, runMonteCarloBatch, type MonteCarloProgress } from './monteCarlo'
import type { WorkerReply, WorkerRequest } from './workerTasks'
import { WorkerClient } from './workerClient'

class TestWorker {
  static instances: TestWorker[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  postMessage = vi.fn<(request: WorkerRequest) => void>()
  terminate = vi.fn()

  constructor() {
    TestWorker.instances.push(this)
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  TestWorker.instances = []
})

it('缺少 Worker 时用本地解算并返回可等待的结果', { timeout: 20_000 }, async () => {
  vi.stubGlobal('Worker', undefined)
  const client = new WorkerClient()
  const job = client.request('solveDroneShipSite', defaultSimConfig())
  const result = await job.promise
  expect(result.site.name).toBe(SITES.droneShip.name)
  expect(result.iterations).toBeGreaterThan(0)
  expect(result.residual).toBeLessThan(100)
})

it('取消尚未开始的本地任务，dispose 取消其他任务并拒绝新请求', async () => {
  vi.stubGlobal('Worker', undefined)
  const client = new WorkerClient()
  const job = client.request('solveDroneShipSite', defaultSimConfig())
  const other = client.request('solveEntryInterface', defaultSimConfig())
  client.cancel(job.requestId)
  client.dispose()
  await expect(job.promise).rejects.toMatchObject({ name: 'AbortError' })
  await expect(other.promise).rejects.toMatchObject({ name: 'AbortError' })
  await expect(client.request('solveDroneShipSite', defaultSimConfig()).promise)
    .rejects.toMatchObject({ name: 'AbortError' })
})

it('取消时终止对应 Worker，其他请求仍能收到进度与结果', async () => {
  vi.stubGlobal('Worker', TestWorker)
  const client = new WorkerClient()
  const config = defaultSimConfig()
  const drone = client.request('solveDroneShipSite', config)
  const onProgress = vi.fn()
  const entry = client.request('solveEntryInterface', config, onProgress)
  const [droneWorker, entryWorker] = TestWorker.instances
  expect(entryWorker.postMessage).toHaveBeenCalledWith({
    requestId: entry.requestId, type: 'solveEntryInterface', config,
  })
  client.cancel(drone.requestId)
  expect(droneWorker.terminate).toHaveBeenCalledOnce()
  expect(entryWorker.terminate).not.toHaveBeenCalled()
  await expect(drone.promise).rejects.toMatchObject({ name: 'AbortError' })

  entryWorker.onmessage?.(new MessageEvent('message', {
    data: { requestId: drone.requestId, type: 'progress', iteration: 3, residual: 64000 },
  }))
  entryWorker.onmessage?.(new MessageEvent('message', {
    data: { requestId: entry.requestId, type: 'progress', iteration: 1, residual: 21000 },
  }))
  expect(onProgress.mock.calls).toEqual([[1, 21000]])

  const result = {
    entryInterface: { altitude: 125000, speed: 7600, flightPathAngle: -0.02, heading: 1, latitude: 20, longitude: -140 },
    iterations: 1, residual: 21000, elapsedMs: 12000, evaluationMs: [12000], converged: true, stalled: false,
  }
  entryWorker.onmessage?.(new MessageEvent('message', { data: { requestId: entry.requestId, type: 'result', result } }))
  await expect(entry.promise).resolves.toEqual(result)
  expect(entryWorker.terminate).toHaveBeenCalledOnce()
})

const ship = starshipCatchConfig()
const batch = {
  baseConfig: { ...ship, entryInterface: { ...ship.entryInterface!, altitude: 150, speed: 80, flightPathAngle: -1 } },
  samples: 4, seed: 42, dispersion: { windSpeedSigmaMs: 2, dryMassSigmaPct: 1, propellantSigmaPct: 3 },
}

// 只替换消息传输。测试手动选择哪个 Worker 先完成，消息由真正的 simWorker 处理。
const scope = {
  onmessage: null as null | ((event: MessageEvent<WorkerRequest>) => Promise<void>),
  postMessage: (_reply: WorkerReply) => {},
}
async function executeLatest(worker: TestWorker) {
  vi.stubGlobal('self', scope)
  await import('./simWorker')
  scope.postMessage = data => worker.onmessage?.(new MessageEvent('message', { data }))
  const data = worker.postMessage.mock.lastCall![0]
  await scope.onmessage!(new MessageEvent('message', { data }))
}

it('空闲 Worker 动态领取下一发，进度按完成顺序，最终结果逐字段等于串行', async () => {
  vi.stubGlobal('Worker', TestWorker)
  const client = new WorkerClient({ maxConcurrency: 2 })
  const progress: MonteCarloProgress[] = []
  const job = client.request('runMonteCarlo', batch, update => progress.push(update))
  expect(TestWorker.instances).toHaveLength(2)
  const [slow, fast] = TestWorker.instances
  for (let index = 2; index <= 4; index++) await executeLatest(fast)
  await executeLatest(slow)
  const result = await job.promise
  const serial = await runMonteCarloBatch(batch)
  expect(result).toStrictEqual(serial)
  const finished = [2, 3, 4, 1]
  expect(progress).toStrictEqual(finished.map((index, i) => ({
    completed: i + 1, total: 4, latestRun: serial.runs[index - 1],
    summary: computeMonteCarloSummary(serial.runs.filter(run => finished.slice(0, i + 1).includes(run.index))),
  })))
  for (const worker of TestWorker.instances) expect(worker.terminate).toHaveBeenCalledOnce()
})

it.each(['cancel', 'dispose', 'error', 'onerror'] as const)('%s 在首发完成后立即清理整个池', async action => {
  vi.stubGlobal('Worker', TestWorker)
  const client = new WorkerClient({ maxConcurrency: 2 })
  const onProgress = vi.fn()
  const job = client.request('runMonteCarlo', batch, onProgress)
  expect(TestWorker.instances).toHaveLength(2)
  const [first, other] = TestWorker.instances
  await executeLatest(first)
  if (action === 'cancel') client.cancel(job.requestId)
  if (action === 'dispose') client.dispose()
  if (action === 'error') other.onmessage!(new MessageEvent('message', {
    data: { requestId: job.requestId, type: 'error', message: '解算失败' },
  }))
  if (action === 'onerror') other.onerror!({ preventDefault() {}, message: '解算失败' } as ErrorEvent)
  for (const worker of TestWorker.instances) expect(worker.terminate).toHaveBeenCalledOnce()
  await expect(job.promise).rejects.toMatchObject(action === 'cancel' || action === 'dispose'
    ? { name: 'AbortError' } : { message: '解算失败' })
  await executeLatest(other)
  expect(onProgress).toHaveBeenCalledOnce()
})

it('单发保留原 Worker 协议及进度', async () => {
  vi.stubGlobal('Worker', TestWorker)
  const config = { ...batch, samples: 1 }
  const notify = vi.fn()
  const job = new WorkerClient().request('runMonteCarlo', config, notify)
  expect(TestWorker.instances).toHaveLength(1)
  const [worker] = TestWorker.instances
  expect(worker.postMessage).toHaveBeenCalledWith({ requestId: job.requestId, type: 'runMonteCarlo', config })
  await executeLatest(worker)
  const serial = await runMonteCarloBatch(config)
  await expect(job.promise).resolves.toStrictEqual(serial)
  expect(notify).toHaveBeenCalledExactlyOnceWith({ completed: 1, total: 1, latestRun: serial.runs[0], summary: serial.summary })
})

it.each(['缺少 Worker', '第二个 Worker 构造失败'])('%s 时完整降级到本地批跑', async mode => {
  vi.stubGlobal('Worker', mode === '缺少 Worker' ? undefined : class extends TestWorker {
    constructor() {
      if (TestWorker.instances.length) throw new Error('构造失败')
      super()
    }
  })
  const progress = vi.fn()
  const job = new WorkerClient().request('runMonteCarlo', batch, progress)
  if (mode === '第二个 Worker 构造失败') expect(TestWorker.instances[0].terminate).toHaveBeenCalledOnce()
  await expect(job.promise).resolves.toStrictEqual(await runMonteCarloBatch(batch))
  expect(progress.mock.calls.map(([p]) => p.completed)).toEqual([1, 2, 3, 4])
})

it.each([
  [undefined, 12, 3], [1, 12, 2], [6, 12, 5], [32, 12, 8], [32, 2, 2],
] as const)('硬件并发数 %s、%i 发时创建 %i 个 Worker', async (hardwareConcurrency, samples, count) => {
  vi.stubGlobal('Worker', TestWorker)
  vi.stubGlobal('navigator', { hardwareConcurrency })
  const client = new WorkerClient()
  const job = client.request('runMonteCarlo', { ...batch, samples })
  expect(TestWorker.instances).toHaveLength(count)
  client.cancel(job.requestId)
  await expect(job.promise).rejects.toMatchObject({ name: 'AbortError' })
})
