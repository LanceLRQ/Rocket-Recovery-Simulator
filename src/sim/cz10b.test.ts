import { describe, expect, it } from 'vitest'
import { TIMING } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
import { MISSION_MILESTONE_TIMES } from '@/core/missionMilestones'
import { targetSiteFor } from '@/core/sites'
import { eciVectorToEnu } from '@/physics'
import { missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { createSimulation } from './simulation'

describe('长征十号乙网系回收', () => {
  it('预留首飞短罩与朱雀三号基础构型', () => {
    const cz = vehicleSpec('CZ10B')
    const zq = vehicleSpec('zhuque3')
    expect(cz.defaultVariant).toBe('cz10b-maiden-63.6m')
    expect(cz.variants).toContainEqual({
      id: cz.defaultVariant, totalLength: 63.6, fairingLength: 12.5,
      label: ['首飞构型 (63.6 m)', 'Maiden Config (63.6 m)'],
    })
    expect(zq.defaultVariant).toBe('zq3-baseline-66.1m')
    expect(zq.variants).toContainEqual(expect.objectContaining({ id: zq.defaultVariant, totalLength: 66.1 }))
    expect(cz.engineCounts.map(count => cz.firingNozzles(count))).toEqual([
      [0, 1, 2, 3, 4, 5, 6], [0, 1, 4], [1, 4], [0],
    ])
  })

  it('候选回收船覆盖任务预置解，并保持同一甲板高程基准', () => {
    const config = missionConfig('CZ10B_NET_CATCH')
    const site = { name: '候选船位', latitude: 17, longitude: 114, elevation: 3 }
    expect(targetSiteFor({ ...config, droneShipSite: site })).toMatchObject({
      ...site, surfaceElevation: 3, padShape: 'ship', padHalfSize: 25,
    })
  })

  it.each([0, 5])('闭环仿真在 %i m/s 风速下完成软捕获', windSpeed => {
    const config = missionConfig('CZ10B_NET_CATCH')
    expect(missionOf(config)).toBe('CZ10B_NET_CATCH')
    const target = targetSiteFor(config)
    const sim = createSimulation({ ...config, windEnabled: windSpeed > 0, windSpeed })
    const landingEngines = new Set<number>()
    const entryEngines = new Set<number>()
    let hookRatioAtCatch = 0
    let pivotAtCatch: ReturnType<typeof V.create> | undefined
    for (let step = 0; step < 900 / TIMING.physicsDt && !sim.stopReason; step++) {
      sim.step()
      const count = sim.actuator.enginesFiring
      if (sim.state.phase === 'LANDING_BURN' && count > 0) landingEngines.add(count)
      if (sim.state.phase === 'ENTRY_BURN' && count > 0) entryEngines.add(count)
      const net = sim.netCatchMechanism
      if (net?.hookEngaged) {
        const axisEci = Q.rotate(sim.state.q, { x: 1, y: 0, z: 0 })
        const axisEnu = eciVectorToEnu(axisEci, target, sim.state.t)
        const pivot = V.add(sim.derived.enuPosition, V.scale(axisEnu, 35.5))
        expect(pivot.z).toBeCloseTo(net.netHeight, 5)
        if (pivotAtCatch) {
          expect(pivot.x).toBeCloseTo(pivotAtCatch.x, 5)
          expect(pivot.y).toBeCloseTo(pivotAtCatch.y, 5)
        } else {
          pivotAtCatch = pivot
          hookRatioAtCatch = sim.actuator.hookDeployRatio ?? 0
        }
      }
    }

    const outcome = sim.outcome
    const deckClearance = sim.derived.altitude - (target.surfaceElevation ?? 0)
    console.log('CZ10B_NET_CATCH', {
      windSpeed, verdict: outcome?.verdict, missM: outcome?.targetMiss, descentMps: -(outcome?.verticalSpeed ?? NaN),
      lateralMps: outcome?.horizontalSpeed, tiltDeg: (outcome?.tiltAngle ?? NaN) / DEG,
      remainingKg: outcome?.propellantRemaining, deckClearanceM: deckClearance, durationS: sim.state.t,
    })
    const events = sim.telemetry.events()
    expect(events.map(event => event.phase)).toEqual([
      'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO', 'SEPARATION', 'FLIP',
      'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH',
    ])
    if (windSpeed === 0) {
      for (const [phase, nominal] of Object.entries(MISSION_MILESTONE_TIMES.CZ10B_NET_CATCH)) {
        expect(events.find(event => event.phase === phase)?.t, phase).toBeCloseTo(nominal, 1)
      }
    }
    expect([...entryEngines]).toEqual([2])
    expect([...landingEngines]).toEqual([3, 1])
    expect(sim.stopReason).toBe('CATCH')
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.netCatchMechanism?.stage).toBe('SUSPENDED')
    expect(sim.netCatchMechanism?.settleElapsed).toBe(4.8)
    expect(hookRatioAtCatch).toBeCloseTo(1)
    expect(outcome?.verdict).toBe('CAUGHT')
    expect(outcome!.targetMiss).toBeLessThan(1)
    expect(-outcome!.verticalSpeed).toBeGreaterThanOrEqual(0.3)
    expect(-outcome!.verticalSpeed).toBeLessThanOrEqual(1.8)
    expect(outcome!.horizontalSpeed).toBeLessThan(0.5)
    expect(outcome!.tiltAngle).toBeLessThan(2.5 * DEG)
    expect(outcome!.propellantRemaining).toBeGreaterThan(0)
    expect(deckClearance).toBeCloseTo(10, 0)
  }, 60_000)
})
