import { describe, expect, it } from 'vitest'
import { TIMING } from '@/core/constants'
import { DEG } from '@/core/math'
import { MISSION_MILESTONE_TIMES, NS_COMPANION_MILESTONE_TIMES, NS_DRAG_BRAKES_TIME_S } from '@/core/missionMilestones'
import { launchSiteFor, targetSiteFor } from '@/core/sites'
import type { CompanionPhase, CompanionSnapshot } from '@/types'
import { missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { RenderPose } from '@/render/interpolation'
import { AlarmClock } from './alarmClock'
import { AutoWarp } from './autoWarp'
import { LaunchCountdown } from './launchCountdown'
import { createSimulation } from './simulation'

const config = missionConfig('NS_SUBORBITAL')
const dt = TIMING.physicsDt

function fly(windEnabled: boolean) {
  const sim = createSimulation({ ...config, windEnabled, windSpeed: windEnabled ? 5 : 0 })
  const capsuleEvents = new Map<CompanionPhase, CompanionSnapshot>()
  let apogee = 0
  let capsuleApogee = 0
  let apogeeTimeS = 0
  let minSeparationClearance = Infinity
  let peakAscentLoad = 0
  let legsAtContact = 0
  let brakesAtContact = 0
  let brakes: { t: number; height: number; speed: number } | undefined
  let fullBrakes: typeof brakes
  let descentSpeed = 0
  let meco: { groundSpeed: number; verticalSpeed: number; propellant: number } | undefined
  let mainSpeed = 0
  let approach: { height: number; speed: number; miss: number } | undefined
  let parked: { t: number; booster: typeof sim.state; contact: typeof sim.touchdownPosition; capsule: CompanionSnapshot } | undefined
  let retro: CompanionSnapshot | undefined
  capsuleEvents.set('ATTACHED', sim.companion!)
  while (!sim.stopReason && sim.state.t < 900) {
    const previous = sim.state.phase
    sim.step()
    const cap = sim.companion!
    const altitude = sim.derived.terminalHeight
    if (!capsuleEvents.has(cap.phase)) capsuleEvents.set(cap.phase, cap)
    if (sim.derived.altitude > apogee) {
      apogee = sim.derived.altitude
      apogeeTimeS = sim.state.t
    }
    if (cap.altitudeM > capsuleApogee) capsuleApogee = cap.altitudeM
    if (cap.phase !== 'ATTACHED' && sim.state.t < 270) {
      const clearance = cap.enuPosition.z - (sim.derived.enuPosition.z + vehicleSpec('NEW_SHEPARD').length)
      if (clearance < minSeparationClearance) minSeparationClearance = clearance
    }
    if (sim.state.phase === 'MECO' && previous !== 'MECO') {
      meco = { groundSpeed: sim.derived.groundSpeed, verticalSpeed: sim.derived.verticalSpeed, propellant: sim.state.mProp }
    }
    if (['LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'].includes(sim.state.phase)) {
      peakAscentLoad = Math.max(peakAscentLoad, sim.derived.axialAccel)
    }
    const deploy = sim.actuator.dragBrakeDeploy ?? 0
    if (deploy > 0) brakes ??= { t: sim.state.t, height: altitude, speed: -sim.derived.verticalSpeed }
    if (deploy === 1) fullBrakes ??= { t: sim.state.t, height: altitude, speed: -sim.derived.verticalSpeed }
    if (previous === 'AERO_DESCENT' && sim.state.phase === 'LANDING_BURN') {
      approach = { height: altitude, speed: -sim.derived.verticalSpeed,
        miss: Math.hypot(sim.derived.enuPosition.x, sim.derived.enuPosition.y) }
    }
    if (altitude >= 6000 && altitude < 6001 && sim.state.phase === 'AERO_DESCENT') descentSpeed = -sim.derived.verticalSpeed
    if (previous === 'LEG_DEPLOY' && sim.state.phase === 'TOUCHDOWN') {
      legsAtContact = sim.actuator.legDeployRatio
      brakesAtContact = deploy
    }
    if (cap.phase === 'MAIN_CHUTE_DESCENT' && cap.altitudeAglM >= 95 && cap.altitudeAglM <= 100) mainSpeed = -cap.verticalSpeedMs
    if (sim.outcome && sim.stopReason === null && parked === undefined) {
      parked = { t: sim.state.t, booster: sim.state, contact: sim.touchdownPosition, capsule: cap }
    }
    if (cap.retroActive) retro = cap
  }
  if (process.env.NS_TELEMETRY === '1') {
    console.log(JSON.stringify({
      windEnabled, phase: sim.state.phase, stopReason: sim.stopReason, events: sim.telemetry.events(),
      apogee, apogeeTimeS, meco, peakAscentLoad, brakes, fullBrakes, descentSpeed, approach, legsAtContact, brakesAtContact,
      boosterOutcome: sim.outcome, finalT: sim.state.t, mainSpeed, capsuleEvents: [...capsuleEvents].map(([phase, cap]) => ({
        phase, t: cap.state.t, altitudeM: cap.altitudeM, verticalSpeedMs: cap.verticalSpeedMs, distanceFromPadM: cap.distanceFromPadM,
      })), capsuleOutcome: sim.companion!.outcome,
      parkedAt: parked?.t, retroEnd: retro?.state.t,
    }))
  }
  return { sim, capsuleEvents, apogee, capsuleApogee, minSeparationClearance, peakAscentLoad, brakes, fullBrakes, descentSpeed, approach,
    legsAtContact, brakesAtContact, mainSpeed, parked, retro }
}

describe('新谢泼德亚轨道双体回收', () => {
  it('注册西德州发射台与圆形着陆坪，采用单台深节流氢氧发动机', () => {
    expect(missionOf(config)).toBe('NS_SUBORBITAL')
    expect(launchSiteFor(config)).toMatchObject({ latitude: 31.4229, longitude: -104.7571, elevation: 1120 })
    expect(targetSiteFor(config)).toMatchObject({ latitude: 31.4518, longitude: -104.7571, padShape: 'circle', padHalfSize: 22 })
    const spec = vehicleSpec(config.vehicle)
    expect(spec.propellant).toBe('HYDROGEN')
    expect(spec.engineCounts).toEqual([1])
    expect(spec.engine.throttleMin * spec.engine.thrustSeaLevel / ((spec.dryMass + 600) * 9.80665)).toBeLessThan(1)
  })

  it.each([false, true])('沿完整阶段序列双体软着陆（有风 %s）', windEnabled => {
    const { sim, capsuleEvents, apogee, capsuleApogee, minSeparationClearance, peakAscentLoad, brakes, fullBrakes, descentSpeed, approach,
      legsAtContact, brakesAtContact, mainSpeed, parked } = fly(windEnabled)
    expect(sim.telemetry.events().map(event => event.phase)).toEqual([
      'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO', 'SEPARATION', 'COAST',
      'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN',
    ])
    expect([...capsuleEvents.keys()]).toEqual([
      'ATTACHED', 'COASTING', 'DROGUE_DESCENT', 'MAIN_CHUTE_DESCENT', 'RETRO_CUSHION', 'TOUCHDOWN',
    ])
    expect(apogee).toBeGreaterThan(100_000)
    expect(apogee).toBeLessThan(112_000)
    // 分离发生在近真空区，载人舱平滑远离推进模块绝不回撞穿模，且最高点高于推进模块约 100–350 m。
    expect(minSeparationClearance).toBeGreaterThanOrEqual(-0.02)
    expect(capsuleApogee - apogee).toBeGreaterThan(100)
    expect(capsuleApogee - apogee).toBeLessThan(350)
    expect(peakAscentLoad).toBeLessThanOrEqual(3)
    expect(brakes?.height).toBeGreaterThan(21_800)
    expect(brakes?.height).toBeLessThanOrEqual(22_000)
    expect(fullBrakes!.t - brakes!.t + dt).toBeCloseTo(2.5, 3)
    expect(descentSpeed).toBeGreaterThan(120)
    expect(descentSpeed).toBeLessThan(170)
    expect(approach?.height).toBeGreaterThan(950)
    expect(approach?.height).toBeLessThan(1450)
    expect(approach?.miss).toBeLessThan(100)
    expect(brakesAtContact).toBe(1)
    expect(legsAtContact).toBeCloseTo(1, 10)
    expect(sim.outcome?.verdict).toBe('SUCCESS')
    expect(sim.outcome!.targetMiss).toBeLessThan(2.5)
    expect(Math.abs(sim.outcome!.verticalSpeed)).toBeLessThan(2.5)
    expect(sim.outcome!.horizontalSpeed).toBeLessThan(0.5)
    expect(sim.outcome!.tiltAngle / DEG).toBeLessThan(2)
    expect(sim.outcome!.propellantRemaining).toBeGreaterThan(600)
    expect(parked?.capsule.phase).not.toBe('TOUCHDOWN')
    expect(sim.derived.groundContact?.upright).toBe(true)
    expect(sim.touchdownPosition).toEqual(parked?.contact)
    expect(mainSpeed).toBeGreaterThan(6)
    expect(mainSpeed).toBeLessThan(8)
    expect(sim.companion!.outcome?.verdict).toBe('SUCCESS')
    expect(Math.abs(sim.companion!.outcome!.verticalSpeed)).toBeLessThan(2)
    expect(sim.companion!.distanceFromPadM).toBeGreaterThan(windEnabled ? 1000 : 0)
    if (!windEnabled) {
      expect(sim.outcome!.targetMiss).toBeLessThan(1)
      expect(brakes!.t).toBeCloseTo(NS_DRAG_BRAKES_TIME_S, 3)
      for (const event of sim.telemetry.events()) {
        const nominal = MISSION_MILESTONE_TIMES.NS_SUBORBITAL[event.phase as keyof typeof MISSION_MILESTONE_TIMES.NS_SUBORBITAL]
        expect(event.t).toBeCloseTo(nominal, 1)
      }
      for (const phase of ['DROGUE_DESCENT', 'MAIN_CHUTE_DESCENT', 'RETRO_CUSHION', 'TOUCHDOWN'] as const) {
        expect(capsuleEvents.get(phase)!.state.t).toBeCloseTo(NS_COMPANION_MILESTONE_TIMES[phase], 2)
      }
    }
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.state.t).toBeGreaterThan(600)
    expect(sim.state.t).toBeLessThan(670)
  }, 60_000)

  it('高速分离段推进模块与载人舱共享亚步长插值，消除帧间相对抽搐', () => {
    const sim = createSimulation(config)
    sim.stepBy(162)
    expect(sim.state.phase).toBe('COAST')
    expect(sim.companion?.phase).toBe('COASTING')
    // 先步进超过一个物理步（5 ms）建立插值基线，再以 3.7 ms 亚步长连续采样。
    sim.advance(0.006)
    const pose = new RenderPose()
    const clearances: number[] = []
    for (let i = 0; i < 8; i++) {
      sim.advance(0.0037)
      const prev = sim.renderInterpolation
      expect(prev?.companion).toBeTruthy()
      pose.sample(sim.state, sim.derived, prev)
      const cap = pose.sampleCompanion(sim.companion!, prev)
      clearances.push(cap.enuPosition.z - (pose.derived.enuPosition.z + vehicleSpec('NEW_SHEPARD').length))
    }
    for (let i = 1; i < clearances.length; i++) {
      // 相对速度约 2.4 m/s，3.7 ms 帧间隔内间距单调平滑增加约 9 mm，不得出现米级上下抽搐。
      const delta = clearances[i]! - clearances[i - 1]!
      expect(delta).toBeGreaterThan(0)
      expect(delta).toBeLessThan(0.05)
    }
  })

  it('单机倒计时建压，实际双体关键阶段进入 1× 并能恢复巡航', () => {
    const sim = createSimulation(config)
    const countdown = new LaunchCountdown('NEW_SHEPARD')
    countdown.start()
    countdown.update(2.5)
    expect(countdown.applyToActuator(sim.actuator).enginesFiring).toBe(0)
    countdown.update(1.5)
    expect(countdown.applyToActuator(sim.actuator)).toMatchObject({ enginesFiring: 1, throttleActual: 0.5 })

    const alarms = new AlarmClock().presetAlarmsForMission('NS_SUBORBITAL')
    const warp = new AutoWarp([1, 2, 4, 8, 16], { enabled: true, watchRate: 4, holdSeconds: 0 })
    const capsule = sim.companion!
    const update = (timeS: number, phase: CompanionPhase, altitudeAglM: number, verticalSpeedMs: number) =>
      warp.tick({ timeS, wallDt: 0.1, alarms, boosterPhase: 'TOUCHDOWN',
        companion: { ...capsule, phase, altitudeAglM, verticalSpeedMs,
          chuteState: capsule.chuteState.map(stage => ({ ...stage, inflation: 1 })) } })
    expect(alarms.find(alarm => alarm.labelEn === 'Booster Touchdown')?.terminalHold).toBeUndefined()
    expect(update(410, 'COASTING', 2700, -90)).toBe(1)
    expect(update(420, 'DROGUE_DESCENT', 1290, -40)).toBe(1)
    expect(update(580, 'MAIN_CHUTE_DESCENT', 500, -7.7)).toBeGreaterThan(1)
    expect(update(620, 'MAIN_CHUTE_DESCENT', 18, -7.6)).toBe(1)
    expect(update(622, 'RETRO_CUSHION', 0.8, -4)).toBe(1)
  })

  it('从分离前和推进模块静置后的关键帧精确复现双体结局', () => {
    const { sim, parked, retro } = fly(false)
    const cap = sim.companion
    const booster = sim.state
    const outcome = sim.outcome
    const contact = sim.touchdownPosition
    sim.setCameraFocus('capsule')
    expect(sim.cameraFocus).toBe('capsule')
    expect(sim.rewindTo(retro!.state.t).rewound).toBe(true)
    expect(sim.companion).toEqual(retro)
    expect(sim.rewindTo(parked!.t).rewound).toBe(true)
    expect(sim.companion).toEqual(parked!.capsule)
    expect(sim.state).toEqual(parked!.booster)
    sim.stepBy(900)
    expect(sim.companion).toEqual(cap)
    expect(sim.state).toEqual(booster)
    const separation = sim.telemetry.events().find(event => event.phase === 'SEPARATION')!
    expect(sim.rewindTo(separation.t - dt).rewound).toBe(true)
    expect(sim.companion!.phase).toBe('ATTACHED')
    sim.stepBy(900)
    expect(sim.companion).toEqual(cap)
    expect(sim.state).toEqual(booster)
    expect(sim.outcome).toEqual(outcome)
    expect(sim.touchdownPosition).toEqual(contact)
    sim.reset()
    expect(sim.cameraFocus).toBe('booster')
    expect(sim.companion!.phase).toBe('ATTACHED')
  }, 60_000)
})
