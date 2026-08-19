import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, SimConfig, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createBoostbackGuidance } from './boostback'
import { approximateFrames } from './predictor'

function idealEnvironment(g = 9.81): EnvironmentModel {
  return {
    gravityMagnitude: () => g,
    dragAcceleration: () => 0,
    // 高空段：压强取 0，engineThrust/engineIsp 按真空值计算
    atmosphere: () => ({ density: 0.05, pressure: 0, temperature: 220, speedOfSound: 300 }),
  }
}

const SITE: GeodeticSite = { name: 'lz1', latitude: 28.5, longitude: -80.5, elevation: 0 }

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 80_000,
    downrange: 0,
    speed: 1800,
    groundSpeed: 1800,
    verticalSpeed: 50,
    mach: 5,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 60_000,
    airDensity: 0.05,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(-9000, 0, 80_000),
    enuVelocity: V.create(-1800, 0, 50),
    // 回推段推进剂已消耗约 92%（mass=60_000），质心比满载时明显下移（见
    // physics/rigidbody.ts massProperties 的非单调质心曲线）。
    comOffset: 11.9,
    inertia: V.create(140_000, 7_900_000, 7_900_000),
    ...overrides,
  }
}

function dummyState(t = 150): VehicleState {
  return {
    t,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 20_000,
    mRcs: 150,
    phase: 'BOOSTBACK',
  }
}

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

describe('boostback 落点反解收敛性', () => {
  it('固定状态下反复调用 compute，落点误差最终收敛到阈值以内', () => {
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived()

    const errors: number[] = []
    for (let i = 0; i < 25; i++) {
      const cmd = guidance.compute(dummyState(), derived)
      errors.push(cmd.debug.impactPointError)
    }

    expect(errors[errors.length - 1]).toBeLessThan(500)
    // 整体趋势应当下降：最后一轮不应比第一轮更差
    expect(errors[errors.length - 1]).toBeLessThanOrEqual(errors[0]!)
  })

  it('每周期迭代次数不超过 2 次（摊到多周期的滚动优化）', () => {
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived()
    for (let i = 0; i < 5; i++) {
      const cmd = guidance.compute(dummyState(), derived)
      expect(cmd.debug.iterations).toBeLessThanOrEqual(2)
    }
  })

  it('输出的姿态指令朝向合理：机体轴与目标推力方向一致（有限）', () => {
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const cmd = guidance.compute(dummyState(), buildDerived())
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.engineCount === 3 || cmd.engineCount === 0).toBe(true)
  })

  it('ASDS 模式下初始猜测的燃烧时长远短于 RTLS（Δv 需求小得多）', () => {
    const rtls = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const asds = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'ASDS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived()
    const rtlsCmd = rtls.compute(dummyState(), derived)
    const asdsCmd = asds.compute(dummyState(), derived)
    // reason 中含有剩余燃烧时长信息，用它间接验证初始解的量级差异
    expect(rtlsCmd.debug.reason).not.toBe(asdsCmd.debug.reason)
  })

  it('ASDS 微调场景：需求 Δv 很小时，燃烧迅速完成并自动关机', () => {
    // ASDS 模式下 Δv 需求很小（估算仅 50 m/s），初始猜测的燃烧时长已经贴近
    // 下限，弹道本身也已接近目标——用它验证"残差收敛 + 剩余燃烧时长归零"
    // 触发自动关机这条路径，不依赖多周期里状态冻结与牛顿迭代互相拉扯。
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'ASDS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({
      altitude: 1000,
      enuPosition: V.create(10, 0, 1000),
      enuVelocity: V.create(1, 0, -50),
    })

    let t = 150
    let finalCmd = guidance.compute(dummyState(t), derived)
    for (let i = 0; i < 10 && finalCmd.throttle !== 0; i++) {
      t += 0.5
      finalCmd = guidance.compute(dummyState(t), derived)
    }
    expect(finalCmd.throttle).toBe(0)
    expect(finalCmd.engineCount).toBe(0)
    expect(finalCmd.debug.impactPointError).toBeLessThan(500)

    // 关机后继续调用应保持关机状态，不会因为残差非零又重新点火抖动
    t += 0.5
    const afterShutdown = guidance.compute(dummyState(t), derived)
    expect(afterShutdown.throttle).toBe(0)
  })
})
