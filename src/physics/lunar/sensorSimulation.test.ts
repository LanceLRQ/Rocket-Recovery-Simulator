import { describe, expect, it } from 'vitest'
import { Q, V } from '@/core/math'
import { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import type { LunarNavigation } from '@/core/lunar/types'
import { createInitialLunarState } from './lunarDynamics'
import { readLunarNavigation, simulateLidarScan } from './sensorSimulation'

const config = { terrainPreset: 'VON_KARMAN_NOMINAL', seed: 12, customObstacles: [] } as const
const base = new LunarTerrainField(config)

function nav(x: number, y: number, altitudeM: number): LunarNavigation {
  return {
    t: 12, position: { x, y, z: base.heightAt(x, y) + altitudeM },
    velocity: V.zero(), attitude: Q.identity(), angularVelocity: V.zero(),
    altitudeM, gammaCutoff: false, propellantKg: 111,
  }
}

describe('virtual lunar imaging lidar', () => {
  it('passes finite-resolution navigation readings through the scan header and keeps gamma independent', () => {
    const x = 40.0004, y = 42.0003
    const initial = createInitialLunarState(base, 120, 200)
    const state = { ...initial, position: { x, y, z: base.heightAt(x, y) + 4.0004 } }
    const measured = readLunarNavigation(state, base)
    expect(measured.position).not.toEqual(state.position)
    expect(measured.position.x).toBe(40)
    expect(measured.altitudeM).toBe(4)
    expect(measured.gammaCutoff).toBe(false)
    const observation = simulateLidarScan(base, measured, { seed: 7, resolution: 1, noiseSigmaM: 0 }, state)
    expect(observation.position).toEqual(measured.position)
    expect(observation.returns[0].point?.x).toBe(40)
  })

  it('measures rays on the 30° grid and reproduces 5 cm Gaussian range noise', () => {
    const pose = nav(40, 42, 100)
    const opts = { seed: 123, resolution: 32, noiseSigmaM: 0.05 }
    const real = simulateLidarScan(base, pose, { ...opts, noiseSigmaM: 0 })
    const noisy = simulateLidarScan(base, pose, opts)
    expect(noisy).toEqual(simulateLidarScan(base, pose, opts))
    expect(noisy).not.toEqual(simulateLidarScan(base, pose, { ...opts, seed: 124 }))
    expect(noisy.durationS).toBe(0.25)
    expect(noisy.spacingM).toBe(0.55)
    expect(noisy.returns).toHaveLength(32 * 32)
    const left = real.returns[16 * 32].point!
    const right = real.returns[17 * 32 - 1].point!
    expect(Math.abs(right.x - left.x - 53.6)).toBeLessThan(1.6)
    const errors = real.returns.flatMap(({ point }, i) => {
      const echo = noisy.returns[i].point
      return point && echo ? [V.distance(pose.position, echo) - V.distance(pose.position, point)] : []
    })
    const mean = errors.reduce((sum, error) => sum + error, 0) / errors.length
    const sigma = Math.sqrt(errors.reduce((sum, error) => sum + (error - mean) ** 2, 0) / errors.length)
    expect(Math.abs(mean)).toBeLessThan(0.005)
    expect(sigma).toBeGreaterThan(0.044)
    expect(sigma).toBeLessThan(0.056)
  })

  it('compensates translation and rotation during the sweep with a small IMU residual', () => {
    const pose = { ...nav(58, 52, 45), velocity: V.create(3, 2, -3), angularVelocity: V.create(0.10, -0.16, 0.04) }
    const moving = simulateLidarScan(base, pose, { seed: 7, resolution: 32, noiseSigmaM: 0 })
    const stationary = simulateLidarScan(base, nav(58, 52, 45), { seed: 7, resolution: 32, noiseSigmaM: 0 })
    const a = moving.returns.at(-1)!.point!
    const b = stationary.returns.at(-1)!.point!
    expect(V.distance(a, b)).toBeGreaterThan(0.3)
    expect(moving.spacingM).toBe(0.25)
    expect(Math.max(...moving.returns.flatMap(({ point }) => point ? [
      Math.abs(point.z - base.heightAt(point.x, point.y)),
    ] : []))).toBeLessThan(0.025)
  })

  it('reports range misses without fabricating an elevation', () => {
    const pose = nav(40, 42, 45)
    const opts = { seed: 7, resolution: 1, noiseSigmaM: 0 }
    const nadir = simulateLidarScan(base, pose, opts)
    const zenith = simulateLidarScan(base, { ...pose, attitude: Q.fromAxisAngle(V.create(1, 0, 0), Math.PI) }, opts)
    expect(nadir.returns).toEqual([{ flag: 'VALID', point: { x: 40, y: 42, z: expect.closeTo(base.heightAt(40, 42), 8) } }])
    expect(zenith.returns).toEqual([{ flag: 'OUT_OF_RANGE' }])
  })

  it('labels shadowed crater wall cells from an oblique position', () => {
    const terrain = new LunarTerrainField({ ...config, customObstacles: [
      { id: 'pit', kind: 'CRATER', x: 45, y: 47, radiusM: 1.5, heightM: 9, azimuthRad: 0 },
    ] })
    const scan = simulateLidarScan(terrain, nav(35, 47, 45), { seed: 19, noiseSigmaM: 0 })
    expect(scan.returns.some(({ flag, projected }) =>
      flag === 'OCCLUDED' && projected && Math.hypot(projected.x - 45, projected.y - 47) < 1.5,
    )).toBe(true)
  })

  it('preserves foreground echoes and marks real line-of-sight shadows behind a boulder', () => {
    const terrain = new LunarTerrainField({ ...config, customObstacles: [
      { id: 'rock', kind: 'BOULDER', x: 38, y: 42, radiusM: 1.7, heightM: 10, azimuthRad: 0 },
    ] })
    const pose = nav(28, 42, 45)
    const scan = simulateLidarScan(terrain, pose, { seed: 19, noiseSigmaM: 0 })
    const shadow = scan.returns.find(({ flag, point, projected }) =>
      flag === 'OCCLUDED' && point && projected && projected.x > 39.7 &&
      point.x < projected.x - 0.2 && Math.abs(projected.y - 42) < 1.4)
    expect(shadow?.point?.z).toBeGreaterThan(base.heightAt(38, 42) + 1)
    expect(scan.returns.some(result => result.flag === 'VALID')).toBe(true)
  })
})
