/** 显式离线 EI 不动点解算；残差指 Mach3/30km 交接点地面投影距塔的球面距离。 */
import type { SimConfig } from '@/types'
import { DEG } from '@/core/math'
import { EARTH, STARBASE_SITES } from '@/core/constants'
import { localUp } from '@/physics/frames'
import { createSimulation } from './simulation'

type Entry = NonNullable<SimConfig['entryInterface']>
export interface EntryPlacementResult {
  entryInterface: Entry
  residual: number
  iterations: number
  converged: boolean
  stalled: boolean
  elapsedMs: number
  evaluationMs: number[]
}
export interface EntryPlacementOptions {
  tolerance?: number
  maxIterations?: number
  stallLimit?: number
  onProgress?: (iteration: number, residual: number) => void
  signal?: AbortSignal
  /** 单测可注入独立残差函数；生产始终使用真实 6DoF。 */
  evaluate?: (config: SimConfig) => Promise<{ latitude: number; longitude: number }>
}
const yieldThread = () => new Promise<void>(resolve => setTimeout(resolve, 0))
export async function entryHandoff(config: SimConfig, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const sim = createSimulation(config, { openEntry: true })
  for (let i = 0; i < 400_000 && sim.state.phase === 'HYPERSONIC_ENTRY' && !sim.stopReason; i++) {
    sim.step()
    if (i % 2000 === 1999) {
      await yieldThread()
      signal?.throwIfAborted()
    }
  }
  if (sim.state.phase !== 'BELLY_FLOP') throw new Error('EI 未达到 Mach3/30km 交接')
  const up = localUp(sim.state.r)
  return { latitude: Math.atan2(up.z, Math.hypot(up.x, up.y)) / DEG,
    longitude: Math.atan2(up.y, up.x) / DEG - EARTH.rotationRate * sim.state.t / DEG }
}
export async function solveEntryInterface(config: SimConfig, options: EntryPlacementOptions = {}): Promise<EntryPlacementResult> {
  if (config.vehicle !== 'STARSHIP' || !config.entryInterface) throw new Error('EI 解算仅适用于飞船')
  const started = performance.now()
  let candidate = { ...config.entryInterface }
  let best = candidate, residual = Infinity, stalled = false, sinceBest = 0, iterations = 0
  const evaluationMs: number[] = []
  const tolerance = options.tolerance ?? 50_000
  for (let i = 0; i < (options.maxIterations ?? 6); i++) {
    options.signal?.throwIfAborted()
    const began = performance.now()
    const endpoint = await (options.evaluate ?? entryHandoff)({ ...config, entryInterface: candidate }, options.signal)
    options.signal?.throwIfAborted()
    evaluationMs.push(performance.now() - began)
    iterations++
    const dLat = STARBASE_SITES.catch.latitude - endpoint.latitude
    const dLon = ((STARBASE_SITES.catch.longitude - endpoint.longitude + 540) % 360) - 180
    const a = Math.sin(dLat * DEG / 2) ** 2 + Math.cos(endpoint.latitude * DEG) * Math.cos(STARBASE_SITES.catch.latitude * DEG) * Math.sin(dLon * DEG / 2) ** 2
    const current = 2 * EARTH.equatorialRadius * Math.asin(Math.sqrt(Math.min(1, a)))
    if (current < residual) { best = candidate; residual = current; sinceBest = 0 } else sinceBest++
    options.onProgress?.(iterations, current)
    if (residual < tolerance) break
    if (sinceBest >= (options.stallLimit ?? 2)) { stalled = true; break }
    candidate = { ...candidate, latitude: candidate.latitude + dLat, longitude: candidate.longitude + dLon }
    await yieldThread()
  }
  return { entryInterface: best, residual, iterations, converged: residual < tolerance, stalled,
    elapsedMs: performance.now() - started, evaluationMs }
}
