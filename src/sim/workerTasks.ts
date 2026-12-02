import type { SimConfig } from '@/types'
import { solveDroneShipSite, type DroneShipPlacementResult } from './droneShipPlacement'
import { solveEntryInterface, type EntryPlacementResult } from './entryInterfacePlacement'

interface WorkerResults {
  solveDroneShipSite: DroneShipPlacementResult
  solveEntryInterface: EntryPlacementResult
}

export type WorkerTask = keyof WorkerResults
export type WorkerResult<T extends WorkerTask> = WorkerResults[T]
export type SolveProgress = (iteration: number, residual: number) => void

export interface WorkerRequest {
  requestId: number
  type: WorkerTask
  config: SimConfig
}

export type WorkerReply = { requestId: number } & (
  | { type: 'progress'; iteration: number; residual: number }
  | { type: 'result'; result: WorkerResult<WorkerTask> }
  | { type: 'error'; message: string }
)

// Worker 与本地降级共用任务表，确保两种环境使用相同的解算入口。
export const workerTasks: {
  [T in WorkerTask]: (config: SimConfig, onProgress?: SolveProgress, signal?: AbortSignal) =>
    WorkerResult<T> | Promise<WorkerResult<T>>
} = {
  solveDroneShipSite: config => solveDroneShipSite(config),
  solveEntryInterface: (config, onProgress, signal) => solveEntryInterface(config, { onProgress, signal }),
}
