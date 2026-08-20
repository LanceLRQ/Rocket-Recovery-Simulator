import { describe, expect, it } from 'vitest'
import type { DerivedState, GuidanceCommand, GuidanceDebug, VehicleState } from '@/types'
import { DEG, Q, V } from '@/core/math'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createController } from './index'

function idleDebug(): GuidanceDebug {
  return {
    tGo: NaN,
    zem: NaN,
    zev: NaN,
    ignitionMargin: NaN,
    ignitionAltitude: NaN,
    impactPointError: NaN,
    saturated: [],
    iterations: 0,
    reason: 'test',
  }
}

function buildState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 400,
    r: V.create(6_378_137, 0, 500),
    v: V.create(0, 0, -100),
    q: Q.identity(),
    w: V.zero(),
    mProp: 3_000,
    mRcs: 100,
    phase: 'LANDING_BURN',
    ...overrides,
  }
}

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 500,
    downrange: 0,
    speed: 100,
    groundSpeed: 100,
    verticalSpeed: -100,
    mach: 0.3,
    dynamicPressure: 0,
    axialAccel: 1,
    aoa: 0,
    mass: 28_000,
    airDensity: 0.5,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(0, 0, 500),
    enuVelocity: V.create(0, 0, -100),
    // 落地前推进剂已大部消耗，质心明显低于满载值（见 physics/rigidbody.ts massProperties）。
    comOffset: 11.0,
    inertia: V.create(300_000, 12_000_000, 12_000_000),
    ...overrides,
  }
}

function buildCommand(overrides: Partial<GuidanceCommand> = {}): GuidanceCommand {
  return {
    phase: 'LANDING_BURN',
    aCmd: V.create(0, 0, 15),
    qCmd: Q.fromAxisAngle(V.create(0, 1, 0), 5 * DEG),
    engineCount: 1,
    throttle: 0.7,
    debug: idleDebug(),
    ...overrides,
  }
}

describe('createController.compute', () => {
  it('输出的执行机构指令全部为有限值，且在物理约束范围内', () => {
    const controller = createController(defaultSimConfig())
    const result = controller.compute(buildState(), buildDerived(), buildCommand())

    expect(Number.isFinite(result.throttle)).toBe(true)
    expect(result.throttle).toBeGreaterThanOrEqual(0)
    expect(result.throttle).toBeLessThanOrEqual(1)
    expect(Math.abs(result.gimbalPitch)).toBeLessThanOrEqual(5 * DEG + 1e-9)
    expect(Math.abs(result.gimbalYaw)).toBeLessThanOrEqual(5 * DEG + 1e-9)
    expect(result.gridfin.every((d) => Number.isFinite(d))).toBe(true)
    expect(V.isFinite(result.rcsTorque)).toBe(true)
  })

  it('LEG_DEPLOY / TOUCHDOWN 阶段展开着陆腿，其余阶段不展开', () => {
    const controller = createController(defaultSimConfig())
    const legDeploy = controller.compute(buildState({ phase: 'LEG_DEPLOY' }), buildDerived(), buildCommand({ phase: 'LEG_DEPLOY' }))
    const touchdown = controller.compute(buildState({ phase: 'TOUCHDOWN' }), buildDerived(), buildCommand({ phase: 'TOUCHDOWN', engineCount: 0, throttle: 0 }))
    const landing = controller.compute(buildState({ phase: 'LANDING_BURN' }), buildDerived(), buildCommand())

    expect(legDeploy.deployLegs).toBe(true)
    expect(touchdown.deployLegs).toBe(true)
    expect(landing.deployLegs).toBe(false)
  })

  it('未点火阶段（engineCount=0）不产生 TVC 摆角', () => {
    const controller = createController(defaultSimConfig())
    const cmd = buildCommand({ phase: 'COAST', engineCount: 0, throttle: 0, aCmd: V.zero() })
    const result = controller.compute(buildState({ phase: 'COAST' }), buildDerived(), cmd)
    expect(result.gimbalPitch).toBe(0)
    expect(result.gimbalYaw).toBe(0)
    expect(result.throttle).toBe(0)
    expect(result.engineCount).toBe(0)
  })

  it('气动下降段（未点火、有动压）姿态修正改由栅格翼承担', () => {
    const controller = createController(defaultSimConfig())
    const cmd = buildCommand({
      phase: 'AERO_DESCENT',
      engineCount: 0,
      throttle: 0,
      aCmd: V.zero(),
      qCmd: Q.fromAxisAngle(V.create(0, 1, 0), 15 * DEG),
    })
    const derived = buildDerived({ dynamicPressure: 20_000, altitude: 15_000 })
    const state = buildState({ phase: 'AERO_DESCENT', q: Q.identity(), w: V.zero() })
    const result = controller.compute(state, derived, cmd)

    expect(result.gimbalPitch).toBe(0) // 未点火，TVC 不可用
    expect(result.gridfin.some((d) => Math.abs(d) > 1e-6)).toBe(true) // 栅格翼已展开且动压充足，应有非零偏角
  })

  it('姿态已对齐、无横向指令时输出趋于零（无多余抖动）', () => {
    const controller = createController(defaultSimConfig())
    const cmd = buildCommand({ qCmd: Q.identity(), aCmd: V.zero(), throttle: 0, engineCount: 0, phase: 'COAST' })
    const result = controller.compute(buildState({ phase: 'COAST', q: Q.identity(), w: V.zero() }), buildDerived(), cmd)
    expect(V.length(result.rcsTorque)).toBeCloseTo(0, 6)
    expect(result.gridfin.every((d) => Math.abs(d) < 1e-6)).toBe(true)
  })
})
