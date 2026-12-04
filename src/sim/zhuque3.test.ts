import { describe, expect, it } from 'vitest'
import { SITES, TIMING } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
import { JIUQUAN_LC96B, JIUQUAN_RTLS_PAD, MINQIN_LP, targetSiteFor } from '@/core/sites'
import type { Phase } from '@/types'
import { missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { createStateMachine } from '@/vehicle/stateMachine'
import { createSimulation } from './simulation'

describe('朱雀三号双场坪回收', () => {
  it('基础型规格接入动力学和喷口编组', () => {
    const spec = vehicleSpec('zhuque3')
    const sim = createSimulation(missionConfig('ZQ3_DOWNRANGE'))
    expect(sim.derived.mass).toBe(570_000)
    expect(spec).toMatchObject({ totalLength: 66.1, length: 45.5, diameter: 4.5, fairingDiameter: 5.2 })
    expect(spec.engine).toMatchObject({
      count: 9, gimballedCount: 5, thrustSeaLevel: 846_000, thrustVacuum: 960_000,
      ispSeaLevel: 293, ispVacuum: 335, throttleMin: 0.4,
    })
    expect(spec.engineCounts.map(count => spec.firingNozzles(count))).toEqual([
      [0, 1, 2, 3, 4, 5, 6, 7, 8], [0, 1, 5], [0],
    ])
  })

  it.each([
    ['ZQ3_DOWNRANGE', MINQIN_LP, false],
    ['ZQ3_RTLS', JIUQUAN_RTLS_PAD, true],
  ] as const)('%s 按任务剖面在固定方形场坪内软着陆', (mission, target, returnsToLaunchSite) => {
    const config = missionConfig(mission)
    expect(missionOf(config)).toBe(mission)
    expect(config.launchSite).toBe(JIUQUAN_LC96B)
    expect(targetSiteFor(config)).toBe(target)
    expect(targetSiteFor({ ...config, droneShipSite: SITES.droneShip })).toBe(target)
    expect(config.droneShipSite).toBeNull()
    expect(config.launchAzimuth / DEG).toBeGreaterThanOrEqual(135)
    expect(config.launchAzimuth / DEG).toBeLessThanOrEqual(138)

    const sim = createSimulation(config)
    expect(sim.derived.altitude).toBeCloseTo(JIUQUAN_LC96B.elevation, 1)
    let apogee = 0
    let boostbackEngines = 0
    let entryEngines = 0
    const landingEngines = new Set<number>()
    const maxSteps = 720 / TIMING.physicsDt
    let touchdown: { t: number; verticalSpeed: number; horizontalSpeed: number; targetMiss: number; tiltAngle: number; propellantRemaining: number } | undefined
    for (let step = 0; step < maxSteps && !sim.stopReason; step++) {
      sim.step()
      if (sim.state.phase === 'TOUCHDOWN' && !touchdown) {
        expect(sim.stopReason).toBeNull()
        expect(sim.outcome).toBeNull()
        touchdown = {
          t: sim.state.t,
          verticalSpeed: sim.derived.verticalSpeed,
          horizontalSpeed: Math.hypot(sim.derived.enuVelocity.x, sim.derived.enuVelocity.y),
          targetMiss: Math.hypot(sim.derived.enuPosition.x, sim.derived.enuPosition.y),
          tiltAngle: V.angleBetween(Q.rotate(sim.state.q, V.create(1)), V.normalize(sim.state.r)),
          propellantRemaining: sim.state.mProp,
        }
      }
      apogee = Math.max(apogee, sim.derived.altitude)
      const count = sim.actuator.enginesFiring
      if (sim.state.phase === 'BOOSTBACK') boostbackEngines = Math.max(boostbackEngines, count)
      if (sim.state.phase === 'ENTRY_BURN') entryEngines = Math.max(entryEngines, count)
      if ((sim.state.phase === 'LANDING_BURN' || sim.state.phase === 'LEG_DEPLOY') && count > 0) {
        landingEngines.add(count)
      }
    }

    const events = sim.telemetry.events()
    const expectedPhases: Phase[] = [
      'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO', 'SEPARATION', 'FLIP',
      ...(returnsToLaunchSite ? ['BOOSTBACK'] as const : []),
      'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN',
    ]
    expect(events.map(event => event.phase)).toEqual(expectedPhases)
    expect(boostbackEngines).toBe(returnsToLaunchSite ? 3 : 0)
    expect(entryEngines).toBe(3)
    expect([...landingEngines]).toEqual([3, 1])
    expect(sim.stopReason).toBe('TOUCHDOWN')
    const { t, ...atContact } = touchdown!
    expect(sim.state.t - t).toBeGreaterThanOrEqual(1.8 - 1e-9)
    expect(sim.outcome).toEqual({ ...atContact, verdict: 'SUCCESS' })
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.actuator.throttleActual).toBe(0)
    expect(sim.derived.groundSpeed).toBeLessThan(0.05)
    expect(Math.abs(sim.derived.verticalSpeed)).toBeLessThan(0.05)
    expect(Math.PI / 2 - sim.derived.pitch).toBeLessThan(0.2 * DEG)
    expect(V.length(sim.state.w)).toBeLessThan(0.3 * DEG)
    expect(sim.actuator.legDeployRatio).toBeCloseTo(1)
    expect(sim.derived.altitude).toBeCloseTo(target.elevation, 1)
    expect(Math.abs(sim.derived.enuPosition.x)).toBeLessThanOrEqual(target.padHalfSize)
    expect(Math.abs(sim.derived.enuPosition.y)).toBeLessThanOrEqual(target.padHalfSize)
    expect(sim.outcome?.verdict).toBe('SUCCESS')
    expect(events.at(-1)?.label).toBe('Touchdown - SUCCESS')
    expect(sim.outcome?.targetMiss).toBeLessThan(5)
    expect(Math.abs(sim.outcome!.verticalSpeed)).toBeLessThan(2)
    expect(sim.outcome!.horizontalSpeed).toBeLessThan(1)
    expect(sim.outcome!.tiltAngle).toBeLessThan(5 * DEG)
    expect(sim.outcome!.propellantRemaining).toBeGreaterThan(0)

    if (!returnsToLaunchSite) {
      for (const [phase, earliest, latest] of [
        ['MECO', 130, 145], ['ENTRY_BURN', 350, 400], ['LANDING_BURN', 460, 510], ['TOUCHDOWN', 500, 550],
      ] as const) {
        const event = events.find(event => event.phase === phase)!
        expect(event.t, phase).toBeGreaterThanOrEqual(earliest)
        expect(event.t, phase).toBeLessThanOrEqual(latest)
      }
      expect(apogee).toBeGreaterThanOrEqual(125_000)
      expect(apogee).toBeLessThanOrEqual(155_000)
    }
  }, 30_000)
})

describe('60 m 方形场坪触地判决', () => {
  it.each([
    [25, 25, -1, 'SUCCESS'],
    [-30, 30, -1, 'SUCCESS'],
    [25, 25, -3, 'HARD_LANDING'],
    [31, 0, -1, 'CRASH'],
    [0, -31, -1, 'CRASH'],
  ])('东偏 %i m、北偏 %i m、竖速 %i m/s → %s', (east, north, verticalSpeed, verdict) => {
    const config = missionConfig('ZQ3_DOWNRANGE')
    const { state, derived } = createSimulation(config)
    const result = createStateMachine(config).update({
      ...state,
      phase: 'LEG_DEPLOY',
      q: Q.fromVectors(V.create(1, 0, 0), V.normalize(state.r)),
    }, {
      ...derived,
      altitude: MINQIN_LP.elevation,
      terminalHeight: 0,
      verticalSpeed,
      enuPosition: V.create(east, north, 0),
      enuVelocity: V.create(0, 0, verticalSpeed),
    })
    expect(result.events[0]?.label).toBe(`Touchdown - ${verdict}`)
  })
})
