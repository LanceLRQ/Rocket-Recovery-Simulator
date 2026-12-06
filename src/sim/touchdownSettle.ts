import { EARTH, G0 } from '@/core/constants'
import { DEG, Q, V, clamp } from '@/core/math'
import { surfaceElevationOf } from '@/core/sites'
import { altitudeOf, eciToEnu, enuToEci, enuVectorToEci, localUp } from '@/physics'
import type { DerivedState, FlightVerdict, GeodeticSite, Vec3, VehicleState } from '@/types'
import type { VehicleSpec } from '@/vehicle/spec'

const UP = V.create(0, 0, 1)
const NOSE = V.create(1)
const EARTH_SPIN = V.scale(UP, EARTH.rotationRate)
const EPSILON = 1e-9

/** 地面约束在接触后接管箭底。支腿行程落在箭身与脚垫之间，脚底的基准面保持固定。 */
export function createTouchdownSettle(
  contact: VehicleState, derived: DerivedState, verdict: FlightVerdict, spec: VehicleSpec,
  site: GeodeticSite, surface = surfaceElevationOf(site),
) {
  const tipped = verdict === 'TIPPED_OVER'
  const crash = verdict === 'CRASH' || verdict === 'TOWER_STRIKE' || verdict === 'ARM_STRIKE' || verdict === 'MISSED_ARMS'
  const upright = !tipped && !crash
  const cap = tipped ? 8 : crash ? 2.5 : 6
  const friction = crash ? 12 : 3.7
  const origin = derived.enuPosition
  const slide = { ...derived.enuVelocity, z: 0 }
  const upEci = localUp(contact.r)
  const axis = Q.rotate(contact.q, NOSE)
  const relativeSpin = V.sub(Q.rotate(contact.q, contact.w), EARTH_SPIN)
  const flatAxis = V.rejectFrom(axis, upEci)
  const slideEci = enuVectorToEci(slide, site, contact.t)
  const fallDirection = V.lengthSq(flatAxis) > 1e-10 ? flatAxis : slideEci
  const hingeEci = V.lengthSq(fallDirection) > 1e-10
    ? V.normalize(V.cross(upEci, fallDirection)) : V.anyPerpendicular(upEci)
  const initialTilt = Math.atan2(V.length(flatAxis), V.dot(upEci, axis))
  const level = Q.multiply(Q.fromAxisAngle(hingeEci, -initialTilt), contact.q)
  const tiltOffset = Q.rotateInverse(level, V.scale(hingeEci, initialTilt))
  const angularRate = Q.rotateInverse(level, relativeSpin)
  const fallAcceleration = G0 * derived.comOffset / (derived.inertia.y / derived.mass + derived.comOffset ** 2)
  const impactSpeed = Math.max(0, -derived.verticalSpeed)
  // 临界阻尼脉冲的峰值在 1/ω；限制峰值行程，超出的能量由限位器吸收。
  const compressionRate = Math.min(impactSpeed, 0.45 * 6 * Math.E)
  const radius = spec.diameter / 2
  const crashClearance = Math.max(0, derived.altitude - surface - radius * Math.sin(initialTilt))
  let tilt = initialTilt
  let tipRate = Math.max(0, V.dot(relativeSpin, hingeEci), V.dot(slideEci, V.normalize(fallDirection)) / derived.comOffset)
  let elapsed = 0
  let quietSince: number | null = null

  // 触地首步供渲染贴合接触面，原始位置、速度和判决仍可读取。
  const groundAtContact = eciToEnu(
    V.add(contact.r, V.scale(upEci, surface - derived.altitude)), site, contact.t,
  ).z

  return {
    contactPosition: origin,
    contact: { surfaceY: groundAtContact, compression: 0, upright },
    step(state: VehicleState, dt: number, enginesOff: boolean) {
      elapsed += dt
      let compression = 0
      let compressionSpeed = 0
      let height = 0
      let verticalSpeed = 0
      let attitude = level
      let spin: Vec3

      if (upright) {
        const decay = Math.exp(-4.8 * elapsed)
        const slope = V.add(angularRate, V.scale(tiltOffset, 4.8))
        const angle = V.scale(V.add(tiltOffset, V.scale(slope, elapsed)), decay)
        const rate = V.sub(V.scale(slope, decay), V.scale(angle, 4.8))
        attitude = Q.multiply(level, Q.fromAxisAngle(angle, V.length(angle)))
        spin = Q.rotate(level, rate)
        tilt = Math.atan2(V.length(V.cross(upEci, Q.rotate(attitude, NOSE))), V.dot(upEci, Q.rotate(attitude, NOSE)))
        compression = compressionRate * elapsed * Math.exp(-6 * elapsed)
        compressionSpeed = compressionRate * (1 - 6 * elapsed) * Math.exp(-6 * elapsed)
      } else {
        if (tipped) {
          // 质心绕偏向下落一侧的支点转动。倒下时由地面提供低恢复系数的碰撞限位。
          tipRate += (fallAcceleration * Math.sin(tilt) - 0.38 * tipRate) * dt
          tilt += tipRate * dt
          if (tilt >= Math.PI / 2) {
            tilt = Math.PI / 2
            tipRate = tipRate > 0.07 ? -Math.min(0.35, tipRate * 0.12) : 0
          }
        } else {
          const decay = Math.exp(-12 * elapsed)
          tilt = Math.PI / 2 + (initialTilt - Math.PI / 2) * decay
          tipRate = -12 * (tilt - Math.PI / 2)
        }
        attitude = Q.multiply(Q.fromAxisAngle(hingeEci, tilt), level)
        spin = V.scale(hingeEci, tipRate)
        height = radius * Math.sin(tilt)
        verticalSpeed = radius * Math.cos(tilt) * tipRate
        if (crash && crashClearance > 0) {
          const remaining = Math.max(0, 1 - elapsed / 1.1)
          height += crashClearance * remaining ** 2
          verticalSpeed -= 2 * crashClearance * remaining / 1.1
        }
      }

      const decay = Math.exp(-friction * elapsed)
      let velocity = V.scale(slide, decay)
      const restTilt = upright ? 0 : Math.PI / 2
      const still = enginesOff && Math.abs(verticalSpeed - compressionSpeed) < 0.03
        && V.length(velocity) < 0.03 && Math.abs(tilt - restTilt) < 0.15 * DEG && V.length(spin) < 0.25 * DEG
      quietSince = still ? quietSince ?? elapsed : null
      const minTime = crash ? 1.5 : 1.8
      const quietDuration = crash ? 0.35 : 1
      const complete = enginesOff && (elapsed >= cap - EPSILON
        || (elapsed >= minTime - EPSILON && quietSince !== null && elapsed - quietSince >= quietDuration - EPSILON))
      const restTime = quietSince === null ? cap : Math.min(cap, Math.max(minTime, quietSince + quietDuration))
      // 支腿在停稳前的最后一段行程消掉残余姿态误差，姿态与角速度一起趋于静止。
      const blendTime = 0.25
      if (elapsed > restTime - blendTime) {
        const rest = upright ? level : Q.multiply(Q.fromAxisAngle(hingeEci, restTilt), level)
        const error = Q.error(attitude, rest)
        const axis = V.normalize(error)
        const angle = 2 * Math.atan2(V.length(error), error.w)
        const u = clamp(1 - (restTime - elapsed) / blendTime, 0, 1)
        const remaining = (1 - u) ** 2 * (1 + 2 * u)
        attitude = u === 1 ? rest : Q.multiply(rest, Q.fromAxisAngle(axis, angle * remaining))
        spin = V.add(V.scale(spin, remaining), V.scale(Q.rotate(rest, axis), -6 * u * (1 - u) * angle / blendTime))
      }
      if (complete) {
        compression = 0
        height = upright ? 0 : radius
        velocity = V.zero()
        verticalSpeed = 0
        spin = V.zero()
      }

      const t = state.t + dt
      const position = V.add(origin, V.scale(slide, (1 - decay) / friction))
      position.z = surface - site.elevation
      const ground = enuToEci(position, site, t)
      const up = enuVectorToEci(UP, site, t)
      // ENU 切平面在远离原点时会高于等海拔面，落地位置仍按 MSL 约束。
      const surfaceOffset = (surface - altitudeOf(ground)) / V.dot(up, localUp(ground))
      const r = V.add(ground, V.scale(up, surfaceOffset + height))
      const rotation = Q.fromAxisAngle(UP, EARTH.rotationRate * (t - contact.t))
      const alignWithSurface = Q.fromVectors(Q.rotate(rotation, upEci), localUp(r))
      const q = Q.normalize(Q.multiply(alignWithSurface, Q.multiply(rotation, attitude)))
      const v = V.add(V.cross(EARTH_SPIN, r), enuVectorToEci({ ...velocity, z: verticalSpeed }, site, t))
      const w = Q.rotateInverse(q, V.add(EARTH_SPIN, Q.rotate(alignWithSurface, Q.rotate(rotation, spin))))
      return {
        state: { ...state, t, r, q, v, w },
        contact: { surfaceY: position.z + surfaceOffset, compression, upright },
        altitude: height === 0 ? surface : altitudeOf(r),
        complete,
      }
    },
  }
}
