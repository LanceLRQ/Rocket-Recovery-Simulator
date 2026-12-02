import { afterEach, expect, it, vi } from 'vitest'
import { SITES } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { WorkerClient } from './workerClient'

class TestWorker {
  static instances: TestWorker[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  postMessage = vi.fn()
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
