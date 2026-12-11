import { MOON_BODY } from '@/core/bodies'
import { V } from '@/core/math'
import type { Vec3 } from '@/types'

const radiusM = MOON_BODY.equatorialRadius

export function moonSphericalAltitudeM(position: Vec3): number {
  return Math.hypot(position.x, position.y, position.z + radiusM) - radiusM
}

export function moonRadialUp(position: Vec3): Vec3 {
  return V.normalize({ x: position.x, y: position.y, z: position.z + radiusM })
}

export function moonGravity(position: Vec3): Vec3 {
  const r = { x: position.x, y: position.y, z: position.z + radiusM }
  return V.scale(r, -MOON_BODY.mu / V.length(r) ** 3)
}
