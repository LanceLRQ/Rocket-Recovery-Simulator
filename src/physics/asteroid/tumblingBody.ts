import { HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid/ho3Constants'
import type { AsteroidBodyKinematics, AsteroidBodyState } from '@/core/asteroid/types'
import { Q, V } from '@/core/math'
import type { Quat, Vec3 } from '@/types'

type InertiaRatios = readonly [number, number, number]

/** 主轴坐标中的欧拉方程；惯量按同一因子缩放不影响无力矩运动。 */
export function angularAcceleration(w: Vec3, inertia: Vec3, torque = V.zero()): Vec3 {
  return V.divComponents(V.sub(torque, V.cross(w, V.mulComponents(inertia, w))), inertia)
}

export function addQuaternion(q: Quat, slope: Quat, h: number): Quat {
  return { w: q.w + h * slope.w, x: q.x + h * slope.x, y: q.y + h * slope.y, z: q.z + h * slope.z }
}

export function meanVector(a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3 {
  return {
    x: (a.x + 2 * b.x + 2 * c.x + d.x) / 6,
    y: (a.y + 2 * b.y + 2 * c.y + d.y) / 6,
    z: (a.z + 2 * b.z + 2 * c.z + d.z) / 6,
  }
}

export function meanQuaternion(a: Quat, b: Quat, c: Quat, d: Quat): Quat {
  return { ...meanVector(a, b, c, d), w: (a.w + 2 * b.w + 2 * c.w + d.w) / 6 }
}

/** 保留 RK4 各级星体姿态，探测器每次受力计算使用同一时刻的地形。 */
export function tumbleStages(state: AsteroidBodyState, dt: number, ratios: InertiaRatios = HO3_PHYSICAL.inertiaRatios) {
  const inertia = V.fromArray(ratios)
  const slope = (s: AsteroidBodyState) => ({
    q: Q.derivative(s.q, s.omegaBody),
    w: angularAcceleration(s.omegaBody, inertia),
  })
  const advance = (k: { q: Quat; w: Vec3 }, h: number): AsteroidBodyState => ({
    q: addQuaternion(state.q, k.q, h),
    omegaBody: V.add(state.omegaBody, V.scale(k.w, h)),
  })
  const a = slope(state)
  const s2 = advance(a, dt / 2)
  const b = slope(s2)
  const s3 = advance(b, dt / 2)
  const c = slope(s3)
  const s4 = advance(c, dt)
  const d = slope(s4)
  const next = advance({ q: meanQuaternion(a.q, b.q, c.q, d.q), w: meanVector(a.w, b.w, c.w, d.w) }, dt)
  return { s2, s3, s4, next: { ...next, q: Q.normalize(next.q) } }
}

export function stepTumblingBody(state: AsteroidBodyState, dt: number, inertiaRatios: InertiaRatios = HO3_PHYSICAL.inertiaRatios): AsteroidBodyState {
  return tumbleStages(state, dt, inertiaRatios).next
}

export function computeAsteroidKinematics(state: AsteroidBodyState, inertiaRatios: InertiaRatios = HO3_PHYSICAL.inertiaRatios): AsteroidBodyKinematics {
  const { q, omegaBody } = state
  const inertia = V.fromArray(inertiaRatios)
  const momentum = V.mulComponents(inertia, omegaBody)
  return {
    ...state,
    omegaInertial: Q.rotate(q, omegaBody),
    alphaInertial: Q.rotate(q, angularAcceleration(omegaBody, inertia)),
    spinRateDegMin: V.length(omegaBody) * (180 / Math.PI) * 60,
    nutationAngleDeg: V.angleBetween(V.create(1, 0, 0), momentum) * 180 / Math.PI,
    kineticEnergy: V.dot(momentum, omegaBody) / 2,
    angularMomentumNorm: V.length(momentum),
  }
}

export function siteKinematicsInertial(
  state: AsteroidBodyState,
  sitePosBody: Vec3 = HO3_SAMPLING_SITE.positionBody,
  siteNormalBody: Vec3 = HO3_SAMPLING_SITE.normalBody,
  inertiaRatios: InertiaRatios = HO3_PHYSICAL.inertiaRatios,
) {
  const { q, omegaBody } = state
  const alpha = angularAcceleration(omegaBody, V.fromArray(inertiaRatios))
  const v = V.cross(omegaBody, sitePosBody)
  const nd = V.cross(omegaBody, siteNormalBody)
  return {
    position: Q.rotate(q, sitePosBody),
    velocity: Q.rotate(q, v),
    acceleration: Q.rotate(q, V.add(V.cross(alpha, sitePosBody), V.cross(omegaBody, v))),
    normal: Q.rotate(q, siteNormalBody),
    normalVelocity: Q.rotate(q, nd),
    normalAcceleration: Q.rotate(q, V.add(V.cross(alpha, siteNormalBody), V.cross(omegaBody, nd))),
  }
}
