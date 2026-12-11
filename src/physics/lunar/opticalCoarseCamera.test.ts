import { describe, expect, it } from 'vitest'
import { Q, V } from '@/core/math'
import { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import type { LunarNavigation, OpticalCoarseObservation } from '@/core/lunar/types'
import { simulateOpticalCoarseCamera } from './sensorSimulation'

const config = { profile: 'CE4_FULL_DESCENT', terrainPreset: 'VON_KARMAN_NOMINAL', seed: 42, customObstacles: [] } as const

function pose(x: number, y: number): LunarNavigation {
  return {
    t: 530, position: { x, y, z: 2000 }, velocity: V.zero(), attitude: Q.identity(),
    angularVelocity: V.zero(), altitudeM: 2000, gammaCutoff: false, propellantKg: 160,
  }
}

function grayAt(image: OpticalCoarseObservation, x: number, y: number): number {
  const col = Math.round((x - image.originX) / image.spacingM)
  const row = Math.round((y - image.originY) / image.spacingM)
  return image.grayscale[row * image.resolution + col]
}

describe('coarse optical camera', () => {
  it('captures a deterministic 96 by 96 rectified image with a dark approach crater', () => {
    const terrain = new LunarTerrainField(config)
    const nav = pose(86, 42)
    const image = simulateOpticalCoarseCamera(terrain, nav, { seed: 17 })
    expect(image.resolution).toBe(96)
    expect(image.grayscale).toHaveLength(9216)
    expect(image.t).toBe(nav.t)
    expect(image.position).toEqual(nav.position)
    expect(image.altitudeM).toBe(2000)
    expect(image.spacingM * image.resolution).toBeCloseTo(705.31, 2)
    expect(image.originX + 47.5 * image.spacingM).toBeCloseTo(86)
    expect(image.originY + 47.5 * image.spacingM).toBeCloseTo(42)
    expect(image.grayscale.every(value => value >= 0 && value <= 1)).toBe(true)
    expect(image.grayscale).toEqual(simulateOpticalCoarseCamera(terrain, nav, { seed: 17 }).grayscale)
    const noisy = simulateOpticalCoarseCamera(terrain, nav, { seed: 18 })
    expect(image.grayscale.some((value, index) => value !== noisy.grayscale[index])).toBe(true)
    expect(grayAt(image, 86, 42)).toBeLessThan(0.12)
    expect(grayAt(image, -95, 30)).toBeGreaterThan(0.25)
  })

  it('casts a dark shadow onto a separately lit receiver', () => {
    const base = new LunarTerrainField(config)
    const terrain = new LunarTerrainField({ ...config, customObstacles: [
      { id: 'cast-shadow', kind: 'BOULDER', x: 29.9, y: -18.85, radiusM: 3.5, heightM: 16, azimuthRad: 0 },
    ] })
    const nav = pose(36.3265, -28.6735)
    expect(terrain.normalAt(40, -25)).toEqual(base.normalAt(40, -25))
    expect(grayAt(simulateOpticalCoarseCamera(base, nav, { seed: 17 }), 40, -25)).toBeGreaterThan(0.25)
    expect(grayAt(simulateOpticalCoarseCamera(terrain, nav, { seed: 17 }), 40, -25)).toBeLessThan(0.02)
  })
})
