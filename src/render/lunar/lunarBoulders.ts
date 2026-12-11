import type { LunarCustomObstacle } from '@/core/lunar/types'
import { LUNAR_BOULDER_CROWN_FRACTION as crown, type LunarTerrainField } from '@/core/lunar/lunarTerrain'

export interface Point2 { x: number; y: number }
export interface RockEdge { a: Point2; b: Point2 }
interface Facet { polygon: Point2[]; z: (p: Point2) => number }
interface Rock { obstacle: LunarCustomObstacle; facets: Facet[]; edges: RockEdge[]; radiusAt: (dx: number, dy: number) => number }

const corner = Math.SQRT2 - 1
const octagon = [[1, corner], [corner, 1], [-corner, 1], [-1, corner], [-1, -corner], [-corner, -1], [corner, -1], [1, -corner]]

function inside(p: Point2, polygon: Point2[]) {
  return polygon.every((a, i) => {
    const b = polygon[(i + 1) % polygon.length]
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= -1e-8
  })
}

/** All visible breaklines, including the crease where two overlapping rock faces exchange height order. */
export function sculptBoulders(boulders: readonly LunarCustomObstacle[], profiles?: LunarTerrainField['boulderFootprints']) {
  const rocks: Rock[] = boulders.map(o => {
    const profile = profiles?.get(o)
    const cs = profile?.cos ?? Math.cos(o.azimuthRad), sn = profile?.sin ?? Math.sin(o.azimuthRad)
    const minor = profile ? 1 / profile.inverseMinorRadius : o.radiusM
    const ring = (scale: number) => octagon.map(([u, v]) => ({
      x: o.x + scale * (u * o.radiusM * cs - v * minor * sn),
      y: o.y + scale * (u * o.radiusM * sn + v * minor * cs),
    }))
    const foot = ring(1), top = ring(crown)
    const edges: RockEdge[] = [], facets: Facet[] = [{ polygon: top, z: () => o.heightM }]
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8, a = foot[i], b = foot[j], t = top[i]
      edges.push({ a, b }, { a: t, b: top[j] }, { a, b: t })
      const nx = a.y - b.y, ny = b.x - a.x
      const scale = o.heightM / (nx * (t.x - a.x) + ny * (t.y - a.y))
      facets.push({ polygon: [a, b, top[j], t], z: p => scale * (nx * (p.x - a.x) + ny * (p.y - a.y)) })
    }
    const radiusAt = (dx: number, dy: number) => {
      const u = Math.abs(dx * cs + dy * sn) / o.radiusM, v = Math.abs(dy * cs - dx * sn) / minor
      return Math.max(u, v, (u + v) * Math.SQRT1_2)
    }
    return { obstacle: o, facets, edges, radiusAt }
  })
  const edges = rocks.flatMap(rock => rock.edges)
  for (let i = 0; i < rocks.length; i++) {
    const a = rocks[i], oa = a.obstacle
    for (let j = 0; j < i; j++) {
      const b = rocks[j], ob = b.obstacle
      if (Math.hypot(oa.x - ob.x, oa.y - ob.y) > 1.09 * (oa.radiusM + ob.radiusM)) continue
      for (const face of a.facets) for (const other of b.facets) {
        const points: Point2[] = []
        for (const [from, against] of [[face, other], [other, face]]) {
          for (let k = 0; k < from.polygon.length; k++) {
            const p = from.polygon[k], q = from.polygon[(k + 1) % from.polygon.length]
            const u = face.z(p) - other.z(p), v = face.z(q) - other.z(q)
            if (u * v > 0 || Math.abs(u - v) < 1e-10) continue
            const t = u / (u - v), hit = { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) }
            if (inside(hit, against.polygon) && !points.some(s => Math.hypot(s.x - hit.x, s.y - hit.y) < 1e-7)) points.push(hit)
          }
        }
        if (points.length >= 2) edges.push({ a: points[0], b: points[1] })
      }
    }
  }
  // Quantize once so intersecting tiles share exactly the same projected coordinates.
  const segments = edges.map(({ a, b }) => ({
    a: { x: Math.fround(a.x), y: Math.fround(a.y) }, b: { x: Math.fround(b.x), y: Math.fround(b.y) },
  }))
  return { segments, footprints: new Map(rocks.map(r => [r.obstacle, r.radiusAt])) }
}
