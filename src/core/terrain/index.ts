import type { Vec3 } from '@/types'

export interface TerrainRaycastHit {
  readonly distance: number
  readonly point: Vec3
  readonly normal: Vec3
  readonly faceIndex?: number
}

export interface TerrainProximitySample {
  readonly signedDistance: number
  readonly closestPoint: Vec3
  readonly normal: Vec3
  readonly inside: boolean
}

/** 局部地形坐标以 z 向上，长度用 m；射线方向无需单位化。 */
export interface TerrainField {
  readonly kind: 'FLAT_PAD' | 'HEIGHTMAP_DEM' | 'POLYHEDRON_MESH'
  heightAt(x: number, y: number): number
  normalAt(x: number, y: number): Vec3
  raycast?(origin: Vec3, direction: Vec3, maxDistance?: number): TerrainRaycastHit | null
  signedDistance?(point: Vec3): TerrainProximitySample
}

export function createFlatPadTerrain(surfaceElevation = 0) {
  return {
    kind: 'FLAT_PAD',
    heightAt: (_x, _y) => surfaceElevation,
    normalAt: (_x, _y) => ({ x: 0, y: 0, z: 1 }),
    raycast(origin, direction, maxDistance = Infinity) {
      if (direction.z === 0) return null
      const t = (surfaceElevation - origin.z) / direction.z
      const distance = Math.abs(t) * Math.hypot(direction.x, direction.y, direction.z)
      if (t < 0 || distance > maxDistance) return null
      return {
        distance, point: { x: origin.x + t * direction.x, y: origin.y + t * direction.y, z: surfaceElevation },
        normal: { x: 0, y: 0, z: 1 },
      }
    },
    signedDistance(point) {
      const signedDistance = point.z - surfaceElevation
      return {
        signedDistance, closestPoint: { x: point.x, y: point.y, z: surfaceElevation },
        normal: { x: 0, y: 0, z: 1 }, inside: signedDistance < 0,
      }
    },
  } satisfies TerrainField
}
