import type { AsteroidOutcome, AsteroidSimConfig, AsteroidVerdict } from '@/core/asteroid'
import { createAsteroidSimulation } from './asteroidSimulation'

/** 四个 σ 都以对应配置项的单位表示，推力和辐射压比例为无量纲。 */
export interface AsteroidMonteCarloRequest {
  baseConfig: AsteroidSimConfig
  samples: number
  seed: number
  dispersion: {
    tumbleEstimateErrorPct: number
    siteLateralOffsetM: number
    thrustScale: number
    srpScale: number
  }
}

export interface AsteroidMonteCarloRun {
  index: number
  seed: number
  dispersionValues: AsteroidMonteCarloRequest['dispersion']
  verdict: AsteroidVerdict | 'TIMEOUT'
  outcome: AsteroidOutcome | null
}

export interface AsteroidMonteCarloOptions {
  onProgress?(run: AsteroidMonteCarloRun): void
  shouldCancel?(): boolean
}

// 与地球任务使用相同的 Mulberry32 位运算。每一发拥有独立的扰动随机流。
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let bits = Math.imul(seed ^ (seed >>> 15), seed | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return (bits ^ (bits >>> 14)) >>> 0
  }
}

function stats(values: number[]) {
  if (!values.length) return null
  let min = Infinity
  let max = -Infinity
  let sum = 0
  for (const value of values) {
    min = Math.min(min, value)
    max = Math.max(max, value)
    sum += value
  }
  return { min, mean: sum / values.length, max }
}

export function* asteroidMonteCarloRuns(request: AsteroidMonteCarloRequest, options: AsteroidMonteCarloOptions = {}): Generator<AsteroidMonteCarloRun> {
  const { baseConfig, samples, seed, dispersion } = request
  if (!Number.isSafeInteger(samples) || samples < 1) throw new RangeError('样本数必须为正整数')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('种子必须为无符号 32 位整数')
  if (Object.values(dispersion).some(sigma => !Number.isFinite(sigma) || sigma < 0)) {
    throw new RangeError('散布标准差必须为非负有限数值')
  }

  const nextSeed = mulberry32(seed)
  for (let index = 1; index <= samples && !options.shouldCancel?.(); index++) {
    const runSeed = nextSeed()
    const random = mulberry32(runSeed)
    function draw(key: keyof typeof dispersion) {
      const radius = Math.sqrt(-2 * Math.log(1 - random() / 0x100000000))
      return baseConfig[key] + dispersion[key] * radius * Math.cos(2 * Math.PI * random() / 0x100000000)
    }
    const dispersionValues = {
      tumbleEstimateErrorPct: draw('tumbleEstimateErrorPct'), siteLateralOffsetM: draw('siteLateralOffsetM'),
      thrustScale: Math.max(0, draw('thrustScale')), srpScale: Math.max(0, draw('srpScale')),
    }
    const simulation = createAsteroidSimulation({ ...baseConfig, ...dispersionValues })
    simulation.stepBy(baseConfig.profile === 'TW2_SAMPLING' ? 1000 : 6000)
    const outcome = simulation.outcome
    const run = { index, seed: runSeed, dispersionValues, outcome, verdict: outcome?.verdict ?? 'TIMEOUT' as const }
    options.onProgress?.(run)
    yield run
  }
}

export function summarizeAsteroidRuns(runs: readonly AsteroidMonteCarloRun[]) {
  const verdictCounts: Record<AsteroidMonteCarloRun['verdict'], number> = {
    SAMPLING_SUCCESS: 0, REHEARSAL_COMPLETE: 0, PARTIAL_SAMPLE: 0, ABORTED_SAFE: 0,
    HARD_CONTACT: 0, SOLAR_ARRAY_STRIKE: 0, OUT_OF_PROPELLANT: 0, NUMERICAL: 0, TIMEOUT: 0,
  }
  const radii: number[] = []
  const compression: number[] = []
  const mass: number[] = []
  for (const run of runs) {
    const { outcome } = run
    verdictCounts[run.verdict]++
    if (outcome) {
      if (outcome.touchdown) radii.push(outcome.touchdown.siteErrorM)
      compression.push(outcome.maxBoomCompressionM)
      mass.push(outcome.sampleMassG)
    }
  }
  radii.sort((a, b) => a - b)
  const middle = Math.floor(radii.length / 2)
  const cep50M = radii.length ? (radii[middle]! + radii[Math.floor((radii.length - 1) / 2)]!) / 2 : null
  const successCount = verdictCounts.SAMPLING_SUCCESS + verdictCounts.REHEARSAL_COMPLETE
  return {
    total: runs.length, successCount, successRate: runs.length ? successCount / runs.length : 0,
    verdictCounts, touchdownCount: radii.length, cep50M,
    cep90M: radii.length ? radii[Math.ceil(0.9 * radii.length) - 1]! : null,
    maxBoomCompressionM: stats(compression), sampleMassG: stats(mass),
  }
}

export function runAsteroidMonteCarlo(request: AsteroidMonteCarloRequest, options: AsteroidMonteCarloOptions = {}) {
  const runs = Array.from(asteroidMonteCarloRuns(request, options))
  return { runs, cancelled: runs.length < request.samples, summary: summarizeAsteroidRuns(runs) }
}
