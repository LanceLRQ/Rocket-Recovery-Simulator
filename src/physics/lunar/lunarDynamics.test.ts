import { describe, expect, it } from 'vitest'
import { G0 } from '@/core/constants'
import { LUNAR_GRAVITY, LUNAR_LANDER, LUNAR_MAIN_ENGINE } from '@/core/lunar/lunarConstants'
import { Q, V } from '@/core/math'
import { createFlatPadTerrain } from '@/core/terrain'
import { lunarTerminalOutcome } from '@/vehicle/lunarStateMachine'
import { createInitialLunarState, integrateLunarDynamics } from './lunarDynamics'
import { lunarContactForces } from './landerContact'

const terrain = createFlatPadTerrain()
const dt = 1 / 200

describe('嫦娥四号动力学', () => {
  it('主发满足节流滞后与真空比冲，并产生独立的三轴姿控响应', () => {
    const state = createInitialLunarState(terrain, 120, 200)
    const next = integrateLunarDynamics(state,
      { thrustN: 8000, attitude: Q.fromEuler(0.25, 0.2, -0.15), cutoff: false }, terrain, dt, dt)
    const thrust = 7500 + (state.thrustN - 7500) * Math.exp(-dt / 0.08)
    expect(next.thrustN).toBeCloseTo(thrust, 12)
    expect(state.propellantKg - next.propellantKg).toBeGreaterThan(thrust / (G0 * 310) * dt)
    expect(next.rcsTorqueNm.x).toBeLessThan(0)
    expect(next.rcsTorqueNm.y).toBeGreaterThan(0)
    expect(next.rcsTorqueNm.z).toBeGreaterThan(0)
    expect(Q.norm(next.attitude)).toBeCloseTo(1, 15)
  })

  it('γ 门直接关断残余推力并按月球重力自由落体', () => {
    const initial = createInitialLunarState(terrain, 100, 4)
    const next = integrateLunarDynamics(initial,
      { thrustN: LUNAR_MAIN_ENGINE.maxN, attitude: Q.identity(), cutoff: false }, terrain, dt, dt)
    expect(next.gammaLatched).toBe(true)
    expect(next.thrustN).toBe(0)
    expect(next.propellantKg).toBe(initial.propellantKg)
    expect(next.velocity.z - initial.velocity.z).toBeCloseTo(-LUNAR_GRAVITY * dt, 5)
  })

  it('触地先后由四腿空间位置决定，压溃行程不可逆，摩擦受库仑上限约束', () => {
    const initial = { ...createInitialLunarState(terrain, 100, 1.09), velocity: V.create(0.8, 0, -2),
      attitude: Q.fromEuler(0, 0.08, 0.08) }
    const contact = lunarContactForces(initial, terrain)
    const engaged = contact.legs.filter(leg => leg.engaged)
    expect(engaged.length).toBeGreaterThan(0)
    expect(engaged.length).toBeLessThan(4)
    expect(engaged.some(leg => leg.plasticM > 0)).toBe(true)
    expect(contact.force.x).toBeLessThan(0)
    expect(Math.abs(contact.force.x)).toBeLessThanOrEqual(0.7 * contact.force.z)
    expect(V.length(contact.torqueBody)).toBeGreaterThan(0)
    const rebound = lunarContactForces({ ...initial, legs: contact.legs, position: V.create(0, 0, 1.5),
      velocity: V.create(0, 0, 0.2) }, terrain)
    expect(rebound.legs.every(leg => !leg.engaged)).toBe(true)
    expect(rebound.legs.map(leg => leg.compressionM)).toEqual(contact.legs.map(leg => leg.plasticM))
  })

  it('区分撞喷管、倾翻、推进剂耗尽、硬着陆和足够时间静置', () => {
    const state = createInitialLunarState(terrain, 100, 1.13)
    const touchdown = { t: 20, horizontalSpeed: 0.1, verticalSpeed: 3.1 }
    const resting = { ...state, t: 23.5, touchdown, stableForS: 3, gammaLatched: true }
    expect(lunarTerminalOutcome(resting)).toBe('SAFE_TOUCHDOWN')
    expect(lunarTerminalOutcome({ ...resting, stableForS: 2.995 })).toBeUndefined()
    expect(lunarTerminalOutcome({ ...resting, nozzleClearanceM: 0 })).toBe('NOZZLE_STRIKE')
    expect(lunarTerminalOutcome({ ...resting, attitude: Q.fromEuler(0, 0.3, 0) })).toBe('TIP_OVER')
    expect(lunarTerminalOutcome({ ...resting, legs: resting.legs.map(leg =>
      ({ ...leg, maxCompressionM: LUNAR_LANDER.legStrokeM + 0.001 })) })).toBe('HARD_LANDING')
    expect(lunarTerminalOutcome({ ...state, propellantKg: 0 })).toBe('PROPELLANT_EXHAUSTED')
  })
})
