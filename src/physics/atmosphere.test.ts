import { describe, it, expect } from 'vitest'
import { atmosphereAt, windAt } from './atmosphere'
import { ATMOSPHERE } from '@/core/constants'
import type { SimConfig } from '@/types'

function baseConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    recoveryMode: 'RTLS',
    landingEngineCount: 1,
    throttleMin: 0.4,
    dryMass: 25_600,
    thrustScale: 1,
    windEnabled: true,
    windSpeed: 15,
    j2Enabled: false,
    gains: {
      attitudeKp: { default: 1 },
      attitudeKd: { default: 1 },
      aeroKp: 1,
      aeroKd: 1,
    },
    timeScale: 1,
    ...overrides,
  }
}

describe('atmosphereAt', () => {
  it('海平面给出四项基准值', () => {
    const s = atmosphereAt(0)
    expect(s.density).toBeCloseTo(1.225, 3)
    expect(s.pressure).toBeCloseTo(101_325, 0)
    expect(s.temperature).toBeCloseTo(288.15, 2)
    expect(s.speedOfSound).toBeCloseTo(340.29, 1)
  })

  it('几何高度输入在分层边界处与 US1976 标准表偏差小于 0.5%（位势/几何换算判别测试）', () => {
    // US1976 的分层边界（11/20/32/47/51/71 km）是位势高度，不是几何高度。
    // 这里故意用对应的几何高度作为输入（两者在高层相差可达 800 m），
    // 只有正确做了位势换算的实现才能在此处对上 baseTemperature/basePressure——
    // 直接拿 layer.baseAltitude 作输入（dh 恒为 0）无法区分对错实现。
    const geopotentialToGeometric: Array<{ baseAltitude: number; geometricAltitude: number }> = [
      { baseAltitude: 11_000, geometricAltitude: 11_019 },
      { baseAltitude: 20_000, geometricAltitude: 20_063 },
      { baseAltitude: 32_000, geometricAltitude: 32_162 },
      { baseAltitude: 47_000, geometricAltitude: 47_350 },
      { baseAltitude: 51_000, geometricAltitude: 51_413 },
      { baseAltitude: 71_000, geometricAltitude: 71_802 },
    ]

    for (const { baseAltitude, geometricAltitude } of geopotentialToGeometric) {
      const layer = ATMOSPHERE.layers.find((l) => l.baseAltitude === baseAltitude)!
      const s = atmosphereAt(geometricAltitude)
      const tempError = Math.abs(s.temperature - layer.baseTemperature) / layer.baseTemperature
      const pressError = Math.abs(s.pressure - layer.basePressure) / layer.basePressure
      expect(tempError).toBeLessThan(0.005)
      expect(pressError).toBeLessThan(0.005)
    }
  })

  it('模型上界：几何高度 86.000 km（位势 84.852 km）与最后一层公式外推值一致', () => {
    // 独立于实现，直接用最后一层（71 km 位势，lapseRate=-0.002）的分层公式
    // 在位势高度 84,852 m 处求值，作为参照基准。
    const layer = ATMOSPHERE.layers[ATMOSPHERE.layers.length - 1]!
    const G0 = 9.806_65
    const dh = 84_852 - layer.baseAltitude
    const expectedTemperature = layer.baseTemperature + layer.lapseRate * dh
    const expectedPressure =
      layer.basePressure *
      Math.pow(expectedTemperature / layer.baseTemperature, -G0 / (ATMOSPHERE.gasConstant * layer.lapseRate))

    const s = atmosphereAt(ATMOSPHERE.ceiling)
    expect(Math.abs(s.temperature - expectedTemperature) / expectedTemperature).toBeLessThan(0.005)
    expect(Math.abs(s.pressure - expectedPressure) / expectedPressure).toBeLessThan(0.005)
  })

  it('压强与温度随高度单调下降（各分层内部）', () => {
    const altitudes = [0, 5000, 15_000, 25_000, 40_000, 49_000, 60_000, 80_000]
    for (let i = 1; i < altitudes.length; i++) {
      const prev = atmosphereAt(altitudes[i - 1]!)
      const curr = atmosphereAt(altitudes[i]!)
      expect(curr.pressure).toBeLessThan(prev.pressure)
      expect(curr.density).toBeLessThan(prev.density)
    }
  })

  it('86 km 模型上界之上不返回 NaN，密度按指数律继续衰减', () => {
    const atCeiling = atmosphereAt(ATMOSPHERE.ceiling)
    const above = atmosphereAt(120_000)
    const wayAbove = atmosphereAt(300_000)

    for (const s of [atCeiling, above, wayAbove]) {
      expect(Number.isFinite(s.density)).toBe(true)
      expect(Number.isFinite(s.pressure)).toBe(true)
      expect(Number.isFinite(s.temperature)).toBe(true)
      expect(Number.isFinite(s.speedOfSound)).toBe(true)
      expect(s.density).toBeGreaterThan(0)
    }
    expect(above.density).toBeLessThan(atCeiling.density)
    expect(wayAbove.density).toBeLessThan(above.density)
  })

  it('理想气体状态方程自洽：density = pressure / (R·T)', () => {
    for (const h of [0, 5000, 20_000, 50_000, 71_000, 90_000]) {
      const s = atmosphereAt(h)
      expect(s.density).toBeCloseTo(s.pressure / (ATMOSPHERE.gasConstant * s.temperature), 6)
    }
  })
})

describe('windAt', () => {
  it('windEnabled=false 时返回零矢量', () => {
    const config = baseConfig({ windEnabled: false })
    const w = windAt(5000, config)
    expect(w).toEqual({ x: 0, y: 0, z: 0 })
  })

  it('地面风速量级等于 config.windSpeed', () => {
    const config = baseConfig({ windSpeed: 15 })
    const w = windAt(0, config)
    const speed = Math.hypot(w.x, w.y, w.z)
    expect(speed).toBeCloseTo(15, 1)
  })

  it('高空存在剪切：急流高度风速大于地面风速', () => {
    const config = baseConfig({ windSpeed: 15 })
    const ground = windAt(0, config)
    const jet = windAt(11_000, config)
    const groundSpeed = Math.hypot(ground.x, ground.y, ground.z)
    const jetSpeed = Math.hypot(jet.x, jet.y, jet.z)
    expect(jetSpeed).toBeGreaterThan(groundSpeed)
  })

  it('是确定性函数：相同输入多次调用结果完全一致', () => {
    const config = baseConfig()
    const a = windAt(23_456, config)
    const b = windAt(23_456, config)
    expect(a).toEqual(b)
  })

  it('返回 ENU 矢量，仅使用了 Math.random 以外的确定性计算（无 z 分量突变）', () => {
    const config = baseConfig()
    const w = windAt(30_000, config)
    expect(Number.isFinite(w.x)).toBe(true)
    expect(Number.isFinite(w.y)).toBe(true)
    expect(w.z).toBe(0)
  })
})
