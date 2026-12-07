import { clamp, DEG } from '@/core/math'
import { SURFACE_WIND_HEADING_DEG } from '@/physics/atmosphere'
import type { FlightVerdict, SimConfig } from '@/types'
import { vehicleSpec } from '@/vehicle/spec'
import { tiltOf } from './catch'
import { buildCsv } from './exportRun'
import { createSimulation, type StopReason } from './simulation'

export interface MonteCarloDispersion {
  windSpeedSigmaMs: number
  dryMassSigmaPct: number
  propellantSigmaPct: number
}

export interface MonteCarloRequest {
  baseConfig: SimConfig
  samples: number
  seed: number
  dispersion: MonteCarloDispersion
}

type MonteCarloStop = NonNullable<StopReason> | 'TIMEOUT'
type MonteCarloVerdict = FlightVerdict | 'FAILED' | 'NUMERICAL' | 'TIMEOUT'

export interface MonteCarloRunResult {
  index: number
  seed: number
  verdict: MonteCarloVerdict
  stopReason: MonteCarloStop
  eastErrorM: number
  northErrorM: number
  radialErrorM: number
  verticalSpeed: number
  horizontalSpeed: number
  tiltDeg: number
  propellantRemainingKg: number
  flightTimeS: number
  windSpeed: number
  windDirectionDeg: number
  dryMassKg: number
  initialPropellantMassKg: number
}

export interface MonteCarloSummary {
  total: number
  successCount: number
  successRate: number
  verdictCounts: Record<MonteCarloVerdict, number>
  cep50: number | null
  cep90: number | null
  cep95: number | null
  ellipse95: { meanEast: number; meanNorth: number; semiMajor: number; semiMinor: number; angleRad: number } | null
  /** 垂速按绝对值取分位数，单发结果保留向上为正的符号。 */
  verticalSpeedP95: number | null
  horizontalSpeedP95: number | null
  tiltDegP95: number | null
  meanPropellantKg: number | null
}

export interface MonteCarloResult {
  meta: MonteCarloRequest & { cancelled: boolean }
  summary: MonteCarloSummary
  runs: readonly MonteCarloRunResult[]
}

export interface MonteCarloProgress {
  completed: number
  total: number
  latestRun: MonteCarloRunResult
  summary: MonteCarloSummary
}

interface MonteCarloOptions {
  onProgress?(progress: MonteCarloProgress): void
  shouldCancel?(): boolean
}

/** Mulberry32：返回独立样本种子所用的无符号 32 位整数。 */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let bits = Math.imul(seed ^ (seed >>> 15), seed | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return (bits ^ (bits >>> 14)) >>> 0
  }
}

function gaussian(next: () => number): number {
  // 1 - U 位于 (0, 1]，避免 Box–Muller 对零取对数。
  const u = 1 - next() / 0x100000000
  const v = next() / 0x100000000
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (!sorted.length) return null
  const index = (sorted.length - 1) * p
  const low = Math.floor(index)
  return sorted[low]! + (sorted[Math.ceil(index)]! - sorted[low]!) * (index - low)
}

export function computeMonteCarloSummary(runs: readonly MonteCarloRunResult[]): MonteCarloSummary {
  const verdictCounts: MonteCarloSummary['verdictCounts'] = {
    EXPENDED: 0, SUCCESS: 0, CAUGHT: 0, HARD_LANDING: 0, HARD_CATCH: 0, TIPPED_OVER: 0, CRASH: 0,
    MISSED_TARGET: 0, MISSED_ARMS: 0, ARM_STRIKE: 0, TOWER_STRIKE: 0, OUT_OF_FUEL: 0,
    FAILED: 0, NUMERICAL: 0, TIMEOUT: 0,
  }
  for (const run of runs) verdictCounts[run.verdict]++
  const total = runs.length
  const successCount = verdictCounts.SUCCESS + verdictCounts.CAUGHT
  const points = runs.filter(run => Number.isFinite(run.eastErrorM) && Number.isFinite(run.northErrorM))
  const sort = (values: number[]) => values.filter(Number.isFinite).sort((a, b) => a - b)
  const radii = sort(points.map(run => run.radialErrorM))
  const propellant = runs.map(run => run.propellantRemainingKg).filter(Number.isFinite)
  let ellipse95: MonteCarloSummary['ellipse95'] = null
  if (points.length > 1) {
    const n = points.length
    const meanEast = points.reduce((sum, run) => sum + run.eastErrorM, 0) / n
    const meanNorth = points.reduce((sum, run) => sum + run.northErrorM, 0) / n
    let ee = 0
    let en = 0
    let nn = 0
    for (const run of points) {
      const e = run.eastErrorM - meanEast
      const north = run.northErrorM - meanNorth
      ee += e * e
      en += e * north
      nn += north * north
    }
    // 2D 正态概率椭圆：样本协方差的特征值 × χ²(2) 的 95% 分位数。
    const spread = Math.hypot(ee - nn, 2 * en)
    const factor = -2 * Math.log(0.05) / (2 * (n - 1))
    ellipse95 = {
      meanEast,
      meanNorth,
      semiMajor: Math.sqrt((ee + nn + spread) * factor),
      semiMinor: Math.sqrt(Math.max(0, ee + nn - spread) * factor),
      angleRad: Math.atan2(2 * en, ee - nn) / 2,
    }
  }
  return {
    total, successCount, successRate: total ? successCount / total : 0, verdictCounts,
    cep50: percentile(radii, 0.5),
    cep90: percentile(radii, 0.9),
    cep95: percentile(radii, 0.95),
    ellipse95,
    verticalSpeedP95: percentile(sort(runs.map(run => Math.abs(run.verticalSpeed))), 0.95),
    horizontalSpeedP95: percentile(sort(runs.map(run => run.horizontalSpeed)), 0.95),
    tiltDegP95: percentile(sort(runs.map(run => run.tiltDeg)), 0.95),
    meanPropellantKg: propellant.length ? propellant.reduce((sum, value) => sum + value, 0) / propellant.length : null,
  }
}

export function monteCarloRunConfig(baseConfig: SimConfig, run: Pick<MonteCarloRunResult,
  'windSpeed' | 'dryMassKg' | 'initialPropellantMassKg'>): SimConfig {
  return {
    ...baseConfig,
    windEnabled: run.windSpeed > 0,
    windSpeed: run.windSpeed,
    dryMass: run.dryMassKg,
    ...(baseConfig.vehicle === 'STARSHIP' && { initialPropellantMass: run.initialPropellantMassKg }),
  }
}

// 仿真时间上限与现有离线飞行剖面一致，包含星舰再入和捕获缓冲。
const MAX_FLIGHT_SECONDS = 2000
const SLICE_MS = 16

export type MonteCarloSample = Pick<MonteCarloRunResult,
  'index' | 'seed' | 'windSpeed' | 'windDirectionDeg' | 'dryMassKg' | 'initialPropellantMassKg'>

export const HEAVY_MONTE_CARLO_UNSUPPORTED = '重型猎鹰多体蒙特卡洛暂未开放'

// 按原串行顺序消费批次种子，每发扰动只使用该发的独立随机流。
export function* generateMonteCarloSamples(request: MonteCarloRequest): Generator<MonteCarloSample> {
  const { baseConfig, samples, seed, dispersion } = request
  if (baseConfig.vehicle === 'FALCON_HEAVY') throw new Error(HEAVY_MONTE_CARLO_UNSUPPORTED)
  if (!Number.isSafeInteger(samples) || samples < 1) throw new RangeError('样本数必须为正整数')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('随机种子必须为无符号 32 位整数')
  if (Object.values(dispersion).some(value => !Number.isFinite(value) || value < 0)) {
    throw new RangeError('σ 必须为非负有限数值')
  }

  const nextSeed = mulberry32(seed)
  const capacity = vehicleSpec(baseConfig.vehicle).propellantMass
  for (let index = 1; index <= samples; index++) {
    const runSeed = nextSeed()
    const random = mulberry32(runSeed)
    const windSpeed = clamp((baseConfig.windEnabled ? baseConfig.windSpeed : 0) + gaussian(random) * dispersion.windSpeedSigmaMs, 0, 60)
    const dryMassKg = Math.max(1, baseConfig.dryMass * (1 + gaussian(random) * (dispersion.dryMassSigmaPct / 100)))
    const initialPropellantMassKg = baseConfig.vehicle === 'STARSHIP'
      ? clamp((baseConfig.initialPropellantMass ?? capacity) * (1 + gaussian(random) * (dispersion.propellantSigmaPct / 100)), 0, capacity)
      : capacity
    yield { index, seed: runSeed, windSpeed, windDirectionDeg: SURFACE_WIND_HEADING_DEG, dryMassKg, initialPropellantMassKg }
  }
}

export async function runMonteCarloSlice(
  baseConfig: SimConfig,
  samples: Iterable<MonteCarloSample>,
  onRun: (run: MonteCarloRunResult) => void,
  shouldCancel?: () => boolean,
): Promise<void> {
  if (baseConfig.vehicle === 'FALCON_HEAVY') throw new Error(HEAVY_MONTE_CARLO_UNSUPPORTED)
  let deadline = shouldCancel ? performance.now() + SLICE_MS : 0
  for (const sample of samples) {
    if (shouldCancel?.()) break
    const { index, seed, windSpeed, windDirectionDeg, dryMassKg, initialPropellantMassKg } = sample
    const simulation = createSimulation(monteCarloRunConfig(baseConfig, sample))

    for (let elapsed = 0; elapsed < MAX_FLIGHT_SECONDS && simulation.stopReason === null; elapsed++) {
      simulation.stepBy(1)
      // 本地降级时定期让出线程，浏览器能重绘并处理取消。
      if (shouldCancel && performance.now() >= deadline) {
        const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler
        await (scheduler?.yield?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0)))
        deadline = performance.now() + SLICE_MS
      }
      if (shouldCancel?.()) break
    }
    if (shouldCancel?.()) break

    const { state, outcome, derived, telemetry, touchdownPosition } = simulation
    const stopReason = simulation.stopReason ?? 'TIMEOUT'
    // 捕获偏差沿闭合轴和离塔轴存储，对应 +E 和 -N。用捕获瞬间的坐标，
    // 夹臂锁止会对齐箭体，落点统计仍使用接触时的偏差。
    const contact = touchdownPosition ?? derived.enuPosition
    const eastErrorM = outcome?.catchOffset?.closing ?? contact.x
    const northErrorM = outcome?.catchOffset ? -outcome.catchOffset.alongArm : contact.y
    const latestRun: MonteCarloRunResult = {
      index, seed, stopReason,
      verdict: outcome?.verdict ?? (stopReason === 'TOUCHDOWN' || stopReason === 'CATCH' ? 'FAILED' : stopReason),
      eastErrorM, northErrorM, radialErrorM: Math.hypot(eastErrorM, northErrorM),
      verticalSpeed: outcome?.verticalSpeed ?? derived.verticalSpeed,
      horizontalSpeed: outcome?.horizontalSpeed ?? Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y),
      tiltDeg: (outcome?.tiltAngle ?? tiltOf(derived)) / DEG,
      propellantRemainingKg: outcome?.propellantRemaining ?? (
        Number.isFinite(state.mProp) ? state.mProp : telemetry.latest()?.state.mProp ?? initialPropellantMassKg
      ),
      flightTimeS: state.t,
      windSpeed, windDirectionDeg, dryMassKg, initialPropellantMassKg,
    }
    onRun(latestRun)
  }
}

export async function runMonteCarloBatch(
  request: MonteCarloRequest,
  options: MonteCarloOptions = {},
): Promise<MonteCarloResult> {
  const { baseConfig, samples, seed, dispersion } = structuredClone(request)
  const batch = { baseConfig, samples, seed, dispersion }
  const runs: MonteCarloRunResult[] = []
  let summary = computeMonteCarloSummary(runs)
  await runMonteCarloSlice(baseConfig, generateMonteCarloSamples(batch), latestRun => {
    runs.push(latestRun)
    summary = computeMonteCarloSummary(runs)
    options.onProgress?.({ completed: runs.length, total: samples, latestRun, summary })
  }, options.shouldCancel)
  return { meta: { ...batch, cancelled: runs.length < samples }, summary, runs }
}

const RUN_COLUMNS = [
  'index', 'seed', 'verdict', 'stopReason', 'eastErrorM', 'northErrorM', 'radialErrorM',
  'verticalSpeed', 'horizontalSpeed', 'tiltDeg', 'propellantRemainingKg', 'flightTimeS',
  'windSpeed', 'windDirectionDeg', 'dryMassKg', 'initialPropellantMassKg',
] as const satisfies readonly (keyof MonteCarloRunResult)[]
const SUMMARY_COLUMNS = [
  'total', 'successCount', 'successRate', 'cep50', 'cep90', 'cep95', 'verticalSpeedP95',
  'horizontalSpeedP95', 'tiltDegP95', 'meanPropellantKg',
] as const satisfies readonly (keyof MonteCarloSummary)[]
const ELLIPSE_COLUMNS = ['meanEast', 'meanNorth', 'semiMajor', 'semiMinor', 'angleRad'] as const

export function buildMonteCarloCsv({ meta, summary, runs }: MonteCarloResult): string {
  const cell = (value: number | string | null | undefined) =>
    value == null || (typeof value === 'number' && !Number.isFinite(value)) ? '' : String(value)
  const batch = [
    meta.seed, meta.samples, String(meta.cancelled), ...SUMMARY_COLUMNS.map(key => summary[key]),
    ...ELLIPSE_COLUMNS.map(key => summary.ellipse95?.[key]), JSON.stringify(summary.verdictCounts),
  ].map(cell)
  const header = [
    ...RUN_COLUMNS, 'batchSeed', 'requestedSamples', 'cancelled', ...SUMMARY_COLUMNS,
    ...ELLIPSE_COLUMNS.map(key => `ellipse95_${key}`), 'verdictCounts',
  ]
  return buildCsv(header, runs.map(run => [...RUN_COLUMNS.map(key => cell(run[key])), ...batch]), '\r\n')
}

export function buildMonteCarloJson(result: MonteCarloResult): string {
  return JSON.stringify(result, null, 2)
}
