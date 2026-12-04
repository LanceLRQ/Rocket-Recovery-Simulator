import { describe, expect, it } from 'vitest'
import { EARTH, TIMING } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
import { MISSION_MILESTONE_TIMES } from '@/core/missionMilestones'
import { NET_GANTRY } from '@/core/netGeometry'
import { LINGHANGZHE_SOLVED, targetSiteFor } from '@/core/sites'
import type { NetCatchMechanismState } from '@/types'
import { eciVectorToEnu } from '@/physics'
import { missionConfig, missionOf } from '@/vehicle/missions'
import { activeGimballedCount, vehicleSpec } from '@/vehicle/spec'
import { solveDroneShipSite } from './droneShipPlacement'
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
      [0, 1, 2, 3, 4, 5, 6], [0, 2, 5], [1, 4], [0],
    ])
    expect(cz.engineCounts.map(count => activeGimballedCount(cz, count))).toEqual([3, 1, 2, 1])
    expect(zq.engineCounts.map(count => activeGimballedCount(zq, count))).toEqual([5, 3, 1])
    expect(cz.engineNozzles?.filter(nozzle => !nozzle.restartable).map(nozzle => nozzle.code)).toEqual(['L', 'L'])
  })

  it('候选回收船覆盖任务预置解，并保持同一甲板高程基准', () => {
    const config = missionConfig('CZ10B_NET_CATCH')
    const site = { name: '候选船位', latitude: 17, longitude: 114, elevation: 3 }
    expect(targetSiteFor({ ...config, droneShipSite: site })).toMatchObject({
      ...site, surfaceElevation: 3, padShape: 'ship', padHalfSize: 25,
    })
  })

  it('从南海种子船位解算并复现标称捕获点', () => {
    const config = missionConfig('CZ10B_NET_CATCH')
    const solution = solveDroneShipSite({ ...config, windEnabled: false, windSpeed: 0 }, { tolerance: 0.45 })
    expect(solution.converged).toBe(true)
    expect(solution.residual).toBeLessThan(0.45)
    expect(solution.site).toMatchObject({ latitude: LINGHANGZHE_SOLVED.latitude, longitude: LINGHANGZHE_SOLVED.longitude })
  }, 60_000)

  it.each([0, 5])('闭环仿真在 %i m/s 风速下完成软捕获', windSpeed => {
    const config = missionConfig('CZ10B_NET_CATCH')
    expect(missionOf(config)).toBe('CZ10B_NET_CATCH')
    const target = targetSiteFor(config)
    const sim = createSimulation({ ...config, windEnabled: windSpeed > 0, windSpeed })
    const hookHeight = vehicleSpec(config.vehicle).hooks!.height
    const landingEngines = new Set<number>()
    const entryEngines = new Set<number>()
    const ascentEngines = new Set<number>()
    const flipEngines = new Set<number>()
    const netStages: NetCatchMechanismState['stage'][] = []
    let ignition: { height: number; t: number; offset: number } | undefined
    let handoff: { offset: number; speed: number } | undefined
    let offsetAt250m: number | undefined
    let maxOffsetBelow250m = 0
    let maxLowAltitudeClimb = 0
    let cinchBeforeAlignment = 0
    let fullDeploymentHeight: number | undefined
    let hookRatioAtCatch = 0
    let pivotAtCatch: ReturnType<typeof V.create> | undefined
    for (let step = 0; step < 900 / TIMING.physicsDt && !sim.stopReason; step++) {
      sim.step()
      const count = sim.actuator.enginesFiring
      if (sim.actuator.hookDeployRatio === 1) fullDeploymentHeight ??= sim.derived.altitude - (target.surfaceElevation ?? 0)
      if (sim.state.phase === 'LANDING_BURN') {
        const { x, y } = sim.derived.enuPosition
        const offset = Math.hypot(x, y)
        ignition ??= { height: sim.derived.altitude, t: sim.state.t, offset }
        if (count > 0) landingEngines.add(count)
        if (count === 1) handoff ??= { offset, speed: Math.hypot(sim.derived.enuVelocity.x, sim.derived.enuVelocity.y) }
        if (sim.derived.altitude <= 250) {
          offsetAt250m ??= offset
          maxOffsetBelow250m = Math.max(maxOffsetBelow250m, offset)
          maxLowAltitudeClimb = Math.max(maxLowAltitudeClimb, sim.derived.verticalSpeed)
        }
      }
      if (sim.state.phase === 'ENTRY_BURN' && count > 0) entryEngines.add(count)
      if (count > 0 && (sim.state.phase === 'LIFTOFF' || sim.state.phase === 'PITCH_KICK'
        || sim.state.phase === 'GRAVITY_TURN' || sim.state.phase === 'MECO')) ascentEngines.add(count)
      if (sim.state.phase === 'FLIP' && count > 0) flipEngines.add(count)
      const net = sim.netCatchMechanism
      if (net) {
        if (netStages.at(-1) !== net.stage) netStages.push(net.stage)
        if (net.stage === 'STANDBY' || net.stage === 'TRACKING') {
          cinchBeforeAlignment = Math.max(cinchBeforeAlignment, net.cinchRatio)
        }
      }
      if (net?.hookEngaged) {
        const axisEci = Q.rotate(sim.state.q, { x: 1, y: 0, z: 0 })
        const axisEnu = eciVectorToEnu(axisEci, target, sim.state.t)
        const pivot = V.add(sim.derived.enuPosition, V.scale(axisEnu, hookHeight))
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
    const downrangeKm = sim.derived.downrange / 1000
    const deckClearance = sim.derived.altitude - (target.surfaceElevation ?? 0)
    const events = sim.telemetry.events()
    expect(ignition).toBeDefined()
    const burnDuration = (events.find(event => event.phase === 'CATCH')?.t ?? sim.state.t) - ignition!.t
    console.log('CZ10B_NET_CATCH', {
      windSpeed, downrangeKm, ignitionHeightM: ignition!.height, ignitionOffsetM: ignition!.offset,
      singleEngineOffsetM: handoff?.offset, singleEngineLateralMps: handoff?.speed, offsetAt250m, maxOffsetBelow250m, burnDurationS: burnDuration,
      verdict: outcome?.verdict, missM: outcome?.targetMiss, verticalSpeedMps: outcome?.verticalSpeed,
      lateralMps: outcome?.horizontalSpeed, tiltDeg: (outcome?.tiltAngle ?? NaN) / DEG,
      remainingKg: outcome?.propellantRemaining, deckClearanceM: deckClearance, durationS: sim.state.t,
      maxLowAltitudeClimbMps: maxLowAltitudeClimb, events: events.map(({ phase, t }) => [phase, Number(t.toFixed(3))]),
    })
    const offsetLimit = windSpeed === 0 ? 15 : 35
    expect(downrangeKm).toBeGreaterThanOrEqual(350)
    expect(downrangeKm).toBeLessThanOrEqual(480)
    expect(ignition!.height).toBeGreaterThanOrEqual(1200)
    expect(ignition!.height).toBeLessThanOrEqual(3800)
    if (windSpeed > 0) expect(ignition!.offset).toBeLessThan(250)
    expect(burnDuration).toBeLessThan(45)
    expect(handoff?.offset).toBeLessThan(offsetLimit)
    expect(offsetAt250m).toBeLessThan(offsetLimit)
    expect(maxOffsetBelow250m).toBeLessThan(35)
    expect(maxLowAltitudeClimb).toBe(0)
    expect(netStages).toEqual(['STANDBY', 'TRACKING', 'CINCHING', 'TENSIONED', 'DAMPING', 'SUSPENDED'])
    expect(cinchBeforeAlignment).toBe(0)
    expect(fullDeploymentHeight).toBeGreaterThan(NET_GANTRY.gantryHeight)
    expect(events.map(event => event.phase)).toEqual([
      'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO', 'SEPARATION', 'FLIP',
      'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH',
    ])
    if (windSpeed === 0) {
      for (const [phase, nominal] of Object.entries(MISSION_MILESTONE_TIMES.CZ10B_NET_CATCH)) {
        expect(events.find(event => event.phase === phase)?.t, phase).toBeCloseTo(nominal, 1)
      }
    }
    expect([...ascentEngines]).toEqual([7])
    expect([...flipEngines]).toEqual([1])
    expect([...entryEngines]).toEqual([2])
    expect([...landingEngines]).toEqual([3, 1])
    expect(sim.stopReason).toBe('CATCH')
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.actuator.throttleActual).toBe(0)
    expect(V.length(V.sub(Q.rotate(sim.state.q, sim.state.w), V.create(0, 0, EARTH.rotationRate)))).toBeLessThan(1e-8)
    expect(sim.netCatchMechanism?.stage).toBe('SUSPENDED')
    expect(sim.netCatchMechanism?.settleElapsed).toBe(NET_GANTRY.settleDurationS)
    expect(sim.netCatchMechanism?.hookDrop).toBe(12.8)
    expect(V.length(sim.derived.enuVelocity)).toBeLessThan(1e-6)
    expect(hookRatioAtCatch).toBeCloseTo(1)
    expect(outcome?.verdict).toBe('CAUGHT')
    expect(outcome!.targetMiss).toBeLessThan(0.5)
    expect(-outcome!.verticalSpeed).toBeGreaterThanOrEqual(0.3)
    expect(-outcome!.verticalSpeed).toBeLessThan(2)
    expect(outcome!.horizontalSpeed).toBeLessThan(0.8)
    expect(outcome!.tiltAngle).toBeLessThan(DEG)
    expect(outcome!.propellantRemaining).toBeGreaterThan(5000)
    expect(deckClearance).toBeCloseTo(14, 5)
  }, 60_000)
})
