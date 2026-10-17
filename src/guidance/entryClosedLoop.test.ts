import { expect, it } from 'vitest'
import { createSimulation } from '@/sim/simulation'
import { starshipCatchConfig } from '@/vehicle/starship'
import { groundRange, siteEciPosition, createEnvironmentModel, createGuidanceFrames } from '@/physics'
import { STARBASE_SITES } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
import { createClosedEntry } from './entryClosedLoop'

it('真实默认六自由度交接、姿态跟踪与完整预测周期预算', () => {
  const config = starshipCatchConfig(), sim = createSimulation(config)
  const probe = createClosedEntry({config, env:createEnvironmentModel(config), frames:createGuidanceFrames(), targetSite:STARBASE_SITES.catch})
  let maxError = 0, maxBank = 0, sampleAt = 10
  const samples: number[] = [], steps: number[] = [], iterations: number[] = []
  while (sim.state.phase === 'HYPERSONIC_ENTRY' && sim.state.t < 2000 && !sim.stopReason) {
    sim.step()
    maxError = Math.max(maxError, Q.angle(Q.error(sim.state.q, sim.command.qCmd)) / DEG)
    const air = V.normalize(Q.rotate(sim.state.q, sim.derived.bodyAirflow!))
    const up = V.normalize(V.rejectFrom(V.normalize(sim.state.r), air))
    const nose = Q.rotate(sim.state.q, { x: 1, y: 0, z: 0 })
    maxBank = Math.max(maxBank, Math.abs(Math.atan2(V.dot(nose, V.cross(air, up)), V.dot(nose, up))) / DEG)
    if (sim.state.t >= sampleAt) {
      sampleAt += 10
      const t = performance.now(), command = probe.compute(sim.state, sim.derived)
      if (sim.state.t > 50) samples.push(performance.now() - t)
      steps.push(command.debug.entryPrediction!.steps); iterations.push(command.debug.iterations)
    }
  }
  samples.sort((a,b) => a-b)
  const residual = groundRange(sim.state.r, siteEciPosition(STARBASE_SITES.catch, sim.state.t))

  expect(sim.stopReason).toBeNull()
  expect([...Object.values(sim.state.r), ...Object.values(sim.state.v), ...Object.values(sim.state.q), ...Object.values(sim.state.w)].every(Number.isFinite)).toBe(true)
  expect(sim.state.phase).toBe('BELLY_FLOP')
  expect(maxError).toBeLessThan(5)
  expect(sim.state.mProp).toBe(20000)
  expect(sim.state.mRcs).toBeGreaterThan(1500)
  expect(residual).toBeLessThan(50000)
  expect(maxBank).toBeGreaterThan(1)
  expect(samples[Math.floor(samples.length * .99)]).toBeLessThan(2)
  expect(Math.max(...steps)).toBeLessThan(3600)
  expect(Math.max(...iterations)).toBeLessThanOrEqual(2)
  const finalPrediction = createClosedEntry({config, env:createEnvironmentModel(config), frames:createGuidanceFrames(), targetSite:STARBASE_SITES.catch}).compute(sim.state,sim.derived).debug.entryPrediction!
  expect([finalPrediction.along,finalPrediction.cross].every(Number.isFinite)).toBe(true)
  expect(Math.abs(finalPrediction.along)).toBeLessThan(1000)
  expect(Math.abs(finalPrediction.cross)).toBeLessThan(10000)
}, 60000)
