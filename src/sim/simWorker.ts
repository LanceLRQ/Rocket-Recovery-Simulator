/// <reference lib="webworker" />

import { workerTasks, type WorkerReply, type WorkerRequest } from './workerTasks'

const scope = self as unknown as DedicatedWorkerGlobalScope

scope.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  const { requestId, type, config } = data
  const send = (reply: WorkerReply) => scope.postMessage(reply)
  try {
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
