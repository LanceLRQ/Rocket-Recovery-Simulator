import { describe, it, expect } from 'vitest'
import { G0, TOWER } from '@/core/constants'
import { DEG } from '@/core/math'
import { SUPER_HEAVY_SPEC, superHeavyCatchConfig } from './superHeavy'
import { FALCON9_SPEC } from './falcon9'
import { isValidEngineCount, minLandingTWR, vehicleSpec } from './spec'
import { gridfinDeflectionsForMoment, gridfinMoment } from './aeroModel'
import { missionConfig, missionOf } from './missions'
import { defaultSimConfig } from './falcon9'

describe('超重参数表自洽性（docs/13 §3.2、§3.6）', () => {
  it('参考面积与直径一致', () => {
    const r = SUPER_HEAVY_SPEC.diameter / 2
    expect(SUPER_HEAVY_SPEC.refArea).toBeCloseTo(Math.PI * r * r, 1)
  })

  it('起飞推重比在 1.35~1.6 之间（§3.6 起飞推重比 1.46）', () => {
    const spec = SUPER_HEAVY_SPEC
    const thrust = spec.engine.thrustSeaLevel * spec.engine.count
    const mass = spec.dryMass + spec.propellantMass + spec.upperStage.dryMass + spec.upperStage.propellantMass + spec.payloadMass
    const twr = thrust / (mass * G0)
    expect(twr).toBeGreaterThan(1.35)
    expect(twr).toBeLessThan(1.6)
  })

  it('各飞行段的点火台数都是合法台数', () => {
    for (const count of Object.values(SUPER_HEAVY_SPEC.engineUsage)) {
      expect(isValidEngineCount(SUPER_HEAVY_SPEC, count)).toBe(true)
    }
    for (const count of Object.values(FALCON9_SPEC.engineUsage)) {
      expect(isValidEngineCount(FALCON9_SPEC, count)).toBe(true)
    }
  })

  it('捕获面 = 导轨顶面 − 捕获销高度（101.8 − 66.8 = 35 m）', () => {
    expect(SUPER_HEAVY_SPEC.catchPinHeight).toBe(66.8)
    expect(TOWER.boosterCatchHeight).toBe(101.8)
    expect(TOWER.boosterCatchHeight - SUPER_HEAVY_SPEC.catchPinHeight!).toBe(TOWER.catchPlaneHeight)
  })

  it('捕获时中心 3 台节流下限推重比与 §3.6 的表一致', () => {
    const twr = (dryMass: number, residual: number): number =>
      minLandingTWR(SUPER_HEAVY_SPEC, { dryMass, residualPropellant: residual, engineCount: 3 })
    expect(twr(220_000, 20_000)).toBeCloseTo(1.25, 2)
    expect(twr(250_000, 20_000)).toBeCloseTo(1.11, 2)
    expect(twr(275_000, 20_000)).toBeCloseTo(1.02, 2)
    // 能悬停的一侧
    expect(twr(275_000, 40_000)).toBeLessThan(1)
  })
})

describe('任务配置（docs/13 §4.1）', () => {
  it('F9_RTLS 与 defaultSimConfig() 逐字段相同', () => {
    expect(missionConfig('F9_RTLS')).toEqual(defaultSimConfig())
  })

  it('任务与配置互相可反查', () => {
    for (const mission of ['F9_RTLS', 'F9_ASDS', 'SH_CATCH'] as const) {
      expect(missionOf(missionConfig(mission))).toBe(mission)
    }
  })

  it('超重捕获任务用塔臂回收、13 → 3 两档、开启偏置横移', () => {
    const cfg = superHeavyCatchConfig()
    expect(cfg.vehicle).toBe('SUPER_HEAVY')
    expect(cfg.recoveryMode).toBe('TOWER_CATCH')
    expect(cfg.landingEngineCount).toBe(3)
    expect(cfg.catchDivertOffset).toBeGreaterThan(0)
    expect(vehicleSpec(cfg.vehicle)).toBe(SUPER_HEAVY_SPEC)
  })
})

describe('N 片栅格翼分配（docs/13 §7.4）', () => {
  const vectors = [
    { x: 1.3e5, y: -2.4e5, z: 7.7e4 },
    { x: 0, y: 3e5, z: 0 },
    { x: -5e4, y: 1e4, z: -2.2e5 },
  ]

  it('4 片 X 形的通用公式与原始公式之差 < 1e-12（相对）', () => {
    const generic = { ...FALCON9_SPEC, gridFin: { ...FALCON9_SPEC.gridFin, azimuths: [0, 90 * DEG, 180 * DEG, 270 * DEG] } }
    const deflections: [number, number, number, number] = [0.05, -0.12, 0.08, 0.2]
    const legacy = gridfinMoment(FALCON9_SPEC, deflections, 30_000, 1)
    const general = gridfinMoment(generic, deflections, 30_000, 1)
    const scale = Math.hypot(legacy.x, legacy.y, legacy.z)
    expect(Math.abs(general.x - legacy.x) / scale).toBeLessThan(1e-12)
    expect(Math.abs(general.y - legacy.y) / scale).toBeLessThan(1e-12)
    expect(Math.abs(general.z - legacy.z) / scale).toBeLessThan(1e-12)
  })

  it('3 片时反解是正向模型的精确逆，三轴都可控，第 4 个槽位恒为 0', () => {
    for (const moment of vectors) {
      const deflections = gridfinDeflectionsForMoment(SUPER_HEAVY_SPEC, moment, 40_000, 1)
      expect(deflections[3]).toBe(0)
      const back = gridfinMoment(SUPER_HEAVY_SPEC, deflections, 40_000, 1)
      expect(back.x).toBeCloseTo(moment.x, 3)
      expect(back.y).toBeCloseTo(moment.y, 3)
      expect(back.z).toBeCloseTo(moment.z, 3)
    }
  })
})
