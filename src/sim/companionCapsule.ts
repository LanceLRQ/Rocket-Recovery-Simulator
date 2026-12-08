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
/** 载人舱上升滑行段尖头迎风阻力低，下降再入段钝底迎风阻力高。 */
const BODY_CD_AREA_ASCENT = 11.34 * 0.45
const BODY_CD_AREA_DESCENT = 11.34 * 1.15
export const CAPSULE_SEPARATION_SPEED_MS = 2.4
/** 真实载人舱在失重滑行段绕纵轴缓慢平稳自转，让六面观景窗 360° 俯瞰地球地平线。 */
const COAST_ROLL_RATE_RAD_S = 3 * Math.PI / 180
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
          ...state, v: V.add(state.v, V.scale(Q.rotate(state.q, AXIS), CAPSULE_SEPARATION_SPEED_MS)),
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
      const descending = air.chuteInput.verticalSpeed < 0
      const bodyCdArea = descending ? BODY_CD_AREA_DESCENT : BODY_CD_AREA_ASCENT
      const bodyDrag = V.scale(air.air, -0.5 * air.chuteInput.density * air.airSpeed * bodyCdArea)
      const force = V.add(V.add(bodyDrag, result.dragForce), V.scale(air.up, result.retroThrust))
      const acceleration = V.add(gravityAcceleration(state.r, config.j2Enabled), V.scale(force, 1 / MASS))
      const v = V.add(state.v, V.scale(acceleration, dt))
      const r = V.add(state.r, V.scale(V.add(state.v, v), dt / 2))

      // 失重滑行期保持头朝上并绕纵轴缓慢自旋（约 3°/s）；再入稠密大气后随动压升高渐稳至钝底迎风。
      const alignment = clamp(air.dynamicPressurePa / 500, 0, 1)
      const currentAxis = Q.rotate(state.q, AXIS)
      const targetAxis = descending && air.dynamicPressurePa > 20 ? V.normalize(V.negate(air.air)) : air.up
      const alignedQ = Q.multiply(Q.fromVectors(currentAxis, targetAxis), state.q)
      const alignBlend = 1 - Math.exp(-dt * Math.max(0.15, alignment) / 0.8)
      let q = Q.slerp(state.q, alignedQ, alignBlend)
      if (air.dynamicPressurePa < 200) {
        q = Q.normalize(Q.multiply(q, Q.fromAxisAngle(AXIS, COAST_ROLL_RATE_RAD_S * dt)))
      }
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
