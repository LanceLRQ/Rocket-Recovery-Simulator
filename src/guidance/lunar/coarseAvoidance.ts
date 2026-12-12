import type { CoarseHazardMap, OpticalCoarseObservation } from '@/core/lunar/types'
import { euclideanDistanceTransform } from './hazardMap'

const SHADOW_GRAY = 0.12
const MAX_SAFE_RISK = 0.36
export const MAX_DIVERT_M = 140
const MEDIAN_RADIUS = 2
const MEDIAN_WIDTH = 2 * MEDIAN_RADIUS + 1

/** Rank shadow and texture hazards directly in the camera raster. */
export function selectCoarseTarget({
  position, resolution, originX, originY, spacingM, grayscale,
}: OpticalCoarseObservation): { map: CoarseHazardMap; target?: { x: number; y: number } } {
  // At the 2 km gate, a five-pixel window preserves large crater shadows while
  // leaving small craters and isolated rocks for the fine scan.
  const coarseGray = new Float32Array(resolution ** 2)
  const window = new Float32Array(MEDIAN_WIDTH ** 2)
  for (let row = MEDIAN_RADIUS; row < resolution - MEDIAN_RADIUS; row++) {
    for (let col = MEDIAN_RADIUS; col < resolution - MEDIAN_RADIUS; col++) {
      let sample = 0
      for (let dy = -MEDIAN_RADIUS; dy <= MEDIAN_RADIUS; dy++) {
        for (let dx = -MEDIAN_RADIUS; dx <= MEDIAN_RADIUS; dx++) {
          window[sample++] = grayscale[(row + dy) * resolution + col + dx]
        }
      }
      coarseGray[row * resolution + col] = window.sort()[(window.length - 1) / 2]
    }
  }

  const risk = new Float32Array(resolution ** 2).fill(1)
  const safe = new Uint8Array(resolution ** 2)
  const border = MEDIAN_RADIUS + 1
  for (let row = border; row < resolution - border; row++) {
    for (let col = border; col < resolution - border; col++) {
      const index = row * resolution + col
      let shadowCount = 0
      let sum = 0
      let squares = 0
      let sobelX = 0
      let sobelY = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const gray = coarseGray[index + dy * resolution + dx]
          shadowCount += Number(gray < SHADOW_GRAY)
          sum += gray
          squares += gray ** 2
          sobelX += gray * dx * (2 - Math.abs(dy))
          sobelY += gray * dy * (2 - Math.abs(dx))
        }
      }
      const contrast = Math.sqrt(Math.max(0, squares / 9 - (sum / 9) ** 2))
      const edge = Math.hypot(sobelX, sobelY) / 4
      risk[index] = coarseGray[index] < SHADOW_GRAY ? 1 : Math.min(1, 1.2 * shadowCount / 9 + 1.9 * edge + 1.6 * contrast)
      safe[index] = Number(risk[index] <= MAX_SAFE_RISK)
    }
  }

  const marginM = euclideanDistanceTransform(safe, resolution, resolution, spacingM)
  let best = Infinity
  let target: { x: number; y: number } | undefined
  for (let index = 0; index < safe.length; index++) {
    if (marginM[index] < 1.5 * spacingM) continue
    const x = originX + index % resolution * spacingM
    const y = originY + Math.floor(index / resolution) * spacingM
    const divertM = Math.hypot(x - position.x, y - position.y)
    if (divertM > MAX_DIVERT_M) continue
    const score = Math.hypot(x, y) + 0.05 * divertM + 20 * risk[index] + 12 * Math.max(0, 1 - marginM[index] / 30)
    if (score < best) {
      best = score
      target = { x, y }
    }
  }
  return { map: { width: resolution, height: resolution, originX, originY, spacingM, risk, safe, marginM }, target }
}
