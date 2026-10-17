import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEG } from '@/core/math'
import type { FlightOutcome, FlightVerdict } from '@/types'
import { starshipCatchConfig } from '@/vehicle/starship'
import { createSimulation, type StopReason } from './simulation'

const cases = [-0.1, 0, 0.1].flatMap(gammaDeltaDeg => [-20, 0, 20].flatMap(speedDelta =>
  [0.9, 1, 1.1].map(densityScale => ({ gammaDeltaDeg, speedDelta, densityScale }))))

interface DispersionResult {
  gammaDeltaDeg: number
  speedDelta: number
  densityScale: number
  verdict: FlightVerdict | 'FAILED'
  outcome: FlightOutcome | null
  stop: StopReason
  failure: string | null
  t: number
  phase: string
  propellantRemaining: number
  position: { x: number; y: number; z: number }
  velocity: { x: number; y: number; z: number }
  wallMs: number
}

/** 昂贵验收按需启用；固定名义 EI 经纬度，不重新解算散布入口。 */
describe.skipIf(process.env.SHIP_MATRIX !== '1').sequential('飞船固定 EI 27 组散布', () => {
  const results: DispersionResult[] = []

  afterAll(() => {
    const counts = results.reduce<Record<string, number>>((total, result) => {
      total[result.verdict] = (total[result.verdict] ?? 0) + 1
      return total
    }, {})
    const caught = (counts.CAUGHT ?? 0) + (counts.HARD_CATCH ?? 0)
    const strikes = (counts.TOWER_STRIKE ?? 0) + (counts.ARM_STRIKE ?? 0)
    const output = '.superpowers/sdd/13-starship-tower-catch/task-9-ship-matrix.json'
    mkdirSync(dirname(output), { recursive: true })
    writeFileSync(output, JSON.stringify({
      nominalEntryInterface: starshipCatchConfig().entryInterface,
      summary: { total: results.length, counts, caught, strikes, requiredCaught: 19, pass: results.length === 27 && caught >= 19 && strikes === 0 },
      results,
    }, null, 2))
    // 先持久化每组证据再断言总门槛，失败不抹去矩阵原始结果。
    expect(results).toHaveLength(27)
    expect(strikes, '散布中不得发生撞塔或撞臂').toBe(0)
    expect(caught, 'CAUGHT + HARD_CATCH 必须至少 19/27').toBeGreaterThanOrEqual(19)
  })

  it.each(cases)('gamma偏差 $gammaDeltaDeg° / 速度偏差 $speedDelta m/s / 密度 $densityScale', scenario => {
    const config = starshipCatchConfig()
    const sim = createSimulation({
      ...config,
      entryInterface: {
        ...config.entryInterface!,
        speed: config.entryInterface!.speed + scenario.speedDelta,
        flightPathAngle: config.entryInterface!.flightPathAngle + scenario.gammaDeltaDeg * DEG,
      },
      atmosphereDensityScale: scenario.densityScale,
    })
    const start = performance.now()
    let failure: string | null = null
    try {
      while (!sim.stopReason && sim.state.t < 2400) sim.step()
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    results.push({
      ...scenario,
      verdict: sim.outcome?.verdict ?? 'FAILED',
      outcome: sim.outcome,
      stop: sim.stopReason,
      failure: failure ?? sim.failureNote,
      t: sim.state.t,
      phase: sim.state.phase,
      propellantRemaining: sim.state.mProp,
      position: { ...sim.derived.enuPosition },
      velocity: { ...sim.derived.enuVelocity },
      wallMs: performance.now() - start,
    })
    // 每组独立执行，单组失败不阻止余下场景，汇总仍保留 FAILED/真实 stop。
    expect(failure).toBeNull()
    expect(sim.stopReason, '完整飞行应自然停机').not.toBeNull()
  }, 60_000)
})
