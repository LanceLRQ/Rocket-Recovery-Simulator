import { LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import type { HazardMapGrid, LidarScanObservation } from '@/core/lunar/types'

/** Separable lower envelopes of parabolas, with unsafe sites at distance zero. */
export function euclideanDistanceTransform(safe: Uint8Array, width: number, height: number, spacingM: number): Float64Array {
  const size = Math.max(width, height)
  const input = new Float64Array(size)
  const output = new Float64Array(size)
  const vertices = new Int32Array(size)
  const crossings = new Float64Array(size + 1)
  const result = new Float64Array(width * height)

  function transform(length: number): void {
    let last = -1
    for (let i = 0; i < length; i++) {
      if (!Number.isFinite(input[i])) continue
      let intersection = -Infinity
      while (last >= 0) {
        const j = vertices[last]
        intersection = ((input[i] + i * i) - (input[j] + j * j)) / (2 * (i - j))
        if (intersection > crossings[last]) break
        last--
      }
      vertices[++last] = i
      crossings[last] = last === 0 ? -Infinity : intersection
      crossings[last + 1] = Infinity
    }
    if (last < 0) {
      output.fill(Infinity, 0, length)
      return
    }
    let segment = 0
    for (let i = 0; i < length; i++) {
      while (crossings[segment + 1] < i) segment++
      const j = vertices[segment]
      output[i] = input[j] + (i - j) ** 2
    }
  }

  for (let row = 0; row < height; row++) {
    const offset = row * width
    for (let col = 0; col < width; col++) input[col] = safe[offset + col] ? Infinity : 0
    transform(width)
    result.set(output.subarray(0, width), offset)
  }
  for (let col = 0; col < width; col++) {
    for (let row = 0; row < height; row++) input[row] = result[row * width + col]
    transform(height)
    for (let row = 0; row < height; row++) result[row * width + col] = spacingM * Math.sqrt(output[row])
  }
  return result
}

export function buildHazardMap(scan: LidarScanObservation): HazardMapGrid {
  const { x: centerX, y: centerY } = scan.position
  const spacingM = scan.spacingM
  let left = -Math.floor(scan.resolution / 2)
  let bottom = left
  let right = left + scan.resolution - 1
  let top = right
  // Preserve one lattice anchored to the scan center, even when yaw rotates the footprint.
  for (const echo of scan.returns) {
    if (echo.flag === 'OUT_OF_RANGE') continue
    for (const point of [echo.point, echo.projected]) {
      if (!point) continue
      const col = Math.round((point.x - centerX) / spacingM), row = Math.round((point.y - centerY) / spacingM)
      left = Math.min(left, col)
      right = Math.max(right, col)
      bottom = Math.min(bottom, row)
      top = Math.max(top, row)
    }
  }
  const width = right - left + 1, height = top - bottom + 1
  const originX = centerX + left * spacingM, originY = centerY + bottom * spacingM
  const size = width * height
  const elevation = new Float64Array(size).fill(NaN)
  const minimum = new Float64Array(size).fill(Infinity)
  const maximum = new Float64Array(size).fill(-Infinity)
  const occluded = new Uint8Array(size)
  const weightedHeights = new Float64Array(size)
  const weights = new Float64Array(size)
  for (const echo of scan.returns) {
    if (echo.flag === 'OUT_OF_RANGE') continue
    if (echo.projected && echo.flag === 'OCCLUDED') {
      const col = Math.round((echo.projected.x - centerX) / spacingM) - left
      const row = Math.round((echo.projected.y - centerY) / spacingM) - bottom
      if (col >= 0 && col < width && row >= 0 && row < height) occluded[row * width + col] = 1
    }
    if (!echo.point) continue
    const { x, y, z } = echo.point
    const u = (x - centerX) / spacingM, v = (y - centerY) / spacingM
    const col = Math.round(u), row = Math.round(v)
    const index = (row - bottom) * width + col - left
    const weight = 1 / (0.1 + (u - col) ** 2 + (v - row) ** 2)
    weightedHeights[index] += z * weight
    weights[index] += weight
    minimum[index] = Math.min(minimum[index], z)
    maximum[index] = Math.max(maximum[index], z)
  }
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = row * width + col
      if (weights[i] > 0) elevation[i] = weightedHeights[i] / weights[i]
      else if (!occluded[i] && col > 0 && col < width - 1 && row > 0 && row < height - 1) {
        // Interpolate small rasterization gaps between observed samples. A known blind bin stays empty.
        const horizontal = weights[i - 1] > 0 && weights[i + 1] > 0
        const vertical = weights[i - width] > 0 && weights[i + width] > 0
        let sum = 0
        if (horizontal) sum += weightedHeights[i - 1] / weights[i - 1] + weightedHeights[i + 1] / weights[i + 1]
        if (vertical) sum += weightedHeights[i - width] / weights[i - width] + weightedHeights[i + width] / weights[i + width]
        if (horizontal || vertical) elevation[i] = sum / (horizontal && vertical ? 4 : 2)
      }
    }
  }

  const slopeRad = new Float64Array(size).fill(Infinity)
  const roughnessM = new Float64Array(size).fill(Infinity)
  const occlusion = new Float64Array(size)
  const safe = new Uint8Array(size)
  const radius = Math.floor(3 / spacingM)
  const rows = Array.from({ length: 2 * radius + 1 }, (_, i) => {
    const dy = i - radius
    return Math.floor(Math.sqrt(9 - (dy * spacingM) ** 2) / spacingM + 1e-9)
  })
  const windowSize = rows.reduce((sum, dx) => sum + (2 * dx + 1), 0)
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const index = row * width + col
      let n = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0
      const start = Math.max(-radius, -row), end = Math.min(radius, height - 1 - row)
      for (let dy = start; dy <= end; dy++) {
        const reach = rows[dy + radius]
        const offset = index + dy * width
        for (let dx = Math.max(-reach, -col); dx <= Math.min(reach, width - 1 - col); dx++) {
          const z = elevation[offset + dx]
          if (!Number.isFinite(z)) continue
          n++
          sx += dx; sy += dy; sz += z
          sxx += dx * dx; syy += dy * dy; sxy += dx * dy
          sxz += dx * z; syz += dy * z
        }
      }
      occlusion[index] = 1 - n / windowSize
      if (n < 3) continue
      const xx = sxx - sx * sx / n, yy = syy - sy * sy / n, xy = sxy - sx * sy / n
      const xz = sxz - sx * sz / n, yz = syz - sy * sz / n
      const determinant = xx * yy - xy * xy
      if (determinant <= 0) continue
      const a = (xz * yy - yz * xy) / determinant, b = (yz * xx - xz * xy) / determinant
      const c = (sz - a * sx - b * sy) / n
      const slope = Math.atan(Math.hypot(a, b) / spacingM)
      let roughness = 0
      for (let dy = start; dy <= end; dy++) {
        const reach = rows[dy + radius]
        const offset = index + dy * width
        const planeY = b * dy + c
        for (let dx = Math.max(-reach, -col); dx <= Math.min(reach, width - 1 - col); dx++) {
          const i = offset + dx
          if (weights[i] === 0) continue
          const plane = a * dx + planeY
          // Retain both extrema when multiple echoes contribute to the same DEM bin.
          roughness = Math.max(roughness, maximum[i] - plane, plane - minimum[i])
        }
      }
      slopeRad[index] = slope
      roughnessM[index] = roughness
      if (Number.isFinite(elevation[index]) && occlusion[index] <= 0.15 && slope <= LUNAR_LIMITS.slopeRad &&
          roughness <= LUNAR_LIMITS.roughnessM) safe[index] = 1
    }
  }
  return {
    width, height, originX, originY, spacingM, elevation, slopeRad, roughnessM, occlusion, safe,
    marginM: euclideanDistanceTransform(safe, width, height, spacingM),
  }
}
