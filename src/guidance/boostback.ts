/**
 * 返场段制导（docs/03 第 2 节）：落点预报 + 割线法（有限差分牛顿法）反解
 * 燃烧时长与俯仰角，把迭代摊到多个制导周期上的滚动优化。
 *
 * 未知量取"剩余燃烧时长"而非"总燃烧时长"——每周期用实际状态重新求解，
 * 天然具备接收状态反馈的能力（本周期残差的变化会被下一次迭代吸收），
 * 不需要额外记录点火时刻来推算"已经烧了多久"。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, Vec3, VehicleState } from '@/types'
import { DEG, V, clamp } from '@/core/math'
import { engineIsp, engineThrust, massFlowRate } from '@/vehicle/falcon9'
import {
  attitudeFromEnuThrustDirection,
  predictImpactPoint,
  type BallisticState,
  type GuidanceContext,
} from './predictor'
import { estimateBoostbackDeltaV } from './ascent'

const ENGINE_COUNT = 3
const BURN_STEP_DT = 0.2 // s，燃烧段积分步长，比预报器 0.5s 更细——推力量级远大于阻力，步长太粗会明显偏航
const CONVERGE_THRESHOLD = 500 // m，docs/03 2.2 节收敛判据
const MAX_ITERATIONS_PER_CYCLE = 2 // docs：把迭代摊到多个制导周期
const T_BURN_MIN = 1
const T_BURN_MAX = 120
const THETA_MIN = -20 * DEG
const THETA_MAX = 110 * DEG
const DELTA_T_BURN = 0.5 // s，有限差分步长
const DELTA_THETA = 0.5 * DEG

export interface BoostbackSolution {
  /** 剩余燃烧时长 (s) */
  tBurn: number
  /** 推力俯仰角 (rad)，0 = 纯水平反推，90° = 纯竖直上抬 */
  thetaBb: number
}

/** 水平反推 + 竖直分量合成的推力方向（ENU）。 */
function thrustDirection(v: Vec3, thetaBb: number): Vec3 {
  const horizontal = V.create(v.x, v.y, 0)
  const horizontalRetro = V.length(horizontal) > 1e-6 ? V.normalize(V.negate(horizontal)) : V.create(-1, 0, 0)
  const up = V.create(0, 0, 1)
  return V.normalize(V.add(V.scale(horizontalRetro, Math.cos(thetaBb)), V.scale(up, Math.sin(thetaBb))))
}

/**
 * 燃烧 tBurn 秒（3 台机满推，方向由 thetaBb 决定）后转入无动力弹道，
 * 返回预报落点（ENU，z=0）。燃烧段用简单欧拉步（BURN_STEP_DT 已经比较细，
 * 且燃烧段远短于预报器 600s 的时间尺度，无需 RK2 的额外精度）。
 */
function predictBurnImpactPoint(
  r: Vec3,
  v: Vec3,
  mass: number,
  x: BoostbackSolution,
  ctx: GuidanceContext,
): Vec3 {
  let pos = V.clone(r)
  let vel = V.clone(v)
  let m = mass
  let remaining = Math.max(0, x.tBurn)
  const dir = thrustDirection(v, x.thetaBb)

  while (remaining > 0) {
    if (m <= ctx.config.dryMass) break // 燃料已耗尽：候选解本身不可行，交给残差把牛顿迭代拉回可行区间

    const dt = Math.min(BURN_STEP_DT, remaining)
    const altitude = Math.max(0, pos.z)
    const pressure = ctx.env.atmosphere(altitude).pressure
    const thrust = ENGINE_COUNT * engineThrust(pressure, ctx.config.thrustScale)
    const isp = engineIsp(pressure)
    const g = ctx.env.gravityMagnitude(altitude)
    const speed = V.length(vel)
    const dragMag = ctx.env.dragAcceleration(altitude, speed, m)
    const dragAccel = speed > 1e-6 ? V.scale(V.normalize(vel), -dragMag) : V.zero()
    const accel = V.add(V.add(V.scale(dir, thrust / m), V.create(0, 0, -g)), dragAccel)

    vel = V.add(vel, V.scale(accel, dt))
    pos = V.add(pos, V.scale(vel, dt))
    m = Math.max(m - massFlowRate(thrust, isp) * dt, ctx.config.dryMass)
    remaining -= dt
  }

  const ballistic: BallisticState = { t: 0, position: pos, velocity: vel, mass: m }
  return predictImpactPoint(ballistic, ctx.env).point
}

interface Vec2 {
  x: number
  y: number
}

function magnitude2(a: Vec2): number {
  return Math.hypot(a.x, a.y)
}

/**
 * 一次有限差分牛顿迭代：J 由 t_burn、θ_bb 各自扰动一次的前向差分近似，
 * 解 2×2 线性方程组 J·dx = -F 得到本次迭代的步进。这就是 docs 所说的
 * "割线法"——用差分代替解析雅可比，换取实现简单，代价是多算两次落点预报。
 */
function newtonStep(
  x: BoostbackSolution,
  r: Vec3,
  v: Vec3,
  mass: number,
  ctx: GuidanceContext,
): { next: BoostbackSolution; residual: number } {
  const f0 = predictBurnImpactPoint(r, v, mass, x, ctx)
  const f1 = predictBurnImpactPoint(r, v, mass, { tBurn: x.tBurn + DELTA_T_BURN, thetaBb: x.thetaBb }, ctx)
  const f2 = predictBurnImpactPoint(r, v, mass, { tBurn: x.tBurn, thetaBb: x.thetaBb + DELTA_THETA }, ctx)

  const residual = magnitude2(f0)
  if (residual < CONVERGE_THRESHOLD) return { next: x, residual }

  // J = [[dFx/dTBurn, dFx/dTheta], [dFy/dTBurn, dFy/dTheta]]
  const j11 = (f1.x - f0.x) / DELTA_T_BURN
  const j21 = (f1.y - f0.y) / DELTA_T_BURN
  const j12 = (f2.x - f0.x) / DELTA_THETA
  const j22 = (f2.y - f0.y) / DELTA_THETA

  const det = j11 * j22 - j12 * j21
  // 相对条件数判据：两个扰动方向对落点的影响接近线性相关时，j11·j22 与
  // j12·j21 这两个交叉项会几乎抵消，绝对值判据（|det|<eps）在这种情况下
  // 完全失效——行列式本身可能远大于 1e-9，但矩阵求逆得到的步长会被这个
  // "虚假"的非零 det 放大到失控，落点预报因步长过大反而更粗糙、又把下一次
  // 差分导数带偏，陷入原地振荡（实测现象）。改用相对量级比较两个交叉项。
  //
  // 这种病态不是偶然：thrustDirection 把推力方向限制在"当前水平反推方向、
  // 竖直上抬方向"张成的固定平面内，t_burn 与 θ_bb 对落点的一阶影响因此
  // 天然趋于共线（同一水平方向上的不同幅值），2×2 解算本身就先天弱条件。
  // 这时退化为 1D：只用灵敏度更大的那个分量（通常是 t_burn，物理上它主管
  // 航程）去消解幅值更大的残差分量，比强行求解一个数值上不可信的 2×2
  // 系统更稳健——真实航程误差本来就主要靠燃烧时长收敛，俯仰角更多是
  // 微调，与文档"割线法"的工程精神一致。
  const crossScale = Math.max(Math.abs(j11 * j22), Math.abs(j12 * j21), 1e-6)
  let dTBurn: number
  let dTheta: number
  if (!Number.isFinite(det) || Math.abs(det) < 1e-3 * crossScale) {
    const useX = Math.abs(f0.x) >= Math.abs(f0.y)
    const sensitivity = useX ? j11 : j21
    dTBurn = Math.abs(sensitivity) > 1e-6 ? -(useX ? f0.x : f0.y) / sensitivity : 0
    dTheta = 0
  } else {
    // dx = -J⁻¹ F0
    const invJ11 = j22 / det
    const invJ12 = -j12 / det
    const invJ21 = -j21 / det
    const invJ22 = j11 / det
    dTBurn = -(invJ11 * f0.x + invJ12 * f0.y)
    dTheta = -(invJ21 * f0.x + invJ22 * f0.y)
  }

  // 步长阻尼：有限差分雅可比只在扰动尺度内局部可信，未加阻尼的牛顿步在
  // 病态方向上可能一步跳出可信范围，反而让下一周期的差分导数更不可靠。
  // 限幅到"每周期最多变化这么多"是标准的信赖域式保守做法。
  dTBurn = clamp(dTBurn, -20, 20)
  dTheta = clamp(dTheta, -20 * DEG, 20 * DEG)

  const next: BoostbackSolution = {
    tBurn: clamp(x.tBurn + dTBurn, T_BURN_MIN, T_BURN_MAX),
    thetaBb: clamp(x.thetaBb + dTheta, THETA_MIN, THETA_MAX),
  }
  if (!Number.isFinite(next.tBurn) || !Number.isFinite(next.thetaBb)) {
    return { next: x, residual }
  }
  return { next, residual }
}

export interface BoostbackGuidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
}

export function createBoostbackGuidance(ctx: GuidanceContext): BoostbackGuidance {
  let solution: BoostbackSolution | null = null
  let lastT: number | null = null

  function initialGuess(derived: DerivedState): BoostbackSolution {
    const deltaV = estimateBoostbackDeltaV(derived, ctx.config.recoveryMode)
    const perEngineThrust = engineThrust(0, ctx.config.thrustScale) // 高空段用真空推力近似
    const thrust = ENGINE_COUNT * perEngineThrust
    const tBurn = clamp((derived.mass * deltaV) / Math.max(thrust, 1), T_BURN_MIN, T_BURN_MAX)
    return { tBurn, thetaBb: 20 * DEG }
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const r = derived.enuPosition
    const v = derived.enuVelocity
    const mass = derived.mass

    if (solution === null) solution = initialGuess(derived)

    // 剩余燃烧时长要随真实流逝的时间倒数——牛顿迭代只负责在此基础上根据
    // 最新状态修正估计值，不然一旦残差收敛、newtonStep 提前退出，
    // tBurn 会永远停在收敛时的取值，"燃烧完成"这个条件就永远等不到。
    if (lastT !== null) {
      const elapsed = Math.max(0, state.t - lastT)
      solution = { tBurn: Math.max(0, solution.tBurn - elapsed), thetaBb: solution.thetaBb }
    }
    lastT = state.t

    let residual = Number.NaN
    let iterations = 0
    for (let i = 0; i < MAX_ITERATIONS_PER_CYCLE; i++) {
      const step = newtonStep(solution, r, v, mass, ctx)
      residual = step.residual
      iterations++
      if (step.next === solution) break // 已收敛或雅可比奇异，本周期到此为止
      solution = step.next
    }

    const burnComplete = solution.tBurn <= T_BURN_MIN + 1e-6 && residual < CONVERGE_THRESHOLD
    const dir = thrustDirection(v, solution.thetaBb)
    const throttle = burnComplete ? 0 : 1.0
    const qCmd = attitudeFromEnuThrustDirection(dir, ctx.targetSite, state.t, ctx.frames)

    const converged = residual < CONVERGE_THRESHOLD
    const reason = burnComplete
      ? `返场燃烧完成，落点误差 ${residual.toFixed(0)}m，转入滑行`
      : `θ_bb=${(solution.thetaBb * (180 / Math.PI)).toFixed(1)}°，剩余燃烧 ${solution.tBurn.toFixed(
          1,
        )}s，落点误差 ${residual.toFixed(0)}m（${converged ? '已收敛' : '迭代中'}）`

    const debug: GuidanceDebug = {
      tGo: NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin: NaN,
      impactPointError: residual,
      saturated: [],
      iterations,
      reason,
    }

    return {
      phase: 'BOOSTBACK',
      aCmd: V.zero(),
      qCmd,
      engineCount: burnComplete ? 0 : 3,
      throttle,
      debug,
    }
  }

  return { compute }
}
