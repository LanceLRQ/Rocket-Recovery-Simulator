import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, Phase, SimConfig, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createGuidance } from './index'
import { approximateFrames } from './predictor'

function idealEnvironment(): EnvironmentModel {
  return {
    gravityMagnitude: () => 9.81,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 1.0, pressure: 50_000, temperature: 250, speedOfSound: 300 }),
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
  }
}

const SITE: GeodeticSite = { name: 'lz1', latitude: 28.5, longitude: -80.5, elevation: 0 }

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

function buildState(phase: Phase, overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 100,
    r: V.create(6_378_137, 0, 5),
    v: V.create(100, 200, 50),
    q: Q.identity(),
    w: V.zero(),
    mProp: 50_000,
    mRcs: 100,
    phase,
    ...overrides,
  }
}

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 20_000,
    downrange: 0,
    speed: 400,
    groundSpeed: 400,
    verticalSpeed: -100,
    mach: 1.0,
    dynamicPressure: 10_000,
    axialAccel: 1,
    aoa: 0,
    mass: 40_000,
    airDensity: 1.0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(1000, 500, 20_000),
    enuVelocity: V.create(-50, -20, -100),
    // 阶段路由测试跨多个阶段复用同一组 derived，取一个中等推进剂余量
    // （mass=40_000）下的质心/惯量，量级合理即可。
    comOffset: 15.1,
    inertia: V.create(110_000, 6_660_000, 6_660_000),
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 20_000,
  }
}

describe('createGuidance 阶段路由', () => {
  const activePhases: Phase[] = ['LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'BOOSTBACK', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY']

  it.each(activePhases)('%s 阶段返回同名 phase、有限的 aCmd 与 qCmd', (phase) => {
    const guidance = createGuidance({ env: idealEnvironment(), config: config({ recoveryMode: 'RTLS' }), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState(phase), buildDerived())
    expect(cmd.phase).toBe(phase)
    expect(V.isFinite(cmd.aCmd)).toBe(true)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.throttle).toBeGreaterThanOrEqual(0)
    expect(cmd.throttle).toBeLessThanOrEqual(1)
  })

  // FLIP 不在此列：它已改为单台机低节流点火，借 TVC 出翻转力矩（纯 RCS 转
  // 180° 会耗尽氮气，见 docs/02 §5 的 FLIP 阈值说明），单独在下面验证。
  const idlePhases: Phase[] = ['PRELAUNCH', 'MECO', 'SEPARATION', 'COAST', 'TOUCHDOWN', 'FAILED']

  it.each(idlePhases)('%s 阶段输出零推力、姿态有限的占位指令', (phase) => {
    const guidance = createGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState(phase), buildDerived())
    expect(cmd.phase).toBe(phase)
    expect(cmd.throttle).toBe(0)
    expect(cmd.engineCount).toBe(0)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.debug.reason.length).toBeGreaterThan(0)
  })

  it('FLIP 阶段以节流下限点火，借 TVC 提供翻转力矩', () => {
    const cfg = config()
    const guidance = createGuidance({ env: idealEnvironment(), config: cfg, targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState('FLIP'), buildDerived())
    expect(cmd.phase).toBe('FLIP')
    // 点火是为了拿力矩而非推力：台数取最少的 1 台、节流压到下限
    expect(cmd.engineCount).toBe(1)
    expect(cmd.throttle).toBe(cfg.throttleMin)
    // aCmd 留零，节流走 computeThrottle 的 fallback 通道
    expect(V.length(cmd.aCmd)).toBe(0)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.debug.reason.length).toBeGreaterThan(0)
  })

  it('ASDS 模式下 BOOSTBACK 阶段跳过返场燃烧，输出零推力', () => {
    const guidance = createGuidance({ env: idealEnvironment(), config: config({ recoveryMode: 'ASDS' }), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState('BOOSTBACK'), buildDerived())
    expect(cmd.throttle).toBe(0)
    expect(cmd.engineCount).toBe(0)
    expect(cmd.debug.reason).toContain('ASDS')
  })

  it('RTLS 模式下 BOOSTBACK 阶段正常执行返场燃烧（非零推力或已收敛关机）', () => {
    const guidance = createGuidance({ env: idealEnvironment(), config: config({ recoveryMode: 'RTLS' }), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState('BOOSTBACK'), buildDerived({ altitude: 80_000, enuPosition: V.create(-9000, 0, 80_000), enuVelocity: V.create(-1800, 0, 50) }))
    expect(cmd.engineCount === 3 || cmd.engineCount === 0).toBe(true)
    expect(cmd.debug.reason).not.toContain('ASDS')
  })

  it('LIFTOFF 与静止状态（v=0）下不因除零产生 NaN', () => {
    const guidance = createGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState('LIFTOFF', { v: V.zero() }), buildDerived({ speed: 0, verticalSpeed: 0, enuVelocity: V.zero() }))
    expect(V.isFinite(cmd.aCmd)).toBe(true)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
  })
})
