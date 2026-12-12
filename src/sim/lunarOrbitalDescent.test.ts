import { describe, expect, it, vi } from 'vitest'
import { MOON_BODY } from '@/core/bodies'
import { moonRadialUp, moonSphericalAltitudeM } from '@/core/lunar/moonGeometry'
import { DEG, Q, V } from '@/core/math'
import { createFullDescentPlan } from '@/guidance/lunar/fullDescentGuidance'
import { osculatingOrbit } from '@/guidance/lunar/orbitalGuidance'
import * as dynamics from '@/physics/lunar/lunarDynamics'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { AlarmClock } from './alarmClock'
import { AutoWarp } from './autoWarp'
import { createLunarSimulation, LUNAR_PHYSICS_DT, ORBIT_COAST_DT } from './lunarSimulation'
import { lunarAlarms, LUNAR_RATES } from './lunarWarp'

const radius = MOON_BODY.equatorialRadius
const descent = ['MAIN_BRAKING', 'PITCH_UP', 'COARSE_AVOIDANCE', 'APPROACH_DESCENT', 'HOVER_SCAN',
  'AVOIDANCE_TRANSLATE', 'SLOW_DESCENT', 'FREE_FALL_TOUCHDOWN', 'TOUCHDOWN']

describe('嫦娥四号环月降轨', () => {
  it.each(['CE4_ORBITAL_DESCENT', 'CE4_ELLIPTICAL_APPROACH'] as const)('%s 从开普勒轨道连续进入两级避障并四腿软着陆', profile => {
    const circular = profile === 'CE4_ORBITAL_DESCENT'
    const sim = createLunarSimulation(defaultLunarSimConfig(profile))
    const { position, velocity, attitude, propellantKg } = sim.state
    expect(propellantKg).toBe(circular ? 1390 : 1372)
    expect(moonSphericalAltitudeM(position)).toBeCloseTo(circular ? 100000 : 16084.096, 2)
    expect(V.dot(Q.rotate(attitude, V.create(0, 0, 1)), V.normalize(velocity))).toBeCloseTo(circular ? -1 : 1, 4)
    const orbits = sim.referenceOrbits!
    expect(orbits.circular.every(point => Math.abs(moonSphericalAltitudeM(point) - 100000) < 1e-6)).toBe(true)
    expect(moonSphericalAltitudeM(orbits.transfer[0])).toBeCloseTo(15000, 6)
    expect(moonSphericalAltitudeM(orbits.transfer[orbits.transfer.length / 2])).toBeCloseTo(100000, 6)
    if (circular) {
      expect(defaultLunarSimConfig().profile).toBe(profile)
      expect(V.length(velocity)).toBeCloseTo(Math.sqrt(MOON_BODY.mu / (radius + 100000)), 8)
      sim.stepBy(49)
      expect(sim.state.thrustN).toBeCloseTo(7500, 6)
      expect(osculatingOrbit(sim.state).periluneM).toBeGreaterThan(15000)
      sim.stepBy(4)
      expect(sim.state.thrustN).toBe(0)
      expect(osculatingOrbit(sim.state).periluneM).toBeCloseTo(15000, 4)
      expect(V.length(velocity) - V.length(sim.state.velocity)).toBeCloseTo(19.46, 2)
    } else {
      expect(osculatingOrbit(sim.state).timeToPeriluneS).toBeCloseTo(240, 7)
      expect(Math.acos(moonRadialUp(position).z) * radius).toBeCloseTo(844000, -4)
    }
    const axis = () => 1 / (2 / (radius + moonSphericalAltitudeM(sim.state.position))
      - V.dot(sim.state.velocity, sim.state.velocity) / MOON_BODY.mu)
    const transferAxis = axis()
    const pdi = sim.estimatedSchedule.pdiIgnitionS!
    sim.stepBy(pdi - sim.state.t - 45)
    expect(sim.state.phase).toBe('TRANSFER_COAST')
    expect(sim.state.thrustN).toBe(0)
    sim.stepBy(45 - LUNAR_PHYSICS_DT)
    expect(Math.abs(axis() - transferAxis)).toBeLessThan(1e-4)
    const before = sim.state
    expect(sim.brakingStartedAt).toBeUndefined()
    expect(V.dot(Q.rotate(before.attitude, V.create(0, 0, 1)), V.normalize(before.velocity))).toBeLessThan(-0.999)
    sim.stepBy(0.01)
    expect(sim.state.phase).toBe('MAIN_BRAKING')
    expect(Math.abs(sim.brakingStartedAt! - pdi)).toBeLessThanOrEqual(LUNAR_PHYSICS_DT)
    expect(V.length(V.sub(sim.state.position, before.position))).toBeCloseTo(16.927, 2)
    expect(V.length(V.sub(sim.state.velocity, before.velocity))).toBeLessThan(0.02)
    const entry = sim.telemetry.at(-1)!
    const anchored = createFullDescentPlan(entry.propellantKg, { t: entry.t, position: entry.position, velocity: before.velocity })
    expect(V.length(V.sub(anchored.entry.position, entry.position))).toBeLessThan(.001)
    expect(entry.altitudeM).toBeCloseTo(15000, 4)
    expect(Math.abs(entry.verticalSpeed)).toBeLessThan(0.001)
    expect(entry.horizontalSpeed).toBeCloseTo(1692.695, 3)
    expect(entry.propellantKg).toBeCloseTo(1372, 0)
    sim.stepBy(800)
    expect(sim.outcome).toBe('SAFE_TOUCHDOWN')
    expect([...new Set(sim.telemetry.map(s => s.phase))]).toEqual([
      ...circular ? ['ORBIT_COAST', 'DEORBIT_BURN'] : [], 'TRANSFER_COAST', ...descent,
    ])
    const nodes = sim.events.filter(event => event.code.includes('IGNITION') || event.code === 'DEORBIT_CUTOFF')
    if (circular) {
      expect(nodes.map(event => event.code)).toEqual(['DEORBIT_IGNITION', 'DEORBIT_CUTOFF', 'PDI_IGNITION'])
      expect(nodes[0].t).toBe(45)
      expect(nodes[1].t - nodes[0].t).toBeCloseTo(7.14, 1)
      expect(nodes[2].t - nodes[1].t).toBeCloseTo(Math.PI * Math.sqrt(1794900 ** 3 / MOON_BODY.mu) - 3.5, 0)
    } else expect(nodes.map(event => event.t)).toEqual([240])
    expect(sim.frame.opticalScan?.altitudeM).toBeCloseTo(2000, -1)
    expect(sim.frame.scan?.altitudeM).toBeCloseTo(100, 0)
    expect(sim.state.t).toBeGreaterThan(circular ? 3900 : 880)
    expect(sim.state.t).toBeLessThan(circular ? 4250 : 930)
    expect(sim.state.touchdown?.verticalSpeed).toBeLessThan(3.8)
    expect(sim.state.touchdown?.horizontalSpeed).toBeLessThan(0.8)
    expect(sim.telemetry.at(-1)!.tiltRad).toBeLessThan(8 * DEG)
    expect(sim.state.minNozzleClearanceM).toBeGreaterThan(0.25)
    expect(sim.state.legs.every(leg => leg.engaged)).toBe(true)
    expect(sim.state.propellantKg).toBeGreaterThan(20)
    expect(sim.state.propellantKg).toBeLessThan(45)
    expect(sim.telemetry.length).toBeLessThan(4500)
  }, 10000)

  it.each([['CE4_ORBITAL_DESCENT', 64], ['CE4_ELLIPTICAL_APPROACH', 64], ['CE4_FULL_DESCENT', 32], ['CE4_HOVER_HDA', 16]] as const)(
    '%s 配置与运行时均封顶 %i×，零秒节点仅触发一次', (profile, limit) => {
      const flight = createLunarSimulation({ ...defaultLunarSimConfig(profile), timeScale: 1000 })
      expect(flight.config.timeScale).toBe(limit)
      expect(flight.timeScale).toBe(limit)
      flight.setTimeScale(1000)
      expect(flight.timeScale).toBe(limit)
      const clock = new AlarmClock()
      const alarms = clock.presetAlarms(lunarAlarms(flight.estimatedSchedule))
      expect(alarms.filter(alarm => alarm.timeS === 0)).toHaveLength(1)
      expect(clock.checkAlarmTrigger(0, 0, 1, 0, true)).toMatchObject({ timeS: 0, holdS: 15 })
      expect(clock.checkAlarmTrigger(0, 0, 1, 0, true)).toBeNull()
      expect(alarms[1].holdScale).toBe(.4)
    })

  it('自动挡开场完整观察 15 秒，允许主动跳过，巡航上限为 64×', () => {
    const clock = new AlarmClock()
    const alarms = clock.presetAlarms(lunarAlarms(createLunarSimulation(defaultLunarSimConfig()).estimatedSchedule))
    const warp = new AutoWarp(LUNAR_RATES.CE4_ORBITAL_DESCENT, { enabled: true })
    const tick = (timeS: number) => warp.tick({ timeS, wallDt: .1, alarms, liftoffGraceSeconds: 15 })
    warp.onAlarmTriggered(clock.checkAlarmTrigger(0, 0, 1, 0, true)!, 0)
    for (let i = 0; i < 150; i++) {
      expect(tick(i / 10)).toBe(1)
      expect(warp.snapshot.phase).toBe('OBSERVING')
    }
    expect(tick(15)).toBeGreaterThan(1)
    warp.reset()
    clock.resetTriggered()
    warp.onAlarmTriggered(clock.checkAlarmTrigger(0, 0, 1, 0, true)!, 0)
    tick(0)
    expect(warp.snapshot.canSkipObservation).toBe(true)
    warp.skipObservation()
    expect(tick(.1)).toBeGreaterThan(1)
    expect(warp.snapshot.availableSpeeds).toEqual([.25, .5, 1, 2, 4, 8, 16, 32, 64])
  })

  it('64× 滑行每帧仅数步，点火前恢复 200 Hz，跨关机和近月点回退与一次推进完全相同', () => {
    const flight = createLunarSimulation(defaultLunarSimConfig())
    const integrate = vi.spyOn(dynamics, 'integrateLunarDynamics')
    flight.setTimeScale(64)
    flight.setPaused(false)
    flight.advance(1 / 60)
    expect(integrate.mock.calls.length).toBeLessThanOrEqual(6)
    expect(integrate.mock.calls[0][4]).toBe(ORBIT_COAST_DT)
    flight.stepBy(35 - flight.state.t)
    integrate.mockClear()
    flight.stepBy(0.1)
    expect(integrate).toHaveBeenCalledTimes(20)
    expect(integrate.mock.calls[0][4]).toBe(LUNAR_PHYSICS_DT)
    integrate.mockRestore()
    flight.stepBy(4200)
    const expected = structuredClone({ state: flight.state, events: flight.events, telemetry: flight.telemetry })
    for (const t of [2123.375, 48.05]) {
      expect(flight.rewindTo(t)).toBeCloseTo(t, 7)
      expect(flight.paused).toBe(true)
      expect(flight.brakingStartedAt).toBeUndefined()
      flight.stepBy(4200)
      expect({ state: flight.state, events: flight.events, telemetry: flight.telemetry }).toEqual(expected)
    }
  }, 15000)
})
