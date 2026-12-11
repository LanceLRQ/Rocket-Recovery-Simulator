import { Q, V } from '@/core/math'
import { LUNAR_COARSE_CAMERA, LUNAR_LIDAR, LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import { LunarTerrainField, lunarRandom } from '@/core/lunar/lunarTerrain'
import type { LidarReturn, LidarScanObservation, LunarNavigation, LunarState, OpticalCoarseObservation } from '@/core/lunar/types'
import type { TerrainField } from '@/core/terrain'
import type { Vec3 } from '@/types'

const LASER_MAX_RANGE_M = 250
const LOS_EPSILON_M = 0.035
const IMU_VELOCITY_SCALE_ERROR = 0.002
const IMU_RATE_SCALE_ERROR = 0.003

export function lunarNadirRange(position: Vec3, terrain: TerrainField): number {
  return position.z - terrain.heightAt(position.x, position.y)
}

function quantize(value: number, resolution: number): number {
  return Math.round(value / resolution) * resolution
}

function quantizeVector(vector: Vec3, resolution: number): Vec3 {
  return {
    x: quantize(vector.x, resolution), y: quantize(vector.y, resolution), z: quantize(vector.z, resolution),
  }
}

/** Local navigation estimates with finite readout resolution. Gamma has its own hardware comparator. */
export function readLunarNavigation(state: LunarState, terrain: TerrainField): LunarNavigation {
  const range = lunarNadirRange(state.position, terrain)
  const q = state.attitude
  return {
    t: state.t, position: quantizeVector(state.position, 0.001), velocity: quantizeVector(state.velocity, 0.001),
    attitude: Q.normalize(Q.create(quantize(q.w, 1e-6), quantize(q.x, 1e-6), quantize(q.y, 1e-6), quantize(q.z, 1e-6))),
    angularVelocity: quantizeVector(state.angularVelocity, 0.0001), propellantKg: quantize(state.propellantKg, 0.01),
    altitudeM: quantize(range, 0.001), gammaCutoff: range <= LUNAR_LIMITS.gammaCutoffM,
  }
}

export interface LidarScanOptions {
  readonly seed: number
  readonly noiseSigmaM: number
  readonly resolution?: number
  readonly spacingM?: number
}

/** Raster the field during the sweep and express range/IMU observations in local ENU. */
export function simulateLidarScan(
  terrain: LunarTerrainField,
  nav: LunarNavigation,
  { seed, noiseSigmaM, resolution = LUNAR_LIDAR.resolution, spacingM = nav.altitudeM <= 60 ? 0.25 : 0.55 }: LidarScanOptions,
  actualPose: Pick<LunarState, 'position' | 'velocity' | 'attitude' | 'angularVelocity'> = nav,
): LidarScanObservation {
  const returns: LidarReturn[] = []
  const halfTangent = Math.tan(LUNAR_LIDAR.fovRad / 2)
  const random = lunarRandom(seed)
  const spin = V.length(actualPose.angularVelocity)
  const axis = V.normalize(actualPose.angularVelocity)
  const estimatedSpin = V.length(nav.angularVelocity)
  const estimatedAxis = V.normalize(nav.angularVelocity)
  const referenceHeight = nav.position.z - nav.altitudeM
  const gridCenter = (resolution - 1) / 2
  const gridUnit = gridCenter > 0 ? halfTangent / gridCenter : 0
  const pulseInterval = LUNAR_LIDAR.durationS / Math.max(1, resolution ** 2 - 1)

  for (let row = 0; row < resolution; row++) {
    const v = (row - gridCenter) * gridUnit
    for (let column = 0; column < resolution; column++) {
      const u = (column - gridCenter) * gridUnit
      const sweepIndex = row * resolution + (row % 2 ? resolution - column - 1 : column)
      const elapsed = pulseInterval * sweepIndex
      const origin = V.add(actualPose.position, V.scale(actualPose.velocity, elapsed))
      const rayBody = V.normalize({ x: u, y: v, z: -1 })
      const attitude = Q.multiply(actualPose.attitude, Q.fromAxisAngle(axis, spin * elapsed))
      const direction = Q.rotate(attitude, rayBody)
      const surface = terrain.raycast(origin, direction, LASER_MAX_RANGE_M)
      if (!surface) {
        returns.push({ flag: 'OUT_OF_RANGE' })
        continue
      }

      const rangeError = noiseSigmaM === 0 ? 0
        : noiseSigmaM * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
      const estimatedOrigin = V.add(nav.position, V.scale(nav.velocity, elapsed * (1 + IMU_VELOCITY_SCALE_ERROR)))
      const estimatedAttitude = Q.multiply(nav.attitude, Q.fromAxisAngle(estimatedAxis, estimatedSpin * elapsed * (1 + IMU_RATE_SCALE_ERROR)))
      const estimatedRay = Q.rotate(estimatedAttitude, rayBody)
      const point = V.add(estimatedOrigin, V.scale(estimatedRay, surface.distance + rangeError))

      // A displaced echo can come from a slope. Verify that terrain blocks the
      // line of sight to a projected bin before marking it as shadowed.
      const planeDistance = (referenceHeight - estimatedOrigin.z) / estimatedRay.z
      if (planeDistance > 0 && planeDistance < LASER_MAX_RANGE_M) {
        const x = estimatedOrigin.x + estimatedRay.x * planeDistance
        const y = estimatedOrigin.y + estimatedRay.y * planeDistance
        if (Math.hypot(x - surface.point.x, y - surface.point.y) > spacingM * 0.4) {
          const lineOfSight = V.sub({ x, y, z: terrain.heightAt(x, y) }, origin)
          if (terrain.raycast(origin, lineOfSight, V.length(lineOfSight) - LOS_EPSILON_M)) {
            returns.push({ flag: 'OCCLUDED', point, projected: { x, y } })
            continue
          }
        }
      }
      returns.push({ flag: 'VALID', point })
    }
  }
  return {
    t: nav.t, position: nav.position, attitude: nav.attitude, altitudeM: nav.altitudeM,
    durationS: LUNAR_LIDAR.durationS, resolution, spacingM, returns,
  }
}

/** Sample a rectified nadir footprint with lunar regolith reflectance and cast shadows. */
export function simulateOpticalCoarseCamera(
  terrain: LunarTerrainField, nav: LunarNavigation, { seed }: { readonly seed: number },
): OpticalCoarseObservation {
  const { resolution, fovRad, sunDirection } = LUNAR_COARSE_CAMERA
  const { t, position, altitudeM } = nav
  const spacingM = 2 * altitudeM * Math.tan(fovRad / 2) / resolution
  const originX = position.x - (resolution - 1) / 2 * spacingM
  const originY = position.y - (resolution - 1) / 2 * spacingM
  const sun = V.normalize(sunDirection)
  const random = lunarRandom(seed)
  const grayscale = new Float32Array(resolution ** 2)
  const halfPixel = spacingM / 2

  for (let row = 0; row < resolution; row++) {
    const y = originY + row * spacingM
    for (let col = 0; col < resolution; col++) {
      const x = originX + col * spacingM
      const surface = { x, y, z: terrain.heightAt(x, y) }
      // A pixel-scale normal keeps centimeter relief from aliasing into a multi-meter slope.
      const normal = V.normalize({
        x: terrain.heightAt(x - halfPixel, y) - terrain.heightAt(x + halfPixel, y),
        y: terrain.heightAt(x, y - halfPixel) - terrain.heightAt(x, y + halfPixel),
        z: spacingM,
      })
      const incidence = V.dot(normal, sun)
      let gray = 0
      if (incidence > 0 && !terrain.raycast({ ...surface, z: surface.z + LOS_EPSILON_M }, sun)) {
        const emission = Math.max(0, V.dot(normal, V.normalize(V.sub(position, surface))))
        gray = 2.2 * incidence / (incidence + emission)
      }
      grayscale[row * resolution + col] = Math.min(1, Math.max(0, gray + (random() - 0.5) * 0.016))
    }
  }
  return { t, position, altitudeM, resolution, originX, originY, spacingM, grayscale }
}
