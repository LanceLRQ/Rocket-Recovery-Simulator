import { HO3_PHYSICAL, HO3_SAMPLING_SITE, type AsteroidBodyState } from '@/core/asteroid'
import { Q, V } from '@/core/math'
import type { Vec3 } from '@/types'

const inertia = V.fromArray(HO3_PHYSICAL.inertiaRatios)
const bodyX = V.create(1, 0, 0)
const bodyZ = V.create(0, 0, 1)
const siteTangent = V.normalize(V.rejectFrom(bodyX, HO3_SAMPLING_SITE.normalBody))

function angularAcceleration(w: Vec3): Vec3 {
  return V.divComponents(V.cross(V.mulComponents(inertia, w), w), inertia)
}

/** 导航的独立无力矩欧拉模型。中点角速度生成单位旋转，支持正、反向预测。 */
export function predictTumble(initial: AsteroidBodyState, seconds: number): AsteroidBodyState {
  let { q, omegaBody } = initial
  const count = Math.ceil(Math.abs(seconds))
  if (count === 0) return initial
  const dt = seconds / count
  for (let i = 0; i < count; i++) {
    const mid = V.add(omegaBody, V.scale(angularAcceleration(omegaBody), dt / 2))
    q = Q.normalize(Q.multiply(q, Q.fromAxisAngle(mid, V.length(mid) * dt)))
    omegaBody = V.add(omegaBody, V.scale(angularAcceleration(mid), dt))
  }
  return { q, omegaBody }
}

export function estimatedSiteBody(lateralOffsetM: number): Vec3 {
  return V.add(HO3_SAMPLING_SITE.positionBody, V.scale(siteTangent, lateralOffsetM))
}

/** +Z 沿采样面法向，±Y 翼轴与太阳方向垂直。太阳投影确定绕法向的滚转角。 */
function sunPointingFrame(body: AsteroidBodyState) {
  const z = Q.rotate(body.q, HO3_SAMPLING_SITE.normalBody)
  const sun = HO3_PHYSICAL.sunDirectionInertial
  const projected = V.rejectFrom(sun, z)
  const projectionLength = V.length(projected)
  const x = projectionLength > 1e-8 ? V.scale(projected, 1 / projectionLength) : V.anyPerpendicular(z)
  const zRotation = Q.fromVectors(bodyZ, z)
  const x0 = Q.rotate(zRotation, bodyX)
  const twist = Math.atan2(V.dot(V.cross(x0, x), z), V.dot(x0, x))
  const qCmd = Q.multiply(Q.fromAxisAngle(z, twist), zRotation)

  // ż = ω×z 固定指令角速度的横向分量；再由 d(y·sun)/dt=0 解其绕 z 分量。
  const omega = Q.rotate(body.q, body.omegaBody)
  const transverse = V.rejectFrom(omega, z)
  const rollRate = projectionLength > 1e-8 ? V.dot(sun, z) * V.dot(transverse, x) / projectionLength : 0
  const omegaCmdInertial = V.add(transverse, V.scale(z, rollRate))
  return { qCmd, omegaCmdInertial }
}

export function predictSiteKinematics(body: AsteroidBodyState) {
  const dt = 0.1
  const ahead = sunPointingFrame(predictTumble(body, dt))
  const behind = sunPointingFrame(predictTumble(body, -dt))
  return {
    ...sunPointingFrame(body),
    alphaCmdInertial: V.scale(V.sub(ahead.omegaCmdInertial, behind.omegaCmdInertial), 1 / (2 * dt)),
    omega: Q.rotate(body.q, body.omegaBody),
    alpha: Q.rotate(body.q, angularAcceleration(body.omegaBody)),
  }
}
