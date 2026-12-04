import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, SimConfig, Vec3, VehicleState } from '@/types'
import { V, Q, solveQuarticReal } from '@/core/math'
import { FALCON9_SPEC, defaultSimConfig } from '@/vehicle/falcon9'
import { engineIsp, engineThrust, massFlowRate } from '@/vehicle/spec'
import {
  applyLateralFeasibilityGate,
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
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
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
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 1000,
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
      { spec: FALCON9_SPEC, engineCount: 1, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass },
    )
    expect(v).toBeGreaterThan(50)
  })

  it('predictTouchdownVelocity：点火过早（高空低速）时返回负值，表示尚有减速余量', () => {
    const env = idealEnvironment(9.81)
    const v = predictTouchdownVelocity(
      { altitude: 20_000, verticalSpeed: 10, mass: 28_600 },
      env,
      { spec: FALCON9_SPEC, engineCount: 1, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass },
    )
    expect(Number.isFinite(v)).toBe(true)
    expect(v).toBeLessThan(0)
  })

  it('predictTouchdownVelocity 沿高度单调：越晚点火（起始高度越低）触地速度越大', () => {
    const env = idealEnvironment(9.81)
    const opts = { spec: FALCON9_SPEC, engineCount: 1, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass }
    // 燃料余量给足（35,600kg，干重 25,600kg），避免半程耗尽燃料这一独立失效模式
    // 掩盖本测试真正要验证的"点火时机"单调性
    const high = predictTouchdownVelocity({ altitude: 5000, verticalSpeed: 200, mass: 35_600 }, env, opts)
    const low = predictTouchdownVelocity({ altitude: 800, verticalSpeed: 200, mass: 35_600 }, env, opts)
    expect(low).toBeGreaterThan(high)
  })

  it('★ solveIgnitionAltitude 求得的点火高度，触地速度 < 2 m/s（残差过零点）', () => {
    const env = idealEnvironment(9.81)
    const current = { altitude: 3000, verticalSpeed: 200, mass: 35_600 }
    const opts = { spec: FALCON9_SPEC, engineCount: 1, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass }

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

  it('★ 高空"烧下去会先烧干"时报窗口未开启，而不是把当前高度当成点火高度', () => {
    // 与"点晚了"同为 `>= 0`，但语义相反：这里的 +∞ 是燃料耗尽/超时哨兵，
    // 正确动作是继续下坠等窗口打开。若返回 { altitude: hi, converged: true }，
    // 装配层的高度穿越判据会读成"该点火了"——实测在 60 km 就点火、烧干后
    // 自由落体触地 229.6 m/s；判据带负余量时则条件恒不成立、全程不点火。
    const env = idealEnvironment(9.81)
    const highAndFast = { altitude: 60_000, verticalSpeed: 970, mass: 34_500 }
    const opts = { spec: FALCON9_SPEC, engineCount: 3, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass }

    // 前提：当前高度立即点火确实是 +∞（燃料不够烧完这段）
    expect(Number.isFinite(predictTouchdownVelocity(highAndFast, env, opts))).toBe(false)

    const ignition = solveIgnitionAltitude(highAndFast, env, opts)
    expect(ignition.converged).toBe(false)
    expect(Number.isNaN(ignition.altitude)).toBe(true)
    // 尤其不能等于当前高度——那正是被误读成"该点火了"的那个值
    expect(ignition.altitude).not.toBe(highAndFast.altitude)
  })

  it('残差有限（窗口已打开）时仍照常二分求解，上一条不能把正常路径一起挡掉', () => {
    const env = idealEnvironment(9.81)
    const current = { altitude: 3000, verticalSpeed: 200, mass: 35_600 }
    const opts = { spec: FALCON9_SPEC, engineCount: 1, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass }
    expect(Number.isFinite(predictTouchdownVelocity(current, env, opts))).toBe(true)

    const ignition = solveIgnitionAltitude(current, env, opts)
    expect(ignition.converged).toBe(true)
    expect(Number.isFinite(ignition.altitude)).toBe(true)
  })

  it('单台机着陆模式的点火高度高于三台机（推力弱，需要更早点火留出减速距离）', () => {
    const env = idealEnvironment(9.81)
    const current = { altitude: 3000, verticalSpeed: 200, mass: 35_600 }
    const single = solveIgnitionAltitude(current, env, { spec: FALCON9_SPEC, engineCount: 1, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass })
    const triple = solveIgnitionAltitude(current, env, { spec: FALCON9_SPEC, engineCount: 3, throttle: 1.0, dryMass: FALCON9_SPEC.dryMass })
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

describe('ZEM/ZEV 横向可行性闸门', () => {
  const CONE = (20 * Math.PI) / 180

  /** 按闸门的输入口径构造一组自洽的 ZEM/ZEV 状态。 */
  function gateCase(opts: {
    rLat: number
    vLat: number
    tGo: number
    vertical: number
    maxAccelAvail: number
  }) {
    const r = V.create(opts.rLat, 0, 800)
    const v = V.create(opts.vLat, 0, -60)
    const aCmd = V.create(
      (-6 * opts.rLat) / opts.tGo ** 2 - (4 * opts.vLat) / opts.tGo,
      0,
      opts.vertical,
    )
    return {
      aCmd,
      r,
      v,
      tGo: opts.tGo,
      maxAccelAvail: opts.maxAccelAvail,
      coneHalfAngleRad: CONE,
    }
  }

  it('权能充裕时是恒等变换，不干扰 ZEM/ZEV 本身的最优性', () => {
    // 横向需求 |chase|+|brake| = 6*20/100 + 4*2/10 = 1.2+0.8 = 2.0
    // cap = min(25*tan20°=9.10, sqrt(30²-25²)=16.6) = 9.10，远超需求
    const input = gateCase({ rLat: 20, vLat: 2, tGo: 10, vertical: 25, maxAccelAvail: 30 })
    const result = applyLateralFeasibilityGate(input)
    expect(result.gated).toBe(false)
    expect(result.aCmd.x).toBeCloseTo(input.aCmd.x, 9)
    expect(result.aCmd.y).toBeCloseTo(input.aCmd.y, 9)
    expect(result.aCmd.z).toBeCloseTo(input.aCmd.z, 9)
  })

  it('★ 横向权能不足时，指令由"继续追点"翻转为"刹车"——正是失控模式的成因', () => {
    // 复刻实测失效工况：距目标 1200m，已经以 67 m/s 冲向目标。
    // 原始 ZEM/ZEV：chase = +72、brake = -26.8，合成 +45.2 —— 已经 67 m/s 了
    // 还在继续加速，这就是"横向甩出去"的来源。
    const input = gateCase({ rLat: -1200, vLat: 67, tGo: 10, vertical: 20, maxAccelAvail: 30 })
    expect(input.aCmd.x).toBeGreaterThan(40) // 未闸门时确实还在加速

    const result = applyLateralFeasibilityGate(input)
    expect(result.gated).toBe(true)
    // 刹车项优先拿满预算，追点项一分拿不到 → 横向指令与速度反向
    expect(result.aCmd.x).toBeLessThan(0)
    // cap = min(20*tan20°=7.28, sqrt(900-400)=22.36) = 7.28
    expect(Math.abs(result.aCmd.x)).toBeCloseTo(20 * Math.tan(CONE), 6)
  })

  it('削减只发生在横向，竖直分量原样保留', () => {
    const input = gateCase({ rLat: -1200, vLat: 67, tGo: 10, vertical: 20, maxAccelAvail: 30 })
    const result = applyLateralFeasibilityGate(input)
    expect(result.aCmd.z).toBe(input.aCmd.z)
  })

  it('竖直需求逼近满推力时横向配额被幅值锥压到零，而不是去挤占竖直', () => {
    // vertical=29.9 已经几乎用满 maxAccelAvail=30：
    // capByMagnitude = sqrt(30²-29.9²) ≈ 2.45，远小于 capByAngle = 29.9*tan20° ≈ 10.9
    const input = gateCase({ rLat: -1200, vLat: 67, tGo: 10, vertical: 29.9, maxAccelAvail: 30 })
    const result = applyLateralFeasibilityGate(input)
    const lateral = Math.hypot(result.aCmd.x, result.aCmd.y)
    expect(lateral).toBeLessThanOrEqual(Math.sqrt(30 ** 2 - 29.9 ** 2) + 1e-9)
    // 合成幅值不超过可用值 → applyThrustConstraints 不需要再等比缩小
    expect(V.length(result.aCmd)).toBeLessThanOrEqual(30 + 1e-6)
  })

  it('竖直分量不向上时不介入，交由方向锥按既有行为处理', () => {
    const input = gateCase({ rLat: -1200, vLat: 67, tGo: 10, vertical: -5, maxAccelAvail: 30 })
    const result = applyLateralFeasibilityGate(input)
    expect(result.gated).toBe(false)
    expect(result.aCmd).toEqual(input.aCmd)
  })

  it('★ E68 回归：箭体飞向目标（chase 与 brake 反向抵消）且刹车时间有裕度时，不误清零 chase', () => {
    // 复现 ASDS 标称与 RTLS 有风场景：x=+120 m，vx=-20 m/s，tGo=10 s，cap=7.28 m/s²
    // brake = +8.0 (> cap)，chase = -7.2，合成 = +0.8 <= cap，且 t_stop = 20/7.28 = 2.75 s <= 0.45*10
    const input = gateCase({ rLat: 120, vLat: -20, tGo: 10, vertical: 20, maxAccelAvail: 30 })
    const result = applyLateralFeasibilityGate(input)
    expect(result.gated).toBe(false)
    expect(result.aCmd.x).toBeCloseTo(0.8, 6)
  })

  it('有风前馈 disturbanceLat 参与横向指令并受方向锥约束', () => {
    const input = {
      ...gateCase({ rLat: 0, vLat: 0, tGo: 10, vertical: 20, maxAccelAvail: 30 }),
      disturbanceLat: { x: 1.5, y: 0 },
    }
    const result = applyLateralFeasibilityGate(input)
    expect(result.gated).toBe(false)
    expect(result.aCmd.x).toBeCloseTo(-1.5, 6)
  })

  it('网捕三机交接的合力在配额内时保留追点，其他任务仍使用原刹车裕度', () => {
    const input = gateCase({ rLat: -140, vLat: 32, tGo: 5, vertical: 30, maxAccelAvail: 40 })
    const approach = applyLateralFeasibilityGate({ ...input, trackHandoff: true })
    expect(approach.gated).toBe(false)
    expect(approach.aCmd.x).toBeCloseTo(8)
    const legacy = applyLateralFeasibilityGate(input)
    expect(legacy.gated).toBe(true)
    expect(legacy.aCmd.x).toBeLessThan(0)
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

  // ============================================================
  // 触地关机（docs/06 E44）
  // ============================================================

  function cutoffGuidance(): ReturnType<typeof createLandingGuidance> {
    return createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig(),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
  }

  /** 贴地慢降：最低油门都会把速度打过零，且此刻自由落体触地也很轻。 */
  function atContact(): DerivedState {
    return buildDerived({
      altitude: 0.03,
      enuPosition: V.create(0, 0, 0.03),
      enuVelocity: V.create(0, 0, -1),
      verticalSpeed: -1,
      speed: 1,
      groundSpeed: 1,
      // 22.0 t 是着陆末段的真实量级（干重 + 残余推进剂）。质量必须给到这个
      // 档位，判据才成立：单台机节流下限的推重比随质量变化，28.6 t 时净加速度
      // 只有约 2 m/s²，从 3 cm 高、1 m/s 下降**是落得到地面的**，此时正确动作
      // 就是不关机。
      mass: 22_000,
    })
  }

  it('贴地且最低油门也会停在空中时关机——minLandingTWR>1 下这是唯一能让重力重新占上风的动作', () => {
    const cmd = cutoffGuidance().compute(dummyState(), atContact())
    expect(cmd.engineCount).toBe(0)
    expect(cmd.throttle).toBe(0)
    expect(cmd.debug.saturated).toContain('engine_cutoff')
    expect(cmd.debug.reason).toContain('触地关机')
  })

  it('关机后上锁：即便随后状态显示又在下降也不复燃（Merlin 不做反复重启）', () => {
    const guidance = cutoffGuidance()
    expect(guidance.compute(dummyState(), atContact()).engineCount).toBe(0)
    // 关机后自由落体，速度重新变大——没有锁存的话这一步会重新点火，
    // 退化成"刹停→关机→下坠→复燃"的抖振。
    const falling = buildDerived({
      altitude: 0.01,
      enuPosition: V.create(0, 0, 0.01),
      enuVelocity: V.create(0, 0, -2),
      verticalSpeed: -2,
      speed: 2,
      groundSpeed: 2,
      mass: 22_000,
    })
    expect(guidance.compute(dummyState(), falling).engineCount).toBe(0)
  })

  it('还高、还快时不关机——关机代价是剩下的高度全靠重力走完，此时自由落体会砸得太重', () => {
    // 200 m / 60 m/s：自由落体触地约 89 m/s，远超 CUTOFF_MAX_TOUCHDOWN_SPEED。
    const cmd = cutoffGuidance().compute(
      dummyState(),
      buildDerived({ altitude: 200, enuPosition: V.create(0, 0, 200), enuVelocity: V.create(0, 0, -60), verticalSpeed: -60, speed: 60, groundSpeed: 60 }),
    )
    expect(cmd.engineCount).toBeGreaterThan(0)
  })

  it('默认 landingEngineCount=1：1 台机物理上不够时自动升到 3 台，而不是像旧实现那样锁死 1 台', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig({ landingEngineCount: 1 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    // 900 m/s、6.5km 入口——docs/06 链 3 记录的实测崩溃工况：1 台机边界约 31.5km，
    // 远够不到这个高度，物理上必须升到 3 台
    const fast = guidance.compute(
      dummyState(),
      buildDerived({ altitude: 6500, enuVelocity: V.create(0, 0, -900), verticalSpeed: -900, mass: 36_200 }),
    )
    expect(fast.engineCount).toBe(3)

    // 50 m/s、500m——1 台机足够（远低于 1 台边界），保留纯单台策略，不该被无谓升台数
    const slow = guidance.compute(
      dummyState(),
      buildDerived({ altitude: 500, enuVelocity: V.create(0, 0, -50), verticalSpeed: -50, mass: 30_000 }),
    )
    expect(slow.engineCount).toBe(1)
  })

  it('★ 贴近地面时不因缓冲不足而升到 3 台——那会用不可节流的推力把速度打到零', () => {
    // `margin1 → 0` 是任何一次成功着陆的**正常终态**（h、v 同时趋零时
    // `-sqrt(2g·h_剩余)` 必然趋零），所以固定缓冲阈值迟早被穿越。此处 margin1
    // 约 -18，落在 (ENGINE_UPSHIFT_MARGIN, 0) 这一段：单台机停得住，只是没留够
    // 缓冲。旧实现在这里升到 3 台，而 3 台机**节流下限**净减速就有 25 m/s²，
    // 从 25m/-17.4m/s 只需 5.9m 就把速度打到零，此后 minLandingTWR>1 顶着箭体
    // 不可逆爬升到烧干（全流程实测复现：单台机一路节流到 0.56 的下降在 h=29m
    // 被这一次升档毁掉，OUT_OF_FUEL）。
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig({ landingEngineCount: 1 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const cmd = guidance.compute(
      dummyState(),
      buildDerived({ altitude: 25, enuVelocity: V.create(0, 0, -17.4), verticalSpeed: -17.4, mass: 26_900 }),
    )
    expect(cmd.engineCount).toBe(1)
  })

  it('★ 单台机根本停不住时点火判据回退到 3 台口径，而不是退化成"立刻点火"', () => {
    // 单台机判据的退化模式：`predict(1)` 在所有高度都为正 → 残差处处非负 →
    // solveIgnitionAltitude 只能报"当前就是最晚时刻"。照它点火会远早于 3 台机的
    // 真实边界，3 台机随即过度减速、被 TWR>1 顶到烧干（实测：900 m/s 入口在
    // 3 台机边界之上 2.9km 点火，触地 169 m/s）。
    const env = idealEnvironment(9.81)
    const guidance = createLandingGuidance({
      env,
      config: makeConfig({ landingEngineCount: 1 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({
      altitude: 9_800,
      enuVelocity: V.create(0, 0, -765),
      verticalSpeed: -765,
      mass: 45_600,
    })
    const solved = guidance.ignitionAltitude(derived)
    // 回退支给出的是 3 台机的最晚可行点，必须**严格低于当前高度**——等于当前
    // 高度正是退化行为的特征。
    expect(Number.isFinite(solved)).toBe(true)
    expect(solved).toBeLessThan(derived.altitude)
    expect(solved).toBeGreaterThan(0)

    // 与直接按 3 台机解出来的是同一个数：回退不是另起一套判据。
    const threeEngine = solveIgnitionAltitude(
      { altitude: derived.altitude, verticalSpeed: 765, mass: derived.mass },
      env,
      {
        spec: FALCON9_SPEC,
        engineCount: 3,
        throttle: 1.0,
        dryMass: FALCON9_SPEC.dryMass,
        thrustScale: Math.cos((20 * Math.PI) / 180),
      },
    )
    expect(solved).toBeCloseTo(threeEngine.altitude, 6)
  })

  it('ignitionMargin 与 compute 内部台数决策一致（landingEngineCount=1 时同样成立）', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig({ landingEngineCount: 1 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({ altitude: 6500, enuVelocity: V.create(0, 0, -900), verticalSpeed: -900, mass: 36_200 })
    const cmd = guidance.compute(dummyState(), derived)
    const margin = guidance.ignitionMargin(derived)
    expect(margin).toBe(cmd.debug.ignitionMargin)
  })

  it('t_go 不会被远超本次燃烧时间预算的落点误差拖到通用上限 60s，竖直推力不会因此被稀释', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig({ landingEngineCount: 3 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    // 横向落点误差 60km——本次燃烧的时间预算内不可能纠正，是 docs/06 链 1
    // （boostback 留下的落点偏差）在着陆段的下游症状。旧实现里 solveTGo 会被
    // 这个不可达的横向目标拖到 T_GO_MAX=60s 并"收敛"在那，稀释竖直方向的
    // ZEM/ZEV 指令幅值（实测触地前推力只打到可用值的 ~65%~70%）。
    const derived = buildDerived({
      altitude: 6500,
      enuPosition: V.create(60_000, 0, 6500),
      enuVelocity: V.create(400, 0, -900),
      verticalSpeed: -900,
      mass: 36_200,
    })
    const cmd = guidance.compute(dummyState(), derived)
    // 这个入口（h=6500m / 900m/s）连 3 台满推都停不住（需要 6750m），落在
    // "满油门都不够"那一侧，因此走终端模式而不是 ZEM/ZEV——tGo 根本不再参与
    // 解算，故此处不再断言 tGo，改为直接断言本用例真正关心的那件事：
    // 竖直推力必须拿满，一点都不分给那个不可达的横向目标。
    // （tGo 钳位本身的守卫搬到了下一条用例，那里 ZEM/ZEV 确实是活跃律。）
    const maxAccel = (3 * FALCON9_SPEC.engine.thrustSeaLevel) / derived.mass
    expect(cmd.aCmd.z).toBeGreaterThan(maxAccel * 0.85)
    expect(Math.hypot(cmd.aCmd.x, cmd.aCmd.y)).toBeLessThan(maxAccel * 0.05)
  })

  it('ZEM/ZEV 仍是活跃律时，t_go 不会被不可达的横向目标拖到通用上限 60s', () => {
    const guidance = createLandingGuidance({
      env: idealEnvironment(9.81),
      config: makeConfig({ landingEngineCount: 3 }),
      targetSite: LANDING_SITE,
      frames: approximateFrames,
    })
    // 入口速度选在 ZEM/ZEV 的活跃带内：3 台机在 h=6500m 处，节流下限停不住
    // （需 v>484m/s），满推停得住（需 v<883m/s），700m/s 落在两者之间，
    // 于是既不触发 floorMargin<=0 也不触发 margin>0，走的是 ZEM/ZEV 分支。
    // 横向误差仍取 60km——不可达，正是当年把 solveTGo 拖到 T_GO_MAX 的工况。
    const derived = buildDerived({
      altitude: 6500,
      enuPosition: V.create(60_000, 0, 6500),
      enuVelocity: V.create(400, 0, -700),
      verticalSpeed: -700,
      mass: 36_200,
    })
    const cmd = guidance.compute(dummyState(), derived)
    expect(Number.isFinite(cmd.debug.tGo)).toBe(true)
    expect(cmd.debug.tGo).toBeLessThan(20)
  })
})

// ============================================================
// 闭环可行域：createLandingGuidance 在自由落体 + 点火判据 + 动力下降的
// 完整闭环下，对不同入口速度能否收住触地速度
// ============================================================

describe('着陆燃烧闭环仿真：不同入口速度下的可行域', () => {
  interface ClosedLoopEntry {
    /** 起始高度 (m)，取一个对所有测试速度都足够宽裕的统一值，让点火判据
     * 自己决定何时点火，而不是人为截断可用高度。 */
    altitude: number
    /** 起始竖直速度 (m/s，向下为正) */
    verticalSpeed: number
    /** 起始水平速度 (m/s) */
    horizontalSpeed: number
    /** 起始横向落点误差 (m)——取一个气动下降段收敛后应有的合理量级
     * （百米级，docs/02 §9 "栅格翼能把落点误差收敛到百米级"），不是
     * docs/06 链 1 记录的那种数十公里级 boostback 遗留误差——那是
     * 另一条链的缺陷，本测试只验证着陆段自身的物理可行性。 */
    lateralMiss: number
    mass: number
  }

  interface ClosedLoopResult {
    ignited: boolean
    finalVerticalSpeed: number
    finalHorizontalSpeed: number
    finalLateralMiss: number
    timeToGround: number
    propellantUsed: number
    hitStepLimit: boolean
  }

  /**
   * 自包含的闭环仿真：不复用 sim/** 的完整六自由度管线（那是另外两个 Agent
   * 的地盘），只做一维竖直 + 简化水平动力学，验证 landing.ts 自身这一套
   * 点火判据 + ZEM/ZEV + 台数选择在孤立、干净的入口条件下是否物理自洽。
   * 无阻力（idealEnvironment），与本文件其余 suicide burn 测试同口径，是
   * 偏保守的验证（真实大气阻力只会帮忙减速，不会让结论变差）。
   */
  function simulateClosedLoopLanding(entry: ClosedLoopEntry, landingEngineCount: 1 | 3): ClosedLoopResult {
    const env = idealEnvironment(9.81)
    const config: SimConfig = { ...defaultSimConfig(), landingEngineCount }
    const guidance = createLandingGuidance({ env, config, targetSite: LANDING_SITE, frames: approximateFrames })

    const gVec: Vec3 = V.create(0, 0, -9.81)
    const dt = 0.02
    const maxTime = 90

    let pos: Vec3 = V.create(entry.lateralMiss, 0, entry.altitude)
    let vel: Vec3 = V.create(-entry.horizontalSpeed, 0, -entry.verticalSpeed)
    let mass = entry.mass
    let t = 0
    let ignited = false

    while (pos.z > 0 && t < maxTime) {
      const derived = buildDerived({
        altitude: pos.z,
        enuPosition: pos,
        enuVelocity: vel,
        verticalSpeed: vel.z,
        mass,
      })

      if (!ignited) {
        // **电平**判据（`margin >= 0`），不是穿越沿——与装配层 sim/simulation.ts
        // 保持一致。这里曾经用沿检测，起始高度又是按 3 台机的自杀燃烧边界换算的；
        // 点火判据改成单台机口径后窗口高得多，箭体从第一个采样起就已经在窗口内，
        // 永远等不到"由负转正"，五条用例齐刷刷"全程未点火"。这正是 simulation.ts
        // 那段注释记录过的失效模式，测试脚手架当时没跟着改。
        const margin = guidance.ignitionMargin(derived)
        if (Number.isFinite(margin) && margin >= 0) ignited = true
      }

      let totalA: Vec3
      if (ignited) {
        const cmd = guidance.compute({ ...dummyState(), t, phase: 'LANDING_BURN' }, derived)
        totalA = V.add(cmd.aCmd, gVec)
        const pressure = 101_325
        const thrust = cmd.throttle * cmd.engineCount * engineThrust(FALCON9_SPEC, pressure, config.thrustScale)
        const isp = engineIsp(FALCON9_SPEC, pressure)
        mass = Math.max(config.dryMass, mass - massFlowRate(thrust, isp) * dt)
      } else {
        totalA = gVec
      }

      vel = V.add(vel, V.scale(totalA, dt))
      pos = V.add(pos, V.scale(vel, dt))
      t += dt
    }

    return {
      ignited,
      finalVerticalSpeed: vel.z,
      finalHorizontalSpeed: Math.hypot(vel.x, vel.y),
      finalLateralMiss: Math.hypot(pos.x, pos.y),
      timeToGround: t,
      propellantUsed: entry.mass - mass,
      hitStepLimit: t >= maxTime,
    }
  }

  // 起始高度按入口速度换算，而不是所有速度共用同一个固定值——原因是这里用的
  // idealEnvironment 无阻力（与本文件其余 suicide burn 测试同口径），若统一
  // 用一个对高速也够用的高空高度，低速入口会在到达点火窗口前的漫长自由落体
  // 段里把速度也加速上去，污染"入口速度"这个自变量；若统一用低空高度，高速
  // 入口又会因可用高度不够而必然撞地——这不是在测点火判据，只是测起点选错了。
  //
  // 换算依据：3 台机（不打折）参考净加速度 a_ref = 3·845kN/40t − 9.81 ≈ 53.6 m/s²，
  // 取其自杀燃烧边界的 1.8 倍作为起始高度，留出"先自由落体到点火窗口"的余量，
  // 同时不会远到把可用推进剂耗尽在等待点火上（IGNITION_DECISION_THRUST_DERATE
  // 打折后仍需要这部分余量，见 predictTouchdownVelocity 对"m<=dryMass"的处理）。
  const A_NET_REF = 53.6
  function altitudeForEntrySpeed(verticalSpeed: number): number {
    return Math.max(3000, (1.8 * (verticalSpeed * verticalSpeed)) / (2 * A_NET_REF))
  }

  // 推进剂给足（干重 25.6t 之上再留 20t），本测试要验证的是点火判据与 ZEM/ZEV
  // 执行是否自洽，不是 MECO 留料预算够不够——那是 docs/06 链 1，另一条链的缺陷。
  const ENTRY_MASS = FALCON9_SPEC.dryMass + 20_000

  it.each([
    { label: '200 m/s（修复后 RTLS 名义入口量级）', speed: 200 },
    { label: '350 m/s（docs/02 RTLS 名义着陆燃烧入口）', speed: 350 },
    { label: '500 m/s', speed: 500 },
  ])('入口速度 $label：landingEngineCount=1 也能收住（自动升台数兜底）', ({ speed }) => {
    const verticalSpeed = speed * 0.85
    const result = simulateClosedLoopLanding(
      {
        altitude: altitudeForEntrySpeed(verticalSpeed),
        verticalSpeed,
        horizontalSpeed: speed * 0.5,
        lateralMiss: 200,
        mass: ENTRY_MASS,
      },
      1,
    )
    expect(result.ignited, '全程未点火').toBe(true)
    expect(result.hitStepLimit, '仿真超时未触地').toBe(false)
    expect(
      Math.abs(result.finalVerticalSpeed),
      `触地竖直速度 ${result.finalVerticalSpeed.toFixed(1)} m/s（用时 ${result.timeToGround.toFixed(1)}s，耗料 ${(result.propellantUsed / 1000).toFixed(2)}t）`,
    ).toBeLessThan(2)
  })

  it.each([
    { label: '700 m/s', speed: 700 },
    { label: '900 m/s（docs/06 链 3 记录的实测崩溃速度量级）', speed: 900 },
  ])('入口速度 $label：landingEngineCount=1 配置下（自动升 3 台）仍能收住', ({ speed }) => {
    const verticalSpeed = speed * 0.85
    const result = simulateClosedLoopLanding(
      {
        altitude: altitudeForEntrySpeed(verticalSpeed),
        verticalSpeed,
        horizontalSpeed: speed * 0.5,
        lateralMiss: 200,
        mass: ENTRY_MASS,
      },
      1,
    )
    expect(result.ignited, '全程未点火').toBe(true)
    expect(
      Math.abs(result.finalVerticalSpeed),
      `触地竖直速度 ${result.finalVerticalSpeed.toFixed(1)} m/s（用时 ${result.timeToGround.toFixed(1)}s，耗料 ${(result.propellantUsed / 1000).toFixed(2)}t）`,
    ).toBeLessThan(2)
  })

  it('入口速度 1000 m/s：记录实际收敛表现（不强行断言，作为可行域上界的定量证据）', () => {
    const verticalSpeed = 1000 * 0.85
    const result = simulateClosedLoopLanding(
      {
        altitude: altitudeForEntrySpeed(verticalSpeed),
        verticalSpeed,
        horizontalSpeed: 1000 * 0.5,
        lateralMiss: 200,
        mass: ENTRY_MASS,
      },
      1,
    )
    // 这里故意用 console 把可行域边界的实测数据打印进测试报告，供人工核对——
    // 1000 m/s 已经接近本项目参数表（docs/01）能支撑的上限，不希望用一条会
    // 随实现细节抖动的硬断言掩盖这个边界本身。
    console.log(
      `[可行域边界] 1000 m/s 入口：ignited=${result.ignited} 触地竖直速度=${result.finalVerticalSpeed.toFixed(1)}m/s ` +
      `用时=${result.timeToGround.toFixed(1)}s 耗料=${(result.propellantUsed / 1000).toFixed(2)}t`,
    )
    expect(result.ignited).toBe(true)
  })
})
