import { describe, expect, it } from 'vitest'
import { createSimulation } from './simulation'
import { starshipCatchConfig } from '@/vehicle/starship'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { TIMING, G0 } from '@/core/constants'
import { deriveState, computeForceMoment } from '@/physics/rigidbody'
import { gravityAcceleration } from '@/physics/gravity'
import { V } from '@/core/math'
import { targetSiteFor } from '@/core/sites'
import { windAt } from '@/physics/atmosphere'
import { stagnationHeatFlux } from '@/physics/heating'
import { airRelativeVelocity, altitudeOf, localUp } from '@/physics/frames'

describe('飞船热环境遥测', () => {
  it('热流取含风空速，过载取非引力合力模而非轴向分量', () => {
    const cfg = { ...starshipCatchConfig(), windEnabled: true, windSpeed: 30 }
    const sim = createSimulation(cfg)
    const state = { ...sim.state, r: V.scale(V.normalize(sim.state.r), V.length(sim.state.r) - 50000) }
    const derived = deriveState(state, sim.actuator, cfg, targetSiteFor(cfg))
    const w = windAt(altitudeOf(state.r), cfg)
    const up = localUp(state.r)
    const east = V.normalize(V.cross({ x: 0, y: 0, z: 1 }, up))
    const north = V.cross(up, east)
    const wind = V.add(V.add(V.scale(east, w.x), V.scale(north, w.y)), V.scale(up, w.z))
    expect(derived.heatFlux).toBe(stagnationHeatFlux(derived.airDensity, V.length(airRelativeVelocity(state.r, state.v, wind))))
    const force = computeForceMoment(state, sim.actuator, cfg).force
    const nonGravity = V.sub(force, V.scale(gravityAcceleration(state.r, cfg.j2Enabled), derived.mass))
    expect(derived.gLoad).toBeCloseTo(V.length(nonGravity) / derived.mass / G0, 12)
    expect(derived.gLoad).toBeGreaterThan(Math.abs(derived.axialAccel))
  })
  it('物理真值与注入环境共用密度倍率，默认与缺省保持一致', () => {
    const config = starshipCatchConfig()
    const sim = createSimulation(config)
    const baseline = deriveState(sim.state, sim.actuator, config, targetSiteFor(config))
    const legacy = { ...config }
    delete legacy.atmosphereDensityScale
    expect(deriveState(sim.state, sim.actuator, legacy, targetSiteFor(legacy))).toEqual(baseline)
    for (const scale of [0.9, 1.1]) {
      const cfg = { ...config, atmosphereDensityScale: scale }
      const scaled = deriveState(sim.state, sim.actuator, cfg, targetSiteFor(cfg))
      expect(scaled.airDensity).toBe(baseline.airDensity * scale)
      expect(scaled.dynamicPressure / baseline.dynamicPressure).toBeCloseTo(scale, 14)
      expect(scaled.heatFlux! / baseline.heatFlux!).toBeCloseTo(Math.sqrt(scale), 14)
    }
  })
  it('每个物理 dt 梯形积分，遥测保留热载快照，重跑与切任务归零', () => {
    const sim = createSimulation(starshipCatchConfig())
    expect(sim.derived.heatLoad).toBe(0)
    let expected = 0
    for (let i = 0; i < 40; i++) {
      const before = sim.derived.heatFlux!
      sim.step()
      expected += (before + sim.derived.heatFlux!) * 0.5 * TIMING.physicsDt
      expect(sim.derived.heatLoad).toBe(expected)
    }
    const sample = sim.telemetry.samples()[0]!
    const recorded = sample.derived.heatLoad
    expect(recorded).toBeGreaterThan(0)
    sim.stepBy(0.1)
    expect(sample.derived.heatLoad).toBe(recorded)
    sim.reset()
    expect(sim.derived.heatLoad).toBe(0)
    sim.reset(defaultSimConfig())
    expect(sim.derived.heatFlux).toBeUndefined()
    sim.reset(starshipCatchConfig())
    expect(sim.derived.heatLoad).toBe(0)
  })
})
