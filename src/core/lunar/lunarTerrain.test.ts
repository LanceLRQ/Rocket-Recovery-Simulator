import { describe, expect, it } from 'vitest'
import { LUNAR_TERRAIN_PRESETS, type LunarCustomObstacle, type LunarSimConfig } from './types'
import { LunarTerrainField } from './lunarTerrain'

const nominal = { terrainPreset: 'VON_KARMAN_NOMINAL', seed: 4, customObstacles: [] } as const
type TerrainConfig = Pick<LunarSimConfig, 'terrainPreset' | 'seed' | 'customObstacles'>

function obstacle(kind: LunarCustomObstacle['kind'], radiusM: number, heightM: number): LunarCustomObstacle {
  return { id: 'custom', kind, x: 43, y: 41, radiusM, heightM, azimuthRad: Math.PI / 4 }
}

describe('LunarTerrainField', () => {
  it('generates repeatable, distinct seeded fields for all five presets', () => {
    const signature = (config: TerrainConfig) => {
      const terrain = new LunarTerrainField(config)
      return [-16, -8, 0, 8, 16, 50].map((x, i) => terrain.heightAt(x, i - 3))
    }
    const signatures = LUNAR_TERRAIN_PRESETS.map(terrainPreset => {
      const config = { ...nominal, terrainPreset }
      expect(signature(config)).toEqual(signature(config))
      expect(signature(config)).not.toEqual(signature({ ...config, seed: 22 }))
      return JSON.stringify(signature(config))
    })
    expect(new Set(signatures).size).toBe(5)
  })

  it('lays the nominal aim point on the wall of a roughly 22 m crater', () => {
    const terrain = new LunarTerrainField(nominal)
    expect(terrain.obstacles.some(item => item.kind === 'CRATER' && item.radiusM >= 10 && item.radiusM <= 13)).toBe(true)
    expect(Math.acos(terrain.normalAt(0, 0).z) * 180 / Math.PI).toBeGreaterThan(12)
  })

  it('applies a rock, crater bowl and rim, and directional slope without mutating the base field', () => {
    const base = new LunarTerrainField(nominal)
    const rock = new LunarTerrainField({ ...nominal, customObstacles: [obstacle('BOULDER', 2, 3)] })
    const crater = new LunarTerrainField({ ...nominal, customObstacles: [obstacle('CRATER', 3, 2)] })
    const slope = new LunarTerrainField({ ...nominal, customObstacles: [obstacle('SLOPE_PATCH', 3, 2)] })
    const height = base.heightAt(43, 41)
    expect(rock.heightAt(43, 41) - height).toBeCloseTo(3)
    expect(rock.heightAt(46, 41)).toBe(base.heightAt(46, 41))
    expect(crater.heightAt(43, 41) - height).toBeCloseTo(-2)
    expect(crater.heightAt(46, 41)).toBeGreaterThan(base.heightAt(46, 41) + 0.15)
    expect(slope.heightAt(43, 41)).toBeGreaterThan(height)
    expect(slope.normalAt(43, 41).x).toBeLessThan(base.normalAt(43, 41).x)
    expect(base.heightAt(43, 41)).toBe(height)
  })

  it('intersects the same terrain profile seen by normals and signed distance', () => {
    const terrain = new LunarTerrainField({ ...nominal, customObstacles: [obstacle('BOULDER', 2, 3)] })
    const to = { x: 43, y: 41, z: terrain.heightAt(43, 41) }
    const origin = { x: 41, y: 39, z: 65 }
    const direction = { x: to.x - origin.x, y: to.y - origin.y, z: to.z - origin.z }
    const hit = terrain.raycast(origin, direction)!
    expect(hit.point.x).toBeCloseTo(to.x, 4)
    expect(hit.point.y).toBeCloseTo(to.y, 4)
    expect(hit.point.z).toBeCloseTo(to.z, 4)
    expect(hit.normal).toEqual(terrain.normalAt(hit.point.x, hit.point.y))
    expect(terrain.raycast(origin, direction, hit.distance - 0.1)).toBeNull()
    expect(terrain.raycast(origin, { x: 0, y: 0, z: 1 })).toBeNull()
    expect(terrain.signedDistance(hit.point).signedDistance).toBeCloseTo(0, 5)
    expect(terrain.signedDistance({ ...hit.point, z: hit.point.z - 0.3 }).inside).toBe(true)
    expect(terrain.signedDistance({ ...hit.point, z: hit.point.z + 0.3 }).signedDistance).toBeCloseTo(0.3, 2)
  })

  it('strikes the near face of a narrow rock before a later terrain crossing', () => {
    const terrain = new LunarTerrainField({ ...nominal, customObstacles: [obstacle('BOULDER', 0.18, 2)] })
    const z = terrain.heightAt(43, 41) - 0.9
    const hit = terrain.raycast({ x: 40, y: 41, z }, { x: 2, y: 0, z: -0.008 }, 6)!
    expect(hit.point.x).toBeLessThan(43)
    expect(hit.point.x).toBeGreaterThan(42.8)
    expect(hit.point.z).toBeCloseTo(terrain.heightAt(hit.point.x, hit.point.y), 5)
  })
})
