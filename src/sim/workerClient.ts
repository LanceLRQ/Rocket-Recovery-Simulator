import type { WorkerInput, WorkerProgress, WorkerReply, WorkerRequest, WorkerResult, WorkerTask } from './workerTasks'

export class WorkerClient {
  private nextRequestId = 0
  private readonly pending = new Map<number, () => void>()
  private disposed = false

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

      // 每件任务独占 Worker，取消时可以打断同步解算，其他请求可继续执行。
      let worker: Worker | undefined
      if (typeof Worker !== 'undefined') {
        try {
          worker = new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' })
        } catch {
          // 构造不可用时走与无 Worker 环境相同的本地分支。
        }
      }

      const abort = new AbortController()
      const finish = () => {
        if (!this.pending.delete(requestId)) return false
        worker?.terminate()
        return true
      }
      const succeed = (result: WorkerResult<T>) => {
        if (finish()) resolve(result)
      }
      const fail = (error: unknown) => {
        if (finish()) reject(error)
      }
      this.pending.set(requestId, () => {
        const error = abortError()
        abort.abort(error)
        fail(error)
      })

      if (worker) {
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
              succeed(data.result as WorkerResult<T>)
              break
            case 'error':
              fail(new Error(data.message))
              break
          }
        }
        worker.onerror = event => {
          event.preventDefault()
          fail(new Error(event.message || '仿真 Worker 执行失败'))
        }
        try {
          worker.postMessage({ requestId, type, config } as WorkerRequest)
        } catch (error) {
          fail(error)
        }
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
