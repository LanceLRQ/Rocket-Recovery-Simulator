import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { MOON_BODY } from '@/core/bodies'
import { LUNAR_TERRAIN_HALF_EXTENT_M } from '@/core/lunar/lunarConstants'
import type { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import type { TerrainField } from '@/core/terrain'

import { sculptBoulders } from './lunarBoulders'
import { makeRockTile, triangulateRockTile } from './lunarTessellation'

export type LunarWorldTerrain = TerrainField & Partial<Pick<LunarTerrainField, 'obstacles' | 'boulderFootprints' | 'halfExtentM'>>

export const LUNAR_HORIZON_EDGE_M = 1400

const localEdges = [8, 16, 24, 32, 40, 52, 64, 88, 112, 136, LUNAR_TERRAIN_HALF_EXTENT_M]

/** Smooth world-space albedo variation above the four-metre texture scale. */
function soilVariation(x: number, y: number, wavelength: number) {
  const u = x / wavelength, v = y / wavelength, i = Math.floor(u), j = Math.floor(v)
  const fx = u - i, fy = v - j, tx = fx * fx * (3 - 2 * fx), ty = fy * fy * (3 - 2 * fy)
  function value(a: number, b: number) {
    let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77) ^ 0x6d617265
    h = Math.imul(h ^ (h >>> 16), 0x21f0aaad)
    return ((h ^ (h >>> 15)) >>> 0) / 0xffffffff - 0.5
  }
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(value(i, j), value(i + 1, j), tx),
    THREE.MathUtils.lerp(value(i, j + 1), value(i + 1, j + 1), tx), ty)
}

export function horizonHeight(field: Pick<LunarWorldTerrain, 'heightAt' | 'halfExtentM'>, x: number, y: number,
  domain = field.halfExtentM ?? LUNAR_TERRAIN_HALF_EXTENT_M) {
  const edgeX = THREE.MathUtils.clamp(x, -domain, domain)
  const edgeY = THREE.MathUtils.clamp(y, -domain, domain)
  const distance = Math.hypot(x - edgeX, y - edgeY)
  const shore = field.heightAt(edgeX, edgeY)
  if (distance === 0) return shore
  const a = Math.atan2(y, x), r = Math.hypot(x, y)
  // Eroded near and far walls close the basin behind the playable DEM. The tangent falls away on a lunar radius.
  const crest = 980 + 105 * Math.sin(3 * a + 0.6) + 58 * Math.cos(7 * a)
  const ridge = Math.exp(-((r - crest) ** 2) / 25000) * (41 + 21 * Math.sin(4 * a) + 11 * Math.sin(11 * a - 1) + 4 * Math.sin(26 * a))
  const far = Math.exp(-((r - 1270 - 74 * Math.sin(5 * a)) ** 2) / 22500) * (42 + 22 * Math.cos(5 * a - 0.8))
  // The expanded basin floor exposes the outer impact field in the orbital view.
  const basinWallScale = domain > LUNAR_TERRAIN_HALF_EXTENT_M ? 0.26 : 1
  return shore * (1 - THREE.MathUtils.smoothstep(distance, 0, 540)) + basinWallScale * (ridge + far)
    - distance ** 2 / (2 * MOON_BODY.equatorialRadius)
}

export function createLunarSurface(field: LunarWorldTerrain, material: THREE.Material): THREE.Mesh[] {
  const domain = field.halfExtentM ?? LUNAR_TERRAIN_HALF_EXTENT_M
  const positiveEdges = [...localEdges, ...(domain > LUNAR_TERRAIN_HALF_EXTENT_M ? [domain] : []), LUNAR_HORIZON_EDGE_M]
  const bounds = [...positiveEdges.map(value => -value).reverse(), 0, ...positiveEdges]
  const obstacles = (field.obstacles ?? []).filter(o => o.kind !== 'SLOPE_PATCH' && o.radiusM > 0 && o.heightM > 0)
  const { segments, footprints } = sculptBoulders(obstacles.filter(o => o.kind === 'BOULDER'), field.boulderFootprints)
  const tiles = bounds.slice(1).map((top, row) => bounds.slice(1).map((right, col) => {
    const left = bounds[col], bottom = bounds[row]
    const extent = Math.max(Math.abs(left), Math.abs(right), Math.abs(top), Math.abs(bottom))
    const far = extent > domain
    const features = obstacles.filter(o => {
      const reach = o.radiusM * (o.kind === 'CRATER' ? 1.95 : 1.1)
      return o.x + reach >= left && o.x - reach <= right && o.y + reach >= bottom && o.y - reach <= top
    })
    const rocks = features.filter(o => o.kind === 'BOULDER')
    const spacing = far ? 32 : extent <= 40 ? 0.40 : extent <= 64 ? 1 : 2.5
    return { ...makeRockTile(left, right, bottom, top, spacing, segments, rocks), features, far }
  }))
  const ground: THREE.BufferGeometry[] = [], horizon: THREE.BufferGeometry[] = []
  for (const [row, line] of tiles.entries()) {
    for (const [col, tile] of line.entries()) {
      const { xs, ys, features, far } = tile
      const positions: number[] = [], colors: number[] = [], uvs: number[] = [], debris: number[] = [], indices: number[] = []
      function vertex(x: number, y: number) {
        // Use the coordinates that WebGL will actually store, even for centimetre-scale obstacles.
        x = Math.fround(x)
        y = Math.fround(y)
        const i = positions.length / 3
        positions.push(x, far ? horizonHeight(field, x, y, domain) : field.heightAt(x, y), -y)
        uvs.push(x / 4, y / 4)
        const dust = soilVariation(x, y, 27), mottling = soilVariation(x + 3, y - 7, 6.1)
        let shade = 0.348 + 0.09 * dust + 0.065 * mottling + 0.032 * soilVariation(x, y, 1.4), floor = 0, exposed = 0
        for (const feature of features) {
          const dx = (x - feature.x) / feature.radiusM, dy = (y - feature.y) / feature.radiusM
          const q2 = dx * dx + dy * dy
          if (feature.kind === 'BOULDER') {
            if (q2 < 1.2) {
              const radius = footprints.get(feature)!(x - feature.x, y - feature.y)
              exposed = Math.max(exposed, 1 - THREE.MathUtils.smoothstep(radius, 0.88, 1))
            }
          } else if (q2 < 1.95 ** 2) {
            const q = Math.sqrt(q2)
            floor = Math.max(floor, 1 - THREE.MathUtils.smoothstep(q, 0.42, 0.94))
            const a = Math.atan2(dy, dx) + feature.x * 0.3
            const rays = 0.54 + 0.22 * Math.sin(9 * a) + 0.16 * Math.sin(17 * a + q * 2)
            const blanket = (1 - THREE.MathUtils.smoothstep(q, 1, 1.88 + 0.07 * Math.sin(8 * a))) * THREE.MathUtils.smoothstep(q, 0.75, 1)
            shade += 0.15 * rays * blanket
          }
        }
        shade = Math.min(0.56, shade) + (0.044 + 0.062 * mottling) * exposed - 0.024 * floor
        colors.push(shade * 1.035, shade, shade * (0.94 + 0.06 * exposed))
        debris.push(floor * (1 - exposed), exposed)
        return i
      }
      triangulateRockTile(tile, line[col - 1], line[col + 1], tiles[row - 1]?.[col], tiles[row + 1]?.[col], vertex, indices)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
      geometry.setAttribute('surfaceDetail', new THREE.Float32BufferAttribute(debris, 2))
      geometry.setIndex(indices)
      geometry.computeVertexNormals()
      // Shared edges also need the same lighting normal at both resolutions.
      const normal = geometry.getAttribute('normal')
      for (let k = 0; k < positions.length; k += 3) {
        const x = positions[k], y = -positions[k + 2]
        if (x !== xs[0] && x !== xs[xs.length - 1] && y !== ys[0] && y !== ys[ys.length - 1]) continue
        if (Math.max(Math.abs(x), Math.abs(y)) <= domain) {
          const n = field.normalAt(x, y)
          normal.setXYZ(k / 3, n.x, n.z, -n.y)
        } else {
          const dx = horizonHeight(field, x - 1, y, domain) - horizonHeight(field, x + 1, y, domain)
          const dy = horizonHeight(field, x, y - 1, domain) - horizonHeight(field, x, y + 1, domain)
          const length = Math.hypot(dx, dy, 2)
          normal.setXYZ(k / 3, dx / length, 2 / length, -dy / length)
        }
      }
      const batch = far ? horizon : ground
      batch.push(geometry)
    }
  }
  return [ground, horizon].map((pieces, i) => {
    const merged = mergeGeometries(pieces)!
    for (const piece of pieces) piece.dispose()
    const mesh = new THREE.Mesh(merged, material)
    mesh.name = i === 0 ? 'lunar-landing-dem' : 'von-karman-horizon'
    mesh.castShadow = mesh.receiveShadow = i === 0
    return mesh
  })
}
