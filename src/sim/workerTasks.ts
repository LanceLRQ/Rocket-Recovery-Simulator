import type { SimConfig } from '@/types'
import { solveDroneShipSite, type DroneShipPlacementResult } from './droneShipPlacement'
import { solveEntryInterface, type EntryPlacementResult } from './entryInterfacePlacement'
import { runMonteCarloBatch, type MonteCarloProgress, type MonteCarloRequest, type MonteCarloResult, type MonteCarloRunResult, type MonteCarloSample } from './monteCarlo'

interface WorkerResults {
  solveDroneShipSite: DroneShipPlacementResult
  solveEntryInterface: EntryPlacementResult
  runMonteCarlo: MonteCarloResult
}

export type WorkerTask = keyof WorkerResults
export type WorkerResult<T extends WorkerTask> = WorkerResults[T]

interface WorkerInputs {
  solveDroneShipSite: SimConfig
  solveEntryInterface: SimConfig
  runMonteCarlo: MonteCarloRequest
}

interface WorkerProgressArgs {
  solveDroneShipSite: [iteration: number, residual: number]
  solveEntryInterface: [iteration: number, residual: number]
  runMonteCarlo: [progress: MonteCarloProgress]
}

export type WorkerInput<T extends WorkerTask> = WorkerInputs[T]
export type WorkerProgress<T extends WorkerTask> = (...args: WorkerProgressArgs[T]) => void

export type WorkerRequest = {
  [T in WorkerTask]: { requestId: number; type: T; config: WorkerInput<T> }
}[WorkerTask] | {
  requestId: number
  type: 'runMonteCarloSlice'
  config: { baseConfig: SimConfig; samples: MonteCarloSample[] }
}

export type WorkerReply = { requestId: number } & (
  | { type: 'progress'; iteration: number; residual: number }
  | { type: 'monteCarloRun'; run: MonteCarloRunResult }
  | { type: 'monteCarloProgress'; progress: MonteCarloProgress }
  | { type: 'result'; result: WorkerResult<WorkerTask> }
  | { type: 'error'; message: string }
)

// Worker 与本地降级共用任务表，确保两种环境使用相同的解算入口。
export const workerTasks: {
  [T in WorkerTask]: (config: WorkerInput<T>, onProgress?: WorkerProgress<T>, signal?: AbortSignal) =>
    WorkerResult<T> | Promise<WorkerResult<T>>
} = {
  solveDroneShipSite: (config, onProgress) => solveDroneShipSite(config, { onProgress }),
  solveEntryInterface: (config, onProgress, signal) => solveEntryInterface(config, { onProgress, signal }),
  runMonteCarlo: (config, onProgress, signal) => runMonteCarloBatch(config, {
    onProgress,
    shouldCancel: signal && (() => signal.aborted),
  }),
}
