import { beforeAll, describe, expect, it } from 'vitest'
import { HO3_INITIAL_STATES, HO3_PHYSICAL } from '@/core/asteroid'
import { Q, V } from '@/core/math'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import { createAsteroidSimulation } from './asteroidSimulation'
import { runAsteroidMonteCarlo } from './asteroidMonteCarlo'

describe('天问二号采样与演练闭环', () => {
  const nominal = defaultAsteroidSimConfig()
  let reference: ReturnType<typeof createAsteroidSimulation>

  beforeAll(() => {
    reference = createAsteroidSimulation(nominal)
    reference.stepBy(850)
  }, 120_000)

  it('采样头软着陆、收集目标质量后安全复飞', () => {
    const result = reference.outcome!
    expect(result.verdict).toBe('SAMPLING_SUCCESS')
    expect(reference.telemetry.events().map(e => e.phase)).toEqual([
      'HOVER_ALIGN', 'CO_ROTATING_DESCENT', 'SAMPLING_CONTACT', 'ASCENT_RECOVERY', 'COMPLETE',
    ])
    expect(result.touchdown!.normalSpeedMs).toBeLessThanOrEqual(0.15)
    expect(result.touchdown!.lateralSlipMs).toBeLessThanOrEqual(0.04)
    expect(result.touchdown!.tiltAngleDeg).toBeLessThanOrEqual(10)
    expect(result.sampleMassG).toBeGreaterThanOrEqual(100)
    expect(result.maxBoomCompressionM).toBeGreaterThan(0)
    expect(result.maxBoomCompressionM).toBeLessThan(0.45)
    expect(result.minSolarArrayClearanceM).toBeGreaterThan(0)
    expect(result.finalSurfaceAltitudeM).toBeGreaterThanOrEqual(45)
    expect(result.propellantUsedKg).toBeGreaterThan(0.1)
    expect(result.propellantUsedKg).toBeLessThan(10)
    const align = reference.telemetry.samples().find(s => s.t === 49)!
    const wingAxis = Q.rotate(align.command.qCmd, V.create(0, 1, 0))
    expect(Math.abs(V.dot(wingAxis, HO3_PHYSICAL.sunDirectionInertial))).toBeLessThan(1e-7)
    const descending = reference.telemetry.samples().find(s => s.t === 200)!
    expect(descending.derived.radialSpeedMs).toBeCloseTo(-0.09, 2)
    expect(descending.command.debug.ffCoriolisMs2).toBeGreaterThan(0)
    expect(descending.command.debug.ffEulerMs2).toBeGreaterThan(0)
    expect(descending.command.debug.ffCentripetalMs2).toBeGreaterThan(0)
    expect(descending.command.debug.ffGravitySrpMs2).toBeGreaterThan(0)
    expect(reference.actuator.firing).toBe(false)
    expect(reference.telemetry.samples().some(s => s.derived.contactForceN >= 2)).toBe(true)
    expect(reference.telemetry.samples().every(s => s.command.debug.reason && s.command.debug.reasonEn)).toBe(true)
  })

  it('独立运行与回退重放逐位复现终态、累计量、遥测和事件', () => {
    const sim = createAsteroidSimulation(nominal)
    sim.stepBy(850)
    expect(sim.state).toStrictEqual(reference.state)
    expect(sim.outcome).toStrictEqual(reference.outcome)
    const rewind = sim.rewindTo(173.467)
    expect(rewind).toEqual({ rewound: true, t: 173.46 })
    expect(sim.state.phase).toBe('CO_ROTATING_DESCENT')
    expect(sim.paused).toBe(true)
    expect(sim.outcome).toBeNull()
    sim.stepBy(850)
    expect(sim.state).toStrictEqual(reference.state)
    expect(sim.outcome).toStrictEqual(reference.outcome)
    expect(sim.telemetry.events()).toStrictEqual(reference.telemetry.events())
    expect(sim.telemetry.samples()).toStrictEqual(reference.telemetry.samples())
  }, 120_000)

  it('300 m 演练依序悬停，3.6 m 处折返，翼面和采样头全程有净空', () => {
    const config = { ...defaultAsteroidSimConfig('TW2_REHEARSAL_300M'), timeScale: 256 }
    const sim = createAsteroidSimulation(config)
    expect(sim.state.r).toEqual(HO3_INITIAL_STATES.rehearsal300m.probePosInertial)
    expect(V.length(sim.state.r)).toBeCloseTo(297.55, -1)
    sim.stepBy(64)
    const earlySamples = structuredClone(sim.telemetry.samples())
    while (!sim.outcome && sim.state.t < 6000) sim.advance(0.1)
    expect(sim.outcome?.verdict).toBe('REHEARSAL_COMPLETE')
    expect(sim.telemetry.events().map(e => e.phase)).toEqual([
      'HOVER_300M', 'DESCENT_100M', 'HOVER_100M', 'APPROACH_34M', 'HOVER_ALIGN',
      'CO_ROTATING_DESCENT', 'ASCENT_RECOVERY', 'COMPLETE',
    ])
    expect(sim.outcome!.touchdown).toBeNull()
    expect(sim.outcome!.minSurfaceAltitudeM).toBeCloseTo(3.6, 0)
    expect(sim.outcome!.minSolarArrayClearanceM).toBeGreaterThan(0)
    expect(sim.outcome!.finalSurfaceAltitudeM).toBeGreaterThanOrEqual(120)
    expect(sim.outcome!.sampleMassG).toBe(0)
    expect(sim.telemetry.samples().length).toBeLessThanOrEqual(8192)
    sim.rewindTo(64)
    expect(sim.telemetry.samples()).toStrictEqual(earlySamples)
  }, 180_000)

  it('靶区偏差导致低空避撞，安全高度才结束', () => {
    const sim = createAsteroidSimulation({ ...nominal, siteLateralOffsetM: 4 })
    sim.stepBy(850)
    expect(sim.outcome?.verdict).toBe('ABORTED_SAFE')
    expect(sim.telemetry.events().map(e => e.phase)).toContain('ABORT_ASCENT')
    expect(sim.outcome!.touchdown).toBeNull()
    expect(sim.outcome!.finalSurfaceAltitudeM).toBeGreaterThanOrEqual(45)
  }, 120_000)

  it('同一翻滚误差下，开启避撞可安全撤离，关闭则发生翼缘碰撞', () => {
    const protectedSim = createAsteroidSimulation({ ...nominal, tumbleEstimateErrorPct: -60 })
    protectedSim.stepBy(850)
    expect(protectedSim.outcome?.verdict).toBe('ABORTED_SAFE')
    expect(protectedSim.outcome?.touchdown).toBeNull()
    const sim = createAsteroidSimulation({ ...nominal, abortEnabled: false, tumbleEstimateErrorPct: -60 })
    sim.stepBy(850)
    expect(sim.outcome?.verdict).toBe('SOLAR_ARRAY_STRIKE')
    expect(sim.derived.solarArrayMinClearanceM).toBeLessThanOrEqual(0)
  }, 120_000)

  it('暂停、变速、配置快照、重置和燃料耗尽', () => {
    const sim = createAsteroidSimulation(nominal)
    sim.setPaused(true)
    expect(sim.advance(0.1)).toBe(0)
    expect(sim.stepBy(1)).toBe(50)
    sim.updateConfig({ timeScale: 200, srpEnabled: false })
    sim.setPaused(false)
    expect(sim.config.timeScale).toBe(16)
    expect(sim.advance(0.1)).toBe(80)
    sim.rewindTo(1.2)
    expect(sim.config.srpEnabled).toBe(false)
    sim.rewindTo(0.5)
    expect(sim.config.srpEnabled).toBe(nominal.srpEnabled)
    expect(sim.config.timeScale).toBe(16)
    sim.reset({ ...nominal, initialPropellantKg: 0 })
    expect(sim.state.t).toBe(0)
    sim.step()
    expect(sim.outcome?.verdict).toBe('OUT_OF_PROPELLANT')
    expect(sim.telemetry.events()).toHaveLength(2)
  })

  it('十发有种子的高斯散布复现每发飞行结果与统计', () => {
    const request = {
      baseConfig: nominal, samples: 10, seed: 20261120,
      dispersion: { tumbleEstimateErrorPct: 0.3, siteLateralOffsetM: 0.03, thrustScale: 0.01, srpScale: 0.03 },
    }
    const first = runAsteroidMonteCarlo(request)
    const second = runAsteroidMonteCarlo(request)
    expect(second).toStrictEqual(first)
    const { summary, runs } = first
    expect(new Set(runs.map(run => run.seed)).size).toBe(10)
    expect(new Set(runs.map(run => run.dispersionValues.thrustScale)).size).toBe(10)
    expect(Object.values(summary.verdictCounts).reduce((a, b) => a + b)).toBe(10)
    expect(summary.successRate).toBe(summary.successCount / 10)
    expect(summary.touchdownCount).toBeGreaterThan(0)
    expect(summary.cep50M).toBeGreaterThanOrEqual(0)
    expect(summary.maxBoomCompressionM?.max).toBeGreaterThan(0)
    expect(summary.sampleMassG?.mean).toBeGreaterThan(0)
  }, 360_000)
})
