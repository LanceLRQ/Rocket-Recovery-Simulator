/// <reference lib="webworker" />

import { runMonteCarloSlice } from './monteCarlo'
import { workerTasks, type WorkerReply, type WorkerRequest } from './workerTasks'

const scope = self as unknown as DedicatedWorkerGlobalScope

scope.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  const { requestId, type, config } = data
  const send = (reply: WorkerReply) => scope.postMessage(reply)
  try {
    if (type === 'runMonteCarloSlice') {
      await runMonteCarloSlice(config.baseConfig, config.samples, run => send({ requestId, type: 'monteCarloRun', run }))
      return
    }
    const result = type === 'runMonteCarlo'
      ? await workerTasks.runMonteCarlo(config, progress => send({ requestId, type: 'monteCarloProgress', progress }))
      : await workerTasks[type](config, (iteration, residual) => {
        send({ requestId, type: 'progress', iteration, residual })
      })
    send({ requestId, type: 'result', result })
  } catch (error) {
    send({ requestId, type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
