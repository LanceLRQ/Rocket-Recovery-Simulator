import { describe, expect, it } from 'vitest'
import { MOON_BODY } from '@/core/bodies'
import { moonGravity, moonRadialUp, moonSphericalAltitudeM } from '@/core/lunar/moonGeometry'
import { LUNAR_HDA_STRATEGIES } from '@/core/lunar/types'
import { DEG, Q, V } from '@/core/math'
import { fullDescentAltitudeM } from '@/physics/lunar/lunarDynamics'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarSimulation } from './lunarSimulation'

const config = defaultLunarSimConfig('CE4_FULL_DESCENT')

describe('CE4_FULL_DESCENT', () => {
  it('starts at the perilune, tangent to the spherical Moon and pointing retrograde', () => {
    const { state } = createLunarSimulation(config)
    const { equatorialRadius: radius, mu } = MOON_BODY
    const up = moonRadialUp(state.position)
    expect(state.propellantKg).toBe(1370)
    expect(moonSphericalAltitudeM(state.position)).toBeCloseTo(15_000, 8)
    expect(V.dot(state.velocity, up)).toBeCloseTo(0, 8)
    expect(V.length(state.velocity)).toBeCloseTo(1692.5, 8)
    expect(V.dot(Q.rotate(state.attitude, V.create(0, 0, 1)), V.normalize(state.velocity))).toBeLessThan(-0.99)
    const arc = Math.acos(up.z) * radius
    expect(arc).toBeGreaterThan(380_000)
    expect(arc).toBeLessThan(450_000)
    expect(V.length(moonGravity(state.position))).toBeCloseTo(mu / (radius + 15_000) ** 2, 12)
    expect(V.dot(moonGravity(state.position), up)).toBeCloseTo(-mu / (radius + 15_000) ** 2, 12)
    expect(moonGravity(state.position).x).toBeGreaterThan(0)
  })

  it('blends the lunar horizon with the exact DEM datum without a height step', () => {
    const { terrain } = createLunarSimulation(config)
    const lunarRadius = MOON_BODY.equatorialRadius
    const x = 900, y = 0
    const position = (altitude: number) => ({ x, y, z: Math.sqrt((lunarRadius + altitude) ** 2 - x ** 2) - lunarRadius })
    for (const boundary of [3000, 2500]) {
      const left = fullDescentAltitudeM(position(boundary - 0.001), terrain)
      const right = fullDescentAltitudeM(position(boundary + 0.001), terrain)
      expect(right - left).toBeCloseTo(0.002, 6)
    }
    expect(fullDescentAltitudeM(position(2900), terrain)).not.toBe(moonSphericalAltitudeM(position(2900)))
    expect(fullDescentAltitudeM(position(200), terrain)).toBe(position(200).z - terrain.heightAt(x, y))
  })

  it.each(LUNAR_HDA_STRATEGIES)('hands off from optical to %s and touches down safely', strategy => {
    const sim = createLunarSimulation({ ...config, strategy })
    sim.stepBy(780)
    expect([...new Set(sim.telemetry.map(sample => sample.phase))]).toEqual([
      'MAIN_BRAKING', 'PITCH_UP', 'COARSE_AVOIDANCE', 'APPROACH_DESCENT', 'HOVER_SCAN',
      'AVOIDANCE_TRANSLATE', 'SLOW_DESCENT', 'FREE_FALL_TOUCHDOWN', 'TOUCHDOWN',
    ])
    expect(sim.state.t).toBeGreaterThanOrEqual(620)
    expect(sim.outcome).toBe('SAFE_TOUCHDOWN')
    const pitch = sim.telemetry.find(sample => sample.phase === 'PITCH_UP')!
    expect(pitch.t).toBeGreaterThanOrEqual(460)
    expect(pitch.t).toBeLessThanOrEqual(500)
    expect(pitch.altitudeM).toBeCloseTo(5800, -2)
    const coarse = sim.telemetry.find(sample => sample.phase === 'COARSE_AVOIDANCE')!
    expect(coarse.t - pitch.t).toBeCloseTo(20, 1)
    expect(coarse.tiltRad).toBeLessThan(12 * DEG)
    const handover = sim.telemetry.find(sample => sample.phase === 'APPROACH_DESCENT')!
    expect(handover.t - coarse.t).toBeGreaterThanOrEqual(100)
    expect(handover.t - coarse.t).toBeLessThanOrEqual(140)
    expect(handover.altitudeM).toBeCloseTo(200, -1)
    expect(handover.verticalSpeed).toBeGreaterThan(-24)
    expect(Math.hypot(handover.position.x, handover.position.y)).toBeLessThanOrEqual(40)
    expect(handover.propellantKg).toBeGreaterThanOrEqual(80)
    expect(handover.propellantKg).toBeLessThanOrEqual(180)
    const { opticalScan, coarseTarget, coarseHazardMap, scan } = sim.frame
    expect(opticalScan?.altitudeM).toBeGreaterThan(1994)
    expect(opticalScan?.altitudeM).toBeLessThanOrEqual(2000)
    expect(coarseHazardMap?.width).toBe(96)
    const coarseDivert = Math.hypot(coarseTarget!.x - opticalScan!.position.x, coarseTarget!.y - opticalScan!.position.y)
    expect(coarseDivert).toBeGreaterThanOrEqual(30)
    expect(coarseDivert).toBeLessThanOrEqual(120)
    expect(sim.events.filter(event => event.code.startsWith('COARSE_')).map(event => event.code))
      .toEqual(['COARSE_SCAN', 'COARSE_TARGET_SELECTED'])
    expect(sim.events.some(event => event.code === 'SCAN_100')).toBe(true)
    const rescan = strategy === 'DUAL_SCAN_DIVERT' || strategy === 'FOOTPAD_AWARE'
    expect(sim.events.some(event => event.code === 'SCAN_45')).toBe(rescan)
    expect(scan?.altitudeM).toBeCloseTo(rescan ? 45 : 100, -1)
    const cutoff = sim.frame.gammaCutoff!.position
    expect(cutoff.z - sim.terrain.heightAt(cutoff.x, cutoff.y)).toBeCloseTo(4, 2)
    expect(sim.state.touchdown?.verticalSpeed).toBeLessThanOrEqual(3.8)
    expect(sim.state.touchdown?.horizontalSpeed).toBeLessThanOrEqual(0.8)
    expect(sim.telemetry.at(-1)?.tiltRad).toBeLessThanOrEqual(8 * DEG)
    expect(sim.state.nozzleClearanceM).toBeGreaterThan(0.25)
    expect(sim.state.minNozzleClearanceM).toBeGreaterThan(0.25)
    expect(sim.state.legs.every(leg => leg.engaged)).toBe(true)
  })

  it('detects hand-placed rocks in the LiDAR and diverts from the blocked nominal site', () => {
    const nominal = createLunarSimulation(config)
    nominal.stepBy(780)
    const oldTarget = nominal.frame.target!
    const obstacles = [
      { id: 'origin', x: 0, y: 0 }, { id: 'blocked-site', x: oldTarget.x, y: oldTarget.y },
    ].map(position => ({ ...position, kind: 'BOULDER' as const, radiusM: 1.6, heightM: 1.4, azimuthRad: 0 }))
    const sim = createLunarSimulation({ ...config, customObstacles: obstacles })
    sim.stepBy(780)
    expect(sim.outcome).toBe('SAFE_TOUCHDOWN')
    for (const obstacle of obstacles) {
      expect(sim.frame.scan?.returns.some(({ point }) => point
        && Math.hypot(point.x - obstacle.x, point.y - obstacle.y) < obstacle.radiusM
        && point.z > nominal.terrain.heightAt(point.x, point.y) + 0.45)).toBe(true)
      expect(Math.hypot(sim.frame.target!.x - obstacle.x, sim.frame.target!.y - obstacle.y)).toBeGreaterThan(3.6)
    }
  })

  it('replays across the coarse and fine scans deterministically with sparse high-altitude telemetry', () => {
    const sim = createLunarSimulation(config)
    sim.setTimeScale(32)
    sim.setPaused(false)
    sim.advance(0.125)
    expect(sim.state.t).toBe(4)
    sim.stepBy(780)
    const expected = structuredClone({ state: sim.state, telemetry: sim.telemetry, events: sim.events, frame: sim.frame })
    const fresh = createLunarSimulation(config)
    fresh.stepBy(780)
    expect({ state: fresh.state, telemetry: fresh.telemetry, events: fresh.events, frame: fresh.frame }).toEqual(expected)
    expect(expected.telemetry.filter(sample => sample.phase === 'MAIN_BRAKING').length).toBeLessThan(600)
    const scanStart = expected.frame.opticalScanStartedAt!
    for (const time of [scanStart + 0.1, scanStart - 0.235]) {
      expect(sim.rewindTo(time)).toBeCloseTo(time, 8)
      expect(sim.paused).toBe(true)
      expect(sim.frame.opticalScan).toBeUndefined()
      expect(sim.frame.opticalScanStartedAt).toBe(time > scanStart ? scanStart : undefined)
      sim.stepBy(780)
      expect({ state: sim.state, telemetry: sim.telemetry, events: sim.events, frame: sim.frame }).toEqual(expected)
    }
  })
})
