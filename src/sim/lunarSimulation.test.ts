import { describe, expect, it } from 'vitest'
import { createLunarSimulation } from './lunarSimulation'
import { defaultLunarSimConfig } from '@/vehicle/change4'

describe('CE4_HOVER_HDA', () => {
  it('lands inside the nominal touchdown envelope after diverting and cutting off', () => {
    const flight = createLunarSimulation(defaultLunarSimConfig('CE4_HOVER_HDA'))
    flight.stepBy(160)
    expect(flight.outcome).toBe('SAFE_TOUCHDOWN')
    expect(flight.state.legs.every(leg => leg.engaged)).toBe(true)
    expect(flight.state.touchdown?.verticalSpeed).toBeLessThanOrEqual(3.8)
    expect(flight.state.touchdown?.horizontalSpeed).toBeLessThanOrEqual(0.8)
    expect(flight.telemetry.at(-1)?.tiltRad).toBeLessThanOrEqual(8 * Math.PI / 180)
    expect(flight.state.nozzleClearanceM).toBeGreaterThan(0.25)
    const target = flight.frame.target!
    expect(Math.hypot(target.x, target.y)).toBeGreaterThanOrEqual(8)
    expect(Math.hypot(target.x, target.y)).toBeLessThanOrEqual(22)
    const gamma = flight.events.find(event => event.code === 'GAMMA_CUTOFF')!
    expect(flight.frame.gammaCutoff).toMatchObject({ t: gamma.t, position: gamma.position })
    expect(flight.frame.gammaCutoff!.throttle).toBeGreaterThan(0)
    expect(gamma.position!.z - flight.terrain.heightAt(gamma.position!.x, gamma.position!.y)).toBeCloseTo(4, 2)
    expect(flight.telemetry.filter(sample => sample.t >= gamma.t).every(sample => sample.thrustN === 0)).toBe(true)
    const first = flight.events.find(event => event.code === 'FIRST_CONTACT')!.position!
    expect(Math.hypot(first.x - target.x, first.y - target.y)).toBeLessThan(0.2)
    const peakTilt = Math.max(...flight.telemetry.filter(sample => sample.phase === 'AVOIDANCE_TRANSLATE').map(sample => sample.tiltRad))
    expect(peakTilt).toBeLessThanOrEqual(16 * Math.PI / 180)
  })

  it('actually observes placed obstacles at the origin and diverts from the previously selected site', () => {
    const config = defaultLunarSimConfig('CE4_HOVER_HDA')
    const nominal = createLunarSimulation(config)
    nominal.stepBy(20)
    const oldTarget = nominal.frame.target!
    const customObstacles = [
      { id: 'origin', kind: 'BOULDER', x: 0, y: 0, radiusM: 1.6, heightM: 1.4, azimuthRad: 0 },
      { id: 'blocked-site', kind: 'BOULDER', x: oldTarget.x, y: oldTarget.y, radiusM: 1.6, heightM: 1.4, azimuthRad: 0 },
    ] as const
    const modified = createLunarSimulation({ ...config, customObstacles })
    modified.stepBy(150)
    expect(modified.outcome).toBe('SAFE_TOUCHDOWN')
    for (const obstacle of customObstacles) {
      expect(modified.frame.scan?.returns.some(({ point }) => point
        && Math.hypot(point.x - obstacle.x, point.y - obstacle.y) < obstacle.radiusM
        && point.z > nominal.terrain.heightAt(point.x, point.y) + 0.45)).toBe(true)
      const target = modified.frame.target!
      expect(Math.hypot(target.x - obstacle.x, target.y - obstacle.y)).toBeGreaterThan(obstacle.radiusM + 2)
    }
  })

  it('replays from keyframes with bit-for-bit results', () => {
    const config = defaultLunarSimConfig('CE4_HOVER_HDA')
    const flight = createLunarSimulation(config)
    expect(flight.paused).toBe(true)
    flight.advance(1)
    expect(flight.state.t).toBe(0)
    flight.stepBy(150)
    const expected = structuredClone({ state: flight.state, telemetry: flight.telemetry, events: flight.events })
    expect(flight.rewindTo(16.37)).toBe(16.37)
    flight.stepBy(150)
    expect({ state: flight.state, telemetry: flight.telemetry, events: flight.events }).toEqual(expected)
  })
})
