import { describe, expect, it } from 'vitest'
import { HO3_INITIAL_STATES, HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import { Q, V } from '@/core/math'
import { computeAsteroidKinematics, siteKinematicsInertial, stepTumblingBody } from './tumblingBody'

const initial = HO3_INITIAL_STATES.sampling34m
const body = { q: Q.normalize(initial.asteroidQ), omegaBody: initial.asteroidOmegaBody }

describe('HO3 自由翻滚', () => {
  it('2000 s 内守恒转动能和惯性角动量，长轴章动范围与实测基准一致', () => {
    let state = body
    const k0 = computeAsteroidKinematics(state)
    const inertia = V.fromArray(HO3_PHYSICAL.inertiaRatios)
    const initialL = Q.rotate(body.q, V.mulComponents(inertia, body.omegaBody))
    let energyError = 0, momentumError = 0, minAngle = Infinity, maxAngle = 0
    let minRate = Infinity, maxRate = 0
    for (let i = 0; i < 2000; i++) {
      state = stepTumblingBody(state, 1)
      const k = computeAsteroidKinematics(state)
      energyError = Math.max(energyError, Math.abs(k.kineticEnergy / k0.kineticEnergy - 1))
      const momentum = Q.rotate(state.q, V.mulComponents(inertia, state.omegaBody))
      momentumError = Math.max(momentumError, V.distance(momentum, initialL) / k0.angularMomentumNorm)
      minAngle = Math.min(minAngle, k.nutationAngleDeg)
      maxAngle = Math.max(maxAngle, k.nutationAngleDeg)
      minRate = Math.min(minRate, k.spinRateDegMin)
      maxRate = Math.max(maxRate, k.spinRateDegMin)
    }
    expect(energyError).toBeLessThan(1e-8)
    expect(momentumError).toBeLessThan(1e-8)
    expect(minAngle).toBeGreaterThan(58)
    expect(minAngle).toBeLessThan(60)
    expect(maxAngle).toBeGreaterThan(66)
    expect(maxAngle).toBeLessThan(68)
    expect(minRate).toBeGreaterThan(16.8)
    expect(maxRate).toBeLessThan(18.4)
  })

  it('靶点的位置与法向导数与中央差分一致', () => {
    const dt = 0.1
    const before = siteKinematicsInertial(stepTumblingBody(body, -dt))
    const now = siteKinematicsInertial(body)
    const after = siteKinematicsInertial(stepTumblingBody(body, dt))
    for (const [key, derivative] of [
      ['position', 'velocity'], ['velocity', 'acceleration'],
      ['normal', 'normalVelocity'], ['normalVelocity', 'normalAcceleration'],
    ] as const) {
      const numerical = V.scale(V.sub(after[key], before[key]), 0.5 / dt)
      expect(V.distance(numerical, now[derivative])).toBeLessThan(1e-8)
    }
  })
})
