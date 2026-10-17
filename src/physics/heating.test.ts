import { describe, expect, it } from 'vitest'
import { stagnationHeatFlux } from './heating'
import { atmosphereAt } from './atmosphere'
import { createEnvironmentModel } from './index'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { starshipCatchConfig, STARSHIP_SPEC } from '@/vehicle/starship'
import { dragAcceleration } from './aerodynamics'

describe('飞船热流与密度偏差', () => {
  it('SG 手算、速度三次方、真空与静止', () => {
    expect(stagnationHeatFlux(4.5, 100)).toBeCloseTo(174.15, 10)
    expect(stagnationHeatFlux(0.01, 2000) / stagnationHeatFlux(0.01, 1000)).toBe(8)
    expect(stagnationHeatFlux(0, 7800)).toBe(0)
    expect(stagnationHeatFlux(1, 0)).toBe(0)
  })
  it('非法密度倍率回退标称值，避免负密度或非有限环境', () => {
    for (const scale of [0, -1, NaN, Infinity]) expect(atmosphereAt(70000, scale)).toEqual(atmosphereAt(70000))
  })
  it('默认 1 逐位相同，密度和气压同比缩放，环境预报阻力一致', () => {
    for (const altitude of [0, 11_000, 70_000, 120_000]) {
      const base = atmosphereAt(altitude)
      expect(atmosphereAt(altitude, 1)).toEqual(base)
      for (const scale of [0.9, 1.1]) {
        const atm = atmosphereAt(altitude, scale)
        expect(atm).toEqual({ ...base, density: base.density * scale, pressure: base.pressure * scale })
        const env = createEnvironmentModel({ ...starshipCatchConfig(), atmosphereDensityScale: scale })
        expect(env.atmosphere(altitude)).toEqual(atm)
        expect(env.dragAcceleration(altitude, 500, 140000)).toBe(dragAcceleration(STARSHIP_SPEC, altitude, 500, 140000, scale))
      }
    }
    expect(defaultSimConfig().atmosphereDensityScale).toBe(1)
  })
  it('密度倍率同时改变非零的预报阻力，温度和声速不变', () => {
    const base = createEnvironmentModel(defaultSimConfig())
    const drag = base.dragAcceleration(30_000, 1_500, 25_000)
    expect(drag).toBeGreaterThan(0)
    for (const scale of [0.9, 1.1]) {
      const env = createEnvironmentModel({ ...defaultSimConfig(), atmosphereDensityScale: scale })
      expect(env.dragAcceleration(30_000, 1_500, 25_000) / drag).toBeCloseTo(scale, 12)
      expect(env.atmosphere(30_000).speedOfSound).toBe(base.atmosphere(30_000).speedOfSound)
      expect(env.atmosphere(30_000).temperature).toBe(base.atmosphere(30_000).temperature)
    }
  })
})
