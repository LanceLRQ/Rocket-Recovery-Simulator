import { describe, expect, it } from 'vitest'
import type { LidarReturn, LidarScanObservation } from '@/core/lunar/types'
import { Q } from '@/core/math'
import { buildHazardMap, euclideanDistanceTransform } from './hazardMap'

function scan(heightAt: (x: number, y: number) => number, occluded = false): LidarScanObservation {
  const resolution = 41
  const spacingM = 0.25
  const returns: LidarReturn[] = []
  for (let row = 0; row < resolution; row++) {
    for (let col = 0; col < resolution; col++) {
      const x = (col - 20) * spacingM
      const y = (row - 20) * spacingM
      returns.push(occluded && x >= 0 && x <= 1.5 && Math.abs(y) < 2
        ? { flag: 'OCCLUDED', projected: { x, y } }
        : { flag: 'VALID', point: { x, y, z: heightAt(x, y) } })
    }
  }
  return {
    t: 0, position: { x: 0, y: 0, z: 45 }, attitude: Q.identity(),
    resolution, spacingM, altitudeM: 45, durationS: 0.25, returns,
  }
}

describe('lunar point cloud DEM', () => {
  it('fits the plane slope in ENU and preserves a narrow obstacle peak', () => {
    const plane = buildHazardMap(scan((x, y) => 0.08 * x - 0.04 * y + 1.5))
    const center = Math.round(-plane.originY / plane.spacingM) * plane.width + Math.round(-plane.originX / plane.spacingM)
    expect(plane.elevation[center]).toBeCloseTo(1.5, 8)
    expect(plane.slopeRad[center]).toBeCloseTo(Math.atan(Math.hypot(0.08, 0.04)), 8)
    expect(plane.roughnessM[center]).toBeLessThan(1e-9)
    expect(plane.safe[center]).toBe(1)

    const rock = buildHazardMap(scan((x, y) => 0.08 * x - 0.04 * y + (x === 0 && y === 0 ? 0.29 : 0)))
    expect(rock.roughnessM[center]).toBeGreaterThan(0.25)
    expect(rock.safe[center]).toBe(0)
  })

  it('counts a real shadow as missing evidence and invalidates the footprint', () => {
    const map = buildHazardMap(scan(() => 0, true))
    const center = Math.round(-map.originY / map.spacingM) * map.width + Math.round(-map.originX / map.spacingM)
    expect(map.occlusion[center]).toBeGreaterThan(0.15)
    expect(map.elevation[center]).toBeNaN()
    expect(map.safe[center]).toBe(0)
  })

  it('keeps a foreground echo separate from the blind bin behind it', () => {
    const observation = scan(() => 0, true)
    const returns = [...observation.returns]
    returns[20 * observation.resolution + 20] = {
      flag: 'OCCLUDED', point: { x: -2, y: 0, z: 0.36 }, projected: { x: 0, y: 0 },
    }
    const map = buildHazardMap({ ...observation, returns })
    const center = Math.round(-map.originY / map.spacingM) * map.width + Math.round(-map.originX / map.spacingM)
    expect(map.elevation[center]).toBeNaN()
    expect(map.elevation[center - 8]).toBeCloseTo(0.18)
    expect(map.roughnessM[center - 8]).toBeGreaterThan(0.25)
  })

  it('agrees with a brute-force Euclidean distance transform on a rectangular grid', () => {
    const width = 13, height = 7
    const hazards = [2, 39, 70]
    const safe = new Uint8Array(width * height).fill(1)
    for (const index of hazards) safe[index] = 0
    const edt = euclideanDistanceTransform(safe, width, height, 0.25)
    for (let i = 0; i < safe.length; i++) {
      const expected = Math.min(...hazards.map(h => Math.hypot(i % width - h % width, Math.floor(i / width) - Math.floor(h / width))))
      expect(edt[i]).toBeCloseTo(expected * 0.25, 12)
    }
    expect(euclideanDistanceTransform(new Uint8Array([1, 1]), 2, 1, 1)[0]).toBe(Infinity)
  })
})
