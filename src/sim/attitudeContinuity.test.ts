import { expect, it } from 'vitest'
import { EARTH, TIMING } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
import { enuFrameToThreeQuaternion } from '@/render/adapters'
import { RenderPose } from '@/render/interpolation'
import { loadVehicleModel } from '@/render/vehicleLoader'
import type { Quat } from '@/types'
import { MISSIONS, missionConfig } from '@/vehicle/missions'
import { createSimulation } from './simulation'

function angleDeg(a: Quat, b: Quat): number {
  const delta = Q.multiply(Q.conjugate(a), b)
  return 2 * Math.atan2(V.length(delta), Math.abs(delta.w)) / DEG
}

it.each(MISSIONS)('%s 全程 5 ms 姿态连续', async mission => {
  const config = missionConfig(mission)
  const sim = createSimulation(config)
  const model = await loadVehicleModel(config.vehicle, undefined, config.variantId)
  const pose = new RenderPose()
  const dt = TIMING.physicsDt
  const tower = config.recoveryMode === 'TOWER_CATCH'
  const render = (frameDt: number) => {
    model.update(pose.state, pose.derived, sim.actuator, frameDt, sim.netCatchMechanism)
    return model.getBodyQuaternion()
  }
  pose.sample(sim.state, sim.derived, null)
  const lastRender = render(0).clone()
  const midRender = lastRender.clone()
  const lastTarget = enuFrameToThreeQuaternion(sim.derived.targetEnuFrame!)
  const target = lastTarget.clone()
  const initialBasisGap = angleDeg(lastTarget, enuFrameToThreeQuaternion(sim.derived.localEnuFrame!))
  let maxPhysics = { deg: 0, t: 0, phase: '' }
  let maxRender = { ...maxPhysics }, maxRenderExcess = { ...maxPhysics }, maxInterpolationExcess = { ...maxPhysics }
  let firstTargetStep = 0, maxTargetExcess = 0
  let netLockExcess = 0
  let maxFlapStep = 0
  let capture: { t: number; physics: number; render: number; rollError?: number; flaps?: number[] } | undefined
  const transitions: Record<string, { t: number; physics: number; render: number }> = {}

  while (sim.stopReason === null && sim.state.t < 2400) {
    const state = sim.state, derived = sim.derived, flaps = sim.actuator.flapActual
    sim.step()
    const { t, phase } = sim.state
    const expected = dt * Math.max(V.length(state.w), V.length(sim.state.w)) / DEG
    const physics = angleDeg(state.q, sim.state.q)
    const excess = physics - expected
    // 渲染姿态还包含地球自转和当地 ENU 随位置变化的基底转动。
    const frameMotion = dt * (EARTH.rotationRate + 2 * Math.max(derived.groundSpeed, sim.derived.groundSpeed) / EARTH.polarRadius) / DEG
    if (excess > maxPhysics.deg) maxPhysics = { deg: excess, t, phase }
    enuFrameToThreeQuaternion(sim.derived.targetEnuFrame!, target)
    const targetStep = angleDeg(lastTarget, target)
    if (state.t === 0) firstTargetStep = targetStep
    maxTargetExcess = Math.max(maxTargetExcess, targetStep - expected - frameMotion)
    lastTarget.copy(target)
    if (sim.stopReason === 'CATCH' && config.recoveryMode === 'NET_CATCH') netLockExcess = excess
    if (flaps) {
      const nextFlaps = sim.actuator.flapActual!
      for (let i = 0; i < flaps.length; i++) maxFlapStep = Math.max(maxFlapStep, Math.abs(nextFlaps[i]! - flaps[i]!) / DEG)
    }

    const interpolate = phase === state.phase && sim.stopReason === null
    if (interpolate) {
      pose.sample(sim.state, sim.derived, { state, derived, alpha: .5 })
      midRender.copy(render(dt / 2))
    }
    pose.sample(sim.state, sim.derived, null)
    const actual = render(interpolate ? dt / 2 : dt)
    const renderStep = angleDeg(lastRender, actual)
    if (!Number.isFinite(physics + renderStep + targetStep)) throw new Error(`T+${t}s ${phase} 姿态非有限`)
    if (interpolate) {
      const excess = Math.max(angleDeg(lastRender, midRender), angleDeg(midRender, actual)) - (expected + frameMotion) / 2
      if (excess > maxInterpolationExcess.deg) maxInterpolationExcess = { deg: excess, t, phase }
    }
    lastRender.copy(actual)
    if (renderStep > maxRender.deg) maxRender = { deg: renderStep, t, phase }
    const renderExcess = renderStep - expected - frameMotion
    if (renderExcess > maxRenderExcess.deg) maxRenderExcess = { deg: renderExcess, t, phase }
    if (phase !== state.phase) {
      transitions[phase] = { t, physics, render: renderStep }
      if (phase === 'CATCH') {
        const { nose, belly } = derived.targetEnuFrame!
        const north = V.normalize(V.rejectFrom(V.create(0, 1), nose))
        const roll = Math.atan2(V.dot(nose, V.cross(north, belly)), V.dot(north, belly)) / DEG
        const spacing = tower ? 180 : 90
        const rollError = Math.abs(roll - spacing * Math.round(roll / spacing))
        capture = { t, physics, render: renderStep, rollError,
          flaps: sim.actuator.flapActual?.map(angle => angle / DEG) }
      }
    }
  }

  model.dispose()
  if (process.env.ATTITUDE_DIAGNOSTICS) console.log(JSON.stringify({ mission, verdict: sim.outcome?.verdict,
    stop: sim.stopReason, rcsKg: sim.state.mRcs, propellantKg: sim.state.mProp, initialBasisGap, firstTargetStep, maxPhysics,
    maxRender, maxRenderExcess, maxInterpolationExcess, maxTargetExcess, netLockExcess, maxFlapStep, capture, transitions }))
  expect(sim.stopReason).toBe(tower || config.recoveryMode === 'NET_CATCH' ? 'CATCH' : 'TOUCHDOWN')
  expect(maxPhysics.deg, JSON.stringify(maxPhysics)).toBeLessThan(.0001)
  expect(maxRenderExcess.deg, JSON.stringify(maxRenderExcess)).toBeLessThan(.01)
  expect(maxInterpolationExcess.deg, JSON.stringify(maxInterpolationExcess)).toBeLessThan(.01)
  expect(maxTargetExcess).toBeLessThan(.01)
  expect(firstTargetStep).toBeLessThan(.01)
  if (tower) {
    expect(capture!.physics).toBeLessThan(1.5)
    expect(capture!.rollError).toBeLessThan(.5)
  }
  if (mission === 'SHIP_CATCH') {
    expect(maxFlapStep).toBeLessThan(.100001)
    expect(capture!.flaps).toEqual([0, 0, 0, 0])
    expect(sim.actuator.flapActual).toEqual([0, 0, 0, 0])
  }
  if (mission === 'CZ10B_NET_CATCH') expect(netLockExcess).toBeLessThan(.00001)
}, 120_000)
