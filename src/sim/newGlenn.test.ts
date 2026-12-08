import { describe, expect, it } from 'vitest'
import { TIMING } from '@/core/constants'
import { DEG, V } from '@/core/math'
import { MISSION_MILESTONE_TIMES } from '@/core/missionMilestones'
import { JACKLYN_SEED, JACKLYN_SOLVED, launchSiteFor, targetSiteFor } from '@/core/sites'
import { OFF_BARGE_AIMPOINT } from '@/guidance/hoverLanding'
import type { HoverLandingStage, Vec3 } from '@/types'
import { createActuatorState } from '@/vehicle/actuators'
import { MISSIONS, missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { solveDroneShipSite } from './droneShipPlacement'
import { LaunchCountdown } from './launchCountdown'
import { runMonteCarloBatch } from './monteCarlo'
import { createSimulation } from './simulation'

describe('新格伦海上回收', () => {
  it('只注册 LC-36 → Jacklyn 海上任务与 7 → 3 → 1 台 BE-4 编组', () => {
    expect(MISSIONS).toContain('NG_ASDS')
    const config = missionConfig('NG_ASDS')
    expect(config).toMatchObject({ vehicle: 'NEW_GLENN', recoveryMode: 'ASDS', landingEngineCount: 3, throttleMin: 0.4 })
    expect(missionOf(config)).toBe('NG_ASDS')
    expect(launchSiteFor(config)).toMatchObject({ name: 'LC-36', latitude: 28.47056, longitude: -80.54, elevation: 5, surfaceElevation: 5 })
    expect(targetSiteFor(config)).toMatchObject({ name: 'Jacklyn', padShape: 'ship', padHalfSize: 22.86 })
    const spec = vehicleSpec(config.vehicle)
    expect(spec.engineLayout.map(ring => ring.count)).toEqual([1, 6])
    expect(spec.engineCounts.map(count => spec.firingNozzles(count))).toEqual([[0, 1, 2, 3, 4, 5, 6], [0, 1, 4], [0]])
    expect(spec.engine.gimballedNozzles).toEqual([0, 1, 4])
    expect(spec.engine).toMatchObject({ thrustSeaLevel: 2_446_500, thrustVacuum: 2_683_300, ispSeaLevel: 310, ispVacuum: 340 })
    expect(spec.landingLegs).toMatchObject({ count: 6, span: 19.5, deployDuration: 5.5 })
  })

  it('七台 BE-4 在 T−5.6 s 开始建压', () => {
    const countdown = new LaunchCountdown('NEW_GLENN', 10)
    const actuator = createActuatorState(vehicleSpec('NEW_GLENN'))
    expect(actuator.gridfinDeployRatio).toBe(1)
    countdown.start()
    countdown.update(4.399)
    expect(countdown.applyToActuator(actuator).enginesFiring).toBe(0)
    countdown.update(0.001)
    expect(countdown.remainingS).toBeCloseTo(5.6, 10)
    expect(countdown.applyToActuator(actuator)).toMatchObject({ enginesFiring: 7, throttleActual: 0 })
    countdown.update(2.8)
    expect(countdown.applyToActuator(actuator).throttleActual).toBeCloseTo(0.5)
  })

  it('从种子坐标闭环复算标称船位，与固化解配对的首触点残差小于 0.35 m', () => {
    const residuals: number[] = []
    const placement = solveDroneShipSite(missionConfig('NG_ASDS'), {
      tolerance: 0.35, onProgress: (_, residualM) => residuals.push(residualM),
    })
    expect(placement.converged).toBe(true)
    expect(residuals.length).toBeGreaterThanOrEqual(1)
    expect(placement.site.latitude).toBeCloseTo(JACKLYN_SOLVED.latitude, 10)
    expect(placement.site.longitude).toBeCloseTo(JACKLYN_SOLVED.longitude, 10)
    expect(placement.residual).toBeCloseTo(0.195575, 4)
  }, 60_000)

  it.each([
    { name: '标称无风', gust: false, windDuringAscent: false },
    { name: '固定船位，单机低空捕获时加入 5 m/s 风扰', gust: true, windDuringAscent: false },
    { name: '全程 5 m/s 风场，使用按带风弹道布放的船位', gust: false, windDuringAscent: true },
  ])('$name → 船旁减速、悬停平移和软着陆', ({ gust, windDuringAscent }) => {
    const config = missionConfig('NG_ASDS')
    config.windEnabled = windDuringAscent
    config.windSpeed = gust || windDuringAscent ? 5 : 0
    config.windEstimateScale = 0.65
    if (windDuringAscent) {
      const placement = solveDroneShipSite(config, { seed: { ...JACKLYN_SEED, latitude: 27.804, longitude: -74.357 } })
      expect(placement.converged).toBe(true)
      config.droneShipSite = placement.site
    }
    const sim = createSimulation(config)
    const stages = new Set<HoverLandingStage>()
    const landingEngines = new Set<number>()
    let hoverStart: Vec3 | undefined
    let holdAtOffset = false
    let translation = 0
    let legsAtContact = 0
    let contactDownrange = 0
    for (let i = 0; i < 1_100 / TIMING.physicsDt && !sim.stopReason; i++) {
      if (gust && !sim.config.windEnabled && sim.state.t >= 540) sim.updateConfig({ windEnabled: true })
      const previous = sim.state.phase
      sim.step()
      const { hoverLandingStage: stage, hoverLandingAimpoint } = sim.command.debug
      const { x, y, z } = sim.derived.enuPosition
      if (stage) stages.add(stage)
      if (stage && sim.actuator.enginesFiring > 0) landingEngines.add(sim.actuator.enginesFiring)
      if (stage === 'HOVER_TRANSLATE' && sim.derived.terminalHeight <= 47) {
        if (Math.hypot(x - OFF_BARGE_AIMPOINT.x, y - OFF_BARGE_AIMPOINT.y) < 10 && Math.abs(sim.derived.verticalSpeed) < 3.5) holdAtOffset = true
        if (hoverLandingAimpoint && Math.hypot(hoverLandingAimpoint.x, hoverLandingAimpoint.y) < Math.hypot(OFF_BARGE_AIMPOINT.x, OFF_BARGE_AIMPOINT.y) - 0.1) {
          hoverStart ??= V.create(x, y, z)
          translation = Math.max(translation, Math.hypot(x - hoverStart.x, y - hoverStart.y))
        }
      }
      if (previous !== 'TOUCHDOWN' && sim.state.phase === 'TOUCHDOWN') {
        legsAtContact = sim.actuator.legDeployRatio
        contactDownrange = sim.derived.downrange
        expect(sim.command.engineCount).toBe(0)
      }
    }

    const events = sim.telemetry.events()
    expect(events.map(event => event.phase)).toEqual([
      'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO', 'SEPARATION', 'FLIP', 'COAST', 'ENTRY_BURN',
      'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN',
    ])
    if (!gust && !windDuringAscent) {
      for (const event of events.slice(1)) {
        expect(event.t).toBeCloseTo(MISSION_MILESTONE_TIMES.NG_ASDS[event.phase as keyof typeof MISSION_MILESTONE_TIMES.NG_ASDS], 3)
      }
    }
    expect(sim.config.windEnabled).toBe(gust || windDuringAscent)
    expect(sim.telemetry.allDecisions().some(entry => entry.debug.reasonEn?.startsWith('Deck aligned'))).toBe(true)
    expect([...stages]).toEqual(['APPROACH_3ENG', 'HOVER_TRANSLATE', 'FINAL_DESCENT'])
    expect([...landingEngines]).toEqual([3, 1])
    expect(holdAtOffset).toBe(true)
    expect(translation).toBeGreaterThan(42)
    expect(contactDownrange).toBeGreaterThan(500_000)
    expect(contactDownrange).toBeLessThan(750_000)
    expect(legsAtContact).toBe(1)
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.outcome?.verdict).toBe('SUCCESS')
    expect(sim.outcome!.targetMiss).toBeLessThan(3)
    expect(Math.abs(sim.outcome!.verticalSpeed)).toBeLessThan(2)
    expect(sim.outcome!.horizontalSpeed).toBeLessThan(0.5)
    expect(sim.outcome!.tiltAngle / DEG).toBeLessThan(2)
    expect(sim.outcome!.propellantRemaining).toBeGreaterThan(2_000)
  }, 60_000)

  it('蒙特卡洛模式使用 NG_ASDS 的船位与触地记录', async () => {
    const result = await runMonteCarloBatch({
      baseConfig: missionConfig('NG_ASDS'), samples: 2, seed: 36,
      dispersion: { windSpeedSigmaMs: 0, dryMassSigmaPct: 0, propellantSigmaPct: 0 },
    })
    expect(result.summary).toMatchObject({ total: 2, successCount: 2 })
    expect(result.runs.every(run => run.stopReason === 'TOUCHDOWN' && run.radialErrorM < 3)).toBe(true)
  }, 60_000)
})
