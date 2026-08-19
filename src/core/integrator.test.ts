import { describe, it, expect } from 'vitest'
import type { VehicleState, Vec3 } from '@/types'
import { V, Q } from './math'
import { rk4Step, rk2Step, isStateFinite, zeroDerivative, type DerivativeFn } from './integrator'

function makeState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 0,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 1000,
    mRcs: 100,
    phase: 'COAST',
    ...overrides,
  }
}

describe('RK4 积分器', () => {
  it('常加速度下与解析解一致（RK4 对二次多项式精确）', () => {
    const g = -9.80665
    const derive: DerivativeFn = (s) => ({
      ...zeroDerivative(),
      dr: s.v,
      dv: V.create(0, 0, g),
    })

    let s = makeState({ r: V.create(0, 0, 1000), v: V.create(0, 0, 50) })
    const dt = 0.005
    const steps = 2000 // 10 秒
    for (let i = 0; i < steps; i++) s = rk4Step(s, dt, derive)

    const t = dt * steps
    expect(s.t).toBeCloseTo(t, 9)
    expect(s.r.z).toBeCloseTo(1000 + 50 * t + 0.5 * g * t * t, 6)
    expect(s.v.z).toBeCloseTo(50 + g * t, 9)
  })

  it('推进剂消耗到零后被钳位，不会出现负质量', () => {
    const derive: DerivativeFn = () => ({ ...zeroDerivative(), dmProp: -500, dmRcs: -50 })

    let s = makeState({ mProp: 100, mRcs: 10 })
    for (let i = 0; i < 10; i++) s = rk4Step(s, 0.1, derive)

    expect(s.mProp).toBe(0)
    expect(s.mRcs).toBe(0)
  })

  it('积分后四元数保持单位模长', () => {
    const omega = V.create(0.3, -0.7, 1.2)
    const derive: DerivativeFn = (s) => ({ ...zeroDerivative(), dq: Q.derivative(s.q, omega) })

    let s = makeState({ w: omega })
    for (let i = 0; i < 1000; i++) s = rk4Step(s, 0.005, derive)

    expect(Q.norm(s.q)).toBeCloseTo(1, 12)
  })

  it('轴对称刚体自由旋转时惯性系角动量守恒', () => {
    // 细长体的惯量分布：绕纵轴的滚转惯量远小于横向惯量，与一级箭体同构
    const inertia: Vec3 = V.create(20_000, 900_000, 900_000)

    // 无外力矩的欧拉方程：I·ω̇ = −ω × (I·ω)
    const derive: DerivativeFn = (s) => {
      const Iw = V.mulComponents(inertia, s.w)
      const gyroscopic = V.negate(V.cross(s.w, Iw))
      return {
        ...zeroDerivative(),
        dq: Q.derivative(s.q, s.w),
        dw: V.divComponents(gyroscopic, inertia),
      }
    }

    let s = makeState({ w: V.create(1.5, 0.4, -0.2) })
    const angularMomentum = (st: VehicleState) =>
      Q.rotate(st.q, V.mulComponents(inertia, st.w))

    const s0 = s
    const l0 = angularMomentum(s0)
    for (let i = 0; i < 20_000; i++) s = rk4Step(s, 0.005, derive) // 100 秒
    const l1 = angularMomentum(s)

    // 角动量幅值与方向都应守恒。这些量在 1e5 量级，用相对误差衡量
    expect(Math.abs(V.length(l1) - V.length(l0)) / V.length(l0)).toBeLessThan(1e-9)
    expect(V.angleBetween(l0, l1)).toBeLessThan(1e-6)

    // 动能同样守恒
    const energy = (st: VehicleState) => 0.5 * V.dot(st.w, V.mulComponents(inertia, st.w))
    expect(Math.abs(energy(s) - energy(s0)) / energy(s0)).toBeLessThan(1e-9)
  })

  it('相同输入两次运行结果完全一致（可复现性）', () => {
    const derive: DerivativeFn = (s) => ({
      ...zeroDerivative(),
      dr: s.v,
      dv: V.create(0.1, -0.2, -9.8),
      dq: Q.derivative(s.q, s.w),
    })

    const run = () => {
      let s = makeState({ v: V.create(10, 20, 30), w: V.create(0.1, 0.2, 0.3) })
      for (let i = 0; i < 500; i++) s = rk4Step(s, 0.005, derive)
      return s
    }

    const a = run()
    const b = run()
    expect(a.r).toEqual(b.r)
    expect(a.v).toEqual(b.v)
    expect(a.q).toEqual(b.q)
  })
})

describe('RK2 预报积分器', () => {
  it('常加速度下对二次运动同样精确', () => {
    const derive: DerivativeFn = (s) => ({
      ...zeroDerivative(),
      dr: s.v,
      dv: V.create(0, 0, -9.80665),
    })

    let s = makeState({ r: V.create(0, 0, 5000), v: V.zero() })
    for (let i = 0; i < 100; i++) s = rk2Step(s, 0.5, derive)

    const t = 50
    expect(s.r.z).toBeCloseTo(5000 - 0.5 * 9.80665 * t * t, 6)
  })

  it('粗步长下精度低于 RK4，但仍在预报可接受范围内', () => {
    // 简谐运动 ẍ = −x，精确解 x(t) = cos(t)
    const derive: DerivativeFn = (s) => ({
      ...zeroDerivative(),
      dr: s.v,
      dv: V.create(-s.r.x, 0, 0),
    })

    const integrate = (step: typeof rk2Step, dt: number, total: number) => {
      let s = makeState({ r: V.create(1, 0, 0), v: V.zero() })
      for (let i = 0; i < Math.round(total / dt); i++) s = step(s, dt, derive)
      return s.r.x
    }

    const exact = Math.cos(10)
    const errRk2 = Math.abs(integrate(rk2Step, 0.5, 10) - exact)
    const errRk4 = Math.abs(integrate(rk4Step, 0.5, 10) - exact)

    expect(errRk4).toBeLessThan(errRk2)
    expect(errRk2).toBeLessThan(0.5)
  })
})

describe('状态有效性检查', () => {
  it('正常状态判定为有效', () => {
    expect(isStateFinite(makeState())).toBe(true)
  })

  it('任一分量出现 NaN 或 Inf 都判定为无效', () => {
    expect(isStateFinite(makeState({ r: V.create(NaN, 0, 0) }))).toBe(false)
    expect(isStateFinite(makeState({ v: V.create(0, Infinity, 0) }))).toBe(false)
    expect(isStateFinite(makeState({ q: { w: NaN, x: 0, y: 0, z: 0 } }))).toBe(false)
    expect(isStateFinite(makeState({ mProp: NaN }))).toBe(false)
  })
})
