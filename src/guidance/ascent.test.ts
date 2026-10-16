import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, SimConfig, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { EARTH } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import {
  createAscentGuidance,
  computeMecoPropellantBudget,
  predictPeakDynamicPressure,
  estimateBoostbackDeltaV,
  RTLS_PITCH_KICK_SCALE,
} from './ascent'
import { approximateFrames } from './predictor'

function idealEnvironment(overrides: Partial<EnvironmentModel> = {}): EnvironmentModel {
  return {
    gravityMagnitude: () => 9.81,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 1.0, pressure: 101_325, temperature: 288, speedOfSound: 340 }),
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
    ...overrides,
  }
}

const SITE: GeodeticSite = { name: 'pad', latitude: 0, longitude: 0, elevation: 0 }
// 赤道零经度：up ≈ +X，east ≈ +Y，north ≈ +Z（与 predictor.ts 的基向量约定一致）
const R_ECI = V.create(6_378_137, 0, 5)

function buildState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 100,
    r: R_ECI,
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 300_000,
    mRcs: 200,
    phase: 'LIFTOFF',
    ...overrides,
  }
}

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 1000,
    downrange: 0,
    speed: 100,
    groundSpeed: 100,
    verticalSpeed: 100,
    mach: 0.3,
    dynamicPressure: 5000,
    axialAccel: 1.5,
    aoa: 0,
    mass: 400_000,
    airDensity: 1.0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.zero(),
    enuVelocity: V.zero(),
    // 上升段推进剂接近满载（~90%），质心接近半箭长（见 physics/rigidbody.ts massProperties）。
    comOffset: 19.0,
    inertia: V.create(700_000, 34_000_000, 34_000_000),
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 1000,
  }
}

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

describe('姿态指令', () => {
  it('LIFTOFF：机体 +X 轴对齐当地竖直方向', () => {
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState({ phase: 'LIFTOFF' }), buildDerived())
    const dir = Q.rotate(cmd.qCmd, V.create(1, 0, 0))
    const up = V.normalize(R_ECI)
    expect(V.angleBetween(dir, up)).toBeLessThan(1e-6)
  })

  it('PITCH_KICK（ASDS）：俯仰偏置角度等于配置值，朝东向偏', () => {
    // 断言对照 config().pitchKickAngle 而非硬编码角度——该值是阶段 3 的整定
    // 对象（从 docs 标称的 1.5° 调到 10°），测试要验证的是"实现遵循配置"，
    // 把某个具体数值焊进断言只会让每次整定都要改测试。
    // ASDS 不经 RTLS_PITCH_KICK_SCALE 折减，姿态应严格等于面板配置值。
    const cfg = config({ recoveryMode: 'ASDS' })
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: cfg, targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState({ phase: 'PITCH_KICK' }), buildDerived())
    const dir = Q.rotate(cmd.qCmd, V.create(1, 0, 0))
    const up = V.normalize(R_ECI)
    const angle = V.angleBetween(dir, up)
    expect(angle).toBeCloseTo(cfg.pitchKickAngle, 3)
    // 偏置方向应带正的东向（+Y）分量
    expect(dir.y).toBeGreaterThan(0)
  })

  it('PITCH_KICK（RTLS）：俯仰偏置角度按 RTLS_PITCH_KICK_SCALE 折减', () => {
    // RTLS 剖面弹道需要更"抬"，折减系数见 ascent.ts 里 RTLS_PITCH_KICK_SCALE
    // 的注释——MECO 预算修正后如实反映了返场 Δv 需求，若不同时改弹道形状，
    // MECO 会提前触发到速度/高度都低于验收下限。断言对照导出的常量而非
    // 硬编码比例，避免整定值调整后测试跟着失真。
    const cfg = config({ recoveryMode: 'RTLS' })
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: cfg, targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(buildState({ phase: 'PITCH_KICK' }), buildDerived())
    const dir = Q.rotate(cmd.qCmd, V.create(1, 0, 0))
    const up = V.normalize(R_ECI)
    const angle = V.angleBetween(dir, up)
    expect(angle).toBeCloseTo(cfg.pitchKickAngle * RTLS_PITCH_KICK_SCALE, 3)
    // 偏置方向应带正的东向（+Y）分量
    expect(dir.y).toBeGreaterThan(0)
  })

  /**
   * 方位角是与 pitchKickAngle 正交的第二个弹道自由度：前者决定往哪飞，后者决定
   * 飞多平。引入之前实现把方向写死为正东，等价于本参数恒为 π/2。
   *
   * 参考系见 R_ECI 的注释：赤道零经度处 up≈+X、east≈+Y、north≈+Z，因此方位角
   * 可以直接由 dir 的 y/z 分量读出，不需要再做基变换。
   */
  describe('发射方位角', () => {
    function kickDirection(azimuthDeg: number) {
      const cfg = config({ recoveryMode: 'ASDS', launchAzimuth: (azimuthDeg * Math.PI) / 180 })
      const guidance = createAscentGuidance({
        env: idealEnvironment(),
        config: cfg,
        targetSite: SITE,
        frames: approximateFrames,
      })
      const cmd = guidance.compute(buildState({ phase: 'PITCH_KICK' }), buildDerived())
      return { dir: Q.rotate(cmd.qCmd, V.create(1, 0, 0)), cfg }
    }

    it('90°（默认）：纯东向偏置，无南北分量', () => {
      const { dir } = kickDirection(90)
      expect(dir.y).toBeGreaterThan(0)
      expect(Math.abs(dir.z)).toBeLessThan(1e-5)
    })

    it('0°：偏置转为纯北向——方位角确实改变了弹道朝向，而不是被忽略', () => {
      const { dir } = kickDirection(0)
      expect(dir.z).toBeGreaterThan(0)
      expect(Math.abs(dir.y)).toBeLessThan(1e-5)
    })

    it('180°：偏置转为纯南向', () => {
      const { dir } = kickDirection(180)
      expect(dir.z).toBeLessThan(0)
      expect(Math.abs(dir.y)).toBeLessThan(1e-5)
    })

    it('45°：东北等分，两个水平分量相等', () => {
      const { dir } = kickDirection(45)
      expect(dir.y).toBeGreaterThan(0)
      expect(dir.z).toBeCloseTo(dir.y, 5)
    })

    it('改方位角不改变俯仰偏置的大小——两个自由度互不干扰', () => {
      for (const az of [0, 45, 90, 135, 200, 315]) {
        const { dir, cfg } = kickDirection(az)
        const angle = V.angleBetween(dir, V.normalize(R_ECI))
        expect(angle, `方位角 ${az}° 下俯仰偏置失真`).toBeCloseTo(cfg.pitchKickAngle, 3)
      }
    })
  })

  it('GRAVITY_TURN：推力方向对齐相对气流速度（已扣除自转牵连）', () => {
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const v = V.create(50, 800, 300)
    const cmd = guidance.compute(buildState({ phase: 'GRAVITY_TURN', v }), buildDerived())
    const dir = Q.rotate(cmd.qCmd, V.create(1, 0, 0))

    const transport = V.cross(V.create(0, 0, EARTH.rotationRate), R_ECI)
    const expectedDir = V.normalize(V.sub(v, transport))
    expect(V.angleBetween(dir, expectedDir)).toBeLessThan(1e-6)
  })
})

describe('Max-Q 节流桶', () => {
  it('当前动压超过预测峰值的 80% 时节流至 70%', () => {
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    // axialAccel=0：外推轨迹保持匀速，预测峰值恰好等于当前动压，比值=1 > 0.8
    const derived = buildDerived({ speed: 500, axialAccel: 0, dynamicPressure: 0.5 * 1.0 * 500 * 500 })
    const cmd = guidance.compute(buildState({ phase: 'GRAVITY_TURN' }), derived)
    expect(cmd.throttle).toBeCloseTo(0.7, 6)
    expect(cmd.debug.saturated).toContain('max_q_bucket')
  })

  it('当前动压远低于预测峰值时保持满推力', () => {
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    // axialAccel 较大：外推轨迹速度快速上升，预测峰值远高于当前动压
    const derived = buildDerived({ speed: 200, axialAccel: 3.0, dynamicPressure: 0.5 * 1.0 * 200 * 200 })
    const cmd = guidance.compute(buildState({ phase: 'GRAVITY_TURN' }), derived)
    expect(cmd.throttle).toBeCloseTo(1.0, 6)
    expect(cmd.debug.saturated).not.toContain('max_q_bucket')
  })
})

describe('轴向过载限幅', () => {
  it('超过 4g 时按比例节流，限幅后精确回到 4g', () => {
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    // 9 台满推、质量 180,000kg：(9*845000)/180000/9.81 ≈ 4.31g，超过 4g 限幅
    const derived = buildDerived({ mass: 180_000, dynamicPressure: 0, axialAccel: 0, speed: 0 })
    const cmd = guidance.compute(buildState({ phase: 'GRAVITY_TURN' }), derived)
    expect(cmd.debug.saturated).toContain('axial_load_limit')
    expect(cmd.throttle).toBeLessThan(1.0)

    const thrust = 9 * 845_000 * cmd.throttle
    const achievedG = thrust / 180_000 / 9.81
    expect(achievedG).toBeCloseTo(4.0, 1)
  })

  it('低于 4g 时不触发限幅', () => {
    const guidance = createAscentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const derived = buildDerived({ mass: 400_000, dynamicPressure: 0, axialAccel: 0, speed: 0 })
    const cmd = guidance.compute(buildState({ phase: 'GRAVITY_TURN' }), derived)
    expect(cmd.debug.saturated).not.toContain('axial_load_limit')
  })
})

describe('MECO 回收燃料预算反向规划', () => {
  it('RTLS 模式因需要逆转水平速度，预算高于 ASDS', () => {
    const derived = buildDerived({ enuVelocity: V.create(1800, 0, 0) })
    const rtls = computeMecoPropellantBudget(derived, {
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const asds = computeMecoPropellantBudget(derived, {
      env: idealEnvironment(),
      config: config({ recoveryMode: 'ASDS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    expect(rtls.budget).toBeGreaterThan(asds.budget)
    expect(rtls.budget).toBeGreaterThan(0)
    expect(asds.budget).toBeGreaterThan(0)
  })

  it('预算量级与一级干质量同一数量级（数千至数万公斤），不出现病态值', () => {
    const derived = buildDerived({ enuVelocity: V.create(1600, 0, 0) })
    const result = computeMecoPropellantBudget(derived, { env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    expect(result.budget).toBeGreaterThan(1000)
    expect(result.budget).toBeLessThan(200_000)
    expect(Number.isFinite(result.budget)).toBe(true)
  })

  it('estimateBoostbackDeltaV：RTLS 约为水平速度的 0.8 倍，ASDS 取很小值', () => {
    const derived = buildDerived({ enuVelocity: V.create(1500, 0, 0) })
    expect(estimateBoostbackDeltaV(derived, 'RTLS')).toBeCloseTo(1200, 6)
    expect(estimateBoostbackDeltaV(derived, 'ASDS')).toBeLessThan(200)
  })
})

describe('predictPeakDynamicPressure', () => {
  it('存在真实内部峰值时，扫描结果高于起点与终点', () => {
    // 密度随高度指数衰减，速度匀加速上升——典型的"先增后减"动压曲线
    const env = {
      atmosphere: (h: number) => ({ density: 1.225 * Math.exp(-h / 8000), pressure: 0, temperature: 0, speedOfSound: 0 }),
    }
    const derived = buildDerived({ altitude: 0, speed: 50, axialAccel: 3.0 })
    const horizon = 40
    const peak = predictPeakDynamicPressure(derived, env, horizon, 0.5)
    const qStart = 0.5 * env.atmosphere(0).density * 50 * 50
    const vEnd = 50 + 3.0 * 9.80665 * horizon
    const hEnd = 0 + 50 * horizon + 0.5 * 3.0 * 9.80665 * horizon * horizon
    const qEnd = 0.5 * env.atmosphere(hEnd).density * vEnd * vEnd
    expect(peak).toBeGreaterThan(qStart)
    expect(peak).toBeGreaterThan(qEnd)
  })
})
