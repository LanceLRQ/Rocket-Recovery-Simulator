import { MOON_BODY } from '@/core/bodies'
import { G0 } from '@/core/constants'
import { LUNAR_FULL_DESCENT, LUNAR_GRAVITY, LUNAR_LANDER, LUNAR_LIMITS, LUNAR_MAIN_ENGINE, LUNAR_RCS } from '@/core/lunar/lunarConstants'
import { moonGravity, moonSphericalAltitudeM } from '@/core/lunar/moonGeometry'
import type { LunarCommand, LunarState } from '@/core/lunar/types'
import { Q, V, clamp } from '@/core/math'
import type { TerrainField } from '@/core/terrain'
import type { Vec3 } from '@/types'
import { createLunarLegs, lunarContactForces, lunarNozzleClearance } from './landerContact'
import { lunarNadirRange } from './sensorSimulation'

const UP = V.create(0, 0, 1)

export function lunarTiltRad(state: Pick<LunarState, 'attitude'>, localUp?: Vec3): number {
  const thrustAxis = Q.rotate(state.attitude, UP)
  return Math.acos(clamp(localUp ? V.dot(thrustAxis, localUp) : thrustAxis.z, -1, 1))
}

export function createInitialLunarState(terrain: TerrainField, propellantKg: number, heightM: number): LunarState {
  const clearance = heightM + LUNAR_LANDER.footpadZ + LUNAR_LANDER.nozzleClearanceM
  return {
    t: 0, phase: 'APPROACH_DESCENT', position: V.create(0, 0, terrain.heightAt(0, 0) + heightM),
    velocity: V.create(0, 0, -14.5), attitude: Q.identity(), angularVelocity: V.zero(),
    propellantKg, thrustN: (LUNAR_LANDER.dryMassKg + propellantKg) * LUNAR_GRAVITY, rcsTorqueNm: V.zero(),
    gammaLatched: false, legs: createLunarLegs(), stableForS: 0,
    nozzleClearanceM: clearance, minNozzleClearanceM: clearance,
  }
}

export function createInitialFullDescentState(
  propellantKg: number, entry: Pick<LunarState, 'position' | 'velocity' | 'attitude' | 'thrustN'>,
): LunarState {
  const clearance = moonSphericalAltitudeM(entry.position) + LUNAR_LANDER.footpadZ + LUNAR_LANDER.nozzleClearanceM
  return {
    ...entry, t: 0, phase: 'MAIN_BRAKING', angularVelocity: V.zero(), propellantKg, rcsTorqueNm: V.zero(),
    gammaLatched: false, legs: createLunarLegs(), stableForS: 0,
    nozzleClearanceM: clearance, minNozzleClearanceM: clearance,
  }
}

export function fullDescentAltitudeM(position: Vec3, terrain: TerrainField): number {
  const spherical = moonSphericalAltitudeM(position)
  const h = clamp((LUNAR_FULL_DESCENT.fineTerrainAltitudeM - spherical) / 500, 0, 1)
  if (h === 0) return spherical
  const distance = Math.hypot(position.x, position.y)
  const d = clamp((LUNAR_FULL_DESCENT.fineTerrainRadiusM - distance) / 500, 0, 1)
  if (d === 0) return spherical
  const local = lunarNadirRange(position, terrain)
  if (h === 1 && d === 1) return local
  const weight = h * h * (3 - 2 * h) * d * d * (3 - 2 * d)
  return spherical + weight * (local - spherical)
}

/** Fourth-order central gravity step. Attitude, RCS torque and fuel still use the rigid-body loop. */
function coast(position: Vec3, velocity: Vec3, dt: number) {
  const a1 = moonGravity(position)
  const v2 = V.add(velocity, V.scale(a1, dt / 2))
  const a2 = moonGravity(V.add(position, V.scale(velocity, dt / 2)))
  const v3 = V.add(velocity, V.scale(a2, dt / 2))
  const a3 = moonGravity(V.add(position, V.scale(v2, dt / 2)))
  const v4 = V.add(velocity, V.scale(a3, dt))
  const a4 = moonGravity(V.add(position, V.scale(v3, dt)))
  return {
    position: V.add(position, V.scale(V.add(V.add(velocity, v4), V.scale(V.add(v2, v3), 2)), dt / 6)),
    velocity: V.add(velocity, V.scale(V.add(V.add(a1, a4), V.scale(V.add(a2, a3), 2)), dt / 6)),
  }
}

export function integrateLunarDynamics(
  state: LunarState, command: LunarCommand, terrain: TerrainField, t: number, dt: number, fullDescent = false,
): LunarState {
  const altitudeM = fullDescent ? fullDescentAltitudeM(state.position, terrain) : lunarNadirRange(state.position, terrain)
  const gammaLatched = state.gammaLatched || altitudeM <= LUNAR_LIMITS.gammaCutoffM
  const enabled = state.propellantKg > 0
  const min = LUNAR_MAIN_ENGINE.minN, max = LUNAR_MAIN_ENGINE.maxN
  const throttle = clamp(command.thrustN, min, max)
  const cutoff = gammaLatched || command.cutoff || !enabled
  const requestedThrust = cutoff ? 0 : throttle + (state.thrustN - throttle) * Math.exp(-dt / LUNAR_MAIN_ENGINE.lagS)

  const error = Q.multiply(Q.conjugate(state.attitude), command.attitude)
  const attitudeError = V.scale(V.create(error.x, error.y, error.z), error.w < 0 ? -2 : 2)
  const pd = V.sub(V.scale(attitudeError, 2850), V.scale(state.angularVelocity, 3450))
  const cap = LUNAR_RCS.maxTorqueNm
  const requestedTorque = enabled && !gammaLatched && !state.touchdown
    ? V.create(clamp(pd.x, -cap, cap), clamp(pd.y, -cap, cap), clamp(pd.z, -cap, cap))
    : V.zero()
  const torque = enabled ? V.lerp(state.rcsTorqueNm, requestedTorque, 1 - Math.exp(-dt / LUNAR_RCS.lagS)) : V.zero()
  const rcsFlow = (Math.abs(torque.x) + Math.abs(torque.y) + Math.abs(torque.z)) / (1.1 * LUNAR_RCS.ispS * G0)
  const fuelDemand = (requestedThrust / (LUNAR_MAIN_ENGINE.ispS * G0) + rcsFlow) * dt
  const fuelUse = Math.min(state.propellantKg, fuelDemand)
  const duty = fuelDemand > 0 ? fuelUse / fuelDemand : 1
  const thrustN = requestedThrust * duty
  const rcsTorqueNm = V.scale(torque, duty)
  const propellantKg = state.propellantKg - fuelUse
  const mass = LUNAR_LANDER.dryMassKg + state.propellantKg - fuelUse / 2
  const contact = altitudeM < 7 || state.touchdown ? lunarContactForces(state, terrain) : undefined
  let position: Vec3, velocity: Vec3
  if (fullDescent && !contact && thrustN === 0 && (state.phase === 'ORBIT_COAST' || state.phase === 'TRANSFER_COAST')) {
    ;({ position, velocity } = coast(state.position, state.velocity, dt))
  } else {
    const force = V.add(Q.rotate(state.attitude, V.scale(UP, thrustN)), contact?.force ?? V.zero())
    const gravity = fullDescent ? moonGravity(state.position)
      : V.create(0, 0, -LUNAR_GRAVITY / (1 + state.position.z / MOON_BODY.equatorialRadius) ** 2)
    const acceleration = V.add(V.scale(force, 1 / mass), gravity)
    velocity = V.add(state.velocity, V.scale(acceleration, dt))
    position = V.add(state.position, V.scale(V.add(state.velocity, velocity), dt / 2))
  }

  const inertia = V.scale(LUNAR_LANDER.inertiaDry, mass / LUNAR_LANDER.dryMassKg)
  const angularMomentum = V.mulComponents(inertia, state.angularVelocity)
  const appliedTorque = V.add(rcsTorqueNm, contact?.torqueBody ?? V.zero())
  const gyroscopic = V.cross(state.angularVelocity, angularMomentum)
  const angularAcceleration = V.divComponents(V.sub(appliedTorque, gyroscopic), inertia)
  const angularVelocity = V.add(state.angularVelocity, V.scale(angularAcceleration, dt))
  const q = state.attitude
  const derivative = Q.derivative(q, V.lerp(state.angularVelocity, angularVelocity, 0.5))
  const attitude = Q.normalize(Q.create(q.w + derivative.w * dt, q.x + derivative.x * dt, q.y + derivative.y * dt, q.z + derivative.z * dt))
  const legs = contact?.legs ?? state.legs
  const touchdown = state.touchdown ?? (legs.some(leg => leg.engaged) ? {
    t: state.t, verticalSpeed: Math.max(0, -state.velocity.z), horizontalSpeed: Math.hypot(state.velocity.x, state.velocity.y),
  } : undefined)
  const nozzleClearanceM = altitudeM < 7 ? lunarNozzleClearance({ position, attitude }, terrain)
    : (fullDescent ? fullDescentAltitudeM(position, terrain) : lunarNadirRange(position, terrain))
      + LUNAR_LANDER.footpadZ + LUNAR_LANDER.nozzleClearanceM
  const stable = touchdown && legs.filter(leg => leg.engaged).length >= 3
    && V.length(velocity) < 0.12 && V.length(angularVelocity) < 0.07
  return {
    ...state, t, position, velocity, attitude, angularVelocity, propellantKg, thrustN, rcsTorqueNm, legs, touchdown, gammaLatched,
    nozzleClearanceM, minNozzleClearanceM: Math.min(state.minNozzleClearanceM, nozzleClearanceM),
    stableForS: stable ? state.stableForS + dt : 0,
  }
}
