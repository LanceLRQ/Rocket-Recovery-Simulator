import { describe, expect, it } from 'vitest'
import { DEG, V } from '@/core/math'
import { CORN_RANCH_LZ } from '@/core/sites'
import { createEnvironmentModel, createGuidanceFrames, createInitialState, deriveState } from '@/physics'
import { createActuatorState } from '@/vehicle/actuators'
import { newShepardConfig, NEW_SHEPARD_SPEC } from '@/vehicle/newShepard'
import { createSuborbitalLanding } from './suborbitalLanding'

const config = newShepardConfig()
const env = createEnvironmentModel(config)
const site = CORN_RANCH_LZ
const guidance = createSuborbitalLanding({ config, env, frames: createGuidanceFrames(), targetSite: site })
const state = { ...createInitialState(config), phase: 'LANDING_BURN' as const }
const base = deriveState(state, createActuatorState(NEW_SHEPARD_SPEC), config, site)

describe('新谢泼德单机着陆制导', () => {
  it('按下降率反推点火高度，给延迟与末段缓降留出距离', () => {
    const slow = { ...base, mass: 12_000, verticalSpeed: -95, terminalHeight: 1100 }
    const altitude = guidance.ignitionAltitude(slow)
    expect(altitude).toBeGreaterThanOrEqual(1000)
    expect(altitude).toBeLessThanOrEqual(1400)
    expect(guidance.ignitionAltitude({ ...slow, verticalSpeed: -260 })).toBeGreaterThan(altitude)
    expect(guidance.ignitionAltitude({ ...slow, verticalSpeed: 1 })).toBeNaN()
  })

  it('保持单机连续节流，限制倾角并在末段跟踪对中速度', () => {
    const approach = guidance.compute(state, { ...base, mass: 11_000, terminalHeight: 300,
      enuPosition: V.create(50, -70, 300), enuVelocity: V.create(12, -8, -62), verticalSpeed: -62 })
    expect(approach.engineCount).toBe(1)
    expect(approach.throttle).toBeGreaterThanOrEqual(0.18)
    expect(approach.throttle).toBeLessThanOrEqual(1)
    expect(V.angleBetween(approach.aCmd, V.create(0, 0, 1))).toBeLessThanOrEqual(14 * DEG + 1e-9)
    expect(approach.aCmd.x).toBeLessThan(0)
    expect(approach.aCmd.y).toBeGreaterThan(0)
    const final = { ...base, mass: 10_100, altitude: 1120, enuPosition: V.zero(), enuVelocity: V.create(0, 0, -1.8),
      terminalHeight: 0, verticalSpeed: -1.8 }
    expect(guidance.compute(state, final).throttle).toBeCloseTo(0.24, 2)
    expect(guidance.compute(state, { ...final, verticalSpeed: -1, enuVelocity: V.create(0, 0, -1) }).throttle)
      .toBeLessThan(guidance.compute(state, final).throttle)
    expect(guidance.compute(state, { ...final, verticalSpeed: -3, enuVelocity: V.create(0, 0, -3) }).throttle)
      .toBeGreaterThan(guidance.compute(state, final).throttle)
  })
})
