import { computeMonteCarloSummary, generateMonteCarloSamples, type MonteCarloRequest, type MonteCarloRunResult } from './monteCarlo'
import type { WorkerInput, WorkerProgress, WorkerReply, WorkerRequest, WorkerResult, WorkerTask } from './workerTasks'

export class WorkerClient {
  private nextRequestId = 0
  private readonly pending = new Map<number, () => void>()
  private disposed = false

  constructor(private readonly options: { maxConcurrency?: number } = {}) {}

  request<T extends WorkerTask>(
    type: T,
    config: WorkerInput<T>,
    onProgress?: WorkerProgress<T>,
  ): { requestId: number; promise: Promise<WorkerResult<T>> } {
    const requestId = ++this.nextRequestId
    const promise = new Promise<WorkerResult<T>>((resolve, reject) => {
      const abortError = () => new DOMException('解算已取消', 'AbortError')
      if (this.disposed) {
        reject(abortError())
        return
      }

      const workers: Worker[] = []
      const monteCarlo = type === 'runMonteCarlo' ? config as MonteCarloRequest : undefined
      const batch = typeof Worker !== 'undefined' && monteCarlo && monteCarlo.samples > 1
        ? structuredClone(monteCarlo) : undefined
      const samples = batch && [...generateMonteCarloSamples(batch)]
      if (typeof Worker !== 'undefined') {
        const limit = this.options.maxConcurrency ?? Math.max(2, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1)
        const count = batch ? Math.min(batch.samples, Math.max(1, Math.floor(limit)), 8) : 1
        try {
          for (let i = 0; i < count; i++) {
            workers.push(new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' }))
          }
        } catch {
          // 部分构造失败也整批降级，此时尚未派发任何样本。
          for (const worker of workers) worker.terminate()
          workers.length = 0
        }
      }

      const abort = new AbortController()
      const finish = () => {
        if (!this.pending.delete(requestId)) return false
        for (const worker of workers) worker.terminate()
        return true
      }
      const succeed = (result: WorkerResult<WorkerTask>) => {
        if (finish()) resolve(result as WorkerResult<T>)
      }
      const fail = (error: unknown) => {
        if (finish()) reject(error)
      }
      this.pending.set(requestId, () => {
        const error = abortError()
        abort.abort(error)
        fail(error)
      })

      const post = (worker: Worker, message: WorkerRequest) => {
        try {
          worker.postMessage(message)
        } catch (error) {
          fail(error)
        }
      }
      for (const worker of workers) {
        worker.onerror = event => {
          event.preventDefault()
          fail(new Error(event.message || '仿真 Worker 执行失败'))
        }
        worker.onmessageerror = () => {
          fail(new Error('仿真 Worker 执行失败'))
        }
      }

      if (workers.length && batch && samples) {
        const runs: MonteCarloRunResult[] = []
        let next = 0
        const dispatch = (worker: Worker) => {
          if (next >= samples.length || !this.pending.has(requestId)) return
          const sample = samples[next++]!
          post(worker, { requestId, type: 'runMonteCarloSlice', config: { baseConfig: batch.baseConfig, samples: [sample] } })
        }
        const notify = onProgress as WorkerProgress<'runMonteCarlo'> | undefined
        for (const worker of workers) {
          worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
            if (data.requestId !== requestId || !this.pending.has(requestId)) return
            if (data.type === 'error') {
              fail(new Error(data.message))
              return
            }
            if (data.type !== 'monteCarloRun') return
            runs.push(data.run)
            // 协方差和均值含浮点累加，按原索引汇总才能与串行逐位一致。
            runs.sort((a, b) => a.index - b.index)
            const summary = computeMonteCarloSummary(runs)
            const completed = runs.length
            try {
              notify?.({ completed, total: batch.samples, latestRun: data.run, summary })
            } catch (error) {
              fail(error)
              return
            }
            if (completed === batch.samples) {
              succeed({ meta: { ...batch, cancelled: false }, runs, summary })
            } else {
              dispatch(worker)
            }
          }
          dispatch(worker)
        }
      } else if (workers.length) {
        const [worker] = workers
        worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
          if (data.requestId !== requestId || !this.pending.has(requestId)) return
          switch (data.type) {
            case 'progress':
              if (type !== 'runMonteCarlo') {
                const notify = onProgress as WorkerProgress<'solveEntryInterface'> | undefined
                notify?.(data.iteration, data.residual)
              }
              break
            case 'monteCarloProgress':
              if (type === 'runMonteCarlo') {
                const notify = onProgress as WorkerProgress<'runMonteCarlo'> | undefined
                notify?.(data.progress)
              }
              break
            case 'result':
              succeed(data.result)
              break
            case 'error':
              fail(new Error(data.message))
              break
          }
        }
        post(worker, { requestId, type, config } as WorkerRequest)
      } else {
        void import('./workerTasks').then(({ workerTasks }) => {
          abort.signal.throwIfAborted()
          return workerTasks[type](config, onProgress, abort.signal)
        }).then(succeed, fail)
      }
    })
    return { requestId, promise }
  }

  cancel(requestId: number): void {
    this.pending.get(requestId)?.()
  }

  dispose(): void {
    this.disposed = true
    for (const cancel of this.pending.values()) cancel()
  }
}
