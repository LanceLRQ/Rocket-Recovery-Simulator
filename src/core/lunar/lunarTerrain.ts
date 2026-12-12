import { DEG, V } from '@/core/math'
import type { TerrainField, TerrainProximitySample, TerrainRaycastHit } from '@/core/terrain'
import type { Vec3 } from '@/types'
import { LUNAR_COARSE_TERRAIN_HALF_EXTENT_M, LUNAR_TERRAIN_HALF_EXTENT_M } from './lunarConstants'
import { isOrbitalLunarProfile } from './types'
import type { CustomObstacleKind, LunarCustomObstacle, LunarSimConfig, LunarTerrainPreset } from './types'

const HALF_EXTENT = LUNAR_TERRAIN_HALF_EXTENT_M
const TILE_M = 4
const SURFACE_EPSILON_M = 2e-6
const RIM_HEIGHT_FRACTION = 0.16
const RIM_SIGMA_FRACTION = 0.10
const BOULDER_CROWN = 0.27
export { BOULDER_CROWN as LUNAR_BOULDER_CROWN_FRACTION }

export function lunarRandom(seed: number): () => number {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ state >>> 15, 1 | state)
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value)
    return ((value ^ value >>> 14) >>> 0) / 0x100000000
  }
}

function lattice(seed: number, x: number, y: number): number {
  let hash = seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77)
  hash = Math.imul(hash ^ hash >>> 16, 0x7feb352d)
  hash = Math.imul(hash ^ hash >>> 15, 0x846ca68b)
  return (hash ^ hash >>> 16) / 0x80000000
}

function valueNoise(seed: number, x: number, y: number, wavelength: number): number {
  const u = x / wavelength
  const v = y / wavelength
  const i = Math.floor(u)
  const j = Math.floor(v)
  const fx = u - i
  const fy = v - j
  const tx = fx * fx * (3 - 2 * fx)
  const ty = fy * fy * (3 - 2 * fy)
  const lower = lattice(seed, i, j) * (1 - tx) + lattice(seed, i + 1, j) * tx
  const upper = lattice(seed, i, j + 1) * (1 - tx) + lattice(seed, i + 1, j + 1) * tx
  return lower * (1 - ty) + upper * ty
}

const PRESETS: Record<LunarTerrainPreset, {
  slopeDeg: number; macro: readonly [number, number, number]; micro: number;
  localCraters: number; localRocks: number; craterExclusionM: number;
}> = {
  VON_KARMAN_NOMINAL: { slopeDeg: 1.0, macro: [0.30, 0.12, 0.06], micro: 0.027, localCraters: 7, localRocks: 27, craterExclusionM: 21 },
  MARE_IMBRIUM_BOULDERS: { slopeDeg: 1.2, macro: [0.31, 0.11, 0.06], micro: 0.027, localCraters: 7, localRocks: 112, craterExclusionM: 18 },
  CRATER_LABYRINTH: { slopeDeg: 3.0, macro: [0.55, 0.25, 0.11], micro: 0.035, localCraters: 24, localRocks: 37, craterExclusionM: 18 },
  STEEP_SLOPE_TRAP: { slopeDeg: 7.7, macro: [0.31, 0.13, 0.08], micro: 0.022, localCraters: 12, localRocks: 37, craterExclusionM: 13 },
  EXTREME_SURVIVAL: { slopeDeg: 10.1, macro: [0.15, 0.07, 0.035], micro: 0.032, localCraters: 8, localRocks: 152, craterExclusionM: 34 },
}

function generateTerrainObstacles(terrainPreset: LunarTerrainPreset, seed: number): LunarCustomObstacle[] {
  const config = PRESETS[terrainPreset]
  const random = lunarRandom(seed ^ 0x2e309a4d)
  const obstacles: LunarCustomObstacle[] = []

  function add(kind: CustomObstacleKind, x: number, y: number, radiusM: number, heightM: number, azimuthRad = 0) {
    obstacles.push({ id: `preset-${obstacles.length}`, kind, x, y, radiusM, heightM, azimuthRad })
  }

  switch (terrainPreset) {
    case 'VON_KARMAN_NOMINAL':
      add('CRATER', -6.2, 0.4, 11.1, 3.15)
      add('BOULDER', -6.2, 0.4, 0.84, 1.24, 1.1)
      add('BOULDER', -8.0, -1.5, 0.68, 0.86, 2.3)
      break
    case 'MARE_IMBRIUM_BOULDERS':
      add('BOULDER', -0.4, 0.8, 0.95, 1.24, 0.5)
      add('BOULDER', 1.6, -0.9, 0.72, 0.82, 1.4)
      add('BOULDER', -2.0, -0.7, 0.83, 0.99, 2.1)
      break
    case 'CRATER_LABYRINTH':
      add('CRATER', -8.5, -1.5, 11.4, 4.7)
      add('CRATER', 8, -10, 13.4, 5.5)
      add('CRATER', 10, 10, 11.2, 4.3)
      add('CRATER', -7.5, 15, 12.4, 4.7)
      add('CRATER', -17, -13, 11.8, 4.9)
      break
    case 'STEEP_SLOPE_TRAP':
      add('SLOPE_PATCH', 0, 0, 11.5, 1.5, Math.PI)
      add('BOULDER', 0.09, 0.12, 0.25, 0.31, 0.5)
      break
    case 'EXTREME_SURVIVAL':
      add('BOULDER', 1.37, 1.32, 0.48, 0.42, 0.5)
      add('BOULDER', -1.31, -1.45, 0.42, 0.38, 1.8)
      break
  }

  for (let i = 0; i < 48 + config.localCraters; i++) {
    const isLocal = i >= 48
    const range = isLocal ? 62 : HALF_EXTENT
    const x = (2 * random() - 1) * range
    const y = (2 * random() - 1) * range
    // For cumulative N(>r) proportional to r^-1.9, invert the truncated power-law CDF.
    const min = isLocal ? 2.8 : 5.5
    const max = isLocal ? 16 : 37
    const radius = (min ** -1.9 + random() * (max ** -1.9 - min ** -1.9)) ** (-1 / 1.9)
    const depth = radius * (0.18 + 0.11 * random())
    if (Math.hypot(x, y) >= config.craterExclusionM + 1.4 * radius) {
      add('CRATER', x, y, radius, depth)
    }
  }

  for (let i = 0; i < 84 + config.localRocks; i++) {
    const local = i >= 84
    const range = local ? (terrainPreset === 'VON_KARMAN_NOMINAL' ? 46 : 30) : HALF_EXTENT
    const x = (2 * random() - 1) * range
    const y = (2 * random() - 1) * range
    const radius = 0.24 + 1.08 * random() ** 1.8
    const height = terrainPreset === 'EXTREME_SURVIVAL'
      ? 0.14 + 0.43 * random()
      : 0.32 + 0.98 * random()
    const azimuth = random() * 2 * Math.PI
    if (terrainPreset === 'VON_KARMAN_NOMINAL' && Math.hypot(x, y) < 12) continue
    if (terrainPreset === 'STEEP_SLOPE_TRAP' && Math.hypot(x, y) < 5) continue
    add('BOULDER', x, y, radius, height, azimuth)
  }
  if (terrainPreset === 'STEEP_SLOPE_TRAP') {
    // Low, narrow ejecta lie on a bench cut across the main slope.
    add('BOULDER', 2.37, 0.735, 0.305, 0.32, 1.69)
    add('BOULDER', 2.91, 3.10, 0.198, 0.32, 6.23)
    add('BOULDER', 6.39, 0.94, 0.172, 0.32, 0.37)
  }
  if (terrainPreset === 'EXTREME_SURVIVAL') {
    // A narrow protrusion on the north ledge and diagonal debris across a second landing bench.
    add('BOULDER', -8.8, 23.1, 0.22, 0.59)
    add('BOULDER', 21.8, 1.45, 0.31, 0.34, 0.2)
    add('BOULDER', 18.9, -1.45, 0.31, 0.34, 0.2)
  }
  return obstacles
}

type Feature = LunarCustomObstacle & {
  readonly inverseRadius: number
  readonly inverseMinorRadius: number
  readonly cos: number
  readonly sin: number
}
interface TerrainTile {
  readonly features: Feature[]
  gradient: number
  rockGradient: number
}

const tileKey = (x: number, y: number) => x + y * 0x1000000

/** The same ENU height graph is used for the terrain mesh, ranging and contact. */
export class LunarTerrainField implements TerrainField {
  readonly kind = 'HEIGHTMAP_DEM'
  readonly halfExtentM: number
  readonly obstacles: readonly LunarCustomObstacle[]
  /** Project the same faceted contact surface in the renderer, including overlapping rocks. */
  readonly boulderFootprints: ReadonlyMap<LunarCustomObstacle, Pick<Feature, 'inverseMinorRadius' | 'sin' | 'cos'>>
  private readonly tiles = new Map<number, TerrainTile>()
  private readonly slopeX: number
  private readonly slopeY: number
  private readonly baseGradient: number
  private readonly noiseSeed: number
  private readonly preset: typeof PRESETS[LunarTerrainPreset]

  constructor({ terrainPreset, seed, customObstacles, profile }: Pick<LunarSimConfig, 'terrainPreset' | 'seed' | 'customObstacles'>
    & Partial<Pick<LunarSimConfig, 'profile'>>) {
    this.halfExtentM = isOrbitalLunarProfile(profile) ? LUNAR_COARSE_TERRAIN_HALF_EXTENT_M : HALF_EXTENT
    this.preset = PRESETS[terrainPreset]
    this.noiseSeed = seed | 0
    const random = lunarRandom(seed ^ 0x776a876f)
    const heading = terrainPreset === 'STEEP_SLOPE_TRAP' ? 0.16 + 0.24 * random() : 2 * Math.PI * random()
    const tangent = Math.tan(this.preset.slopeDeg * DEG)
    this.slopeX = tangent * Math.cos(heading)
    this.slopeY = tangent * Math.sin(heading)
    const [a, b, c] = this.preset.macro
    this.baseGradient = tangent + 3 * Math.SQRT2 * (a / 120 + b / 55 + c / 24 + this.preset.micro / 2.0)

    const obstacles = [...generateTerrainObstacles(terrainPreset, seed), ...customObstacles.map(obstacle => ({ ...obstacle }))]
    if (isOrbitalLunarProfile(profile)) {
      const coarseRandom = lunarRandom(seed ^ 0x9241e80d)
      const addCrater = (id: string, x: number, y: number, radiusM: number, heightM: number) => {
        obstacles.push({ id, kind: 'CRATER', x, y, radiusM, heightM, azimuthRad: 0 })
      }
      // Keep the entire rim east of x=62 m while putting (86, 42) on the dark inner wall.
      addCrater('coarse-approach', 121, 30, 42, 16)
      const count = 11
      const startAngle = 2 * Math.PI * coarseRandom()
      for (let i = 0; i < count; i++) {
        const angle = startAngle + 2 * Math.PI * (i + 0.5 * coarseRandom()) / count
        const distance = 190 + 110 * coarseRandom()
        const radius = 20 + 45 * coarseRandom()
        const depth = Math.min(20, Math.max(6, radius * (0.23 + 0.10 * coarseRandom())))
        addCrater(`coarse-${i}`, distance * Math.cos(angle), distance * Math.sin(angle), radius, depth)
      }
    }
    this.obstacles = obstacles
    const footprints = new Map<LunarCustomObstacle, Feature>()
    this.boulderFootprints = footprints
    for (const obstacle of this.obstacles) {
      const radius = obstacle.radiusM
      if (radius <= 0 || obstacle.heightM <= 0) continue
      const feature = {
        ...obstacle, inverseRadius: 1 / radius,
        inverseMinorRadius: 1 / (radius * (0.76 + 0.19 * random())),
        cos: Math.cos(obstacle.azimuthRad), sin: Math.sin(obstacle.azimuthRad),
      }
      if (obstacle.kind === 'BOULDER') footprints.set(obstacle, feature)
      const support = radius * (obstacle.kind === 'CRATER' ? 1 + 4 * RIM_SIGMA_FRACTION
        : obstacle.kind === 'BOULDER' ? Math.hypot(1, Math.SQRT2 - 1) : 1)
      const gradient = obstacle.kind === 'CRATER'
        ? (2 + RIM_HEIGHT_FRACTION / RIM_SIGMA_FRACTION) * obstacle.heightM / radius
        : 5 * obstacle.heightM / radius
      for (let j = Math.floor((obstacle.y - support) / TILE_M); j <= Math.floor((obstacle.y + support) / TILE_M); j++) {
        for (let i = Math.floor((obstacle.x - support) / TILE_M); i <= Math.floor((obstacle.x + support) / TILE_M); i++) {
          const key = tileKey(i, j)
          let tile = this.tiles.get(key)
          if (!tile) this.tiles.set(key, tile = { features: [], gradient: this.baseGradient, rockGradient: 0 })
          tile.features.push(feature)
          if (obstacle.kind === 'BOULDER') {
            tile.rockGradient = Math.max(tile.rockGradient, obstacle.heightM * feature.inverseMinorRadius / (1 - BOULDER_CROWN))
          } else {
            tile.gradient += gradient
          }
        }
      }
    }
  }

  heightAt(x: number, y: number): number {
    const [a, b, c] = this.preset.macro
    let surface = this.slopeX * x + this.slopeY * y
      + a * valueNoise(this.noiseSeed, x, y, 120)
      + b * valueNoise(this.noiseSeed ^ 0x189ad9ed, x, y, 55)
      + c * valueNoise(this.noiseSeed ^ 0x2365eb32, x, y, 24)
      + this.preset.micro * valueNoise(this.noiseSeed ^ 0x5f9b678d, x, y, 2.0)
    const tile = this.tiles.get(tileKey(Math.floor(x / TILE_M), Math.floor(y / TILE_M)))
    if (!tile) return surface
    let highestBoulder = 0
    for (const feature of tile.features) {
      const dx = x - feature.x
      const dy = y - feature.y
      const minor = dy * feature.cos - dx * feature.sin
      const major = dx * feature.cos + dy * feature.sin
      if (feature.kind === 'BOULDER') {
        const u = Math.abs(major) * feature.inverseRadius
        const v = Math.abs(minor) * feature.inverseMinorRadius
        const polygonRadius = Math.max(u, v, (u + v) * Math.SQRT1_2)
        const profile = Math.min(1, (1 - polygonRadius) / (1 - BOULDER_CROWN))
        highestBoulder = Math.max(highestBoulder, feature.heightM * profile)
      } else {
        const q2 = (dx * dx + dy * dy) * feature.inverseRadius ** 2
        if (feature.kind === 'CRATER') {
          const sigma = Math.abs(Math.sqrt(q2) - 1) / RIM_SIGMA_FRACTION
          const rim = sigma >= 4 ? 0 : Math.exp(-0.5 * sigma * sigma) * Math.min(1, 4 - sigma)
          surface += feature.heightM * (RIM_HEIGHT_FRACTION * rim - Math.max(0, 1 - q2))
        } else if (q2 < 1) {
          surface += feature.heightM * (0.62 + 0.40 * major * feature.inverseRadius) * (1 - q2) ** 2
        }
      }
    }
    return surface + highestBoulder
  }

  normalAt(x: number, y: number): Vec3 {
    const h = 0.0075
    return V.normalize({
      x: this.heightAt(x - h, y) - this.heightAt(x + h, y),
      y: this.heightAt(x, y - h) - this.heightAt(x, y + h),
      z: 2 * h,
    })
  }

  raycast(origin: Vec3, direction: Vec3, maxDistance = Infinity): TerrainRaycastHit | null {
    const length = V.length(direction)
    if (!(length > 0) || maxDistance < 0) return null
    const dx = direction.x / length
    const dy = direction.y / length
    const dz = direction.z / length
    let start = 0
    let end = maxDistance
    for (const [from, axis] of [[origin.x, dx], [origin.y, dy]]) {
      if (axis === 0) {
        if (Math.abs(from) > this.halfExtentM) return null
      } else {
        const near = (-this.halfExtentM * Math.sign(axis) - from) / axis
        const far = (this.halfExtentM * Math.sign(axis) - from) / axis
        start = Math.max(start, near)
        end = Math.min(end, far)
      }
    }
    if (start > end) return null
    const horizontal = Math.hypot(dx, dy)
    if (!horizontal) {
      const z = this.heightAt(origin.x, origin.y)
      const distance = (z - origin.z) / dz
      return distance >= 0 && distance <= end
        ? { distance, point: { ...origin, z }, normal: this.normalAt(origin.x, origin.y) } : null
    }

    // A bounded slope in each tile makes this advance conservative even for narrow rocks.
    let distance = start
    while (distance <= end) {
      const x = origin.x + dx * distance
      const y = origin.y + dy * distance
      const z = this.heightAt(x, y)
      const separation = Math.abs(origin.z + dz * distance - z)
      if (separation <= SURFACE_EPSILON_M) return { distance, point: { x, y, z }, normal: this.normalAt(x, y) }
      if (distance === end) break
      const i = Math.floor((x + Math.sign(dx) * 1e-9) / TILE_M)
      const j = Math.floor((y + Math.sign(dy) * 1e-9) / TILE_M)
      const tileEndX = dx === 0 ? Infinity : ((i + Number(dx > 0)) * TILE_M - origin.x) / dx
      const tileEndY = dy === 0 ? Infinity : ((j + Number(dy > 0)) * TILE_M - origin.y) / dy
      const tile = this.tiles.get(tileKey(i, j))
      const slope = tile ? tile.gradient + tile.rockGradient : this.baseGradient
      const step = separation / (Math.abs(dz) + slope * horizontal)
      distance = Math.min(end, tileEndX, tileEndY, distance + step)
    }
    return null
  }

  signedDistance(point: Vec3): TerrainProximitySample {
    const extent = this.halfExtentM
    const x = Math.max(-extent, Math.min(extent, point.x))
    const y = Math.max(-extent, Math.min(extent, point.y))
    const z = this.heightAt(x, y)
    const inside = point.z < z
    let closestPoint: Vec3 = { x, y, z }
    let best = V.distance(closestPoint, point)

    // Bound a tile's elevation by its gradient to prune regions that cannot be closer.
    const search = (left: number, right: number, bottom: number, top: number, slope: number): void => {
      const horizontal = Math.hypot(Math.max(left - point.x, 0, point.x - right), Math.max(bottom - point.y, 0, point.y - top))
      if (horizontal >= best) return
      const midX = (left + right) / 2
      const midY = (bottom + top) / 2
      const height = this.heightAt(midX, midY)
      const verticalLowerBound = Math.max(0, Math.abs(height - point.z) - slope * Math.hypot(right - left, top - bottom) / 2)
      if (Math.hypot(horizontal, verticalLowerBound) >= best - 0.0005) return
      const sample = { x: midX, y: midY, z: height }
      const distance = V.distance(sample, point)
      if (distance < best) {
        closestPoint = sample
        best = distance
      }
      if (right - left > 0.001) {
        search(left, midX, bottom, midY, slope)
        search(midX, right, bottom, midY, slope)
        search(left, midX, midY, top, slope)
        search(midX, right, midY, top, slope)
      }
    }
    const minI = Math.floor(Math.max(-extent, point.x - best) / TILE_M)
    const maxI = Math.ceil(Math.min(extent, point.x + best) / TILE_M) - 1
    const minJ = Math.floor(Math.max(-extent, point.y - best) / TILE_M)
    const maxJ = Math.ceil(Math.min(extent, point.y + best) / TILE_M) - 1
    for (let j = minJ; j <= maxJ; j++) {
      for (let i = minI; i <= maxI; i++) {
        const tile = this.tiles.get(tileKey(i, j))
        search(i * TILE_M, (i + 1) * TILE_M, j * TILE_M, (j + 1) * TILE_M,
          tile ? tile.gradient + tile.rockGradient : this.baseGradient)
      }
    }
    return {
      signedDistance: (inside ? -1 : 1) * best, closestPoint,
      normal: this.normalAt(closestPoint.x, closestPoint.y), inside,
    }
  }
}
