/**
 * 定步长 RK4 积分器。
 *
 * 刻意不做自适应步长：着陆末段对时序极度敏感（见 docs/01 第 5.1 节的
 * hoverslam 约束），自适应步长会让同一配置的两次运行产生不同结果，
 * 破坏可复现性，也让调参无从对比。
 */

import type { VehicleState, Vec3, Quat } from '@/types'
import { V, Q } from './math'

/** 状态导数。与 VehicleState 的可积分分量一一对应。 */
export interface StateDerivative {
  /** ṙ = v (m/s) */
  dr: Vec3
  /** v̇ = F/m (m/s²) */
  dv: Vec3
  /** q̇ = ½ q ⊗ ω */
  dq: Quat
  /** ω̇ = I⁻¹(τ − ω × Iω) (rad/s²) */
  dw: Vec3
  /** 主推进剂消耗率，消耗时为负 (kg/s) */
  dmProp: number
  /** RCS 氮气消耗率，消耗时为负 (kg/s) */
  dmRcs: number
}

/** 导数函数。给定状态返回其时间导数。必须是纯函数。 */
export type DerivativeFn = (state: VehicleState) => StateDerivative

export function zeroDerivative(): StateDerivative {
  return {
    dr: V.zero(),
    dv: V.zero(),
    dq: { w: 0, x: 0, y: 0, z: 0 },
    dw: V.zero(),
    dmProp: 0,
    dmRcs: 0,
  }
}

/** 由基准状态与导数生成中间状态：state + deriv × h。 */
function addScaled(state: VehicleState, d: StateDerivative, h: number): VehicleState {
  return {
    t: state.t + h,
    r: V.add(state.r, V.scale(d.dr, h)),
    v: V.add(state.v, V.scale(d.dv, h)),
    // 中间状态的四元数不归一化——归一化会引入非线性，破坏 RK4 的加权组合，
    // 只在最终结果上归一化一次
    q: {
      w: state.q.w + d.dq.w * h,
      x: state.q.x + d.dq.x * h,
      y: state.q.y + d.dq.y * h,
      z: state.q.z + d.dq.z * h,
    },
    w: V.add(state.w, V.scale(d.dw, h)),
    mProp: state.mProp + d.dmProp * h,
    mRcs: state.mRcs + d.dmRcs * h,
    phase: state.phase,
  }
}

/** 四个 RK4 斜率按 (k1 + 2k2 + 2k3 + k4)/6 加权。 */
function weightedSum(
  k1: StateDerivative,
  k2: StateDerivative,
  k3: StateDerivative,
  k4: StateDerivative,
): StateDerivative {
  const combine = (a: number, b: number, c: number, d: number) => (a + 2 * b + 2 * c + d) / 6
  const combineVec = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3 => ({
    x: combine(a.x, b.x, c.x, d.x),
    y: combine(a.y, b.y, c.y, d.y),
    z: combine(a.z, b.z, c.z, d.z),
  })

  return {
    dr: combineVec(k1.dr, k2.dr, k3.dr, k4.dr),
    dv: combineVec(k1.dv, k2.dv, k3.dv, k4.dv),
    dq: {
      w: combine(k1.dq.w, k2.dq.w, k3.dq.w, k4.dq.w),
      x: combine(k1.dq.x, k2.dq.x, k3.dq.x, k4.dq.x),
      y: combine(k1.dq.y, k2.dq.y, k3.dq.y, k4.dq.y),
      z: combine(k1.dq.z, k2.dq.z, k3.dq.z, k4.dq.z),
    },
    dw: combineVec(k1.dw, k2.dw, k3.dw, k4.dw),
    dmProp: combine(k1.dmProp, k2.dmProp, k3.dmProp, k4.dmProp),
    dmRcs: combine(k1.dmRcs, k2.dmRcs, k3.dmRcs, k4.dmRcs),
  }
}

/**
 * 推进一个 RK4 步。
 *
 * 推进剂余量在末尾钳位到非负——燃料耗尽是合法的飞行结局（判定为失败），
 * 但负质量会让后续所有力学计算失去意义。
 */
export function rk4Step(state: VehicleState, dt: number, derive: DerivativeFn): VehicleState {
  const k1 = derive(state)
  const k2 = derive(addScaled(state, k1, dt / 2))
  const k3 = derive(addScaled(state, k2, dt / 2))
  const k4 = derive(addScaled(state, k3, dt))

  const next = addScaled(state, weightedSum(k1, k2, k3, k4), dt)

  return {
    ...next,
    q: Q.normalize(next.q),
    mProp: Math.max(0, next.mProp),
    mRcs: Math.max(0, next.mRcs),
  }
}

/**
 * 二阶龙格库塔（中点法）。
 * 供制导层的弹道预报器使用——预报只需要粗略结果，用 0.5 s 粗步长跑
 * 数百步，RK2 的开销约为 RK4 的一半，足以支撑每个制导周期的滚动优化。
 */
export function rk2Step(state: VehicleState, dt: number, derive: DerivativeFn): VehicleState {
  const k1 = derive(state)
  const k2 = derive(addScaled(state, k1, dt / 2))
  const next = addScaled(state, k2, dt)

  return {
    ...next,
    q: Q.normalize(next.q),
    mProp: Math.max(0, next.mProp),
    mRcs: Math.max(0, next.mRcs),
  }
}

/** 状态是否仍然有效。任一分量出现 NaN/Inf 都意味着仿真已经失去意义，应立即中止。 */
export function isStateFinite(state: VehicleState): boolean {
  return (
    Number.isFinite(state.t) &&
    V.isFinite(state.r) &&
    V.isFinite(state.v) &&
    Q.isFinite(state.q) &&
    V.isFinite(state.w) &&
    Number.isFinite(state.mProp) &&
    Number.isFinite(state.mRcs)
  )
}
