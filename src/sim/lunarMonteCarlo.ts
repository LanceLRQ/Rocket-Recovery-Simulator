import type { LunarHdaStrategy, LunarOutcome, LunarSimConfig, LunarTerrainPreset } from '@/core/lunar/types'
import { createLunarSimulation } from './lunarSimulation'

export interface LunarBatchRequest {
  readonly baseConfig: LunarSimConfig
  readonly seeds: readonly number[]
  readonly presets: readonly LunarTerrainPreset[]
  readonly strategies: readonly LunarHdaStrategy[]
}
export interface LunarTrial {
  readonly index: number
  readonly config: LunarSimConfig
}
export interface LunarTrialResult extends LunarTrial {
  readonly outcome: LunarOutcome | 'TIMEOUT'
  readonly durationS: number
  readonly fuelUsedKg: number
  readonly divertM: number
  readonly retargeted: boolean
  readonly touchdownVerticalMps?: number
  readonly touchdownHorizontalMps?: number
  readonly staticTiltRad: number
  readonly clearanceM: number
}

const OUTCOMES = ['SAFE_TOUCHDOWN', 'HARD_LANDING', 'NOZZLE_STRIKE', 'TIP_OVER', 'PROPELLANT_EXHAUSTED', 'TIMEOUT'] as const

export function lunarBatchTrials(request: LunarBatchRequest): LunarTrial[] {
  let index = 0
  return request.presets.flatMap(terrainPreset => request.seeds.flatMap(seed => request.strategies.map(strategy => ({
    index: ++index, config: { ...request.baseConfig, terrainPreset, seed, strategy, timeScale: 1 },
  }))))
}

export function runLunarTrial(trial: LunarTrial): LunarTrialResult {
  const flight = createLunarSimulation(trial.config)
  flight.stepBy(flight.estimatedSchedule.pdiIgnitionS === undefined ? 240 : flight.estimatedSchedule.pdiIgnitionS + 900)
  return {
    ...trial, outcome: flight.outcome ?? 'TIMEOUT', durationS: flight.state.t,
    fuelUsedKg: trial.config.initialPropellantKg - flight.state.propellantKg,
    divertM: Math.hypot(flight.state.position.x, flight.state.position.y),
    retargeted: flight.events.some(event => event.code === 'RETARGET_DIVERT'),
    touchdownVerticalMps: flight.state.touchdown?.verticalSpeed,
    touchdownHorizontalMps: flight.state.touchdown?.horizontalSpeed,
    staticTiltRad: flight.telemetry.at(-1)!.tiltRad, clearanceM: flight.state.nozzleClearanceM,
  }
}

export function summarizeLunarTrials(runs: readonly LunarTrialResult[]) {
  const groups = new Map<string, LunarTrialResult[]>()
  for (const run of runs) {
    const key = run.config.terrainPreset + '/' + run.config.strategy
    const group = groups.get(key)
    if (group) group.push(run)
    else groups.set(key, [run])
  }
  return [...groups.values()].map(group => {
    const { terrainPreset, strategy } = group[0].config
    const counts = Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0])) as Record<LunarTrialResult['outcome'], number>
    let fuel = 0, divert = 0, retargets = 0
    for (const run of group) {
      counts[run.outcome]++
      fuel += run.fuelUsedKg
      divert += run.divertM
      retargets += Number(run.retargeted)
    }
    return {
      terrainPreset, strategy, counts, total: group.length, successRate: counts.SAFE_TOUCHDOWN / group.length,
      fuelMeanKg: fuel / group.length, divertMeanM: divert / group.length, retargets,
    }
  })
}

export function runLunarMonteCarlo(request: LunarBatchRequest) {
  const runs = lunarBatchTrials(request).map(runLunarTrial)
  return { runs, groups: summarizeLunarTrials(runs) }
}

export function startLunarMonteCarlo(
  trials: readonly LunarTrial[], createWorker: () => Worker, onResult: (run: LunarTrialResult) => void, onError: () => void,
): (() => void) | undefined {
  let next = 0
  const workers = new Set<Worker>()
  function cancel() {
    for (const worker of workers) worker.terminate()
    workers.clear()
  }
  function dispatch(worker: Worker) {
    const trial = trials[next++]
    if (trial) worker.postMessage(trial)
    else { worker.terminate(); workers.delete(worker) }
  }
  const count = Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1), trials.length)
  try {
    for (let i = 0; i < count; i++) {
      const worker = createWorker()
      workers.add(worker)
      worker.onmessage = (event: MessageEvent<LunarTrialResult>) => {
        if (!workers.has(worker)) return
        onResult(event.data)
        if (workers.has(worker)) dispatch(worker)
      }
      worker.onerror = () => {
        if (!workers.has(worker)) return
        cancel()
        onError()
      }
      dispatch(worker)
    }
  } catch {
    cancel()
    onError()
    return undefined
  }
  return cancel
}
