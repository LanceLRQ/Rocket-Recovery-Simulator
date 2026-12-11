import type { RockEdge } from './lunarBoulders'

type Tile = ReturnType<typeof makeRockTile>
const sorted = (v: Iterable<number>) => [...new Set(v)].sort((a, b) => a - b)
const uniform = (a: number, b: number, step: number) => {
  const n = Math.ceil((b - a) / step)
  return Array.from({ length: n + 1 }, (_, i) => Math.fround(a + (b - a) * i / n))
}

function yAt({ a, b }: RockEdge, x: number) {
  if (x === a.x) return a.y
  if (x === b.x) return b.y
  return Math.fround(a.y + (b.y - a.y) * ((x - a.x) / (b.x - a.x)))
}

/** Vertical slabs start at every projected corner or crossing, so their rock edges never cross internally. */
export function makeRockTile(left: number, right: number, bottom: number, top: number, spacing: number, all: RockEdge[], centers: { x: number; y: number; radiusM: number }[]) {
  const edges = all.filter(({ a, b }) => Math.min(a.x, b.x) <= right && Math.max(a.x, b.x) >= left
    && Math.min(a.y, b.y) <= top && Math.max(a.y, b.y) >= bottom)
  const xs = new Set(uniform(left, right, spacing))
  const addX = (x: number) => { if (x > left && x < right) xs.add(Math.fround(x)) }
  for (const o of centers) addX(o.x)
  for (const [i, edge] of edges.entries()) {
    const { a, b } = edge
    if (a.y >= bottom && a.y <= top) addX(a.x)
    if (b.y >= bottom && b.y <= top) addX(b.x)
    for (const y of [bottom, top]) {
      if ((y - a.y) * (y - b.y) < 0) addX(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y))
    }
    for (let j = 0; j < i; j++) {
      const { a: c, b: d } = edges[j]
      const dx = b.x - a.x, dy = b.y - a.y, ex = d.x - c.x, ey = d.y - c.y
      const denom = dx * ey - dy * ex
      if (Math.abs(denom) < 1e-12) continue
      const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / denom
      const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / denom
      if (t > 0 && t < 1 && u > 0 && u < 1 && a.y + t * dy >= bottom && a.y + t * dy <= top) addX(a.x + t * dx)
    }
  }
  return { xs: sorted(xs), ys: uniform(bottom, top, spacing), centers, edges, bottom, top }
}

function columnSamples(tile: Tile, x: number) {
  const ys = new Set(tile.ys)
  for (const o of tile.centers) {
    if (Math.abs(x - o.x) <= o.radiusM && o.y > tile.bottom && o.y < tile.top) ys.add(Math.fround(o.y))
  }
  for (const edge of tile.edges) {
    if ((x - edge.a.x) * (x - edge.b.x) > 0) continue
    for (const y of edge.a.x === edge.b.x ? [edge.a.y, edge.b.y] : [yAt(edge, x)]) {
      if (y > tile.bottom && y < tile.top) ys.add(y)
    }
  }
  return sorted(ys)
}

/** Each slab is triangulated between successive rock edges. Neighbours contribute the complete common boundary. */
export function triangulateRockTile(tile: Tile, west: Tile | undefined, east: Tile | undefined,
  south: Tile | undefined, north: Tile | undefined, vertex: (x: number, y: number) => number, indices: number[]) {
  const { xs, bottom, top } = tile
  const columns = xs.map((x, i) => {
    const neighbour = i === 0 ? west : i === xs.length - 1 ? east : undefined
    const ys = columnSamples(tile, x)
    const ordinates = neighbour ? sorted([...ys, ...columnSamples(neighbour, x)]) : ys
    return { ys: ordinates, ids: ordinates.map(y => vertex(x, y)), index: new Map(ordinates.map((y, j) => [y, j])) }
  })
  for (let i = 0; i < xs.length - 1; i++) {
    const x = xs[i], next = xs[i + 1], middle = (x + next) / 2
    const left = columns[i], right = columns[i + 1]
    const lastL = left.ys.length - 1, lastR = right.ys.length - 1
    const lines = [{ l: 0, r: 0 }, { l: lastL, r: lastR }]
    for (const edge of tile.edges) {
      if ((middle - edge.a.x) * (middle - edge.b.x) >= 0) continue
      const y = yAt(edge, middle)
      if (y <= bottom || y >= top) continue
      const l = Math.max(bottom, Math.min(top, yAt(edge, x))), r = Math.max(bottom, Math.min(top, yAt(edge, next)))
      lines.push({ l: left.index.get(l)!, r: right.index.get(r)! })
    }
    lines.sort((a, b) => (left.ys[a.l] + right.ys[a.r]) - (left.ys[b.l] + right.ys[b.r]))
    // Intersections rounded to a float can reverse a pair on one end by an ULP.
    // Collapse the two constraints onto that same node to retain a closed surface.
    for (let j = 1; j < lines.length; j++) {
      lines[j].l = Math.max(lines[j - 1].l, lines[j].l)
      lines[j].r = Math.max(lines[j - 1].r, lines[j].r)
    }
    // The only extra vertices along horizontal borders belong to the neighbouring slab grid.
    const lower = south?.xs.filter(v => v > x && v < next).map(v => vertex(v, bottom))
    const upper = north?.xs.filter(v => v > x && v < next).map(v => vertex(v, top)).reverse()
    for (let n = 1; n < lines.length; n++) {
      let { l, r } = lines[n - 1]
      const { l: endL, r: endR } = lines[n]
      while (l < endL || r < endR) {
        const advanceR = r < endR && (l === endL || right.ys[r + 1] <= left.ys[l + 1])
        const a = left.ids[l], b = right.ids[r], c = advanceR ? right.ids[++r] : left.ids[++l]
        if (lower?.length && a === left.ids[0] && b === right.ids[0]) {
          let from = a
          for (const id of lower) { indices.push(from, id, c); from = id }
          indices.push(from, b, c)
        } else if (upper?.length && r === lastR && l === lastL) {
          const opposite = advanceR ? b : a
          let from = right.ids[lastR]
          for (const id of upper) { indices.push(from, id, opposite); from = id }
          indices.push(from, left.ids[lastL], opposite)
        } else indices.push(a, b, c)
      }
    }
  }
}
