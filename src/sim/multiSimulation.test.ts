import { describe, expect, it } from 'vitest'
import { FH_WORLD_ORIGIN, SITES } from '@/core/constants'
import { MISSION_MILESTONE_TIMES } from '@/core/missionMilestones'
import { V } from '@/core/math'
import { createInitialState, eciToEnu, siteEciPosition } from '@/physics'
import { FALCON_HEAVY_LAYOUT, FALCON_HEAVY_SPEC, falconHeavyTripleConfig } from '@/vehicle/falconHeavy'
import { defaultConfig, missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { boosterWorldPose } from './boosterWorldPose'
import { solveDroneShipSite } from './droneShipPlacement'
import {
  coreThrottleFactorAt,
  coupledMassProperties,
  createFlightSession,
  createMultiVehicleSimulation,
  isMultiVehicleSimulation,
} from './multiSimulation'

describe('重型猎鹰配置与多助推器仿真（P1）', () => {
  it('注册 FALCON_HEAVY / FH_TRIPLE 规格、27 台发动机与任务默认配置', () => {
    const config = missionConfig('FH_TRIPLE')
    expect(config).toEqual(falconHeavyTripleConfig())
    expect(defaultConfig('FALCON_HEAVY')).toEqual(config)
    expect(missionOf(config)).toBe('FH_TRIPLE')
    expect(vehicleSpec('FALCON_HEAVY')).toBe(FALCON_HEAVY_SPEC)
    expect(FALCON_HEAVY_SPEC.engine.count).toBe(27)
    expect(FALCON_HEAVY_SPEC.firingNozzles(27)).toHaveLength(27)
    expect(FALCON_HEAVY_LAYOUT.centerSpacing).toBe(4.27)
  })

  it('捆绑态三箭相对 LZ-1/LZ-2 中点按 ±4.27 m 对称排布，分离态独立投影', () => {
    const state = createInitialState({ ...falconHeavyTripleConfig(), vehicle: 'FALCON9', recoveryMode: 'ASDS' })
    const left = boosterWorldPose(state, 'sideLeft', true)
    const core = boosterWorldPose(state, 'core', true)
    const right = boosterWorldPose(state, 'sideRight', true)

    const leftDelta = V.sub(left.worldEnuPosition, core.worldEnuPosition)
    const rightDelta = V.sub(right.worldEnuPosition, core.worldEnuPosition)
    expect(V.length(leftDelta)).toBeCloseTo(FALCON_HEAVY_LAYOUT.centerSpacing, 3)
    expect(V.length(rightDelta)).toBeCloseTo(FALCON_HEAVY_LAYOUT.centerSpacing, 3)
    expect(V.length(V.add(leftDelta, rightDelta))).toBeLessThan(1e-6)

    const padAtLz1 = eciToEnu(siteEciPosition(SITES.landingZone, 0), FH_WORLD_ORIGIN, 0)
    const padAtLz2 = eciToEnu(siteEciPosition(SITES.landingZone2, 0), FH_WORLD_ORIGIN, 0)
    expect(V.length(V.sub(padAtLz2, padAtLz1))).toBeGreaterThan(300)
    expect(V.length(V.add(padAtLz1, padAtLz2))).toBeLessThan(1)

    const separatedCore = boosterWorldPose(state, 'core', false)
    expect(V.length(V.sub(separatedCore.worldEnuPosition, core.worldEnuPosition))).toBeLessThan(1e-6)
  })

  it('平行轴定理质量特性与中心芯级主动降节流（coreBucketThrottle）符合设计', () => {
    const cfg = falconHeavyTripleConfig()
    const full = FALCON_HEAVY_LAYOUT.propellantPerBooster
    const mp = coupledMassProperties(full, full, full, cfg)
    // 三芯 + 上面级 + 载荷总起飞质量约 1,450 t
    expect(mp.mass).toBeGreaterThan(1_400_000)
    expect(mp.mass).toBeLessThan(1_550_000)
    // 沿 BODY ±Z 捆绑使绕 X（滚转）和绕 Y（平面内偏航）产生显著 m·d² 增量
    expect(mp.inertia.y).toBeGreaterThan(mp.inertia.z)
    expect(mp.inertia.x).toBeGreaterThan(1e7)

    // T+0..25 s 全推力，T+25..40 s 线性降至 bucket，BECO 后恢复 100%
    expect(coreThrottleFactorAt(0, 'LIFTOFF', cfg)).toBe(1)
    expect(coreThrottleFactorAt(25, 'GRAVITY_TURN', cfg)).toBe(1)
    expect(coreThrottleFactorAt(32.5, 'GRAVITY_TURN', cfg)).toBeCloseTo((1 + cfg.coreBucketThrottle!) / 2, 6)
    expect(coreThrottleFactorAt(50, 'GRAVITY_TURN', cfg)).toBeCloseTo(cfg.coreBucketThrottle!, 6)
    expect(coreThrottleFactorAt(122, 'BECO', cfg)).toBe(1)
  })

  it('createFlightSession 按箭型分派，BECO 后 4 s 推杆分离三芯并产生对称横向分离速度', () => {
    const session = createFlightSession(falconHeavyTripleConfig())
    expect(isMultiVehicleSimulation(session)).toBe(true)
    if (!isMultiVehicleSimulation(session)) return

    let sawBeco = false
    let becoCoreProp = 0
    let becoSideProp = 0
    for (let i = 0; i < 40_000 && session.coupled; i++) {
      session.step()
      if (!sawBeco && session.state.phase === 'BECO') {
        sawBeco = true
        becoCoreProp = session.coupledState!.coreProp
        becoSideProp = session.coupledState!.sideLeftProp
      }
    }
    expect(sawBeco).toBe(true)
    expect(session.coupled).toBe(false)
    // 中心芯级因捆绑期降节流，BECO 时剩余推进剂显著多于侧助推器
    expect(becoCoreProp).toBeGreaterThan(becoSideProp + 40_000)

    const left = session.boosters.sideLeft
    const core = session.boosters.core
    const right = session.boosters.sideRight
    expect(left.state.phase).toBe('SEPARATION')
    expect(right.state.phase).toBe('SEPARATION')
    expect(core.state.phase).toBe('GRAVITY_TURN')

    // 分离瞬间两侧相对芯级横向间距 ≈ 4.27 m、相对速度 ≈ 3 m/s（对称反向）
    const dLeft = V.sub(left.worldEnuPosition, core.worldEnuPosition)
    const dRight = V.sub(right.worldEnuPosition, core.worldEnuPosition)
    expect(V.length(dLeft)).toBeCloseTo(FALCON_HEAVY_LAYOUT.centerSpacing, 1)
    expect(V.length(dRight)).toBeCloseTo(FALCON_HEAVY_LAYOUT.centerSpacing, 1)
    const vLeft = V.sub(left.worldEnuVelocity, core.worldEnuVelocity)
    const vRight = V.sub(right.worldEnuVelocity, core.worldEnuVelocity)
    expect(V.length(vLeft)).toBeGreaterThan(2.5)
    expect(V.length(vRight)).toBeGreaterThan(2.5)
    expect(V.dot(vLeft, vRight)).toBeLessThan(-6)

    // 焦点切换：默认 core，切到 twin 时兼容接口代理 sideLeft
    expect(session.focusTarget).toBe('core')
    session.setFocusTarget('twin')
    expect(session.focusTarget).toBe('twin')
    expect(session.state.phase).toBe(left.state.phase)
  })

  it('经典三箭全回收标称无风全流程三箭均判 SUCCESS，双侧自然错峰且芯级晚 ≥ 60 s', () => {
    const sim = createMultiVehicleSimulation(falconHeavyTripleConfig())
    let steps = 0
    while (steps < 180_000 && sim.stopReason === null) {
      sim.step()
      steps++
    }
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.multiOutcome).not.toBeNull()
    const out = sim.multiOutcome!
    expect(out.sideLeft.verdict).toBe('SUCCESS')
    expect(out.sideRight.verdict).toBe('SUCCESS')
    expect(out.core.verdict).toBe('SUCCESS')

    // 侧助推器自然错峰着陆（0.6–1.6 s）
    const tLeft = sim.boosters.sideLeft.state.t
    const tRight = sim.boosters.sideRight.state.t
    const tCore = sim.boosters.core.state.t
    const stagger = Math.abs(tRight - tLeft)
    expect(stagger).toBeGreaterThanOrEqual(0.6)
    expect(stagger).toBeLessThanOrEqual(1.6)
    // 中心芯级远海再入，晚于双侧着陆 ≥ 60 s
    expect(tCore - Math.max(tLeft, tRight)).toBeGreaterThanOrEqual(60)
  }, 60_000)

  it('跨 BECO 回退（rewindTo）可恢复捆绑态且重跑与首次仿真完全一致', () => {
    const sim = createMultiVehicleSimulation(falconHeavyTripleConfig())
    sim.stepBy(145)
    expect(sim.coupled).toBe(false)
    const snapBefore = {
      leftPos: V.clone(sim.boosters.sideLeft.worldEnuPosition),
      corePos: V.clone(sim.boosters.core.worldEnuPosition),
      rightPos: V.clone(sim.boosters.sideRight.worldEnuPosition),
      coreQ: { ...sim.boosters.core.state.q },
    }

    const rewound = sim.rewindTo(60)
    expect(rewound.rewound).toBe(true)
    expect(sim.coupled).toBe(true)
    expect(sim.state.t).toBeCloseTo(60, 1)

    sim.setPaused(false)
    sim.stepBy(85)
    expect(sim.coupled).toBe(false)
    expect(V.length(V.sub(sim.boosters.sideLeft.worldEnuPosition, snapBefore.leftPos))).toBeLessThan(1e-3)
    expect(V.length(V.sub(sim.boosters.core.worldEnuPosition, snapBefore.corePos))).toBeLessThan(1e-3)
    expect(V.length(V.sub(sim.boosters.sideRight.worldEnuPosition, snapBefore.rightPos))).toBeLessThan(1e-3)
    const q1 = sim.boosters.core.state.q
    const q2 = snapBefore.coreQ
    expect(Math.abs(q1.w * q2.w + q1.x * q2.x + q1.y * q2.y + q1.z * q2.z)).toBeGreaterThan(0.999_999)
  }, 30_000)

  it('solveDroneShipSite 支持重型猎鹰芯级远海驳船位置解算并收敛', () => {
    const cfg = falconHeavyTripleConfig()
    const displacedSeed = {
      name: 'OCISLY (displaced)',
      latitude: SITES.fhDroneShipSolved.latitude + 0.15,
      longitude: SITES.fhDroneShipSolved.longitude - 0.2,
      elevation: 0,
    }
    const result = solveDroneShipSite(cfg, { seed: displacedSeed, tolerance: 50, maxIterations: 4 })
    expect(result.converged).toBe(true)
    expect(result.residual).toBeLessThan(50)
  }, 60_000)

  it('芯级耗尽后被动滑行，回放一致，双侧停稳时按计划弃用', () => {
    const cfg = missionConfig('FH_EXPENDABLE_CORE')
    expect(missionOf(cfg)).toBe('FH_EXPENDABLE_CORE')
    expect(() => solveDroneShipSite(cfg)).toThrow(/没有海上回收驳船/)
    const sim = createMultiVehicleSimulation(cfg)
    sim.stepBy(230)
    const core = sim.boosters.core
    expect(core.state).toMatchObject({ phase: 'COAST', mProp: 0 })
    expect(core.actuator).toMatchObject({ enginesFiring: 0, rcsFiring: false, gridfinDeployRatio: 0, legDeployRatio: 0 })
    expect(core.telemetry.events().slice(-3).map(event => event.phase)).toEqual(['MECO', 'SEPARATION', 'COAST'])
    const coastState = core.state
    sim.rewindTo(150)
    sim.stepBy(80)
    expect(core.state).toEqual(coastState)

    sim.stepBy(1200)
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.multiOutcome).toMatchObject({
      core: { verdict: 'EXPENDED' }, sideLeft: { verdict: 'SUCCESS' }, sideRight: { verdict: 'SUCCESS' },
    })
    expect(core.state.phase).toBe('COAST')
    expect(core.state.t).toBe(Math.max(sim.boosters.sideLeft.state.t, sim.boosters.sideRight.state.t))
  }, 60_000)

  it('三船布放标称无风三箭均判 SUCCESS，且解算器与闭环复飞一致', () => {
    const cfg = missionConfig('FH_TRIPLE_ASDS')
    expect(missionOf(cfg)).toBe('FH_TRIPLE_ASDS')
    const nominal = createMultiVehicleSimulation(cfg)
    nominal.stepBy(1500)
    expect(nominal.stopReason).toBe('TOUCHDOWN')
    expect(nominal.multiOutcome).toMatchObject({
      core: { verdict: 'SUCCESS' },
      sideLeft: { verdict: 'SUCCESS' },
      sideRight: { verdict: 'SUCCESS' },
    })

    const placement = solveDroneShipSite(cfg)
    expect(placement.converged).toBe(true)
    expect(placement.sideLeftSite?.name).toBe('ASOG (solved)')
    expect(placement.sideRightSite?.name).toBe('JRTI (solved)')
    expect(placement.site.name).toBe('OCISLY (solved)')
    expect(placement.residual).toBeCloseTo(nominal.multiOutcome!.core.targetMiss, 5)
  }, 120_000)

  it('双船按最大侧箭偏差布放，芯级耗尽滑行，回放至双侧停稳得到相同终局', () => {
    const cfg = missionConfig('FH_DUAL_ASDS_EXPENDABLE')
    expect(missionOf(cfg)).toBe('FH_DUAL_ASDS_EXPENDABLE')
    expect(cfg).toMatchObject({ droneShipSite: null, dryMass: 25_500, payloadMass: 54_000, ascentPropellantReserve: 0 })
    const placement = solveDroneShipSite(cfg)
    expect(placement).toMatchObject({ converged: true, stalled: false, site: cfg.sideDroneShipLeftSite,
      sideLeftSite: cfg.sideDroneShipLeftSite, sideRightSite: cfg.sideDroneShipRightSite })

    const sim = createMultiVehicleSimulation({ ...cfg, sideDroneShipLeftSite: null, sideDroneShipRightSite: null })
    sim.stepBy(230)
    const { core, sideLeft, sideRight } = sim.boosters
    expect(core.state).toMatchObject({ phase: 'COAST', mProp: 0 })
    expect(core.actuator).toMatchObject({ enginesFiring: 0, gridfinDeployRatio: 0, legDeployRatio: 0 })
    expect(core.telemetry.events().slice(-3).map(event => event.phase)).toEqual(['MECO', 'SEPARATION', 'COAST'])
    expect(sideLeft.targetSite).toEqual(placement.sideLeftSite)
    expect(sideRight.targetSite).toEqual(placement.sideRightSite)
    const coast = core.state
    sim.rewindTo(125)
    sim.stepBy(105)
    expect(sim.boosters.core.state).toEqual(coast)

    sim.stepBy(800)
    expect(sim.stopReason).toBe('TOUCHDOWN')
    const outcome = sim.multiOutcome!
    expect(outcome).toMatchObject({ core: { verdict: 'EXPENDED' }, sideLeft: { verdict: 'SUCCESS' }, sideRight: { verdict: 'SUCCESS' } })
    expect(placement.residual).toBeCloseTo(Math.max(outcome.sideLeft.targetMiss, outcome.sideRight.targetMiss), 5)
    const end = sim.boosters.core.state.t
    expect(end).toBe(Math.max(sim.boosters.sideLeft.state.t, sim.boosters.sideRight.state.t))
    const nominal = MISSION_MILESTONE_TIMES.FH_DUAL_ASDS_EXPENDABLE
    for (const [phase, time] of Object.entries(nominal)) {
      const id = ['MECO', 'SEPARATION', 'COAST'].includes(phase) ? 'core' : 'sideLeft'
      const event = sim.boosters[id].telemetry.events().find(event => event.phase === phase)
      expect(event?.t, phase).toBeCloseTo(time, 1)
    }
    sim.rewindTo(nominal.TOUCHDOWN)
    sim.stepBy(10)
    expect(sim.boosters.core.state.t).toBe(end)
    expect(sim.multiOutcome).toEqual(outcome)
  }, 120_000)

  it('15 m/s 风扰工况下多体仿真全流程无数值发散且全部终止', () => {
    const sim = createMultiVehicleSimulation({
      ...falconHeavyTripleConfig(),
      windEnabled: true,
      windSpeed: 15,
    })
    for (let i = 0; i < 180_000 && sim.stopReason === null; i++) {
      sim.step()
    }
    expect(sim.stopReason).not.toBeNull()
    expect(sim.stopReason).not.toBe('NUMERICAL')
    expect(sim.multiOutcome).not.toBeNull()
    expect(Number.isFinite(sim.multiOutcome!.core.targetMiss)).toBe(true)
    expect(Number.isFinite(sim.multiOutcome!.sideLeft.targetMiss)).toBe(true)
    expect(Number.isFinite(sim.multiOutcome!.sideRight.targetMiss)).toBe(true)
    // 高能芯级在 15 m/s 强风下体现低裕度挑战性（着陆倾角、偏差或燃料余量明显受扰）
    expect(sim.multiOutcome!.sideLeft.verdict === 'SUCCESS' || sim.multiOutcome!.sideLeft.verdict === 'HARD_LANDING').toBe(true)
  }, 60_000)
})
