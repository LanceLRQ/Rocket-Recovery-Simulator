import { getHo3Terrain } from '@/core/asteroid/polyhedronTerrain'
import { HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid/ho3Constants'
import type { AsteroidSimConfig, ProbePhysicalSpec, ProbeState } from '@/core/asteroid/types'
import { Q, V } from '@/core/math'
import type { Vec3 } from '@/types'

const UP = V.create(0, 0, 1)
const SOLAR_RADIUS_M = 2.9
const SOLAR_OFFSET_M = 4.6
const DISC_RIM = Array.from({ length: 16 }, (_, i) => {
  const a = 2 * Math.PI * i / 16
  return { u: SOLAR_RADIUS_M * Math.cos(a), v: SOLAR_RADIUS_M * Math.sin(a) }
})

/** 从质心沿真实采样臂轴线求交；无命中时用最近三角面的距离与法向。 */
export function samplerContact(
  state: ProbeState,
  config: Pick<AsteroidSimConfig, 'boomStiffnessNm' | 'boomDampingNsM' | 'surfaceFriction'>,
  spec: Pick<ProbePhysicalSpec, 'boomLengthM' | 'boomStrokeM'>,
) {
  const terrain = getHo3Terrain()
  const up = Q.rotate(state.q, UP)
  const axis = V.negate(up)
  const originBody = Q.rotateInverse(state.asteroidQ, state.r)
  const axisBody = Q.rotateInverse(state.asteroidQ, axis)
  const hit = terrain.raycast(originBody, axisBody)
  let clearance: number, pointBody: Vec3, normalBody: Vec3
  if (hit) {
    clearance = hit.distance - spec.boomLengthM
    pointBody = hit.point
    normalBody = hit.normal
  } else {
    const nearest = terrain.signedDistance(V.add(originBody, V.scale(axisBody, spec.boomLengthM)))
    clearance = nearest.signedDistance
    pointBody = nearest.closestPoint
    normalBody = nearest.normal
  }
  const normal = Q.rotate(state.asteroidQ, normalBody)
  const tiltAngleRad = V.angleBetween(up, Q.rotate(state.asteroidQ, HO3_SAMPLING_SITE.normalBody))
  const penetration = Math.max(0, -clearance)
  const boomCompressionM = Math.min(spec.boomStrokeM, penetration)
  const lever = V.scale(axis, spec.boomLengthM - boomCompressionM)
  const tipVelocity = V.add(state.v, V.cross(Q.rotate(state.q, state.w), lever))
  const surfaceVelocity = Q.rotate(state.asteroidQ, V.cross(state.asteroidOmegaBody, pointBody))
  const relative = V.sub(tipVelocity, surfaceVelocity)
  const tipNormalSpeedMs = V.dot(relative, normal)
  // 触地判据使用未受约束头端速度；弹性行程引起的轴向滑移只加入接触后采集判据。
  const tipSlipMs = V.length(V.sub(relative, V.scale(normal, tipNormalSpeedMs)))
  const incidence = -V.dot(axis, normal)
  const compressing = penetration > 0 && incidence > 1e-6
  const compressionRate = compressing ? -tipNormalSpeedMs / incidence : 0
  const faceVelocity = compressing && penetration < spec.boomStrokeM
    ? V.sub(relative, V.scale(axis, compressionRate)) : relative
  const tangent = V.sub(faceVelocity, V.scale(normal, V.dot(faceVelocity, normal)))
  const contactSlipMs = V.length(tangent)
  // 行程终点后用 20 倍额外刚度表示机械硬限位。单边接触不能产生拉力。
  const forceN = penetration > 0 ? Math.max(0,
    config.boomStiffnessNm * (boomCompressionM + 20 * (penetration - boomCompressionM))
      + config.boomDampingNsM * compressionRate,
  ) : 0
  // tanh 将静止附近的库仑摩擦连续化，避免切向速度过零时产生数值颤振。
  const friction = contactSlipMs > 0
    ? V.scale(tangent, -config.surfaceFriction * forceN * Math.tanh(contactSlipMs / 0.005) / contactSlipMs)
    : V.zero()
  const force = V.add(V.scale(normal, forceN), friction)
  const torque = Q.rotateInverse(state.q, V.cross(lever, force))
  const sampling = state.phase === 'SAMPLING_CONTACT' && forceN >= 2 &&
    contactSlipMs <= 0.05 && tiltAngleRad <= Math.PI / 12
  return {
    clearance, boomCompressionM, tipNormalSpeedMs, tipSlipMs, tiltAngleRad,
    force, torque, forceN, sampleRateGs: sampling ? (100 / 15) * Math.min(1, forceN / 10) : 0,
  }
}

/** 翼盘中心沿 BODY Y，两翼按同一太阳方向驱动。底面尺寸为工程近似。 */
export function vehicleClearances(state: ProbeState) {
  const sunBody = Q.rotateInverse(state.q, HO3_PHYSICAL.sunDirectionInertial)
  const gimbal = Math.atan2(sunBody.x, sunBody.z)
  const terrain = getHo3Terrain()
  const origin = Q.rotateInverse(state.asteroidQ, state.r)
  const orientation = Q.multiply(Q.conjugate(state.asteroidQ), state.q)
  const point = (x: number, y: number, z: number) => V.add(origin, Q.rotate(orientation, { x, y, z }))
  const busHalfX = 0.85, busHalfY = 0.75, busBottom = -0.75
  const rim: Vec3[] = [], corners: Vec3[] = []
  const cos = Math.cos(gimbal), sin = Math.sin(gimbal)
  for (const side of [-1, 1]) {
    for (const { u, v } of DISC_RIM) rim.push(point(u * cos, side * SOLAR_OFFSET_M + v, -u * sin))
    for (const corner of [-1, 1]) corners.push(point(side * busHalfX, corner * busHalfY, busBottom))
  }
  // 高空查询先在预计最低翼点求一次精确距离。网格全部顶点均在支撑平面的内侧，
  // 因而可严格剔除比当前最小值更远的测点；返回值始终来自真实三角形。
  let planeNormal = V.zero(), support = Infinity, initialWing = Infinity
  if (V.lengthSq(origin) > (terrain.mesh.maxRadiusM + SOLAR_OFFSET_M + SOLAR_RADIUS_M) ** 2) {
    let first = 0
    for (let i = 1; i < rim.length; i++) {
      if (V.dot(origin, rim[i]!) < V.dot(origin, rim[first]!)) first = i
    }
    const trial = rim.splice(first, 1)[0]!
    const nearest = terrain.signedDistance(trial)
    initialWing = nearest.signedDistance
    planeNormal = V.normalize(V.sub(trial, nearest.closestPoint))
    support = -Infinity
    const vertices = terrain.mesh.positions
    for (let i = 0; i < vertices.length; i += 3) {
      const h = vertices[i]! * planeNormal.x + vertices[i + 1]! * planeNormal.y + vertices[i + 2]! * planeNormal.z
      if (h > support) support = h
    }
  }
  const minimum = (points: Vec3[], initial: number) => {
    let best = initial
    for (const p of points) {
      if (V.dot(p, planeNormal) - support > best) continue
      best = Math.min(best, terrain.signedDistance(p).signedDistance)
    }
    return best
  }
  return { gimbal, wing: minimum(rim, initialWing), bus: minimum(corners, Infinity) }
}
