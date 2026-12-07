import { HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import { getHo3Terrain } from '@/core/asteroid/polyhedronTerrain'
import type {
  AsteroidActuatorState, AsteroidBodyState, AsteroidSimConfig, ProbeDerivedState, ProbePhysicalSpec, ProbeState,
} from '@/core/asteroid/types'
import { Q, V } from '@/core/math'
import { asteroidGravityInertial, solarRadiationPressureInertial } from './gravitySrp'
import { samplerContact, vehicleClearances } from './surfaceContact'
import {
  addQuaternion, angularAcceleration, computeAsteroidKinematics, meanQuaternion, meanVector, siteKinematicsInertial, tumbleStages,
} from './tumblingBody'

function environment(state: ProbeState, config: AsteroidSimConfig, spec: ProbePhysicalSpec) {
  const mass = config.dryMassKg + Math.max(0, state.mProp) + state.sampleMassG / 1000
  const gravity = asteroidGravityInertial(state.r, state.asteroidQ)
  const srp = config.srpEnabled ? solarRadiationPressureInertial(state.r, mass, HO3_PHYSICAL.sunDirectionInertial,
    spec.solarAreaM2, spec.cr, config.srpScale, getHo3Terrain().mesh.maxRadiusM) : V.zero()
  return { mass, gravity, srp }
}

export function stepSpacecraft(
  state: ProbeState, actuator: AsteroidActuatorState, config: AsteroidSimConfig, spec: ProbePhysicalSpec, dt: number,
): ProbeState {
  const asteroid = { q: state.asteroidQ, omegaBody: state.asteroidOmegaBody }
  const orbit = tumbleStages(asteroid, dt)
  const contactRange = getHo3Terrain().mesh.maxRadiusM + spec.boomLengthM
  // 按本步可用推进剂缩放推力脉冲与消耗，避免跨越耗尽点时虚增冲量。
  const thrustFraction = state.mProp <= 0 ? 0 : actuator.massFlowKgS > 0
    ? Math.min(1, state.mProp / (actuator.massFlowKgS * dt)) : 1
  const thrust = V.scale(actuator.thrustBodyN, thrustFraction)
  const torque = V.scale(actuator.torqueBodyNm, thrustFraction)
  const slope = (s: ProbeState) => {
    const { mass, gravity, srp } = environment(s, config, spec)
    const contact = V.lengthSq(s.r) <= contactRange ** 2 ? samplerContact(s, config, spec) : null
    const force = Q.rotate(s.q, thrust)
    return {
      dr: s.v,
      dv: V.add(V.add(gravity, srp), V.scale(contact ? V.add(force, contact.force) : force, 1 / mass)),
      dq: Q.derivative(s.q, s.w),
      dw: angularAcceleration(s.w, spec.inertia, contact ? V.add(torque, contact.torque) : torque),
      ds: contact?.sampleRateGs ?? 0,
    }
  }
  const advance = (k: ReturnType<typeof slope>, h: number, ast: AsteroidBodyState): ProbeState => ({
    ...state, t: state.t + h, r: V.add(state.r, V.scale(k.dr, h)), v: V.add(state.v, V.scale(k.dv, h)),
    q: addQuaternion(state.q, k.dq, h), w: V.add(state.w, V.scale(k.dw, h)),
    mProp: Math.max(0, state.mProp - actuator.massFlowKgS * thrustFraction * h),
    sampleMassG: state.sampleMassG + k.ds * h, asteroidQ: ast.q, asteroidOmegaBody: ast.omegaBody,
  })
  const a = slope(state)
  const b = slope(advance(a, dt / 2, orbit.s2))
  const c = slope(advance(b, dt / 2, orbit.s3))
  const d = slope(advance(c, dt, orbit.s4))
  const next = advance({
    dr: meanVector(a.dr, b.dr, c.dr, d.dr), dv: meanVector(a.dv, b.dv, c.dv, d.dv),
    dq: meanQuaternion(a.dq, b.dq, c.dq, d.dq), dw: meanVector(a.dw, b.dw, c.dw, d.dw),
    ds: (a.ds + 2 * b.ds + 2 * c.ds + d.ds) / 6,
  }, dt, orbit.next)
  return { ...next, q: Q.normalize(next.q) }
}

export function deriveProbeState(state: ProbeState, config: AsteroidSimConfig, spec: ProbePhysicalSpec): ProbeDerivedState {
  const ast = { q: state.asteroidQ, omegaBody: state.asteroidOmegaBody }
  const asteroid = computeAsteroidKinematics(ast)
  const site = siteKinematicsInertial(ast)
  const surfaceRelVelocityInertial = V.sub(state.v, V.cross(asteroid.omegaInertial, state.r))
  const radialSpeedMs = V.dot(surfaceRelVelocityInertial, site.normal)
  const lateralSlipMs = V.length(V.sub(surfaceRelVelocityInertial, V.scale(site.normal, radialSpeedMs)))
  const terrain = getHo3Terrain()
  const origin = Q.rotateInverse(ast.q, state.r)
  // 可转向下视激光束始终指向星体质心；退化到质心时以有符号距离判定穿入。
  const surfaceAltitudeM = terrain.raycast(origin, V.negate(origin))?.distance ?? terrain.signedDistance(origin).signedDistance
  const { wing, bus, gimbal } = vehicleClearances(state)
  const contact = samplerContact(state, config, spec)
  const { gravity, srp, mass } = environment(state, config, spec)
  return {
    rangeToComM: V.length(state.r), surfaceAltitudeM, samplerClearanceM: contact.clearance,
    solarArrayMinClearanceM: wing, busMinClearanceM: bus, inertialSpeedMs: V.length(state.v),
    surfaceRelVelocityInertial, radialSpeedMs, lateralSlipMs, tipNormalSpeedMs: contact.tipNormalSpeedMs,
    tipSlipMs: contact.tipSlipMs, sitePosInertial: site.position, siteNormalInertial: site.normal,
    tiltAngleRad: contact.tiltAngleRad, solarPhaseDeg: V.angleBetween(state.r, HO3_PHYSICAL.sunDirectionInertial) * 180 / Math.PI,
    solarArrayGimbalRad: gimbal, massKg: mass, contactForceN: contact.forceN,
    boomCompressionM: contact.boomCompressionM, sampleMassG: state.sampleMassG,
    gravityAccelInertial: gravity, srpAccelInertial: srp, gravityAccelMs2: V.length(gravity), srpAccelMs2: V.length(srp),
    asteroid,
  }
}
