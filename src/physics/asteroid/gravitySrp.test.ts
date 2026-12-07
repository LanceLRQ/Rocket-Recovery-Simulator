import { describe, expect, it } from 'vitest'
import { HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid/ho3Constants'
import { G0 } from '@/core/constants'
import { Q, V } from '@/core/math'
import { asteroidGravityInertial, solarRadiationPressureInertial } from './gravitySrp'

describe('HO3 近场引力和太阳光压', () => {
  it('代表性近表面位置的引力在 0.5–1.8 微 g₀ 范围内，场随主轴旋转', () => {
    const p = HO3_SAMPLING_SITE.positionBody
    const gravity = asteroidGravityInertial(p, Q.identity())
    expect(V.length(gravity) / G0).toBeGreaterThan(0.5e-6)
    expect(V.length(gravity) / G0).toBeLessThan(1.8e-6)
    const q = Q.fromEuler(1.2, -0.3, 0.5)
    expect(V.distance(asteroidGravityInertial(Q.rotate(q, p), q), Q.rotate(q, gravity))).toBeLessThan(1e-18)
    expect(V.dot(gravity, p)).toBeLessThan(0)
  })

  it('参考球内外的重力矢量连续，球心加速度有限', () => {
    const n = V.normalize(V.create(1, -2, 3)), r = HO3_PHYSICAL.refRadiusM
    const inner = asteroidGravityInertial(V.scale(n, r - 1e-7), Q.identity())
    const outer = asteroidGravityInertial(V.scale(n, r + 1e-7), Q.identity())
    expect(V.distance(inner, outer) / V.length(outer)).toBeLessThan(1e-6)
    expect(V.length(asteroidGravityInertial(V.zero(), Q.identity()))).toBe(0)
  })

  it('远场引力回归点质量结果；30 m 向阳面的光压与引力同量级', () => {
    const r = V.create(1e5, 0, 0)
    expect(Math.abs(asteroidGravityInertial(r, Q.identity()).x / (-HO3_PHYSICAL.mu / r.x ** 2) - 1)).toBeLessThan(1e-7)
    const sun = HO3_PHYSICAL.sunDirectionInertial
    const position = V.scale(sun, 30)
    const srp = solarRadiationPressureInertial(position, 1750, sun, 80, 1.5, 1, 16)
    const ratio = V.length(srp) / V.length(asteroidGravityInertial(position, Q.identity()))
    expect(ratio).toBeGreaterThan(0.1)
    expect(ratio).toBeLessThan(10)
    expect(V.dot(srp, sun)).toBeLessThan(0)
  })

  it('背日柱影内压力恰好为零，影缘之外恢复', () => {
    const sun = V.create(1, 0, 0)
    const pressure = (x: number, y: number) => solarRadiationPressureInertial(V.create(x, y, 0), 1000, sun, 30, 1.3, 1, 15)
    expect(pressure(-40, 14.99)).toEqual(V.zero())
    expect(pressure(-40, 15.01).x).toBeLessThan(0)
    expect(pressure(40, 0).x).toBeLessThan(0)
  })
})
