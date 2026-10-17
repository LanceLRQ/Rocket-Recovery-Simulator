import { expect, it } from 'vitest'
import { bellyAttitude, bellySteering } from './bellyFlop'
import { DEG, Q, V } from '@/core/math'

import { createSimulation } from '@/sim/simulation'
import { starshipCatchConfig } from '@/vehicle/starship'
import { createEnvironmentModel, createGuidanceFrames } from '@/physics'
import { EARTH, STARBASE_SITES } from '@/core/constants'
import { createEntryPredictor } from './entryPredictor'
import { catchDivertPoint } from './catchLanding'

it('落点偏差沿鼻向时减小攻角，反向时增加攻角，偏置限于±10°', () => {
  expect(bellySteering(1000, 0, 0).alpha).toBeLessThan(Math.PI / 2)
  expect(bellySteering(-1000, 0, 0).alpha).toBeGreaterThan(Math.PI / 2)
  expect(bellySteering(1e9, 0, 0).alpha).toBeCloseTo(80 * DEG)
  expect(bellySteering(-1e9, 0, 0).alpha).toBeCloseTo(100 * DEG)
})
it('横程修正两侧符号相反，跨过侧向时倾侧保留连续表示', () => {
  expect(bellySteering(.01, .1, 0).bank).toBeGreaterThan(0)
  expect(bellySteering(.01, -.1, 0).bank).toBeLessThan(0)
  expect(Math.abs(bellySteering(-.001, .1, 1.5).bank - 1.5)).toBeLessThan(.1)
  expect(bellySteering(-.001, .1, 1.5).alpha).toBeLessThan(90 * DEG)
})
it('近竖直气流沿连续鼻向构造姿态，瓦面保持正z且实际攻角有符号', () => {
  const air = { x: 0, y: 0, z: -1 }, nose = { x: 1, y: 0, z: 0 }
  for (const alpha of [80, 90, 100]) {
    const q = bellyAttitude(air, nose, alpha * DEG)
    const bodyAir = Q.rotateInverse(q, air)
    expect(Math.atan2(bodyAir.z, bodyAir.x) / DEG).toBeCloseTo(alpha)
    expect(bodyAir.z).toBeGreaterThan(0)
    expect(V.length(Q.rotate(q, nose))).toBeCloseTo(1)
  }
})

it('同源预测的正负俯仰与侧向倾侧修正方向相反，真实转态影响末点', () => {
  const config = starshipCatchConfig(), sim = createSimulation(config), frames = createGuidanceFrames()
  const ctx = { config, frames, env: createEnvironmentModel(config), targetSite: STARBASE_SITES.catch }
  const r = frames.siteEciPosition!({ ...ctx.targetSite, elevation: 30000 }, 0)
  const up = frames.localUp!(r), nose = frames.enuVectorToEci({ x: 1, y: 0, z: 0 }, ctx.targetSite, 0)
  const v = V.add(V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, r), V.add(V.scale(nose, 100), V.scale(up, -200)))
  const state = { ...sim.state, r, v, t: 0, phase: 'BELLY_FLOP' as const }
  const predictor = createEntryPredictor(ctx, sim.derived.comOffset)
  const predict = (alpha: number, bank: number, transient = false) => {
    predictor.refresh(1, sim.derived.flapAngles!, 0, alpha * DEG)
    return predictor.predict(state, sim.derived.mass, 0, 0, true,
      { nose, bank: bank * DEG, ...(transient ? { initialAlpha: 60 * DEG, initialBank: 0, slew: DEG } : {}) })
  }
  const high = predictor.predict(state, sim.derived.mass, 0, 0, true, { nose, bank: 0 }, 2000)
  expect(frames.altitudeOf!(high.r)).toBeCloseTo(2000, 1)
  const zero = predict(90, 0), positive = predict(80, 0), negative = predict(100, 0)
  expect(V.dot(V.sub(positive.errorVector, zero.errorVector), nose)).toBeLessThan(0)
  expect(V.dot(V.sub(negative.errorVector, zero.errorVector), nose)).toBeGreaterThan(0)
  const left = predict(80, -90), right = predict(80, 90)
  const side = V.cross(V.normalize(V.sub(v, V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, r))), nose)
  expect(V.dot(V.sub(right.errorVector, left.errorVector), side)).toBeLessThan(0)
  expect(V.length(V.sub(predict(80, 90, true).r, right.r))).toBeGreaterThan(100)
})

it('默认EI真实闭环下落到翻转入口，落点和终端速度满足约束', () => {
  const sim = createSimulation(starshipCatchConfig())
  let maxStep = 0, maxTracking = 0, handoff = false, prior: ReturnType<typeof Q.clone> | undefined
  while (!sim.stopReason && sim.state.t < 2400 && ['HYPERSONIC_ENTRY', 'BELLY_FLOP'].includes(sim.state.phase)) {
    const before = sim.state.phase
    sim.step()
    if (before === 'HYPERSONIC_ENTRY' && sim.state.phase === 'BELLY_FLOP') handoff = true
    if (before === 'BELLY_FLOP') {
      maxTracking = Math.max(maxTracking, Q.angle(Q.error(sim.state.q, sim.command.qCmd)) / DEG)
      if (prior) maxStep = Math.max(maxStep, Q.angle(Q.error(sim.command.qCmd, prior)) / DEG)
      prior = Q.clone(sim.command.qCmd)
      expect(sim.command.engineCount).toBe(0)
      expect(sim.command.throttle).toBe(0)
    }
  }
  expect(handoff).toBe(true)
  expect(sim.stopReason).toBeNull()
  expect(sim.state.phase).toBe('LANDING_FLIP')
  expect(V.length(sim.derived.bodyAirflow!)).toBeGreaterThanOrEqual(60)
  expect(V.length(sim.derived.bodyAirflow!)).toBeLessThanOrEqual(90)
  expect(sim.state.mProp).toBe(20000)
  expect(sim.state.mRcs).toBeGreaterThan(1000)
  expect(sim.state.t).toBeGreaterThan(17 * 60 * .8)
  expect(sim.state.t).toBeLessThan(17 * 60 * 1.2)
  expect(maxTracking).toBeLessThan(5)
  expect(maxStep).toBeLessThan(3)
  expect(sim.command.debug.impactPointError).toBeLessThanOrEqual(100)
  const offset = V.sub(sim.derived.enuPosition, catchDivertPoint(sim.config.catchDivertOffset))
  expect(Math.hypot(offset.x, offset.y)).toBeLessThanOrEqual(100)
}, 60000)
