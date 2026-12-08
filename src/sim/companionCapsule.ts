import { Q, V, clamp } from '@/core/math'
import { surfaceElevationOf, targetSiteFor } from '@/core/sites'
import {
  airRelativeVelocity, altitudeOf, atmosphereAt, createParachuteSystemState,
  eciToEnu, eciVectorToEnu, gravityAcceleration, localUp, NEW_SHEPARD_CAPSULE_CHUTES,
  stepParachuteSystem, windEciAt,
} from '@/physics'
import type { CompanionPhase, CompanionSnapshot, FlightOutcome, SimConfig, VehicleState } from '@/types'
import { NEW_SHEPARD_SPEC } from '@/vehicle/newShepard'

const AXIS = V.create(1)
const MASS = NEW_SHEPARD_SPEC.upperStage.dryMass
const BODY_CD_AREA = 11.34 * 1.15
const CHUTES = NEW_SHEPARD_CAPSULE_CHUTES

export function createCompanionCapsule(booster: VehicleState, config: SimConfig, site = targetSiteFor(config)) {
  const ground = surfaceElevationOf(site)
  let parachutes = createParachuteSystemState(CHUTES)

  function attached(state: VehicleState): CompanionSnapshot['state'] {
    const offset = Q.rotate(state.q, V.scale(AXIS, NEW_SHEPARD_SPEC.length))
    const v = V.add(state.v, V.cross(Q.rotate(state.q, state.w), offset))
    return { t: state.t, r: V.add(state.r, offset), v, q: state.q }
  }

  function environment(state: CompanionSnapshot['state'], config: SimConfig) {
    const { r, v, t } = state
    const altitudeM = altitudeOf(r)
    const up = localUp(r)
    const { density, speedOfSound } = atmosphereAt(altitudeM, config.atmosphereDensityScale)
    const wind = windEciAt(r, altitudeM, config)
    const velocity = airRelativeVelocity(r, v, V.zero())
    const air = V.sub(velocity, wind)
    const airSpeed = V.length(air)
    return {
      up, air, airSpeed, altitudeM,
      enuPosition: eciToEnu(r, site, t),
      enuVelocity: eciVectorToEnu(velocity, site, t),
      mach: airSpeed / speedOfSound,
      dynamicPressurePa: 0.5 * density * airSpeed ** 2,
      chuteInput: { altitudeAgl: altitudeM - ground, verticalSpeed: V.dot(velocity, up),
        velocity, wind, density, soundSpeed: speedOfSound },
    }
  }

  function readout(state: CompanionSnapshot['state'], phase: CompanionPhase, air: ReturnType<typeof environment>,
    retroActive = false, outcome: FlightOutcome | null = null): CompanionSnapshot {
    const { enuPosition, enuVelocity, altitudeM, mach, dynamicPressurePa, chuteInput } = air
    return {
      state, phase, enuPosition, enuVelocity, altitudeM, altitudeAglM: Math.max(0, chuteInput.altitudeAgl),
      enuFrame: {
        nose: eciVectorToEnu(Q.rotate(state.q, AXIS), site, state.t),
        belly: eciVectorToEnu(Q.rotate(state.q, V.create(0, 0, 1)), site, state.t),
        up: eciVectorToEnu(air.up, site, state.t),
      },
      speedMs: V.length(chuteInput.velocity), verticalSpeedMs: chuteInput.verticalSpeed, mach, dynamicPressurePa,
      chuteState: CHUTES.stages.map(({ id, canopyCount }, i) => ({ id, canopyCount, inflation: parachutes.stages[i]!.inflation })),
      retroActive, outcome, distanceFromPadM: Math.hypot(enuPosition.x, enuPosition.y),
    }
  }

  const initial = attached(booster)
  let snapshot = readout(initial, 'ATTACHED', environment(initial, config))

  return {
    get snapshot() { return snapshot },
    step(booster: VehicleState, config: SimConfig): void {
      if (snapshot.phase === 'TOUCHDOWN') return
      if (snapshot.phase === 'ATTACHED') {
        const state = attached(booster)
        const released = booster.phase === 'SEPARATION'
        const releasedState = released ? {
          ...state, v: V.add(state.v, V.scale(Q.rotate(state.q, AXIS), 1.2)),
        } : state
        snapshot = readout(releasedState, released ? 'COASTING' : 'ATTACHED', environment(releasedState, config))
        return
      }

      const state = snapshot.state
      const dt = booster.t - state.t
      if (dt <= 0) return
      // 风场可在飞行中修改，本步需要当前配置下的相对速度。
      const air = environment(state, config)
      const result = stepParachuteSystem(CHUTES, parachutes, air.chuteInput, dt)
      parachutes = result.state
      const bodyDrag = V.scale(air.air, -0.5 * air.chuteInput.density * air.airSpeed * BODY_CD_AREA)
      const force = V.add(V.add(bodyDrag, result.dragForce), V.scale(air.up, result.retroThrust))
      const acceleration = V.add(gravityAcceleration(state.r, config.j2Enabled), V.scale(force, 1 / MASS))
      const v = V.add(state.v, V.scale(acceleration, dt))
      const r = V.add(state.r, V.scale(V.add(state.v, v), dt / 2))

      // 钝底在下降中逐渐迎风，低动压滑行保持已有姿态。
      const alignment = clamp(air.dynamicPressurePa / 500, 0, 1)
      const axis = V.dot(air.air, air.up) < 0 ? V.normalize(V.negate(air.air)) : air.up
      const q = Q.slerp(state.q, Q.fromVectors(AXIS, axis), 1 - Math.exp(-dt * alignment / 0.6))
      const next = { t: booster.t, r, v, q }
      const motion = environment(next, config)
      if (motion.chuteInput.altitudeAgl <= 0 && motion.chuteInput.verticalSpeed < 0) {
        const fraction = clamp(air.chuteInput.altitudeAgl / (air.altitudeM - motion.altitudeM), 0, 1)
        const contact = { t: state.t + dt * fraction, r: V.lerp(state.r, r, fraction),
          v: V.lerp(state.v, v, fraction), q: Q.slerp(state.q, q, fraction) }
        const impact = environment(contact, config)
        const { verticalSpeed } = impact.chuteInput
        const outcome: FlightOutcome = {
          verdict: Math.abs(verticalSpeed) < 2 ? 'SUCCESS' : Math.abs(verticalSpeed) < 6 ? 'HARD_LANDING' : 'CRASH',
          verticalSpeed, horizontalSpeed: Math.hypot(impact.enuVelocity.x, impact.enuVelocity.y),
          targetMiss: Math.hypot(impact.enuPosition.x, impact.enuPosition.y),
          tiltAngle: V.angleBetween(Q.rotate(contact.q, AXIS), impact.up), propellantRemaining: 0,
        }
        snapshot = readout(contact, 'TOUCHDOWN', impact, false, outcome)
        return
      }

      const phase = parachutes.retroStatus !== 'ARMED' ? 'RETRO_CUSHION'
        : parachutes.stages[1]!.status !== 'STOWED' ? 'MAIN_CHUTE_DESCENT'
          : parachutes.stages[0]!.status !== 'STOWED' ? 'DROGUE_DESCENT' : 'COASTING'
      snapshot = readout(next, phase, motion, result.retroActive)
    },
    exportSnapshot() { return structuredClone({ snapshot, parachutes }) },
    restoreSnapshot(frame: { snapshot: CompanionSnapshot; parachutes: typeof parachutes }) {
      const restored = structuredClone(frame)
      snapshot = restored.snapshot
      parachutes = restored.parachutes
    },
  }
}
