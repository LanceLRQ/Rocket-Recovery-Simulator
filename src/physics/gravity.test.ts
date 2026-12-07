import { describe, it, expect } from 'vitest'
import { createSpheroidGravity, gravityAcceleration, gravityMagnitude } from './gravity'
import { EARTH_BODY, MOON_BODY, MARS_BODY } from '@/core/bodies'
import { V } from '@/core/math'
import { EARTH } from '@/core/constants'

describe('gravityMagnitude', () => {
  it('海平面量级落在 9.80~9.83', () => {
    const g0 = gravityMagnitude(0)
    expect(g0).toBeGreaterThanOrEqual(9.8)
    expect(g0).toBeLessThanOrEqual(9.83)
  })

  it('随高度单调下降', () => {
    const altitudes = [0, 1000, 10_000, 50_000, 100_000, 500_000]
    for (let i = 1; i < altitudes.length; i++) {
      expect(gravityMagnitude(altitudes[i]!)).toBeLessThan(gravityMagnitude(altitudes[i - 1]!))
    }
  })

  it('恒为正', () => {
    expect(gravityMagnitude(0)).toBeGreaterThan(0)
    expect(gravityMagnitude(1_000_000)).toBeGreaterThan(0)
  })
})

describe('gravityAcceleration', () => {
  it('平方反比：方向指向地心，量级与 mu/r² 一致', () => {
    const r = EARTH.equatorialRadius
    const rEci = V.create(r, 0, 0)
    const a = gravityAcceleration(rEci, false)
    expect(a.x).toBeCloseTo(-EARTH.mu / (r * r), 6)
    expect(a.y).toBeCloseTo(0, 9)
    expect(a.z).toBeCloseTo(0, 9)
  })

  it('零矢量输入不产生 NaN／Infinity', () => {
    const a = gravityAcceleration(V.zero(), false)
    expect(V.isFinite(a)).toBe(true)
  })

  it('J2 开关在非赤道位置产生可见差异', () => {
    const r = EARTH.equatorialRadius + 400_000
    // 45° 纬度附近，z 分量与 x 分量同量级，J2 项才会显著
    const rEci = V.create(r * Math.SQRT1_2, 0, r * Math.SQRT1_2)
    const withoutJ2 = gravityAcceleration(rEci, false)
    const withJ2 = gravityAcceleration(rEci, true)
    const diff = V.length(V.sub(withJ2, withoutJ2))
    expect(diff).toBeGreaterThan(1e-6)
  })

  it('J2 关闭时与平方反比结果完全一致', () => {
    const rEci = V.create(6_800_000, 1_200_000, 500_000)
    const a1 = gravityAcceleration(rEci, false)
    const a2 = gravityAcceleration(rEci)
    expect(a1).toEqual(a2)
  })
})

it('地球工厂的平方反比与 J2 结果逐位一致', () => {
  const gravity = createSpheroidGravity(EARTH_BODY)
  for (const r of [V.zero(), V.create(6_800_000, 123_456, 234_567)]) {
    for (const j2 of [false, true]) {
      expect(gravity.gravityAcceleration(r, j2)).toEqual(gravityAcceleration(r, j2))
    }
  }
  expect(gravity.gravityMagnitude(23_000)).toBe(gravityMagnitude(23_000))
})

it.each([[MOON_BODY, 1.62], [MARS_BODY, 3.71]] as const)('%o 的表面重力与赤道 J2 修正', (body, approximate) => {
  const g = createSpheroidGravity(body)
  expect(Math.abs(g.gravityMagnitude(0) - approximate)).toBeLessThan(0.03)
  const r = V.create(body.equatorialRadius, 0, 0)
  const expected = -body.mu / body.equatorialRadius ** 2
  expect(g.gravityAcceleration(r).x).toBeCloseTo(expected, 12)
  expect(g.gravityAcceleration(r, true).x).toBeCloseTo(expected * (1 + 1.5 * body.j2), 12)
})
