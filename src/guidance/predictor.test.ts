import { describe, expect, it } from 'vitest'
import type { EnvironmentModel, GeodeticSite } from '@/types'
import { V, DEG, Q } from '@/core/math'
import {
  enuBasisAtSite,
  predictImpactPoint,
  predictStateAtAltitude,
  rk2BallisticStep,
  attitudeFromEnuThrustDirection,
  enuVectorToEci,
  eciVectorToEnu,
} from './predictor'

/** 理想环境：常重力、零阻力。用于用解析解验证预报器数值精度。 */
function idealEnvironment(g = 9.81): EnvironmentModel {
  return {
    gravityMagnitude: () => g,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 0, pressure: 0, temperature: 0, speedOfSound: 340 }),
  }
}

describe('rk2BallisticStep', () => {
  it('单步自由落体的竖直分量匹配抛体运动解析解', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 100), velocity: V.zero(), mass: 1000 }
    const s1 = rk2BallisticStep(s0, env, 1.0)
    // z(t) = z0 - 0.5*g*t^2
    expect(s1.position.z).toBeCloseTo(100 - 0.5 * 9.81 * 1, 6)
    expect(s1.velocity.z).toBeCloseTo(-9.81 * 1, 6)
  })
})

describe('predictImpactPoint', () => {
  it('理想环境下自由落体落点与解析解一致（竖直分量）', () => {
    const env = idealEnvironment(9.81)
    const h0 = 2000
    const s0 = { t: 0, position: V.create(0, 0, h0), velocity: V.zero(), mass: 1000 }
    const result = predictImpactPoint(s0, env)
    const tExpected = Math.sqrt((2 * h0) / 9.81)
    expect(result.reachedGround).toBe(true)
    expect(result.timeToImpact).toBeCloseTo(tExpected, 1)
    expect(result.point.z).toBe(0)
  })

  it('理想环境下抛体运动水平落点匹配 vx * t', () => {
    const env = idealEnvironment(9.81)
    const h0 = 500
    const vx = 120
    const s0 = { t: 0, position: V.create(0, 0, h0), velocity: V.create(vx, 0, 0), mass: 1000 }
    const result = predictImpactPoint(s0, env)
    const tExpected = Math.sqrt((2 * h0) / 9.81)
    expect(result.point.x).toBeCloseTo(vx * tExpected, 0)
    expect(result.point.y).toBeCloseTo(0, 6)
  })

  it('已经在地面或以下时立即返回当前水平位置', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(50, 30, 0), velocity: V.create(1, 1, -1), mass: 1000 }
    const result = predictImpactPoint(s0, env)
    expect(result.reachedGround).toBe(true)
    expect(result.timeToImpact).toBe(0)
    expect(result.point).toEqual({ x: 50, y: 30, z: 0 })
  })

  it('速度接近水平、maxTime 内无法落地时如实报告 reachedGround=false', () => {
    const env = idealEnvironment(0.0001) // 近似零重力
    const s0 = { t: 0, position: V.create(0, 0, 100), velocity: V.create(50, 0, 0), mass: 1000 }
    const result = predictImpactPoint(s0, env, { maxTime: 5 })
    expect(result.reachedGround).toBe(false)
  })

  it('阻力使落点比无阻力时更近（水平位移更短）', () => {
    const envNoDrag = idealEnvironment(9.81)
    const envDrag: EnvironmentModel = {
      ...envNoDrag,
      dragAcceleration: (_alt, speed) => 0.02 * speed * speed,
    }
    const s0 = { t: 0, position: V.create(0, 0, 1000), velocity: V.create(100, 0, 0), mass: 1000 }
    const noDrag = predictImpactPoint(s0, envNoDrag)
    const withDrag = predictImpactPoint(s0, envDrag)
    expect(withDrag.point.x).toBeLessThan(noDrag.point.x)
  })
})

describe('predictStateAtAltitude', () => {
  it('理想环境下自由落体穿过目标高度的时间与速度匹配解析解', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 5000), velocity: V.zero(), mass: 1000 }
    const result = predictStateAtAltitude(s0, 2000, env)
    const tExpected = Math.sqrt((2 * (5000 - 2000)) / 9.81)
    const vExpected = 9.81 * tExpected
    expect(result.reached).toBe(true)
    expect(result.state.position.z).toBeCloseTo(2000, 1)
    expect(result.state.t).toBeCloseTo(tExpected, 1)
    expect(-result.state.velocity.z).toBeCloseTo(vExpected, 0)
  })

  it('目标高度已经低于当前高度时立即返回', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 100), velocity: V.zero(), mass: 1000 }
    const result = predictStateAtAltitude(s0, 5000, env)
    expect(result.reached).toBe(true)
    expect(result.state).toBe(s0)
  })
})

describe('ENU ↔ ECI 姿态近似', () => {
  const equatorSite: GeodeticSite = { name: 'test', latitude: 0, longitude: 0, elevation: 0 }

  it('赤道零经度站点的 up 向量沿 ECI +X 轴', () => {
    const { up, east, north } = enuBasisAtSite(equatorSite)
    expect(up.x).toBeCloseTo(1, 9)
    expect(up.y).toBeCloseTo(0, 9)
    expect(up.z).toBeCloseTo(0, 9)
    // east/north/up 应两两正交
    expect(V.dot(east, north)).toBeCloseTo(0, 9)
    expect(V.dot(east, up)).toBeCloseTo(0, 9)
    expect(V.dot(north, up)).toBeCloseTo(0, 9)
  })

  it('推力沿 up 方向时，姿态指令把机体 +X 轴转到 up 方向', () => {
    const q = attitudeFromEnuThrustDirection(V.create(0, 0, 1), equatorSite)
    const bodyXInEci = Q.rotate(q, V.create(1, 0, 0))
    expect(bodyXInEci.x).toBeCloseTo(1, 6)
    expect(bodyXInEci.y).toBeCloseTo(0, 6)
    expect(bodyXInEci.z).toBeCloseTo(0, 6)
  })

  it('eciVectorToEnu 与 enuVectorToEci 互为逆变换', () => {
    const site: GeodeticSite = { name: 'test45', latitude: 45, longitude: -80, elevation: 0 }
    const original = V.create(120, -45, 300)
    const eci = enuVectorToEci(original, site)
    const roundTrip = eciVectorToEnu(eci, site)
    expect(roundTrip.x).toBeCloseTo(original.x, 9)
    expect(roundTrip.y).toBeCloseTo(original.y, 9)
    expect(roundTrip.z).toBeCloseTo(original.z, 9)
  })

  it('30° 纬度站点的 up 向量与预期几何一致', () => {
    const site: GeodeticSite = { name: 'test30', latitude: 30, longitude: 0, elevation: 0 }
    const { up } = enuBasisAtSite(site)
    expect(up.x).toBeCloseTo(Math.cos(30 * DEG), 9)
    expect(up.z).toBeCloseTo(Math.sin(30 * DEG), 9)
  })
})
