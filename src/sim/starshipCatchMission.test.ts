import { expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { EARTH, TOWER } from '@/core/constants'
import { Q, DEG, V } from '@/core/math'
import { createGuidanceFrames } from '@/physics'
import { createSimulation } from './simulation'
import { quinticFlip } from '@/guidance/landingFlip'
import { STARSHIP_SPEC, starshipCatchConfig } from '@/vehicle/starship'

for (const dryMass of [120000, 100000, 150000]) {
  it(`飞船默认EI真实翻转捕获，干重${dryMass / 1000}t`, () => {
    const sim = createSimulation({ ...starshipCatchConfig(), dryMass })
    const stages: unknown[] = [], switches: unknown[] = [], cycles: number[] = [], iterations: number[] = []
    let previousPhase = '', previousCount = 0, flipStart = NaN, ended = false, prediction: unknown
    let profileStart = NaN, duration = 5
    let maxPinHeightError = 0
    let catchAttitude: { step: number; roll: number; flaps?: readonly number[] } | undefined
    let flipQ: typeof sim.state.q | undefined, flipUp: typeof sim.state.r | undefined, nextSample = Infinity
    const burn: unknown[] = []
    const snapshot = () => ({ t: sim.state.t, phase: sim.state.phase, h: sim.derived.altitude,
      speed: sim.derived.groundSpeed, vertical: sim.derived.verticalSpeed,
      horizontal: Math.hypot(sim.derived.enuVelocity.x, sim.derived.enuVelocity.y),
      position: sim.derived.enuPosition, velocity: sim.derived.enuVelocity,
      errorDeg: Q.angle(Q.error(sim.state.q, sim.command.qCmd)) / DEG,
      mProp: sim.state.mProp, mRcs: sim.state.mRcs, count: sim.command.engineCount,
      throttle: sim.command.throttle, saturated: sim.command.debug.saturated })
    const start = performance.now()
    while (!sim.stopReason && sim.state.t < 2400) {
      const prev = sim.state, frame = sim.derived.targetEnuFrame!
      sim.step()
      if (sim.state.phase === 'CATCH') {
        if (prev.phase !== 'CATCH') {
          const north = V.normalize(V.rejectFrom(V.create(0, 1), frame.nose))
          catchAttitude = {
            step: Q.angle(Q.error(prev.q, sim.state.q)) / DEG,
            roll: Math.atan2(Math.abs(V.dot(frame.nose, V.cross(north, frame.belly))), Math.abs(V.dot(north, frame.belly))) / DEG,
            flaps: sim.actuator.flapActual,
          }
        }
        const pinHeight = sim.derived.enuPosition.z + TOWER.catchPlaneHeight + STARSHIP_SPEC.catchPinHeight!
        maxPinHeightError = Math.max(maxPinHeightError, Math.abs(pinHeight - sim.catchMechanism!.carriageHeight))
      }
      const p = sim.command.debug.flipPrediction
      if (p && p !== prediction && p.iterations > 0) { cycles.push(p.elapsedMs); iterations.push(p.iterations); prediction = p }
      if (sim.state.phase !== previousPhase) {
        stages.push(snapshot()); previousPhase = sim.state.phase
        if (sim.state.phase === 'LANDING_FLIP') { flipStart = sim.state.t; flipQ = sim.state.q; flipUp = V.normalize(sim.state.r); nextSample = flipStart }
      }
      if (sim.command.engineCount !== previousCount) {
        if (sim.command.engineCount === 3 && sim.state.phase === 'LANDING_FLIP') {
          profileStart = sim.state.t; duration = sim.command.debug.flipPrediction!.duration
          flipQ = sim.state.q; flipUp = createGuidanceFrames().localUp!(sim.state.r)
        }
        switches.push(snapshot()); previousCount = sim.command.engineCount
      }
      if (!ended && sim.state.t >= profileStart + duration) { stages.push({ flipEnd: snapshot(), profileError: Q.angle(Q.error(sim.state.q, quinticFlip(flipQ!, flipUp!, duration, duration).q)) / DEG }); ended = true }
      if (sim.state.t >= nextSample) { burn.push({ ...snapshot(), q: sim.state.q, qCmd: sim.command.qCmd, w: sim.state.w }); nextSample = sim.state.t + 1 }
    }
    cycles.sort((a, b) => a - b)
    const report = { dryMass, duration, flipPlan: prediction, burn, wallMs: performance.now() - start, stages, switches, catchAttitude,
      final: snapshot(), outcome: sim.outcome, stop: sim.stopReason, failure: sim.failureNote,
      performance: { count: cycles.length, p50: cycles[Math.floor(cycles.length * .5)],
        p95: cycles[Math.floor(cycles.length * .95)], max: cycles.at(-1), iterations } }
    if (process.env.FLIP_TUNE) writeFileSync(`.superpowers/sdd/13-starship-tower-catch/task-8-round${process.env.FLIP_TUNE}-${dryMass}.json`, JSON.stringify(report, null, 2))
    if (process.env.ATTITUDE_DIAGNOSTICS) console.log(JSON.stringify({ dryMass, catchAttitude, rcsKg: sim.state.mRcs, propellantKg: sim.state.mProp }))
    expect(sim.outcome?.verdict).toBe('CAUGHT')
    expect(sim.stopReason).toBe('CATCH')
    expect(catchAttitude!.step).toBeLessThan(1.5)
    expect(catchAttitude!.roll).toBeLessThan(.5)
    expect(catchAttitude!.flaps).toEqual([0, 0, 0, 0])
    expect(maxPinHeightError).toBeLessThan(1e-8)
    const catchEvent = sim.telemetry.events().find(event => event.phase === 'CATCH')!
    expect(sim.state.t - catchEvent.t).toBeCloseTo(2, 3)
    expect(sim.derived.enuPosition.z).toBeCloseTo(-0.8, 8)
    expect(sim.derived.groundSpeed).toBeCloseTo(0, 8)
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.actuator.throttleActual).toBe(0)
    expect(V.length(V.sub(Q.rotate(sim.state.q, sim.state.w), V.create(0, 0, EARTH.rotationRate)))).toBeLessThan(1e-8)
    expect(sim.state.mProp).toBeGreaterThan(0)
    expect(sim.state.mRcs).toBeGreaterThan(0)
    expect(sim.telemetry.events().some(e => ['LIFTOFF', 'BOOSTBACK', 'ENTRY_BURN', 'LEG_DEPLOY'].includes(e.phase))).toBe(false)
  }, 60000)
}
