import { expect, it } from 'vitest'
import { TIMING } from '@/core/constants'
import { Q, V } from '@/core/math'
import { createSimulation } from '@/sim/simulation'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { RenderPose } from './render/interpolation'

it('位置、速度按余量线性插值，姿态与两个 ENU 标架沿最短球面弧旋转', () => {
  const sim = createSimulation(defaultSimConfig())
  const identity = { nose: V.create(1), belly: V.create(0, 0, 1), up: V.create(0, 0, 1) }
  const rotated = { nose: V.create(0, 1), belly: V.create(0, 0, 1), up: V.create(0, 1) }
  const start = { state: { ...sim.state, q: Q.identity() }, derived: {
    ...sim.derived, enuPosition: V.zero(), enuVelocity: V.zero(), localEnuFrame: identity, targetEnuFrame: rotated,
  }, alpha: 0.5 }
  const angle = Math.PI / 4
  const state = { ...sim.state, t: TIMING.physicsDt, q: Q.fromAxisAngle(V.create(0, 0, 1), -3 * Math.PI / 2) }
  const derived = { ...sim.derived, groundSpeed: 100, enuPosition: V.create(0.5, 0.25), enuVelocity: V.create(100, 50),
    localEnuFrame: rotated, targetEnuFrame: identity }
  const pose = new RenderPose()
  const original = structuredClone({ start, state, derived })
  pose.sample(state, derived, start)
  expect(pose.state.t).toBe(TIMING.physicsDt / 2)
  expect(pose.derived.enuPosition).toMatchObject(V.create(0.25, 0.125))
  expect(pose.derived.enuVelocity).toMatchObject(V.create(50, 25))
  expect(Q.angle(pose.state.q)).toBeCloseTo(angle, 12)
  for (const frame of [pose.derived.localEnuFrame!, pose.derived.targetEnuFrame!]) {
    expect(frame.nose.x).toBeCloseTo(Math.cos(angle), 12)
    expect(frame.nose.y).toBeCloseTo(Math.sin(angle), 12)
    expect(frame.belly.z).toBeCloseTo(1, 12)
    expect(frame.up.z).toBeCloseTo(Math.cos(angle), 12)
    expect(frame.up.y).toBeCloseTo(Math.sin(angle), 12)
  }
  pose.sample(state, derived, { ...start, alpha: 0.75 })
  expect(pose.derived.enuPosition.x).toBe(0.375)
  expect(pose.derived.localEnuFrame!.nose.y).toBeCloseTo(Math.sin(3 * Math.PI / 8), 12)
  expect(pose.derived.targetEnuFrame!.nose.y).toBeCloseTo(Math.sin(Math.PI / 8), 12)
  expect({ start, state, derived }).toEqual(original)

  const jumped = { ...derived, enuPosition: V.create(500) }
  pose.sample(state, jumped, start)
  expect(pose.derived).toBe(jumped)
})

it('切阶段、暂停、单步及重置时立即回到物理步当前状态', () => {
  const sim = createSimulation(defaultSimConfig())
  const dt = TIMING.physicsDt
  expect(sim.renderInterpolation).toBeNull()
  const initial = sim.state.phase
  do sim.advance(dt)
  while (sim.state.phase === initial && sim.state.t < 1)
  expect(sim.state.phase).not.toBe(initial)
  expect(sim.renderInterpolation).toBeNull()
  const fromState = sim.state
  const fromDerived = sim.derived
  sim.advance(1.25 * dt)
  expect(sim.renderInterpolation!.state).toBe(fromState)
  expect(sim.renderInterpolation!.derived).toBe(fromDerived)
  expect(sim.renderInterpolation!.alpha).toBeCloseTo(0.25, 12)
  sim.advance(dt / 4)
  expect(sim.renderInterpolation!.alpha).toBeCloseTo(0.5, 12)
  sim.setPaused(true)
  sim.setPaused(false)
  expect(sim.renderInterpolation).toBeNull()
  sim.advance(dt)
  sim.stepBy(dt)
  expect(sim.renderInterpolation).toBeNull()
  sim.advance(dt)
  sim.reset()
  expect(sim.renderInterpolation).toBeNull()
})
