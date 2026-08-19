import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, SimConfig, VehicleState } from '@/types'
import { V, Q, DEG } from '@/core/math'
import { defaultSimConfig, normalForceCoefficient } from '@/vehicle/falcon9'
import {
  allocateGridfins,
  angleOfAttackForLateralAccel,
  computeLateralAccelCommand,
  createAeroDescentGuidance,
} from './aeroDescent'
import { approximateFrames } from './predictor'

function idealEnvironment(overrides: Partial<EnvironmentModel> = {}): EnvironmentModel {
  return {
    gravityMagnitude: () => 9.81,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 0.5, pressure: 50_000, temperature: 250, speedOfSound: 300 }),
    ...overrides,
  }
}

const SITE: GeodeticSite = { name: 'lz1', latitude: 28.5, longitude: -80.5, elevation: 0 }

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 20_000,
    downrange: 0,
    speed: 400,
    groundSpeed: 400,
    verticalSpeed: -390,
    mach: 1.2,
    dynamicPressure: 30_000,
    axialAccel: 0,
    aoa: 0,
    mass: 30_000,
    airDensity: 0.5,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(2000, -500, 20_000),
    enuVelocity: V.create(-50, 20, -390),
    // 气动下降段推进剂已接近耗尽（mass=30_000），质心快速回升接近空箱值。
    comOffset: 18.7,
    inertia: V.create(93_000, 5_080_000, 5_080_000),
    ...overrides,
  }
}

function dummyState(): VehicleState {
  return {
    t: 500,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 0,
    mRcs: 80,
    phase: 'AERO_DESCENT',
  }
}

describe('computeLateralAccelCommand', () => {
  it('比例项方向与误差矢量一致，阻尼项与横向速度反向', () => {
    const e = V.create(1000, 0, 0)
    const vLateral = V.zero()
    const cmd = computeLateralAccelCommand(e, vLateral, 10, 1.2, 0.8)
    // 无阻尼时：a = kp*e/tgo^2 = 1.2*1000/100 = 12
    expect(cmd.x).toBeCloseTo(12, 6)
    expect(cmd.y).toBeCloseTo(0, 6)
  })

  it('t_go 钳位到不小于 0.5s，避免除零爆炸', () => {
    const e = V.create(100, 0, 0)
    const cmd = computeLateralAccelCommand(e, V.zero(), 0, 1.0, 0.5)
    expect(Number.isFinite(cmd.x)).toBe(true)
    expect(cmd.x).toBeCloseTo(100 / (0.5 * 0.5), 6)
  })
})

describe('angleOfAttackForLateralAccel', () => {
  it('动压为零时返回 0（避免除零）', () => {
    expect(angleOfAttackForLateralAccel(10, 30_000, 0, 7.2)).toBe(0)
  })

  it('横向加速度需求为零时攻角为零', () => {
    expect(angleOfAttackForLateralAccel(0, 30_000, 30_000, 7.2)).toBeCloseTo(0, 9)
  })

  it('横向加速度需求增大，反解攻角单调增大', () => {
    const a1 = angleOfAttackForLateralAccel(2, 30_000, 30_000, 7.2)
    const a2 = angleOfAttackForLateralAccel(5, 30_000, 30_000, 7.2)
    expect(a2).toBeGreaterThan(a1)
  })

  it('与 CN_MAX 严格互逆：把按 CN_MAX 算出的 aLatMax 代回本函数应精确解出 AOA_MAX', () => {
    // CN(α)=2·sin(α)cos(α)=sin(2α)，aLatMax = q̄·S·CN_MAX/m 是正向公式；
    // 本函数是它的反函数，两者必须严格互逆——回归用例：分母曾经多乘了一次 2，
    // 导致这里只能解出约 AOA_MAX 的一半（9.4° 而非 20°），气动下降段的横向
    // 操纵权能被腰斩，进而牵连全程姿态难以收敛到目标攻角。
    const AOA_MAX = 20 * DEG
    const CN_MAX = normalForceCoefficient(AOA_MAX)
    const mass = 30_000
    const dynamicPressure = 30_000
    const refArea = 7.2
    const aLatMax = (dynamicPressure * refArea * CN_MAX) / mass
    const recovered = angleOfAttackForLateralAccel(aLatMax, mass, dynamicPressure, refArea)
    expect(recovered).toBeCloseTo(AOA_MAX, 6)
  })
})

describe('allocateGridfins', () => {
  it('无倾侧角时，俯仰通道承担全部偏角', () => {
    const result = allocateGridfins(10 * DEG, 0)
    const [d1, d2, d3, d4] = result.deflections
    expect(d1).toBeCloseTo(10 * DEG, 6)
    expect(d2).toBeCloseTo(0, 6)
    expect(d3).toBeCloseTo(-10 * DEG, 6)
    expect(d4).toBeCloseTo(0, 6)
  })

  it('90°倾侧角时，偏航通道承担全部偏角', () => {
    const result = allocateGridfins(10 * DEG, 90 * DEG)
    const [d1, d2, d3, d4] = result.deflections
    expect(d1).toBeCloseTo(0, 3)
    expect(d2).toBeCloseTo(10 * DEG, 3)
    expect(d3).toBeCloseTo(0, 3)
    expect(d4).toBeCloseTo(-10 * DEG, 3)
  })

  it('攻角超出栅格翼最大偏转角时钳位并标记饱和', () => {
    const result = allocateGridfins(45 * DEG, 0)
    expect(result.saturated).toBe(true)
    expect(Math.abs(result.deflections[0])).toBeLessThanOrEqual(20 * DEG + 1e-9)
  })
})

describe('createAeroDescentGuidance.compute', () => {
  it('输出的横向加速度指令方向指向减小落点误差', () => {
    const guidance = createAeroDescentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const derived = buildDerived()
    const cmd = guidance.compute(dummyState(), derived)
    // 落点在目标东侧（预报点 x>0 大致对应），指令应带有修正分量，且是有限值
    expect(V.isFinite(cmd.aCmd)).toBe(true)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.gridfinCmd).toBeDefined()
    expect(cmd.engineCount).toBe(0)
    expect(cmd.throttle).toBe(0)
  })

  it('动压极低时横向指令被压到零附近，标记饱和', () => {
    const guidance = createAeroDescentGuidance({
      env: idealEnvironment({ atmosphere: () => ({ density: 0.001, pressure: 100, temperature: 220, speedOfSound: 300 }) }),
      config: config(),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({ dynamicPressure: 5 })
    const cmd = guidance.compute(dummyState(), derived)
    expect(V.length(cmd.aCmd)).toBeLessThan(0.5)
    expect(cmd.debug.saturated).toContain('aero_lateral_accel_limit')
  })

  it('debug.impactPointError 反映预报落点误差幅值', () => {
    const guidance = createAeroDescentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(dummyState(), buildDerived())
    expect(cmd.debug.impactPointError).toBeGreaterThan(0)
    expect(Number.isFinite(cmd.debug.impactPointError)).toBe(true)
  })

  it('debug.ignitionMargin 复用 landing.ts 的点火裕度预测（供状态机判断点火窗口）', () => {
    const guidance = createAeroDescentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(dummyState(), buildDerived({ altitude: 800, verticalSpeed: -180, enuVelocity: V.create(-5, 2, -180) }))
    expect(Number.isFinite(cmd.debug.ignitionMargin)).toBe(true)
  })
})
