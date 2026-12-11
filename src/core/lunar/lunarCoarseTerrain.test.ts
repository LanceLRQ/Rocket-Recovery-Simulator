import { describe, expect, it } from 'vitest'
import { LunarTerrainField } from './lunarTerrain'

const config = {
  terrainPreset: 'VON_KARMAN_NOMINAL', seed: 42,
  customObstacles: [
    { id: 'custom-rock', kind: 'BOULDER', x: 43.3, y: 18.9, radiusM: 1.6, heightM: 1.2, azimuthRad: 0.4 },
  ],
} as const

const outerCraters = (terrain: LunarTerrainField) => terrain.obstacles.filter(({ x, y, radiusM }) =>
  Math.max(Math.abs(x), Math.abs(y)) > 160 && radiusM >= 20)

describe('full-descent lunar terrain', () => {
  it('adds a seeded coarse crater field and a steep wall at the nominal approach', () => {
    const fullConfig = { ...config, profile: 'CE4_FULL_DESCENT' } as const
    const full = new LunarTerrainField(fullConfig)
    const hover = new LunarTerrainField(config)
    const outer = outerCraters(full)
    expect(outer.length).toBeGreaterThanOrEqual(3)
    expect(outer).toEqual(outerCraters(new LunarTerrainField(fullConfig)))
    expect(outer).not.toEqual(outerCraters(new LunarTerrainField({ ...fullConfig, seed: 43 })))
    expect(full.heightAt(86, 42)).toBeLessThan(hover.heightAt(86, 42) - 1)
    expect(full.normalAt(86, 42).z).toBeLessThan(0.88)
    const outerCrater = outer[0]
    const rayOrigin = { x: outerCrater.x, y: outerCrater.y, z: 100 }
    const down = { x: 0, y: 0, z: -1 }
    expect(full.raycast(rayOrigin, down, 200)?.point.z).toBe(full.heightAt(rayOrigin.x, rayOrigin.y))
    expect(hover.raycast(rayOrigin, down, 200)).toBeNull()
  })

  it('preserves fine terrain heights and normals, including custom rock footprints', () => {
    const hover = new LunarTerrainField(config)
    const full = new LunarTerrainField({ ...config, profile: 'CE4_FULL_DESCENT' } as const)
    const points = Array.from({ length: 61 ** 2 }, (_, i) => [2 * (i % 61) - 60, 2 * Math.floor(i / 61) - 60])
    points.push([43.3, 18.9], [44.1, 19.4], [43.7, 20.1])
    const sample = (terrain: LunarTerrainField) => points.map(([x, y]) => [terrain.heightAt(x, y), terrain.normalAt(x, y)])
    expect(sample(full)).toEqual(sample(hover))
  })
})
