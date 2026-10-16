import { describe, it, expect } from 'vitest'
import { ATMOSPHERE, G0 } from '@/core/constants'
import { FALCON9_SPEC, defaultSimConfig } from './falcon9'
import {
  dragCoefficient,
  centerOfPressureRatio,
  normalForceCoefficient,
  engineThrust,
  engineIsp,
  massFlowRate,
  minLandingTWR,
  pressureRatio,
} from './spec'

describe('参数表自洽性', () => {
  it('参考面积与直径一致', () => {
    const r = FALCON9_SPEC.diameter / 2
    expect(FALCON9_SPEC.refArea).toBeCloseTo(Math.PI * r * r, 2)
  })

  it('起飞推力与起飞质量给出的推重比约为 1.41', () => {
    const liftoffThrust = FALCON9_SPEC.engine.thrustSeaLevel * FALCON9_SPEC.engine.count
    expect(liftoffThrust).toBeCloseTo(7_605_000, -4)

    // 起飞总质量 = 一级 + 二级 + 载荷
    const liftoffMass =
      FALCON9_SPEC.dryMass +
      FALCON9_SPEC.propellantMass +
      FALCON9_SPEC.upperStage.dryMass +
      FALCON9_SPEC.upperStage.propellantMass +
      FALCON9_SPEC.payloadMass
    const twr = liftoffThrust / (liftoffMass * G0)
    expect(twr).toBeGreaterThan(1.3)
    expect(twr).toBeLessThan(1.5)
  })

  it('真空推力与比冲均高于海平面值', () => {
    expect(FALCON9_SPEC.engine.thrustVacuum).toBeGreaterThan(FALCON9_SPEC.engine.thrustSeaLevel)
    expect(FALCON9_SPEC.engine.ispVacuum).toBeGreaterThan(FALCON9_SPEC.engine.ispSeaLevel)
  })
})

describe('推进性能', () => {
  it('海平面压强下取海平面推力与比冲', () => {
    expect(pressureRatio(ATMOSPHERE.seaLevelPressure)).toBeCloseTo(1, 12)
    expect(engineThrust(FALCON9_SPEC, ATMOSPHERE.seaLevelPressure)).toBeCloseTo(FALCON9_SPEC.engine.thrustSeaLevel, 6)
    expect(engineIsp(FALCON9_SPEC, ATMOSPHERE.seaLevelPressure)).toBeCloseTo(FALCON9_SPEC.engine.ispSeaLevel, 9)
  })

  it('真空中取真空推力与比冲', () => {
    expect(engineThrust(FALCON9_SPEC, 0)).toBeCloseTo(FALCON9_SPEC.engine.thrustVacuum, 6)
    expect(engineIsp(FALCON9_SPEC, 0)).toBeCloseTo(FALCON9_SPEC.engine.ispVacuum, 9)
  })

  it('推力随高度单调上升', () => {
    const pressures = [101_325, 50_000, 20_000, 5_000, 1_000, 0]
    let prev = 0
    for (const p of pressures) {
      const t = engineThrust(FALCON9_SPEC, p)
      expect(t).toBeGreaterThan(prev)
      prev = t
    }
  })

  it('压强超出海平面值时不外推', () => {
    expect(engineThrust(FALCON9_SPEC, 200_000)).toBeCloseTo(FALCON9_SPEC.engine.thrustSeaLevel, 6)
  })

  it('thrustScale 用于鲁棒性测试时按比例缩放', () => {
    expect(engineThrust(FALCON9_SPEC, 0, 1.03)).toBeCloseTo(FALCON9_SPEC.engine.thrustVacuum * 1.03, 6)
  })

  it('质量流率满足 ṁ = T / (Isp · g₀)', () => {
    const thrust = FALCON9_SPEC.engine.thrustSeaLevel
    const isp = FALCON9_SPEC.engine.ispSeaLevel
    expect(massFlowRate(thrust, isp)).toBeCloseTo(thrust / (isp * G0), 9)
    // 九台满推的总流率约 2.7 t/s
    expect(massFlowRate(thrust, isp) * 9).toBeGreaterThan(2_500)
    expect(massFlowRate(thrust, isp) * 9).toBeLessThan(3_000)
  })

  it('比冲为零时流率返回零而不是无穷大', () => {
    expect(massFlowRate(1000, 0)).toBe(0)
  })
})

describe('着陆推重比约束', () => {
  it('★ 单台机最小推力下推重比大于 1，物理上无法悬停', () => {
    const twr = minLandingTWR(FALCON9_SPEC)
    expect(twr).toBeGreaterThan(1)
    expect(twr).toBeCloseTo(1.25, 1)
  })

  it('节流下限取 57% 时推重比更高，着陆窗口更窄', () => {
    const twr40 = minLandingTWR(FALCON9_SPEC, { throttleMin: 0.4 })
    const twr57 = minLandingTWR(FALCON9_SPEC, { throttleMin: 0.57 })
    expect(twr57).toBeGreaterThan(twr40)
    expect(twr57).toBeCloseTo(1.78, 1)
  })

  it('三台机着陆模式的推重比远大于 1，减速更剧烈', () => {
    const twr3 = minLandingTWR(FALCON9_SPEC, { engineCount: 3 })
    expect(twr3).toBeGreaterThan(3)
  })

  it('干质量在公开数据的争议区间内，结论不变', () => {
    for (const dryMass of [22_200, 25_600, 27_200]) {
      expect(minLandingTWR(FALCON9_SPEC, { dryMass })).toBeGreaterThan(1)
    }
  })
})

describe('气动系数', () => {
  it('阻力系数在跨音速达到峰值', () => {
    const cdSub = dragCoefficient(FALCON9_SPEC, 0.5)
    const cdTrans = dragCoefficient(FALCON9_SPEC, 1.0)
    const cdHyper = dragCoefficient(FALCON9_SPEC, 6.0)
    expect(cdTrans).toBeGreaterThan(cdSub)
    expect(cdTrans).toBeGreaterThan(cdHyper)
    expect(cdTrans).toBeCloseTo(1.35, 6)
  })

  it('阻力系数在表外不外推', () => {
    expect(dragCoefficient(FALCON9_SPEC, -1)).toBeCloseTo(0.85, 6)
    expect(dragCoefficient(FALCON9_SPEC, 50)).toBeCloseTo(0.72, 6)
  })

  it('压心在跨音速前移，亚音速与高超音速回到中部偏后', () => {
    const sub = centerOfPressureRatio(FALCON9_SPEC, 0.5)
    const trans = centerOfPressureRatio(FALCON9_SPEC, 1.0)
    const hyper = centerOfPressureRatio(FALCON9_SPEC, 6.0)
    expect(trans).toBeGreaterThan(sub)
    // 前移量约 8% 箭长，这是姿态环增益需要分段调度的原因
    expect(trans - sub).toBeCloseTo(0.08, 2)
    expect(hyper).toBeCloseTo(sub, 6)
  })

  it('法向力系数在零攻角为零，45° 时取极大值', () => {
    expect(normalForceCoefficient(0)).toBeCloseTo(0, 12)
    expect(normalForceCoefficient(Math.PI / 4)).toBeCloseTo(1.0, 12)
    expect(normalForceCoefficient(0.2)).toBeGreaterThan(0)
  })
})

describe('默认配置', () => {
  it('默认取 RTLS 剖面与单台机着陆', () => {
    const cfg = defaultSimConfig()
    expect(cfg.recoveryMode).toBe('RTLS')
    expect(cfg.landingEngineCount).toBe(1)
    expect(cfg.timeScale).toBe(1)
    expect(cfg.thrustScale).toBe(1)
  })

  it('增益表提供 default 兜底项', () => {
    const { gains } = defaultSimConfig()
    expect(gains.attitudeKp.default).toBeGreaterThan(0)
    expect(gains.attitudeKd.default).toBeGreaterThan(0)
  })

  it('动力下降段增益高于滑行段，响应更快', () => {
    const { gains } = defaultSimConfig()
    expect(gains.attitudeKp.LANDING_BURN!).toBeGreaterThan(gains.attitudeKp.COAST!)
  })

  it('每次调用返回独立对象，修改互不影响', () => {
    const a = defaultSimConfig()
    const b = defaultSimConfig()
    a.gains.aeroKp = 999
    expect(b.gains.aeroKp).not.toBe(999)
  })
})
