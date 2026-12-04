import { describe, expect, it, vi } from 'vitest'
import { SITES, STARBASE_SITES } from '@/core/constants'
import { V } from '@/core/math'
import { JIUQUAN_LC96B as launchSite, JIUQUAN_RTLS_PAD, MINQIN_LP as targetSite, launchSiteFor, targetSiteFor } from '@/core/sites'
import { predictTouchdownVelocity, solveIgnitionAltitude } from '@/guidance/landing'
import { predictImpactPoint, predictStateAtAltitude } from '@/guidance/predictor'
import { atmosphereAt, createEnvironmentModel, deriveState, enuVectorToEci, siteEciPosition, siteEciVelocity } from '@/physics'
import { defaultSimConfig, FALCON9_SPEC } from '@/vehicle/falcon9'
import { missionConfig } from '@/vehicle/missions'
import { createStateMachine } from '@/vehicle/stateMachine'
import { createSimulation } from './simulation'

const config = { ...defaultSimConfig(), launchSite, targetSite }

describe('任务站点解析', () => {
  it.each([
    ['F9_RTLS', SITES.launchPad, SITES.landingZone],
    ['F9_ASDS', SITES.launchPad, SITES.droneShipSolved],
    ['SH_CATCH', STARBASE_SITES.mount, STARBASE_SITES.catch],
    ['SHIP_CATCH', STARBASE_SITES.mount, STARBASE_SITES.catch],
  ] as const)('%s 沿用标定站点', (mission, launch, target) => {
    const cfg = missionConfig(mission)
    expect(launchSiteFor(cfg)).toBe(launch)
    expect(launchSiteFor(cfg.vehicle, mission)).toBe(launch)
    expect(targetSiteFor(cfg)).toBe(target)
  })

  it('只改 ASDS 布放坐标也会重建 ENU 和遥测', () => {
    const sim = createSimulation(missionConfig('F9_ASDS'))
    sim.stepBy(1)
    sim.updateConfig({ droneShipSite: SITES.droneShip })
    expect(sim.state.t).toBe(0)
    expect(sim.derived.enuPosition).toEqual(createSimulation(sim.config).derived.enuPosition)
    expect(sim.telemetry.events()).toHaveLength(0)
  })
})

describe('异高程场坪基准', () => {
  it('压紧期间停在发射台，释放后按发射点 AGL 进入俯仰程序', () => {
    const sim = createSimulation(config)
    sim.stepBy(0.1)
    expect(sim.state.r).toEqual(siteEciPosition(launchSite, sim.state.t))
    expect(sim.state.v).toEqual(siteEciVelocity(launchSite, sim.state.t))
    expect(sim.derived.altitude).toBeCloseTo(1000, 6)
    expect(sim.derived.airDensity).toBeCloseTo(atmosphereAt(1000).density, 10)
    expect(sim.derived.terminalHeight).toBeCloseTo(-250, 6)

    sim.stepBy(5)
    expect(sim.derived.altitude).toBeGreaterThan(1000)
    expect(sim.state.phase).toBe('LIFTOFF')
    sim.stepBy(30)
    const pitchKick = sim.telemetry.events().find(event => event.phase === 'PITCH_KICK')
    expect(pitchKick?.snapshot?.altitude).toBeGreaterThan(1500)
    expect(pitchKick?.snapshot?.altitude).toBeLessThan(1501)
  })

  it('目标面上方才展开着陆腿，到接触面即判触地', () => {
    const sim = createSimulation(config)
    const sm = createStateMachine(config)
    const inLanding = { ...sim.state, phase: 'LANDING_BURN' as const }
    const atHeight = (altitude: number) => {
      const r = siteEciPosition({ ...targetSite, elevation: altitude }, 0)
      return { ...deriveState({ ...inLanding, r }, sim.actuator, config, targetSite), verticalSpeed: -1 }
    }
    const above = atHeight(1251)
    expect(above.terminalHeight).toBeCloseTo(1, 6)
    expect(above.airDensity).toBeCloseTo(atmosphereAt(1251).density, 10)
    expect(sm.update(inLanding, above).phase).toBe('LEG_DEPLOY')
    expect(sm.update({ ...inLanding, phase: 'LEG_DEPLOY' }, atHeight(1249.99)).phase).toBe('TOUCHDOWN')
  })

  it('只改一个站点就重建状态与目标坐标系，重复同一站点保留飞行进度', () => {
    const sim = createSimulation(defaultSimConfig())
    sim.stepBy(1)
    sim.updateConfig({ launchSite })
    expect(sim.state.t).toBe(0)
    expect(sim.state.r).toEqual(siteEciPosition(launchSite, 0))
    sim.stepBy(1)
    sim.updateConfig({ targetSite })
    expect(sim.state.t).toBe(0)
    expect(sim.derived.terminalHeight).toBeCloseTo(-250, 6)
    expect(launchSiteFor(sim.config)).toEqual(launchSite)
    expect(targetSiteFor(sim.config)).toEqual(targetSite)
    sim.stepBy(1)
    const time = sim.state.t
    sim.updateConfig({ targetSite: { ...targetSite } })
    expect(sim.state.t).toBe(time)
    sim.updateConfig({ targetSite: JIUQUAN_RTLS_PAD })
    expect(sim.state.t).toBe(0)
    expect(sim.derived.terminalHeight).toBeCloseTo(0, 6)
  })

  it('积分步越过高程 1250 m 的接触面时，箭底停在表面', () => {
    const sim = createSimulation(config)
    const above = { ...targetSite, elevation: 1250.5 }
    sim.state.r = siteEciPosition(above, 0)
    sim.state.v = V.add(siteEciVelocity(above, 0), enuVectorToEci({ x: 0, y: 0, z: -20 }, above, 0))
    sim.state.phase = 'LEG_DEPLOY'

    sim.step()
    const prediction = sim.predictedPathEnu()
    expect(prediction.length).toBeGreaterThan(1)
    expect(prediction.at(-1)?.z).toBe(0)
    expect(prediction.every(point => point.z >= 0)).toBe(true)

    while (!sim.touchdownPosition && sim.state.t < 0.1) sim.step()
    expect(sim.state.phase).toBe('TOUCHDOWN')
    expect(sim.stopReason).toBeNull()
    expect(sim.derived.altitude).toBeCloseTo(1250, 6)
    expect(sim.derived.terminalHeight).toBeCloseTo(0, 6)
    expect(sim.derived.enuPosition.z).toBeCloseTo(0, 6)
    sim.stepBy(2.5)
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.outcome?.verdict).toBe('CRASH')
    expect(sim.derived.altitude).toBeCloseTo(1250 + FALCON9_SPEC.diameter / 2, 6)
    expect(sim.derived.groundSpeed).toBeLessThan(1e-8)
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.actuator.throttleActual).toBe(0)
  })

  it('弹道与点火预报按 MSL 采样，在目标 AGL 零面结束', () => {
    const env = createEnvironmentModel(config)
    const gravity = vi.spyOn(env, 'gravityMagnitude')
    const drag = vi.spyOn(env, 'dragAcceleration')
    const atmosphere = vi.spyOn(env, 'atmosphere')
    const initial = {
      t: 0, position: { x: 0, y: 0, z: 20 }, velocity: { x: 0, y: 0, z: -10 }, mass: 30_000,
    }
    const impact = predictImpactPoint(initial, env, targetSite)
    expect(impact.reachedGround).toBe(true)
    expect(impact.point.z).toBe(0)
    expect(gravity.mock.calls[0]?.[0]).toBe(1270)
    expect(drag.mock.calls[0]?.[0]).toBe(1270)
    expect(impact.timeToImpact).toBeLessThan(2)
    const crossing = predictStateAtAltitude(initial, 1260, env, targetSite)
    expect(crossing.reached).toBe(true)
    expect(crossing.state.position.z).toBeCloseTo(10, 10)

    const vertical = { altitude: 20, surfaceElevation: 1250, verticalSpeed: 30, mass: 30_000 }
    const opts = { spec: FALCON9_SPEC, engineCount: 0, throttle: 0, dryMass: FALCON9_SPEC.dryMass }
    const velocity = predictTouchdownVelocity(vertical, env, opts)
    const ignition = solveIgnitionAltitude({ ...vertical, altitude: 100 }, env, { ...opts, engineCount: 1, throttle: 1 })
    expect(atmosphere.mock.calls[0]?.[0]).toBe(1270)
    expect(Math.min(...atmosphere.mock.calls.map(([altitude]) => altitude))).toBeGreaterThanOrEqual(1250)
    expect(velocity).toBeGreaterThan(30)
    expect(velocity).toBeLessThan(36)
    expect(ignition.converged).toBe(true)
    expect(ignition.altitude).toBeGreaterThan(0)
    expect(ignition.altitude).toBeLessThan(100)
  })
})
