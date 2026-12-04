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
import { engineIsp, engineThrust, massFlowRate, vehicleSpec } from '@/vehicle/spec'
import { attitudeFromEnuThrustDirection, ballisticReferenceElevation, type BallisticState, type GuidanceContext } from './predictor'
import { estimateBoostbackDeltaV } from './ascent'
import { catchDivertPoint } from './catchLanding'
import {
  predictEntryInterfaceState,
  predictImpactPointFromEntryInterface,
  predictImpactPointThroughEntryBurn,
  solveEntryBurnDuration,
} from './entry'

const BURN_STEP_DT = 0.2 // s，燃烧段积分步长，比预报器 0.5s 更细——推力量级远大于阻力，步长太粗会明显偏航
const CONVERGE_THRESHOLD = 500 // m，docs/03 2.2 节收敛判据
const MAX_ITERATIONS_PER_CYCLE = 2 // docs：把迭代摊到多个制导周期
// 燃烧末段（临近关机）落点对 t_burn 的敏感度极高——目标点越远、后续滑行
// 弧线越长，燃烧时长上哪怕零点几秒的差异都会被几百秒的无动力弹道放大成
// 上千米的落点误差（实测：临近收敛时 dFx/dTBurn 量级可达 2~3 万 m/s）。
// 下限若取得比"真正需要的收敛精度"粗，牛顿迭代算出的解会被这个下限
// 强行夹到比真解偏大，夹出来的偏差经长时间滑行放大后又超过收敛阈值，
// 于是 burnComplete 永远等不到"残差小"和"烧完了"同时成立，主机永远不
// 关机（实测复现：曾经的下限 1s 导致收尾阶段反复夹到地板、落点误差
// 单调飙升到数十万米，直至燃料耗尽）。下限取到与燃烧段积分步长
// BURN_STEP_DT 同量级即可——比这更短的时长本来就无法被内部积分分辨。
const T_BURN_MIN = BURN_STEP_DT
const T_BURN_MAX = 120
const THETA_MIN = -20 * DEG
const THETA_MAX = 110 * DEG
// 方位角修正量的界——见 thrustDirection 注释。±60° 留出足够裕度去纠正
// "发射场与着陆区不共线"带来的横程偏差（docs/01：LZ-1 相对 LC-39A 约
// 14.8km 的横向偏移，相对上百公里的返场航程，几何上所需修正角远小于此），
// 同时不至于让水平分量转到与目标方向背离超过 60° 这种不合理的姿态。
const PSI_MIN = -60 * DEG
const PSI_MAX = 60 * DEG
const DELTA_T_BURN = 0.5 // s，有限差分步长
const DELTA_THETA = 0.5 * DEG
const DELTA_PSI = 0.5 * DEG
// Levenberg-Marquardt 阻尼系数（相对量级）。3 未知量解 2 维残差天生欠定，
// 阻尼最小二乘用 J·Jᵀ 的伪逆求最小范数步——即用"三个控制量整体变化量
// 最小"的隐式目标定死多出来的那一个自由度，工程含义近似"用最省的姿态
// 调整量收敛"。相对量级取值见 newtonStep 注释。
const LM_DAMPING_RELATIVE = 1e-3

export interface BoostbackSolution {
  /** 剩余燃烧时长 (s) */
  tBurn: number
  /** 推力俯仰角 (rad)，0 = 纯水平反推，90° = 纯竖直上抬 */
  thetaBb: number
  /** 水平方向相对"位置指向目标"的方位角修正量 (rad)，见 thrustDirection 注释 */
  psiBb: number
}

/**
 * 水平指向目标（再叠加方位角修正）+ 竖直分量合成的推力方向（ENU）。
 *
 * 水平参考方向取"当前位置指向目标"（ENU 原点即目标着陆点，见 predictor.ts），
 * 而非"当前速度的反方向"。两者在燃烧刚开始时几乎重合，但返场燃烧的物理
 * 目标本来就是把水平速度烧到零再反向——水平速度必然穿越零点。若以速度
 * 反方向为准，穿越零点的瞬间该方向会瞬间反转 180°：上一制导周期还在
 * 朝东烧，下一周期测得速度已过零点，方向瞬间变成朝西烧。这个跳变发生在
 * predictBurnImpactPoint 内部——它在预测开始时把方向冻结为一个常量贯穿
 * 整个 tBurn，一旦相邻两个制导周期取到的"冻结方向"接近相反，落点预报会
 * 在两个几乎对跖的解之间来回跳动，牛顿迭代的有限差分雅可比也随之失真，
 * 表现为 tBurn 在下限与若干秒之间反复横跳、落点误差从几十米炸到十万米量级
 * （实测复现，见 boostback.test.ts 的爬升工况用例）。
 *
 * 而"指向目标"这个参考方向在整个燃烧过程中连续变化、不会绕过奇点——
 * 位置不会像速度那样在燃烧中段穿越零点（除非已经飞过目标正上方，
 * 那时燃烧应早已由 burnComplete 收尾）。
 *
 * psiBb 把这个参考方向绕竖直轴（up）再转过一个角度，补上横程（垂直于
 * "位置→目标"连线方向）的控制权能：原实现只有 tBurn（沿该连线烧多久）
 * 与 thetaBb（该连线与竖直方向张成的平面内抬多高）两个自由度，二者都
 * 无法产生垂直于这个固定平面的速度分量，横程误差在结构上不可控——发射场
 * LC-39A 与着陆区 LZ-1 本不共线（core/constants.ts SITES），这个横向
 * 偏差必然存在，不是极端工况。psiBb 同样只依赖位置（r 水平分量与 up 轴
 * 的叉乘给出水平面内的侧向基向量），不引入速度作参考，因此不会重蹈上面
 * 提到的"穿越零点瞬间反转"的问题。
 */
function thrustDirection(r: Vec3, thetaBb: number, psiBb: number): Vec3 {
  const horizontal = V.create(r.x, r.y, 0)
  const boresight = V.length(horizontal) > 1e-6 ? V.normalize(V.negate(horizontal)) : V.create(-1, 0, 0)
  const up = V.create(0, 0, 1)
  const sideways = V.cross(up, boresight) // 水平面内垂直于 boresight 的单位矢量
  const horizontalDir = V.add(V.scale(boresight, Math.cos(psiBb)), V.scale(sideways, Math.sin(psiBb)))
  return V.normalize(V.add(V.scale(horizontalDir, Math.cos(thetaBb)), V.scale(up, Math.sin(thetaBb))))
}

/**
 * 燃烧 tBurn 秒（3 台机满推，方向由 thetaBb 决定），返回燃烧结束时的弹道状态。
 * 燃烧段用简单欧拉步（BURN_STEP_DT 已经比较细，且燃烧段远短于预报器 600s 的
 * 时间尺度，无需 RK2 的额外精度）。
 */
function simulateBoostbackBurn(
  r: Vec3,
  v: Vec3,
  mass: number,
  x: BoostbackSolution,
  ctx: GuidanceContext,
): BallisticState {
  const spec = vehicleSpec(ctx.config.vehicle)
  const dryMass = ctx.config.dryMass
  const thrustScale = ctx.config.thrustScale
  const engineCount = spec.engineUsage.boostback
  const env = ctx.env
  const referenceElevation = ballisticReferenceElevation(ctx.targetSite)
  let px = r.x
  let py = r.y
  let pz = r.z
  let vx = v.x
  let vy = v.y
  let vz = v.z
  let m = mass
  let remaining = x.tBurn > 0 ? x.tBurn : 0
  const dir = thrustDirection(r, x.thetaBb, x.psiBb)
  const dx = dir.x
  const dy = dir.y
  const dz = dir.z

  while (remaining > 0) {
    if (m <= dryMass) break // 燃料已耗尽：候选解本身不可行，交给残差把牛顿迭代拉回可行区间

    const dt = remaining < BURN_STEP_DT ? remaining : BURN_STEP_DT
    const altitude = Math.max(0, pz + referenceElevation)
    const pressure = env.atmosphere(altitude).pressure
    const thrust = engineCount * engineThrust(spec, pressure, thrustScale)
    const isp = engineIsp(spec, pressure)
    const g = env.gravityMagnitude(altitude)
    const w = env.wind(altitude)
    const vax = vx - w.x
    const vay = vy - w.y
    const vaz = vz - w.z
    const airSpeed = Math.sqrt(vax * vax + vay * vay + vaz * vaz)
    const dragMag = env.dragAcceleration(altitude, airSpeed, m)
    let dax = 0
    let day = 0
    let daz = 0
    if (airSpeed > 1e-6) {
      const negDrag = -dragMag
      dax = (vax / airSpeed) * negDrag
      day = (vay / airSpeed) * negDrag
      daz = (vaz / airSpeed) * negDrag
    }
    const aThrust = thrust / m
    vx += (dx * aThrust + dax) * dt
    vy += (dy * aThrust + day) * dt
    vz += (dz * aThrust - g + daz) * dt
    px += vx * dt
    py += vy * dt
    pz += vz * dt
    const mNext = m - massFlowRate(thrust, isp) * dt
    m = mNext > dryMass ? mNext : dryMass
    remaining -= dt
  }

  return { t: 0, position: { x: px, y: py, z: pz }, velocity: { x: vx, y: vy, z: vz }, mass: m }
}

/**
 * 返场目标函数：燃烧 tBurn 秒后的预报落点相对瞄准点的偏差（ENU，z=0）。瞄准点是
 * ENU 原点，塔臂捕获则是塔外侧的偏置点（与气动下降段、着陆段同一个点）。
 *
 * 落点预报把途中的再入减速燃烧算进去（见 predictImpactPointThroughEntryBurn）。
 * 曾经这里瞄的是纯弹道落点，逐阶段误差预算实测这一处未建模项独占 **+1475 m**
 * （ENTRY_BURN 入口 716m → AERO_DESCENT 入口 2190m），是落点误差的最大单项。
 */
function predictBurnImpactPoint(
  r: Vec3,
  v: Vec3,
  mass: number,
  x: BoostbackSolution,
  entryBurnDuration: number,
  ctx: GuidanceContext,
  precomputed?: { ballistic: BallisticState; atInterface: BallisticState | null },
): Vec3 {
  const impact =
    precomputed !== undefined
      ? predictImpactPointFromEntryInterface(precomputed.atInterface, precomputed.ballistic, entryBurnDuration, ctx)
          .point
      : predictImpactPointThroughEntryBurn(simulateBoostbackBurn(r, v, mass, x, ctx), entryBurnDuration, ctx).point
  if (ctx.config.recoveryMode !== 'TOWER_CATCH') return impact
  return V.sub(impact, catchDivertPoint(ctx.config.catchDivertOffset))
}

interface Vec2 {
  x: number
  y: number
}

function magnitude2(a: Vec2): number {
  return Math.hypot(a.x, a.y)
}

/**
 * 一次有限差分牛顿迭代：J 由 t_burn、θ_bb、ψ_bb 各自扰动一次的前向差分
 * 近似，得到 2×3 雅可比。这就是 docs 所说的"割线法"——用差分代替解析
 * 雅可比，换取实现简单，代价是多算三次落点预报。
 *
 * 3 个未知量解 2 维残差是欠定问题（解不唯一），用阻尼最小二乘
 * （Levenberg-Marquardt）求 J·Jᵀ 的（阻尼）逆，取 dx = Jᵀ·(J·Jᵀ+λI)⁻¹·(-F0)——
 * 这是"整体步长范数最小"的解，多出来的自由度被这个隐式目标自动定死，
 * 不需要像原先 2×2 版本那样在雅可比病态时手动切换到 1D 退化分支：阻尼项
 * λ 本身就会在病态方向（J·Jᵀ 接近奇异，即三个控制量对落点的影响接近
 * 线性相关）上自动收缩那个方向的步长，行为上是原退化处理的自然推广，
 * 而不是新增一条独立逻辑。
 */
function newtonStep(
  x: BoostbackSolution,
  r: Vec3,
  v: Vec3,
  mass: number,
  entryBurnDuration: number,
  ctx: GuidanceContext,
  precomputed?: { ballistic: BallisticState; atInterface: BallisticState | null },
): { next: BoostbackSolution; residual: number; offset: Vec3 } {
  const f0 = predictBurnImpactPoint(r, v, mass, x, entryBurnDuration, ctx, precomputed)
  const residual = magnitude2(f0)
  if (residual < CONVERGE_THRESHOLD) return { next: x, residual, offset: f0 }

  const f1 = predictBurnImpactPoint(r, v, mass, { ...x, tBurn: x.tBurn + DELTA_T_BURN }, entryBurnDuration, ctx)
  const f2 = predictBurnImpactPoint(r, v, mass, { ...x, thetaBb: x.thetaBb + DELTA_THETA }, entryBurnDuration, ctx)
  const f3 = predictBurnImpactPoint(r, v, mass, { ...x, psiBb: x.psiBb + DELTA_PSI }, entryBurnDuration, ctx)

  // J = [[dFx/dTBurn, dFx/dTheta, dFx/dPsi], [dFy/dTBurn, dFy/dTheta, dFy/dPsi]]
  const j11 = (f1.x - f0.x) / DELTA_T_BURN
  const j21 = (f1.y - f0.y) / DELTA_T_BURN
  const j12 = (f2.x - f0.x) / DELTA_THETA
  const j22 = (f2.y - f0.y) / DELTA_THETA
  const j13 = (f3.x - f0.x) / DELTA_PSI
  const j23 = (f3.y - f0.y) / DELTA_PSI

  // M = J·Jᵀ（2×2）：J 的两行分别是 dFx、dFy 对三个未知量的敏感度，M 的
  // 病态程度直接反映这两行是否退化成近似线性相关（正是旧实现的病根）。
  const m11 = j11 * j11 + j12 * j12 + j13 * j13
  const m12 = j11 * j21 + j12 * j22 + j13 * j23
  const m22 = j21 * j21 + j22 * j22 + j23 * j23

  // 阻尼取 M 对角量级的相对比例，而不是绝对常数：M 的量级随 dF/dTBurn 这类
  // 天然很大的敏感度（doc 注释：临近收敛时可达 2~3 万 m/s 量级）剧烈变化，
  // 绝对阻尼要么在正常工况下形同虚设、要么在病态工况下矫枉过正。
  const lambda = LM_DAMPING_RELATIVE * (m11 + m22) + 1e-9
  const a11 = m11 + lambda
  const a22 = m22 + lambda
  const a12 = m12
  const det = a11 * a22 - a12 * a12

  let dTBurn = 0
  let dTheta = 0
  let dPsi = 0
  if (Number.isFinite(det) && Math.abs(det) > 1e-12) {
    const rhsX = -f0.x
    const rhsY = -f0.y
    // y = (J·Jᵀ+λI)⁻¹·(-F0)
    const y1 = (a22 * rhsX - a12 * rhsY) / det
    const y2 = (a11 * rhsY - a12 * rhsX) / det
    // dx = Jᵀ·y
    dTBurn = j11 * y1 + j21 * y2
    dTheta = j12 * y1 + j22 * y2
    dPsi = j13 * y1 + j23 * y2
  }

  // 步长阻尼：有限差分雅可比只在扰动尺度内局部可信，未加限幅的步在病态
  // 方向上可能一步跳出可信范围，反而让下一周期的差分导数更不可靠。
  // 限幅到"每周期最多变化这么多"是标准的信赖域式保守做法。
  dTBurn = clamp(dTBurn, -20, 20)
  dTheta = clamp(dTheta, -20 * DEG, 20 * DEG)
  dPsi = clamp(dPsi, -20 * DEG, 20 * DEG)

  const next: BoostbackSolution = {
    tBurn: clamp(x.tBurn + dTBurn, T_BURN_MIN, T_BURN_MAX),
    thetaBb: clamp(x.thetaBb + dTheta, THETA_MIN, THETA_MAX),
    psiBb: clamp(x.psiBb + dPsi, PSI_MIN, PSI_MAX),
  }
  if (!Number.isFinite(next.tBurn) || !Number.isFinite(next.thetaBb) || !Number.isFinite(next.psiBb)) {
    return { next: x, residual, offset: f0 }
  }
  return { next, residual, offset: f0 }
}

interface BoostbackSnapshot { solution: BoostbackSolution | null; lastT: number | null }

export interface BoostbackGuidance {
  exportSnapshot(): BoostbackSnapshot
  restoreSnapshot(snap: BoostbackSnapshot): void
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
}

export function createBoostbackGuidance(ctx: GuidanceContext): BoostbackGuidance {
  const spec = vehicleSpec(ctx.config.vehicle)
  let solution: BoostbackSolution | null = null
  let lastT: number | null = null

  function initialGuess(derived: DerivedState): BoostbackSolution {
    const deltaV = estimateBoostbackDeltaV(derived, ctx.config.recoveryMode)
    const perEngineThrust = engineThrust(spec, 0, ctx.config.thrustScale) // 高空段用真空推力近似
    const thrust = spec.engineUsage.boostback * perEngineThrust
    const tBurn = clamp((derived.mass * deltaV) / Math.max(thrust, 1), T_BURN_MIN, T_BURN_MAX)
    // psiBb 从 0 起步——初值先假设水平方向就直冲目标，横程修正完全交给
    // 牛顿迭代按残差反解，不预先猜测偏向哪一侧。
    return { tBurn, thetaBb: 20 * DEG, psiBb: 0 }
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
      solution = { ...solution, tBurn: Math.max(0, solution.tBurn - elapsed) }
    }
    lastT = state.t

    // 再入燃烧时长每周期解一次并在本周期内冻结（理由见
    // predictImpactPointThroughEntryBurn 注释：省八倍成本，且避免二分容差
    // 的台阶跳变污染有限差分雅可比）。用本周期起始解跑出的弹道来解算，
    // 相当于把"解燃烧时长"与"解返场控制量"拆成跨周期的不动点迭代——
    // 返场解收敛时这一项自然也收敛。
    const ballistic0 = simulateBoostbackBurn(r, v, mass, solution, ctx)
    const atInterface = predictEntryInterfaceState(ballistic0, ctx, {
      dt: 0.5,
    })
    const entryBurnDuration =
      atInterface === null
        ? 0
        : solveEntryBurnDuration(atInterface.position, atInterface.velocity, atInterface.mass, ctx).tBurn

    let residual = Number.NaN
    let offset = V.zero()
    let iterations = 0
    for (let i = 0; i < MAX_ITERATIONS_PER_CYCLE; i++) {
      const precomputed = i === 0 ? { ballistic: ballistic0, atInterface } : undefined
      const step = newtonStep(solution, r, v, mass, entryBurnDuration, ctx, precomputed)
      residual = step.residual
      offset = step.offset
      iterations++
      if (step.next === solution) break // 已收敛或雅可比奇异，本周期到此为止
      solution = step.next
    }

    // 关机判据只看"还需不需要继续烧"，**不再合取残差**。
    //
    // ⚠️ 这里曾经是 `tBurn 触底 && residual < 500`，两个条件缺一不可。看起来稳妥，
    // 实际上把关机变成了一场**竞赛**——两个量在燃烧末段都在动：
    //   · `tBurn` 单调递减到 `T_BURN_MIN` 后被下限钉死，从此不再提供信息；
    //   · `residual` 在继续燃烧中**本来就会爬升**（烧过了最优点就是会越过头）。
    // 于是关不关得成，取决于"tBurn 先触底"还是"residual 先越过 500"。实测
    // 地面风 4.5 m/s 时残差爬到 456 时 tBurn 先触底、正常关机；仅仅提高到
    // 5 m/s，残差抢先越过阈值，合取从此**永远不可能成立**，而箭体没有第二个
    // 出口——节流恒为 1.0，一路烧到装配层的燃料闸（多烧 6 t），下游 entry 与
    // landing 被饿死，落点 125 km、坠毁 −195 m/s。
    //
    // 更要命的是这期间牛顿迭代的表现：`tBurn` 已被钉死、改不动，它只能把
    // θ_bb 与 ψ_bb 推到边界（−20° / +60°）去追一个够不到的残差，姿态因此完全
    // 跑偏，残差反而线性飙升到 127 km。**求解器本身没有发散**——同一次飞行
    // T+154 时残差已经收敛到 19 m，是这条判据把它逼到了边界上。
    //
    // `tBurn <= T_BURN_MIN` 的语义就是求解器在说"再烧零点几秒即可，或者根本
    // 不用再烧"。此刻继续燃烧只会离解更远（上面的残差爬升就是证据），停火
    // 至少保住下游预算。装配层的燃料闸保留，作为兜底而非主判据。
    //
    // ⚠️ 不要把残差判据挪回来当**唯一**条件——那是另一个已经修过的错误：
    // 残差小只说明"存在一个能命中的解"，不说明"这个解已经执行完了"，
    // 求解器给的是"再烧 t_burn 秒即可命中"，t_burn 还没烧掉时残差就已经小了
    // （详见 sim/simulation.ts `boostbackConverged` 的注释）。两个方向都错过，
    // 正确的量是且只是 `tBurn`。
    const burnComplete = solution.tBurn <= T_BURN_MIN + 1e-6
    const dir = thrustDirection(r, solution.thetaBb, solution.psiBb)
    const throttle = burnComplete ? 0 : 1.0
    const qCmd = attitudeFromEnuThrustDirection(dir, ctx.targetSite, state.t, ctx.frames)

    const converged = residual < CONVERGE_THRESHOLD
    const pitch = (solution.thetaBb * (180 / Math.PI)).toFixed(1)
    const yaw = (solution.psiBb * (180 / Math.PI)).toFixed(1)
    const burn = solution.tBurn.toFixed(1)
    const error = residual.toFixed(0)

    const debug: GuidanceDebug = {
      projection: {
        kind: 'impact',
        offset: ctx.config.recoveryMode === 'TOWER_CATCH'
          ? V.add(offset, catchDivertPoint(ctx.config.catchDivertOffset))
          : offset,
        converged,
      },
      tGo: NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin: NaN,
      ignitionAltitude: NaN,
      impactPointError: residual,
      saturated: [],
      iterations,
      reason: burnComplete ? `返场燃烧完成，落点误差 ${error}m，转入滑行`
        : `θ_bb=${pitch}°，ψ_bb=${yaw}°，剩余燃烧 ${burn}s，落点误差 ${error}m（${converged ? '已收敛' : '迭代中'}）`,
      reasonEn: burnComplete ? `Boostback complete, landing error ${error} m, transitioning to coast`
        : `θ_bb=${pitch}°, ψ_bb=${yaw}°, burn remaining ${burn} s, landing error ${error} m (${converged ? 'converged' : 'iterating'})`,
    }

    return {
      phase: 'BOOSTBACK',
      aCmd: V.zero(),
      qCmd,
      engineCount: burnComplete ? 0 : spec.engineUsage.boostback,
      throttle,
      debug,
    }
  }

  const exportSnapshot = () => ({ solution: structuredClone(solution), lastT })
  return {
    compute,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      solution = structuredClone(snap.solution)
      lastT = snap.lastT
    },
  }
}
