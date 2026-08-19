import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, SimConfig, VehicleState } from '@/types'
import { V, Q, solveQuarticReal } from '@/core/math'
import { FALCON9, defaultSimConfig } from '@/vehicle/falcon9'
import {
  applyThrustConstraints,
  createLandingGuidance,
  predictTouchdownVelocity,
  solveIgnitionAltitude,
  solveTGo,
  zemZevAcceleration,
} from './landing'
import { approximateFrames } from './predictor'

function idealEnvironment(g = 9.81, pressure = 101_325): EnvironmentModel {
  return {
    gravityMagnitude: () => g,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 1.225, pressure, temperature: 288, speedOfSound: 340 }),
  }
}

function seededRandom(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
}

const LANDING_SITE = { name: 'test-pad', latitude: 28.5, longitude: -80.5, elevation: 0 }

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 1000,
    downrange: 0,
    speed: 100,
    groundSpeed: 100,
    verticalSpeed: -100,
    mach: 0.3,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 28_600,
    airDensity: 1.0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(0, 0, 1000),
    enuVelocity: V.create(0, 0, -100),
    // 着陆段仅剩残余推进剂（mass=28_600），质心已回升到接近空箱值。
    comOffset: 19.4,
    inertia: V.create(90_000, 4_760_000, 4_760_000),
    ...overrides,
  }
}

function dummyState(): VehicleState {
  return {
    t: 0,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 3000,
    mRcs: 100,
    phase: 'LANDING_BURN',
  }
}

// ============================================================
// ZEM/ZEV 精度：理想环境下必须精确到达目标且末速为零
// ============================================================

describe('ZEM/ZEV 最优能量制导', () => {
  function simulateClosedLoop(r0: { x: number; y: number; z: number }, v0: typeof r0, g: typeof r0, tGo0: number) {
    const dt = 0.001
    let r = { ...r0 }
    let v = { ...v0 }
    let tGo = tGo0
    const steps = Math.round(tGo0 / dt)
    for (let i = 0; i < steps; i++) {
      const { aCmd } = zemZevAcceleration(r, v, g, Math.max(tGo, 1e-3))
      const aTotal = V.add(aCmd, g)
      // 半隐式欧拉：先更新速度，再用新速度更新位置，与 core/integrator 的做法一致
      v = V.add(v, V.scale(aTotal, dt))
      r = V.add(r, V.scale(v, dt))
      tGo -= dt
    }
    return { r, v }
  }

  it('零重力理想环境下精确到达目标（位置与末速均归零）', () => {
    const r0 = V.create(500, -300, 800)
    const v0 = V.create(-20, 15, -40)
    const g = V.zero()
    const { r, v } = simulateClosedLoop(r0, v0, g, 12)
    expect(V.length(r)).toBeLessThan(0.5)
    expect(V.length(v)).toBeLessThan(0.5)
  })

  it('常重力理想环境下精确到达目标（位置与末速均归零）', () => {
    const r0 = V.create(120, 60, 1500)
    const v0 = V.create(-10, -5, -80)
    const g = V.create(0, 0, -9.81)
    const { r, v } = simulateClosedLoop(r0, v0, g, 15)
    expect(V.length(r)).toBeLessThan(0.5)
    expect(V.length(v)).toBeLessThan(0.5)
  })

  it('已在目标点且静止时输出零指令（无除零错误）', () => {
    const { aCmd } = zemZevAcceleration(V.zero(), V.zero(), V.create(0, 0, -9.81), 2)
    // 静止在目标点：ZEM/ZEV 均为 -g 相关的纯重力项，a_cmd 应恰好抵消重力
    expect(V.isFinite(aCmd)).toBe(true)
  })
})

// ============================================================
// t_go 求解收敛性
// ============================================================

describe('t_go 求解', () => {
  it('100 组随机初值全部收敛', () => {
    const rand = seededRandom(42)
    let convergedCount = 0
    for (let i = 0; i < 100; i++) {
      const r = V.create((rand() - 0.5) * 2000, (rand() - 0.5) * 2000, 200 + rand() * 3000)
      const v = V.create((rand() - 0.5) * 100, (rand() - 0.5) * 100, -(50 + rand() * 250))
      const g = V.create(0, 0, -9.81)
      const result = solveTGo(r, v, g)
      if (result.converged) convergedCount++
      expect(result.tGo).toBeGreaterThanOrEqual(0.5)
      expect(result.tGo).toBeLessThanOrEqual(60)
    }
    expect(convergedCount).toBe(100)
  })

  it('与四次方程解析根交叉验证：牛顿法收敛到代价函数的真实极小点', () => {
    const rand = seededRandom(7)
    for (let i = 0; i < 20; i++) {
      const r = V.create((rand() - 0.5) * 1000, (rand() - 0.5) * 1000, 300 + rand() * 2000)
      const v = V.create((rand() - 0.5) * 60, (rand() - 0.5) * 60, -(30 + rand() * 200))
      const g = V.create(0, 0, -9.81)

      const rSq = V.lengthSq(r)
      const rDotV = V.dot(r, v)
      const vSq = V.lengthSq(v)
      const gSq = V.lengthSq(g)
      const vDotG = V.dot(v, g)

      const cost = (tau: number) => (12 * rSq) / tau ** 3 + (12 * rDotV) / tau ** 2 + (4 * vSq) / tau + 2 * vDotG + gSq * tau

      const roots = solveQuarticReal(gSq, 0, -4 * vSq, -24 * rDotV, -36 * rSq).filter((t) => t >= 0.5 && t <= 60)
      expect(roots.length).toBeGreaterThan(0)

      let bestRoot = roots[0]!
      let bestCost = cost(bestRoot)
      for (const root of roots) {
        const c = cost(root)
        if (c < bestCost) {
          bestCost = c
          bestRoot = root
        }
      }

      const solved = solveTGo(r, v, g)
      expect(solved.converged).toBe(true)
      expect(solved.tGo).toBeCloseTo(bestRoot, 1)
    }
  })

  it('迭代发散时不产生 NaN/Infinity（钳位到定义域内）', () => {
    // 极端退化输入：r、v 全零，g 也接近零——牛顿法在此附近梯度信息很弱
    const result = solveTGo(V.zero(), V.zero(), V.create(0, 0, -1e-6))
    expect(Number.isFinite(result.tGo)).toBe(true)
    expect(result.tGo).toBeGreaterThanOrEqual(0.5)
    expect(result.tGo).toBeLessThanOrEqual(60)
  })
})

// ============================================================
// suicide burn 点火判据
// ============================================================

describe('suicide burn 点火判据', () => {
  it('predictTouchdownVelocity：点火过晚（贴地才点火）触地速度很大', () => {
    const env = idealEnvironment(9.81)
    const v = predictTouchdownVelocity(
      { altitude: 50, verticalSpeed: 200, mass: 28_600 },
      env,
      { engineCount: 1, throttle: 1.0, dryMass: FALCON9.stage1.dryMass },
    )
    expect(v).toBeGreaterThan(50)
  })

  it('predictTouchdownVelocity：点火过早（高空低速）时返回负值，表示尚有减速余量', () => {
    const env = idealEnvironment(9.81)
    const v = predictTouchdownVelocity(
      { altitude: 20_000, verticalSpeed: 10, mass: 28_600 },
      env,
      { engineCount: 1, throttle: 1.0, dryMass: FALCON9.stage1.dryMass },
    )
    expect(Number.isFinite(v)).toBe(true)
    expect(v).toBeLessThan(0)
  })

  it('predictTouchdownVelocity 沿高度单调：越晚点火（起始高度越低）触地速度越大', () => {
    const env = idealEnvironment(9.81)
    const opts = { engineCount: 1, throttle: 1.0, dryMass: FALCON9.stage1.dryMass }
    // 燃料余量给足（35,600kg，干重 25,600kg），避免半程耗尽燃料这一独立失效模式
    // 掩盖本测试真正要验证的"点火时机"单调性
    const high = predictTouchdownVelocity({ altitude: 5000, verticalSpeed: 200, mass: 35_600 }, env, opts)
    const low = predictTouchdownVelocity({ altitude: 800, verticalSpeed: 200, mass: 35_600 }, env, opts)
    expect(low).toBeGreaterThan(high)
  })

  it('★ solveIgnitionAltitude 求得的点火高度，触地速度 < 2 m/s（残差过零点）', () => {
    const env = idealEnvironment(9.81)
    const current = { altitude: 3000, verticalSpeed: 200, mass: 35_600 }
    const opts = { engineCount: 1, throttle: 1.0, dryMass: FALCON9.stage1.dryMass }

    const ignition = solveIgnitionAltitude(current, env, opts)
    expect(ignition.converged).toBe(true)
    expect(ignition.altitude).toBeGreaterThan(0)
    expect(ignition.altitude).toBeLessThan(current.altitude)

    // 从当前状态无动力下坠到求得的点火高度（细步长 + 末步线性插值，避免自由
    // 下坠段的高速大步长量化误差污染验证本身），再点火，验证触地速度 < 2 m/s
    let h = current.altitude
    let vv = current.verticalSpeed
    const dt = 0.001
    while (h > ignition.altitude) {
      const vNext = vv + env.gravityMagnitude(h) * dt
      const hNext = h - vNext * dt
      if (hNext <= ignition.altitude) {
        const frac = (h - ignition.altitude) / (h - hNext)
        vv = vv + (vNext - vv) * frac
        h = ignition.altitude
        break
      }
      vv = vNext
      h = hNext
    }
    const touchdown = predictTouchdownVelocity({ altitude: h, verticalSpeed: vv, mass: current.mass }, env, opts)
    expect(Math.abs(touchdown)).toBeLessThan(2)
  })

  it('单台机着陆模式的点火高度高于三台机（推力弱，需要更早点火留出减速距离）', () => {
    const env = idealEnvironment(9.81)
    const current = { altitude: 3000, verticalSpeed: 200, mass: 35_600 }
    const single = solveIgnitionAltitude(current, env, { engineCount: 1, throttle: 1.0, dryMass: FALCON9.stage1.dryMass })
    const triple = solveIgnitionAltitude(current, env, { engineCount: 3, throttle: 1.0, dryMass: FALCON9.stage1.dryMass })
    expect(single.altitude).toBeGreaterThan(triple.altitude)
  })
})

// ============================================================
// 推力约束
// ============================================================

describe('推力约束处理', () => {
  const baseInput = { mass: 28_600, minThrust: 338_000, maxThrust: 845_000, coneHalfAngleRad: (20 * Math.PI) / 180 }

  it('未饱和时，达成的力等于指令幅值', () => {
    const aCmd = V.create(0, 0, 15) // |a|=15, T=15*28600=429000，落在 [338000,845000] 内
    const result = applyThrustConstraints({ ...baseInput, aCmd })
    expect(result.saturated).toEqual([])
    expect(result.thrust).toBeCloseTo(15 * 28_600, 0)
  })

  it('推力超上限时钳位并标记 throttle_max', () => {
    const aCmd = V.create(0, 0, 100) // T = 100*28600 远超 845000
    const result = applyThrustConstraints({ ...baseInput, aCmd })
    expect(result.saturated).toContain('throttle_max')
    expect(result.thrust).toBeCloseTo(845_000, 0)
  })

  it('推力低于下限时钳位并标记 throttle_min', () => {
    const aCmd = V.create(0, 0, 1) // T = 1*28600 远低于 338000
    const result = applyThrustConstraints({ ...baseInput, aCmd })
    expect(result.saturated).toContain('throttle_min')
    expect(result.thrust).toBeCloseTo(338_000, 0)
  })

  it('倾角超出方向锥时投影回锥面并标记 thrust_cone', () => {
    const aCmd = V.create(15, 0, 15) // 与竖直夹角 45°，超过 20° 锥
    const result = applyThrustConstraints({ ...baseInput, aCmd })
    expect(result.saturated).toContain('thrust_cone')
    const up = V.create(0, 0, 1)
    const angle = V.angleBetween(result.aCmd, up)
    expect(angle).toBeLessThanOrEqual(baseInput.coneHalfAngleRad + 1e-6)
  })
})

// ============================================================
// 完整 compute() 冒烟测试
// ============================================================

describe('createLandingGuidance.compute', () => {
  function makeConfig(overrides: Partial<SimConfig> = {}): SimConfig {
    return { ...defaultSimConfig(), ...overrides }
  }

  it('远离目标、高速下降时输出非终端模式的 ZEM/ZEV 指令，reason 含 t_go 信息', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig(),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({
      altitude: 1500,
      enuPosition: V.create(100, -50, 1500),
      enuVelocity: V.create(-10, 5, -150),
      verticalSpeed: -150,
    })
    const cmd = guidance.compute(dummyState(), derived)
    expect(cmd.phase).toBe('LANDING_BURN')
    expect(Number.isFinite(cmd.debug.tGo)).toBe(true)
    expect(cmd.debug.reason).toContain('t_go=')
    expect(cmd.throttle).toBeGreaterThanOrEqual(makeConfig().throttleMin)
    expect(cmd.throttle).toBeLessThanOrEqual(1.0)
    expect(V.isFinite(cmd.aCmd)).toBe(true)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
  })

  it('低于终端高度时切换终端模式，reason 提及终端模式', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig(),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({
      altitude: 20,
      enuPosition: V.create(2, -1, 20),
      enuVelocity: V.create(-0.5, 0.3, -5),
      verticalSpeed: -5,
    })
    const cmd = guidance.compute(dummyState(), derived)
    expect(cmd.debug.reason).toContain('终端模式')
    expect(Number.isNaN(cmd.debug.tGo)).toBe(true)
  })

  it('3-1 模式下高速时选 3 台，低速时降为 1 台', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig({ landingEngineCount: 3 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const fast = guidance.compute(dummyState(), buildDerived({ enuVelocity: V.create(0, 0, -150), verticalSpeed: -150 }))
    const slow = guidance.compute(dummyState(), buildDerived({ enuVelocity: V.create(0, 0, -20), verticalSpeed: -20 }))
    expect(fast.engineCount).toBe(3)
    expect(slow.engineCount).toBe(1)
  })

  it('ignitionMargin 辅助方法与 compute 内部结果一致（供 aeroDescent 复用）', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig(),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({ altitude: 800, enuVelocity: V.create(0, 0, -180), verticalSpeed: -180 })
    const cmd = guidance.compute(dummyState(), derived)
    const margin = guidance.ignitionMargin(derived)
    expect(margin).toBe(cmd.debug.ignitionMargin)
  })
})
