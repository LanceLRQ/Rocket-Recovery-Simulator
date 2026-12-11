import { describe, expect, it } from 'vitest'
import type { HazardMapGrid, LunarNavigation } from '@/core/lunar/types'
import { DEG, Q } from '@/core/math'
import { evaluateFootpadLanding, selectLunarSite } from './siteSelector'

const nav: LunarNavigation = {
  t: 14, position: { x: 0, y: 0, z: 100 }, velocity: { x: 0, y: 0, z: 0 },
  attitude: Q.identity(), angularVelocity: { x: 0, y: 0, z: 0 },
  propellantKg: 90, altitudeM: 100, gammaCutoff: false,
}

function grid(heightAt = (_x: number, _y: number) => 0): HazardMapGrid {
  const width = 101, height = 101, spacingM = 0.5
  const originX = -25, originY = -25
  const length = width * height
  return {
    width, height, spacingM, originX, originY,
    elevation: Float64Array.from({ length }, (_, i) => heightAt(originX + (i % width) * spacingM, originY + Math.floor(i / width) * spacingM)),
    slopeRad: new Float64Array(length), roughnessM: new Float64Array(length),
    occlusion: new Float64Array(length), marginM: new Float64Array(length).fill(8),
    safe: new Uint8Array(length).fill(1),
  }
}

describe('lunar site selection', () => {
  it('keeps a fuel-limited target inside its reachable disk', () => {
    const map = grid()
    map.slopeRad.fill(7 * DEG)
    map.roughnessM.fill(0.18)
    for (let i = 0; i < map.safe.length; i++) {
      if (i % map.width > 94) {
        map.slopeRad[i] = 0
        map.roughnessM[i] = 0
      }
    }
    const limited = { ...nav, propellantKg: 29 }
    const baseline = selectLunarSite(map, 'BASELINE_COST', limited)
    const fuel = selectLunarSite(map, 'FUEL_REACHABLE', limited)
    expect(baseline.target!.x).toBeGreaterThan(19)
    expect(Math.hypot(fuel.target!.x, fuel.target!.y)).toBeLessThanOrEqual(fuel.reachableRadiusM!)
    expect(fuel.reachableRadiusM!).toBeLessThan(Math.hypot(baseline.target!.x, baseline.target!.y))
    expect(fuel.candidates).toHaveLength(3)

    const higher = selectLunarSite(map, 'FUEL_REACHABLE', { ...limited, altitudeM: 145 })
    expect(higher.reachableRadiusM).toBe(0)
    expect(higher.target).toMatchObject({ x: 0, y: 0 })
  })

  it('finds a feasible yaw and physical landing plane beyond the standard slope envelope', () => {
    const slope = Math.tan(9 * DEG)
    const map = grid((x, y) => slope * x + (x === 1.5 && y === 1.5 ? 0.4 : 0))
    map.safe.fill(0)
    map.marginM.fill(0)
    map.slopeRad.fill(9 * DEG)
    const baseline = selectLunarSite(map, 'BASELINE_COST', nav)
    const feet = selectLunarSite(map, 'FOOTPAD_AWARE', nav)
    expect(baseline.target!.safe).toBe(false)
    expect(feet.target!.safe).toBe(true)
    expect(feet.target!.slopeRad).toBeCloseTo(9 * DEG, 3)
    expect(feet.target!.padResidualM).toBeLessThan(0.06)
    expect(evaluateFootpadLanding(map, 0, 0, 0)!.residualM)
      .toBeGreaterThan(evaluateFootpadLanding(map, 0, 0, 45 * DEG)!.residualM)
  })

  it('rejects a rock under the nozzle even when all four pads are coplanar', () => {
    const map = grid((x, y) => x === 0 && y === 0 ? 0.36 : 0)
    const footprint = evaluateFootpadLanding(map, 0, 0, 45 * DEG)!
    expect(footprint.residualM).toBeCloseTo(0)
    expect(footprint.nozzleObstacleM).toBeCloseTo(0.36)
    expect(footprint.feasible).toBe(false)
  })
})
