import { describe, expect, it } from 'vitest'
import { STARSHIP_SPEC, starshipCatchConfig } from './starship'
import { isValidEngineCount, minLandingTWR, vehicleSpec } from './spec'
import { missionConfig, missionOf } from './missions'
import { createInitialState, massProperties } from '@/physics/rigidbody'
import { airRelativeVelocity, altitudeOf, eciVectorToEnu, groundRange, localUp, siteEciPosition } from '@/physics/frames'
import { DEG, Q, V } from '@/core/math'
import { STARBASE_SITES, TOWER } from '@/core/constants'
import { createSimulation } from '@/sim/simulation'
import { renderSetupFor } from '@/render/renderSetup'
import { defaultSimConfig } from './falcon9'

describe('飞船规格与 EI', () => {
  it('飞船捕获销底面高 42.8 m，与 77.8 m 导轨顶面相差 35 m', () => {
    expect(STARSHIP_SPEC.catchPinHeight).toBe(42.8)
    expect(TOWER.catchPlaneHeight + STARSHIP_SPEC.catchPinHeight!).toBe(77.8)
  })

  it('可选着陆推进剂仅在飞船初始化/重跑消费，旧箭型忽略该字段', () => {
    const sim = createSimulation({ ...starshipCatchConfig(), initialPropellantMass: 18000 })
    expect(sim.state.mProp).toBe(18000)
    sim.updateConfig({ initialPropellantMass: 16000 })
    expect(sim.state.mProp).toBe(18000)
    sim.reset()
    expect(sim.state.mProp).toBe(16000)
    expect(createInitialState(starshipCatchConfig()).mProp).toBe(20000)
    expect(createInitialState({ ...starshipCatchConfig(), initialPropellantMass: 0 }).mProp).toBe(0)
    expect(createInitialState({ ...defaultSimConfig(), initialPropellantMass: 1 }).mProp).toBe(411000)
  })
  it.each([-1, 20001, NaN, Infinity])('飞船初始化拒绝无效推进剂 %s', initialPropellantMass => {
    expect(() => createInitialState({ ...starshipCatchConfig(), initialPropellantMass })).toThrow(/推进剂/)
  })
  it('独立飞船质量、头部贮箱与只参与动力学的三台海平面机', () => {
    const cfg = starshipCatchConfig()
    expect(vehicleSpec(cfg.vehicle)).toBe(STARSHIP_SPEC)
    expect(massProperties(20_000, cfg, 'HYPERSONIC_ENTRY').mass).toBe(140_000)
    expect(STARSHIP_SPEC.upperStage.dryMass + STARSHIP_SPEC.upperStage.propellantMass + cfg.payloadMass).toBe(0)
    expect(STARSHIP_SPEC.tank.bottomOffset).toBe(38)
    expect(STARSHIP_SPEC.engine.count).toBe(3)
    expect(STARSHIP_SPEC.engineLayout.reduce((n, ring) => n + ring.count, 0)).toBe(6)
    expect([0, 1, 3].every(n => isValidEngineCount(STARSHIP_SPEC, n))).toBe(true)
    expect(isValidEngineCount(STARSHIP_SPEC, 2)).toBe(false)
    for (const count of Object.values(STARSHIP_SPEC.engineUsage)) expect(isValidEngineCount(STARSHIP_SPEC, count)).toBe(true)
  })
  it.each([[3, 2.34], [2, 1.56], [1, 0.78]])('§3.6 %i 台最小推重比', (engineCount, twr) => {
    expect(minLandingTWR(STARSHIP_SPEC, { residualPropellant: 8_000, engineCount })).toBeCloseTo(twr, 2)
  })
  it('EI 的位置、惯性速度、航迹角与迎风面姿态', () => {
    const state = createInitialState(starshipCatchConfig())
    const up = localUp(state.r)
    expect(altitudeOf(state.r)).toBeCloseTo(120_000, 3)
    expect(groundRange(state.r, siteEciPosition(STARBASE_SITES.catch, 0))).toBeGreaterThan(4_000_000)
    expect(groundRange(state.r, siteEciPosition(STARBASE_SITES.catch, 0))).toBeLessThan(6_000_000)
    expect(V.length(state.v)).toBeCloseTo(7_800, 8)
    expect(Math.asin(V.dot(V.normalize(state.v), up)) / DEG).toBeCloseTo(-1, 8)
    const airflow = airRelativeVelocity(state.r, state.v, V.zero())
    expect(V.angleBetween(Q.rotate(state.q, { x: 1, y: 0, z: 0 }), airflow) / DEG).toBeCloseTo(70, 8)
    expect(V.dot(Q.rotate(state.q, { x: 0, y: 0, z: 1 }), airflow)).toBeGreaterThan(0)
    const ei = starshipCatchConfig().entryInterface!
    const velocity = eciVectorToEnu(state.v, { name: 'EI', latitude: ei.latitude, longitude: ei.longitude, elevation: ei.altitude }, 0)
    expect(Math.atan2(velocity.x, velocity.y) / DEG).toBeCloseTo(90, 8)
    expect(state.phase).toBe('HYPERSONIC_ENTRY')
  })
  it('EI 配置参与初态且拒绝飞船的非捕获组合', () => {
    const cfg = starshipCatchConfig()
    const state = createInitialState({ ...cfg, entryInterface: { ...cfg.entryInterface!, altitude: 130_000, speed: 7_820 } })
    expect(altitudeOf(state.r)).toBeCloseTo(130_000, 3)
    expect(V.length(state.v)).toBeCloseTo(7_820, 8)
    expect(() => createInitialState({ ...cfg, recoveryMode: 'RTLS' })).toThrow()
    expect(() => createInitialState({ ...cfg, entryInterface: undefined })).toThrow()
    expect(() => missionOf({ ...cfg, recoveryMode: 'ASDS' })).toThrow()
  })
  it('任务与渲染映射到飞船和星舰基地', () => {
    expect(missionOf(missionConfig('SHIP_CATCH'))).toBe('SHIP_CATCH')
    expect(renderSetupFor(starshipCatchConfig())).toEqual({ vehicle: 'STARSHIP', site: 'STARBASE' })
  })
  it('默认EI由飞船制导接入真实三台翻转和单台着陆，不进入猎鹰任务', () => {
    const sim = createSimulation(starshipCatchConfig())
    let sawThree = false
    while (sim.stopReason === null && sim.state.t < 1500 && sim.state.phase !== 'LANDING_BURN') {
      sim.step()
      if (sim.state.phase === 'LANDING_FLIP' && sim.command.engineCount === 3) sawThree = true
    }
    expect(sawThree).toBe(true)
    expect(sim.state.phase).toBe('LANDING_BURN')
    expect(sim.command.engineCount).toBe(1)
    expect(sim.state.mProp).toBeLessThan(20_000)
    expect(sim.state.mProp).toBeGreaterThan(0)
    expect(sim.telemetry.events().some(e => ['LIFTOFF', 'BOOSTBACK', 'ENTRY_BURN', 'LEG_DEPLOY'].includes(e.phase))).toBe(false)
  }, 60_000)
})
