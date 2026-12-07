import { describe, expect, it } from 'vitest'
import { createAsteroidSimulation } from '@/sim/asteroidSimulation'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import { asteroidChartSeries } from './asteroidCharts'

describe('asteroid chart series', () => {
  it('keeps raw units and timestamps across distance, envelope and attitude plots', () => {
    const sim = createAsteroidSimulation()
    const sample = sim.telemetry.latest()
    const derived = { ...sample.derived, surfaceAltitudeM: -0.2, radialSpeedMs: -0.15,
      lateralSlipMs: 0.08, tiltAngleRad: Math.PI / 2 }
    const series = asteroidChartSeries([{ ...sample, t: 30, derived }], sim.config)
    expect(series.distance[1]).toEqual([[30, -0.2]])
    expect(series.envelope).toEqual([[[-0.2, 0.15]], [[-0.2, 0.08]]])
    expect(series.attitude[1]).toEqual([[30, 90]])
  })

  it('uses propulsion only for rehearsal without contact and preserves compression in centimeters', () => {
    const sim = createAsteroidSimulation(defaultAsteroidSimConfig('TW2_REHEARSAL_300M'))
    const sample = sim.telemetry.latest()
    const flight = { ...sample, state: { ...sample.state, mProp: 118 },
      actuator: { ...sample.actuator, thrustBodyN: { x: 3, y: 4, z: 0 } } }
    const profile = asteroidChartSeries([flight], sim.config)
    expect(profile.contact).toBe(false)
    expect(profile.mechanics).toEqual([[[0, 5]], [[0, 2]]])
    const contacted = asteroidChartSeries([{ ...flight, derived: { ...flight.derived, boomCompressionM: 0.12 } }], sim.config)
    expect(contacted.contact).toBe(true)
    expect(contacted.mechanics[1]).toEqual([[0, 12]])
  })
})
