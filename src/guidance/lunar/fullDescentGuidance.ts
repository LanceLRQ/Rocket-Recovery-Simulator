import { MOON_BODY } from '@/core/bodies'
import { G0 } from '@/core/constants'
import { LUNAR_FULL_DESCENT, LUNAR_LANDER, LUNAR_MAIN_ENGINE } from '@/core/lunar/lunarConstants'
import { moonGravity } from '@/core/lunar/moonGeometry'
import type { LunarCommand, LunarNavigation, LunarPhase } from '@/core/lunar/types'
import { clamp, DEG, Q, V } from '@/core/math'
import type { Vec3 } from '@/types'

const UP = V.create(0, 0, 1)
const RADIUS = MOON_BODY.equatorialRadius
const BRAKING_THRUST_N = 7480
const REFERENCE_DT = 0.2
const BRAKING_END_SPEED_MPS = 43
const BRAKING_END_RADIAL_MPS = -50
const PITCH_END_VERTICAL_MPS = -43
const COARSE_SPEED_MPS = 46.5
const HANDOVER_SPEED_MPS = 22

interface BrakingPoint {
  readonly angle: number
  readonly speed: number
}

interface Reference {
  readonly position: Vec3
  readonly velocity: Vec3
  readonly acceleration: Vec3
}

export interface CoarseDivert {
  readonly t: number
  readonly from: Readonly<Pick<Vec3, 'x' | 'y'>>
  readonly to: Readonly<Pick<Vec3, 'x' | 'y'>>
}

function radialReference(t: number, duration: number) {
  const u = t / duration
  const heightChange = LUNAR_FULL_DESCENT.brakingEndAltitudeM - LUNAR_FULL_DESCENT.initialAltitudeM
  const endRate = BRAKING_END_RADIAL_MPS
  return {
    radius: RADIUS + LUNAR_FULL_DESCENT.initialAltitudeM + heightChange * u ** 2 * (3 - 2 * u)
      + endRate * duration * u ** 2 * (u - 1),
    rate: heightChange * 6 * u * (1 - u) / duration + endRate * u * (3 * u - 2),
    acceleration: heightChange * (6 - 12 * u) / duration ** 2 + endRate * (6 * u - 2) / duration,
  }
}

function brakingAcceleration(t: number, duration: number, speed: number, initialMass: number) {
  const radial = radialReference(t, duration)
  const radialAcceleration = radial.acceleration - speed ** 2 / radial.radius
  const radialThrust = radialAcceleration + MOON_BODY.mu / radial.radius ** 2
  const mass = initialMass - BRAKING_THRUST_N * t / (G0 * LUNAR_MAIN_ENGINE.ispS)
  const tangentThrust = -Math.sqrt(Math.max(0, (BRAKING_THRUST_N / mass) ** 2 - radialThrust ** 2))
  return { radial, radialAcceleration, tangentThrust }
}

function integrateBraking(steps: number, initialMass: number, history?: BrakingPoint[]): BrakingPoint {
  const duration = steps * REFERENCE_DT
  let speed: number = LUNAR_FULL_DESCENT.initialSpeedMps, angle = 0
  history?.push({ angle, speed })
  for (let i = 0; i < steps; i++) {
    const t = i * REFERENCE_DT
    const start = brakingAcceleration(t, duration, speed, initialMass)
    const midpointSpeed = speed + REFERENCE_DT / 2 * (start.tangentThrust - speed * start.radial.rate / start.radial.radius)
    const mid = brakingAcceleration(t + REFERENCE_DT / 2, duration, midpointSpeed, initialMass)
    speed += REFERENCE_DT * (mid.tangentThrust - midpointSpeed * mid.radial.rate / mid.radial.radius)
    angle += REFERENCE_DT * midpointSpeed / mid.radial.radius
    history?.push({ angle, speed })
  }
  return { angle, speed }
}

/** Shoot a near-full-thrust great-circle reference to the pitch-up entry speed.
 * The radial polynomial sets the altitude and radial speed at both ends of the burn. */
export function createFullDescentPlan(initialPropellantKg: number, ignition?: Pick<LunarNavigation, 't' | 'position' | 'velocity'>) {
  const initialMass = LUNAR_LANDER.dryMassKg + initialPropellantKg
  let low = 400 / REFERENCE_DT, high = 540 / REFERENCE_DT
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (integrateBraking(mid, initialMass).speed > BRAKING_END_SPEED_MPS) low = mid + 1
    else high = mid
  }
  const history: BrakingPoint[] = []
  const end = integrateBraking(low, initialMass, history)
  const pitchUpAtS = low * REFERENCE_DT
  const pitchDuration = LUNAR_FULL_DESCENT.pitchDurationS
  const aim = LUNAR_FULL_DESCENT.coarseAim
  const endRadius = RADIUS + LUNAR_FULL_DESCENT.brakingEndAltitudeM
  // The pitch-up reference bleeds tangential speed quadratically. Its integral is v₀ T/3.
  const terminalAngle = Math.asin((aim.x - end.speed * pitchDuration / 3) / endRadius)
  const planeTilt = Math.asin(aim.y / (endRadius * Math.cos(terminalAngle)))
  const entryAngle = terminalAngle - end.angle
  const sinPlane = Math.sin(planeTilt), cosPlane = Math.cos(planeTilt)

  // Match the measured great-circle phase and speed at ignition. A cubic correction
  // returns to the nominal arc with zero rate error before the pitch-up gate.
  const entryRadius = RADIUS + LUNAR_FULL_DESCENT.initialAltitudeM
  const phaseError = ignition ? Math.asin(ignition.position.x / entryRadius) - entryAngle : 0
  const rateError = ignition ? (V.length(ignition.velocity) - LUNAR_FULL_DESCENT.initialSpeedMps) / entryRadius : 0
  const brakingStartedAt = ignition?.t ?? 0

  function brakingAt(t: number): Reference {
    const u = clamp(t / REFERENCE_DT, 0, low)
    const i = Math.min(low - 1, Math.floor(u))
    const fraction = u - i
    const { angle, speed } = history[i]
    let theta = entryAngle + angle + fraction * (history[i + 1].angle - angle)
    let speedAtT = speed + fraction * (history[i + 1].speed - speed)
    let { radial, radialAcceleration, tangentThrust } = brakingAcceleration(t, pitchUpAtS, speedAtT, initialMass)
    if (ignition) {
      const f = t / pitchUpAtS
      const correction = phaseError * (1 + 2 * f) * (1 - f) ** 2 + rateError * t * (1 - f) ** 2
      const rate = -6 * phaseError * f * (1 - f) / pitchUpAtS + rateError * (1 - f) * (1 - 3 * f)
      const accel = phaseError * (12 * f - 6) / pitchUpAtS ** 2 + rateError * (6 * f - 4) / pitchUpAtS
      theta += correction
      radialAcceleration -= 2 * speedAtT * rate + radial.radius * rate ** 2
      tangentThrust += radial.radius * accel + 2 * radial.rate * rate
      speedAtT += radial.radius * rate
    }
    const sin = Math.sin(theta), cos = Math.cos(theta)
    const up = V.create(sin, sinPlane * cos, cosPlane * cos)
    const forward = V.create(cos, -sinPlane * sin, -cosPlane * sin)
    return {
      position: { x: up.x * radial.radius, y: up.y * radial.radius, z: up.z * radial.radius - RADIUS },
      velocity: V.add(V.scale(up, radial.rate), V.scale(forward, speedAtT)),
      acceleration: V.add(V.scale(up, radialAcceleration), V.scale(forward, tangentThrust)),
    }
  }

  const start = brakingAt(0)
  const pitchEntry = brakingAt(pitchUpAtS)
  function referenceAt(t: number): Reference {
    if (t <= pitchUpAtS) return brakingAt(t)
    const u = clamp((t - pitchUpAtS) / pitchDuration, 0, 1)
    const { position, velocity } = pitchEntry
    const displacement = V.create(aim.x - position.x, aim.y - position.y, 0)
    const lateralVelocity = V.create(velocity.x, velocity.y, 0)
    const dv = PITCH_END_VERTICAL_MPS - velocity.z
    const horizontal = V.add(V.scale(displacement, u ** 2 * (3 - 2 * u)), V.scale(lateralVelocity, pitchDuration * u * (1 - u) ** 2))
    const rate = V.add(V.scale(displacement, 6 * u * (1 - u) / pitchDuration), V.scale(lateralVelocity, (1 - u) * (1 - 3 * u)))
    const acceleration = V.add(V.scale(displacement, (6 - 12 * u) / pitchDuration ** 2), V.scale(lateralVelocity, (6 * u - 4) / pitchDuration))
    return {
      position: V.add(V.add(position, horizontal), V.create(0, 0, pitchDuration * (velocity.z * u + dv * u ** 3 * (1 - u / 2)))),
      velocity: V.create(rate.x, rate.y, velocity.z + dv * u ** 2 * (3 - 2 * u)),
      acceleration: V.create(acceleration.x, acceleration.y, dv * 6 * u * (1 - u) / pitchDuration),
    }
  }

  return {
    pitchUpAtS: brakingStartedAt + pitchUpAtS, brakingStartedAt, referenceAt,
    entry: { position: start.position, velocity: start.velocity, thrustN: BRAKING_THRUST_N,
      attitude: Q.fromVectors(UP, V.sub(start.acceleration, moonGravity(start.position))) },
  }
}

export function guideFullDescent(
  plan: ReturnType<typeof createFullDescentPlan>, nav: LunarNavigation, phase: LunarPhase,
  divert: CoarseDivert | undefined, readyForHandover: boolean,
): LunarCommand {
  const gravity = moonGravity(nav.position)
  const mass = LUNAR_LANDER.dryMassKg + nav.propellantKg
  let force: Vec3, direction: Vec3
  if (phase === 'COARSE_AVOIDANCE') {
    const aim = divert?.to ?? LUNAR_FULL_DESCENT.coarseAim
    const from = divert?.from ?? aim
    const duration = 32
    const u = divert ? clamp((nav.t - divert.t) / duration, 0, 1) : 1
    const blend = u ** 3 * (10 + u * (6 * u - 15))
    const rate = 30 * u ** 2 * (1 - u) ** 2 / duration
    const accel = 60 * u * (1 - u) * (1 - 2 * u) / duration ** 2
    const dx = aim.x - from.x, dy = aim.y - from.y
    const braking = 2.6
    const remaining = nav.altitudeM - LUNAR_FULL_DESCENT.handoverAltitudeM
    const endSpeed = readyForHandover ? HANDOVER_SPEED_MPS : 0
    const brakingSpeed = Math.sqrt(endSpeed ** 2 + 2 * braking * Math.max(0, remaining))
    // If the lateral correction is still in progress, capture the 200 m gate first.
    const holdSpeed = readyForHandover ? COARSE_SPEED_MPS : Math.max(-2, 0.85 * remaining)
    const speed = Math.min(COARSE_SPEED_MPS, brakingSpeed, holdSpeed)
    const feedForward = speed === COARSE_SPEED_MPS ? 0 : speed === brakingSpeed ? braking : clamp(-0.85 * nav.velocity.z, -1, braking)
    const vertical = feedForward + 0.7 * (-speed - nav.velocity.z) - gravity.z
    const lateral = V.clampMagnitude(V.create(
      dx * accel + 0.08 * (from.x + dx * blend - nav.position.x) + 0.45 * (dx * rate - nav.velocity.x) - gravity.x,
      dy * accel + 0.08 * (from.y + dy * blend - nav.position.y) + 0.45 * (dy * rate - nav.velocity.y) - gravity.y, 0,
    ), Math.max(0, vertical) * Math.tan(22 * DEG))
    direction = force = V.create(lateral.x, lateral.y, Math.max(0.45, vertical))
  } else {
    const t = nav.t - plan.brakingStartedAt
    const reference = plan.referenceAt(t)
    const feedback = V.add(V.scale(V.sub(reference.position, nav.position), 0.025),
      V.scale(V.sub(reference.velocity, nav.velocity), 0.30))
    force = V.add(V.sub(reference.acceleration, gravity), feedback)
    // Lead the slowly turning thrust vector to compensate the RCS tracking lag.
    const lead = plan.referenceAt(t + 1.1)
    direction = V.add(V.sub(lead.acceleration, moonGravity(lead.position)), feedback)
  }
  return {
    thrustN: clamp(mass * V.length(force), LUNAR_MAIN_ENGINE.minN, LUNAR_MAIN_ENGINE.maxN),
    attitude: Q.fromVectors(UP, direction), cutoff: false,
  }
}
