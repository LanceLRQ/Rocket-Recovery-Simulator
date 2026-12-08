/**
 * 动力下降段制导。★ 本项目算法价值的集中体现（docs/03 第 5 节）。
 *
 * 三件事按顺序耦合：
 *   1) ZEM/ZEV 最优能量制导给出无约束加速度指令，t_go 在线牛顿迭代求解
 *   2) 推力幅值 + 方向锥约束把无约束指令投影到执行机构能力范围内
 *   3) suicide burn 点火判据——一维竖直反向数值积分 + 二分法求点火高度，
 *      这是 TWR_min > 1（docs/01 第 5.1 节）导出的唯一解问题
 */

import type { DerivedState, EnvironmentModel, GuidanceCommand, GuidanceDebug, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, bisect, clamp, newtonSolve, solveQuarticReal } from '@/core/math'
import { surfaceElevationOf } from '@/core/sites'
import { engineIsp, engineThrust, massFlowRate, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'
import { attitudeFromEnuThrustDirection, ballisticSurfaceHeight, type GuidanceContext } from './predictor'
import { createSuborbitalLanding } from './suborbitalLanding'
import { CATCH_FINAL_DECEL, createCatchBurnGuidance } from './catchLanding'
import { createHoverLandingGuidance } from './hoverLanding'

// ============================================================
// 5.1 ZEM/ZEV 最优能量制导
// ============================================================

export interface ZemZevResult {
  zem: Vec3
  zev: Vec3
  aCmd: Vec3
}

/**
 * ZEM/ZEV 反馈律。r、v 为相对目标（r_f=0, v_f=0）的位置/速度，g 为重力矢量。
 * 理想环境（g=0）下，此律必须精确到达目标且末速为零——见 landing.test.ts。
 */
export function zemZevAcceleration(r: Vec3, v: Vec3, g: Vec3, tGo: number, targetVelocity?: Vec3): ZemZevResult {
  const tGo2 = tGo * tGo
  // ZEM = r_f - (r + v·tgo + ½g·tgo²)，r_f = 0
  const zem = V.negate(V.add(r, V.add(V.scale(v, tGo), V.scale(g, 0.5 * tGo2))))
  // ZEV = v_f - (v + g·tgo)
  const velocityAtTarget = V.add(v, V.scale(g, tGo))
  const zev = targetVelocity ? V.sub(targetVelocity, velocityAtTarget) : V.negate(velocityAtTarget)
  const aCmd = V.sub(V.scale(zem, 6 / tGo2), V.scale(zev, 2 / tGo))
  return { zem, zev, aCmd }
}

// ============================================================
// 5.2 t_go 在线求解
// ============================================================

/**
 * 能量代价 J(t_go) 对 t_go 的一阶、二阶导数（解析式）。
 *
 * 推导：把 ZEM(τ)=-(r+vτ+½gτ²)、ZEV(τ)=-(v+gτ) 代入
 * J(τ)=12|ZEM|²/τ³-12·ZEM·ZEV/τ²+4|ZEV|²/τ（docs/03 第 5.2 节给出的形式）
 * 展开后交叉项相消，得到简洁的封闭形式：
 *   J(τ) = 12|r|²/τ³ + 12(r·v)/τ² + 4|v|²/τ + 2(v·g) + |g|²τ
 * 对 τ 求导得 dJ/dτ = |g|² - 4|v|²/τ² - 24(r·v)/τ³ - 36|r|²/τ⁴，
 * 再求一次得到 d²J/dτ²。这里用解析导数而不是有限差分，是为了让牛顿迭代
 * 在 t_go 很小（末段）时依然稳定——差分步长在数值奇异点附近本身就不可靠。
 * dJ/dτ=0 等价于 |g|²τ⁴ - 4|v|²τ² - 24(r·v)τ - 36|r|² = 0，
 * 这正是 docs 所说的"四次方程"，可用 solveQuarticReal 交叉验证（见测试）。
 */
function costDerivative(rSq: number, rDotV: number, vSq: number, gSq: number, tau: number): number {
  const t2 = tau * tau
  const t3 = t2 * tau
  const t4 = t3 * tau
  return gSq - (4 * vSq) / t2 - (24 * rDotV) / t3 - (36 * rSq) / t4
}

function costSecondDerivative(rSq: number, rDotV: number, vSq: number, tau: number): number {
  const t3 = tau * tau * tau
  const t4 = t3 * tau
  const t5 = t4 * tau
  return (8 * vSq) / t3 + (72 * rDotV) / t4 + (144 * rSq) / t5
}

export interface TGoSolveResult {
  tGo: number
  iterations: number
  converged: boolean
}

const T_GO_MIN = 0.5
const T_GO_MAX = 60

function totalCost(rSq: number, rDotV: number, vSq: number, vDotG: number, gSq: number, tau: number): number {
  return (12 * rSq) / tau ** 3 + (12 * rDotV) / tau ** 2 + (4 * vSq) / tau + 2 * vDotG + gSq * tau
}

/**
 * 牛顿迭代求解使能量代价 J(t_go) 取极值的 t_go。
 *
 * docs/03 第 5.2 节给出的初值公式 `2·|r|/|v|` 只是一个粗略的弹道时间估计，
 * 在 dJ/dτ 这种含 1/τ⁴ 项的函数上并不总是落在牛顿法的吸引域内——当猜测值
 * 落在 τ 较大、二阶导数趋近于零的平坦区时，牛顿步长会被极小的分母放大，
 * 一步跳出定义域，钳位后又要从边界慢慢爬回来，20 次迭代内不一定能收敛
 * （实测：100 组随机状态中约 20% 发生这种情况）。
 *
 * 稳健的做法是先用 solveQuarticReal 解析求出 dJ/dτ=0 的全部实根（Ferrari 法
 * 不依赖初值，不存在发散问题），在 [0.5, 60] 内按代价 J 取最小者作为初值，
 * 这样牛顿迭代只需做最后一步抛光，两次求解方法相互印证也降低了实现出错的
 * 风险。仅当量退化到无解析根可用时才退回文档给出的启发式初值。
 */
export function solveTGo(r: Vec3, v: Vec3, g: Vec3, initialGuess?: number): TGoSolveResult {
  const rSq = V.lengthSq(r)
  const rDotV = V.dot(r, v)
  const vSq = V.lengthSq(v)
  const gSq = V.lengthSq(g)
  const vDotG = V.dot(v, g)

  let x0: number
  if (initialGuess !== undefined) {
    x0 = clamp(initialGuess, T_GO_MIN, T_GO_MAX)
  } else {
    const candidates = solveQuarticReal(gSq, 0, -4 * vSq, -24 * rDotV, -36 * rSq).filter(
      (tau) => tau >= T_GO_MIN && tau <= T_GO_MAX,
    )
    if (candidates.length > 0) {
      x0 = candidates.reduce((best, tau) =>
        totalCost(rSq, rDotV, vSq, vDotG, gSq, tau) < totalCost(rSq, rDotV, vSq, vDotG, gSq, best) ? tau : best,
      )
    } else {
      const speed = V.length(v)
      x0 = clamp(speed > 1e-6 ? (2 * V.length(r)) / speed : T_GO_MIN, T_GO_MIN, T_GO_MAX)
    }
  }

  const result = newtonSolve(
    (tau) => costDerivative(rSq, rDotV, vSq, gSq, tau),
    (tau) => costSecondDerivative(rSq, rDotV, vSq, tau),
    x0,
    { min: T_GO_MIN, max: T_GO_MAX, tol: 1e-6, maxIter: 20 },
  )
  return { tGo: result.root, iterations: result.iterations, converged: result.converged }
}

// ============================================================
// 5.3 推力约束处理
// ============================================================

export interface ThrustConstraintInput {
  aCmd: Vec3
  mass: number
  minThrust: number
  maxThrust: number
  coneHalfAngleRad: number
}

export interface ThrustConstraintResult {
  aCmd: Vec3
  thrust: number
  saturated: string[]
}

/**
 * 推力方向锥半角（docs/03 5.3 节）。四处消费者必须同源：`applyThrustConstraints`
 * 的实际约束、终端模式与 ZEM/ZEV 闸门的横向配额、以及点火判据的推力折减
 * （`IGNITION_DECISION_THRUST_DERATE`）。任何一处单独漂移，都会让"决策时假设的
 * 可用竖直推力"与"执行时真正拿到的"对不上——docs/06 链 3 记的就是这类不自洽。
 */
const THRUST_CONE_HALF_ANGLE = 20 * DEG

export interface LateralGateInput {
  /** ZEM/ZEV 原始指令，竖直分量原样透传 */
  aCmd: Vec3
  /** 相对目标的 ENU 位置（目标在原点） */
  r: Vec3
  /** ENU 速度 */
  v: Vec3
  tGo: number
  /** 当前构型满推力可给出的加速度幅值 (m/s²) */
  maxAccelAvail: number
  coneHalfAngleRad: number
  /** 可选：待抵消的横向扰动加速度（如横风气动加速度），优先与刹车项一并分配预算 */
  disturbanceLat?: { x: number; y: number }
  /** 网捕三机段保留横向归中指令的合力方向。 */
  trackHandoff?: boolean
}

export interface LateralGateResult {
  aCmd: Vec3
  /** 横向需求是否超出可用权能而被削减 */
  gated: boolean
}

/**
 * ZEM/ZEV 横向可行性闸门：竖直是硬约束，横向只能拿剩下的；横向内部再按
 * **先刹车、后追点**的优先级分配。
 *
 * 动机（实测复现，RTLS 全流程）：`applyThrustConstraints` 只约束方向锥角度与
 * 合成幅值，两者都不区分"这份推力花在竖直还是横向"。落点误差没收敛时 ZEM/ZEV
 * 的横向分量会长期顶格，幅值钳位再把整条指令**等比缩小**——被稀释的不只是
 * 横向，连竖直分量也一起缩了。实测 `IGNITION_MARGIN_RESERVE=-50` 的工况：竖直
 * 方向其实已经软着陆到 h=0/vv=-1 m/s，但 ZEM/ZEV 一路把横向速度累到 67 m/s，
 * 箭体横着蹭过地面没触发触地判据，随后 1 台机节流下限 TWR≈1.01 又把它托起来。
 *
 * 这个"追一个追不到的目标、把自己甩出去"的模式，根源是 ZEM/ZEV 把两件优先级
 * 完全不同的事塞进了同一个矢量。把它拆开（横向重力为零时是**精确恒等式**，
 * 不是近似）：
 *
 *   a_lat = −6·r_lat/t²  −  4·v_lat/t
 *           ╰─ 追点项 ─╯    ╰─ 刹车项 ─╯
 *
 * ⚠️ 不要凭直觉按 `6·ZEM/t²` 和 `−2·ZEV/t` 去拆。后者展开是 `+2·v_lat/t`，
 * 方向**顺着**速度，根本不是刹车项；真正的 `−4·v_lat/t` 要把 ZEM 项里含
 * `v·t` 的那部分合并进来才出现。按错误的拆法做优先级分配会把油门优先喂给
 * 加速项，正好放大上面那个失效模式。
 *
 * 分配规则：横向预算先满足刹车项，剩下的才给追点项。这样横向速度越大、刹车
 * 项越大、留给追点的越少——自带负反馈，横向速度不会再跑飞。权能充裕时两项
 * 都原样通过，退化成原始 ZEM/ZEV，不影响它本来的最优性。
 *
 * 剩余量用标量差 `cap − |刹车|` 而不是矢量作差：两项方向不一致时这偏保守
 * （三角不等式），但保守的方向是"少追一点点"，代价远小于"甩出去"。
 */
export function applyLateralFeasibilityGate(input: LateralGateInput): LateralGateResult {
  const vertical = input.aCmd.z
  // 竖直分量不向上时不介入：这时 20° 方向锥本身就会把整条指令判为越界，
  // 交给 applyThrustConstraints 按既有行为处理。此处若强行按 tan 锥算，
  // 只会得到零横向 + 朝下的退化指令，反而比原行为更糟。
  if (vertical <= 0) return { aCmd: input.aCmd, gated: false }

  const capByAngle = vertical * Math.tan(input.coneHalfAngleRad)
  const capByMagnitude = Math.sqrt(Math.max(0, input.maxAccelAvail ** 2 - vertical ** 2))
  const cap = Math.min(capByAngle, capByMagnitude)

  const dx = input.disturbanceLat?.x ?? 0
  const dy = input.disturbanceLat?.y ?? 0
  const brake = V.create((-4 * input.v.x) / input.tGo - dx, (-4 * input.v.y) / input.tGo - dy, 0)
  const chase = V.create((-6 * input.r.x) / input.tGo ** 2, (-6 * input.r.y) / input.tGo ** 2, 0)

  // 若合成需求本身在可用配额 cap 内，且当前横速距物理刹车极限仍有充分裕度
  // （t_stop = |v_lat|/cap <= 0.45·t_go），直接原样通过，避免误把反向 chase 清零
  // 导致过度刹车；一旦逼近刹车极限则切回"先刹车、后追点"防止高速冲过目标。
  // 网捕三机段同时规划横向位置和交接速度，合力可执行时保留两项。
  const combined = V.add(brake, chase)
  const vLatMag = Math.hypot(input.v.x, input.v.y)
  if (V.length(combined) <= cap + 1e-9 && (input.trackHandoff || vLatMag <= 0.45 * cap * input.tGo + 1e-9)) {
    return { aCmd: V.create(combined.x, combined.y, vertical), gated: false }
  }

  const brakeClamped = V.clampMagnitude(brake, cap)
  const remaining = Math.max(0, cap - V.length(brakeClamped))
  const chaseClamped = V.clampMagnitude(chase, remaining)
  const lateral = V.add(brakeClamped, chaseClamped)

  return { aCmd: V.create(lateral.x, lateral.y, vertical), gated: true }
}

/**
 * 把 ZEM/ZEV 给出的无约束加速度指令投影到执行机构能力范围内：
 * 先做方向锥约束（docs/03 5.3 节，防止过大倾角），再做幅值钳位。
 */
export function applyThrustConstraints(input: ThrustConstraintInput): ThrustConstraintResult {
  const saturated: string[] = []
  const up: Vec3 = { x: 0, y: 0, z: 1 }

  let direction = input.aCmd
  const tiltAngle = V.angleBetween(input.aCmd, up)
  if (V.length(input.aCmd) > 1e-9 && tiltAngle > input.coneHalfAngleRad) {
    direction = V.clampToCone(input.aCmd, up, input.coneHalfAngleRad)
    saturated.push('thrust_cone')
  }

  const rawThrust = input.mass * V.length(direction)
  let thrust = rawThrust
  if (thrust > input.maxThrust) {
    thrust = input.maxThrust
    saturated.push('throttle_max')
  } else if (thrust < input.minThrust) {
    thrust = input.minThrust
    saturated.push('throttle_min')
  }

  const dirNorm = V.normalize(direction)
  const finalACmd = V.length(direction) > 1e-9 ? V.scale(dirNorm, thrust / input.mass) : V.zero()

  return { aCmd: finalACmd, thrust, saturated }
}

// ============================================================
// 5.4 ★ 点火时刻求解（Suicide Burn）
// ============================================================

export interface VerticalKinematics {
  /** 目标面净空 (m AGL)，>= 0 */
  altitude: number
  /** 预报零面的海拔 (m MSL)，缺省为海平面。 */
  surfaceElevation?: number
  /** 竖直速度，向下为正 (m/s) */
  verticalSpeed: number
  /** 当前总质量 (kg) */
  mass: number
}

export interface TouchdownPredictionOptions {
  spec: VehicleSpec
  engineCount: number
  /** 节流 [throttleMin, 1] */
  throttle: number
  dryMass: number
  thrustScale?: number
  /**
   * 积分步长 (s)，默认 0.02 s。
   *
   * 触地速度对点火高度的局部灵敏度很陡（实测约 3~4 (m/s)/m）。用 RK2 中点法
   * （而非一阶半隐式欧拉）是为了在这个步长下仍能把全程截断误差压到亚 m/s
   * 量级——一阶格式要达到同样精度需要把步长缩到 0.005 s 以下，每制导周期
   * （10 Hz，预算 100 ms）内 solveIgnitionAltitude 的二分法要跑十几次全程
   * 积分，步长每减半开销直接翻倍，二阶格式是更划算的精度换算力方式。
   */
  dt?: number
  /** 最长模拟时长 (s)，默认 90 s */
  maxTime?: number
  /**
   * 两档模式（docs/13 §7.5，超重 13 → 3）：竖直下降速度降到 `switchSpeed` 及以下后，
   * 点火台数从 `engineCount` 切到 `lowEngineCount`，节流换成 `lowThrottle`（不填则
   * 沿用 `throttle`）。不填 `stage` 即全程 `engineCount`。
   */
  stage?: { lowEngineCount: number; switchSpeed: number; lowThrottle?: number }
}

/**
 * 一维竖直数值积分：假设从给定状态立刻按给定节流点火，预测触地时的残余速度
 * （向下为正）。
 *
 * 关键的数值处理：一旦减速到 v ≤ 0（还没落地就已经停住甚至开始反向爬升），
 * 立即停止积分并返回 `-sqrt(2·g·h_remaining)`——把"还剩多少高度没有用上"折算成
 * 一个等效的负速度量纲。这不是任意选择：TWR_min > 1（docs/01 第 5.1 节）保证
 * 恒定满油门下这种状态只会继续加速爬升、几乎不可能在合理时间内回落，若真的让
 * 积分继续跑到燃料耗尽会得到一个不连续的"要么有限、要么 +∞"阶跃边界，
 * 使触地速度作为候选点火高度的函数失去单调性、也无法与 bisect 配合定位
 * "恰好触地速度为零"的临界高度。用这个折算量代替后，函数在临界点两侧都连续
 * 过零，"点火过早"表现为负值、"点火过晚"表现为正值，与 docs/02 描述的
 * "由正穿零即点火时刻"完全对应。
 */
export function predictTouchdownVelocity(
  initial: VerticalKinematics,
  env: EnvironmentModel,
  opts: TouchdownPredictionOptions,
): number {
  const dt = opts.dt ?? 0.02
  const maxTime = opts.maxTime ?? 90
  const thrustScale = opts.thrustScale ?? 1.0
  const surfaceElevation = initial.surfaceElevation ?? 0

  let h = initial.altitude
  let v = initial.verticalSpeed
  let m = initial.mass
  let t = 0

  if (h <= 0) return Math.max(v, 0)

  // 入口就已经 v ≤ 0（已在上升，本函数"向下为正"约定）：这不是
  // solveIgnitionAltitude/selectEngineCount 会遇到的情况——那两处的入口 v
  // 恒为自由下坠积累出的正值。会走到这里，只可能是 solveTerminalThrottle
  // 拿箭体的真实实时状态重新求解油门时，箭体已经被打过了 v=0（控制律已经
  // 失手）。下面"积分途中穿越 v=0"用的负值折算（见本函数下方大段注释）
  // 物理含义是"还剩多少尚未用上的减速距离"，前提是从一个真实下坠的状态
  // 出发；入口就已经在上升，没有"尚未用上的距离"可言，minLandingTWR>1
  // （docs/01 §5.1）保证只要还在烧机（throttle≥throttleMin），净加速度
  // 恒为向上，不会再回落，直到燃料耗尽——如实返回与"燃料耗尽"同一个哨兵
  // 值 +∞，不能借用折算量报出一个"尚有余量"的假象。实测正是这个假象让
  // solveTerminalThrottle 判断"还能救"、继续下调节流，放任箭体一路爬到
  // 数万米高空耗光燃料再自由落体砸毁（900 m/s 入口闭环仿真复现）。
  if (v <= 0) return Number.POSITIVE_INFINITY

  const spec = opts.spec
  const dryMass = opts.dryMass
  const stage = opts.stage
  const baseCount = opts.engineCount
  const baseThrottle = opts.throttle
  const halfDt = dt / 2

  while (t < maxTime) {
    if (m <= dryMass) return Number.POSITIVE_INFINITY

    // RK2（中点法）内联展开，消除每步临时对象分配与冗余环境查询，浮点顺序与原实现逐位一致
    const h1 = (h > 0 ? h : 0) + surfaceElevation
    const p1 = env.atmosphere(h1).pressure
    const low1 = stage !== undefined && v <= stage.switchSpeed ? stage : undefined
    const ec1 = low1 !== undefined ? low1.lowEngineCount : baseCount
    const thr1 = low1?.lowThrottle ?? baseThrottle
    const T1 = ec1 * engineThrust(spec, p1, thrustScale) * thr1
    const isp1 = engineIsp(spec, p1)
    const g1 = env.gravityMagnitude(h1)
    const drag1 = env.dragAcceleration(h1, v >= 0 ? v : -v, m)
    const a1 = -T1 / m + g1 + (v >= 0 ? -drag1 : drag1)

    const vMid = v + a1 * halfDt
    const hMid = h - v * halfDt
    const mMid = m - massFlowRate(T1, isp1) * halfDt

    const h2 = (hMid > 0 ? hMid : 0) + surfaceElevation
    const p2 = env.atmosphere(h2).pressure
    const low2 = stage !== undefined && vMid <= stage.switchSpeed ? stage : undefined
    const ec2 = low2 !== undefined ? low2.lowEngineCount : baseCount
    const thr2 = low2?.lowThrottle ?? baseThrottle
    const T2 = ec2 * engineThrust(spec, p2, thrustScale) * thr2
    const isp2 = engineIsp(spec, p2)
    const g2 = env.gravityMagnitude(h2)
    const drag2 = env.dragAcceleration(h2, vMid >= 0 ? vMid : -vMid, mMid)
    const a2 = -T2 / mMid + g2 + (vMid >= 0 ? -drag2 : drag2)

    const vNext = v + a2 * dt
    const hNext = h - vMid * dt
    const mNext = m - massFlowRate(T2, isp2) * dt

    // 跨越临界条件的那一步内做线性插值，把结果对齐到临界时刻，避免步长本身
    // 引入的量化偏差（自由下坠段速度可达 200+ m/s，粗步长对应每步数米跨度）。
    if (vNext <= 0 && hNext > 0) {
      const denom = v - vNext
      const frac = Math.abs(denom) > 1e-9 ? v / denom : 0
      const hAtZeroV = h + (hNext - h) * frac
      return -Math.sqrt(2 * g1 * (hAtZeroV > 0 ? hAtZeroV : 0))
    }
    if (hNext <= 0) {
      const denom = h - hNext
      const frac = denom > 1e-9 ? h / denom : 1
      return v + (vNext - v) * frac
    }

    v = vNext
    h = hNext
    m = mNext
    t += dt
  }
  return Number.POSITIVE_INFINITY
}

/**
 * 按需向前积分自由下坠曲线并缓存每个步进节点 (h, v)，供 solveIgnitionAltitude
 * 二分/割线迭代 O(log N) 查表，避免在多轮求根里反复从头积分同一条无动力下坠轨迹。
 * 查表线性插值公式与原逐点调用 `freeFallVelocityAt` 逐位一致。
 */
function createFreeFallLookup(
  from: VerticalKinematics,
  env: EnvironmentModel,
  dt = 0.02,
): (targetAltitude: number) => number {
  const hs: number[] = [from.altitude]
  const vs: number[] = [from.verticalSpeed]
  let h = from.altitude
  let v = from.verticalSpeed
  const m = from.mass
  const surfaceElevation = from.surfaceElevation ?? 0
  const halfDt = dt / 2

  return (targetAltitude: number): number => {
    if (hs[0]! <= targetAltitude) return vs[0]!
    while (h > targetAltitude) {
      const alt1 = (h > 0 ? h : 0) + surfaceElevation
      const g1 = env.gravityMagnitude(alt1)
      const d1 = env.dragAcceleration(alt1, v >= 0 ? v : -v, m)
      const a1 = g1 + (v >= 0 ? -d1 : d1)
      const vMid = v + a1 * halfDt
      const hMid = h - v * halfDt

      const alt2 = (hMid > 0 ? hMid : 0) + surfaceElevation
      const g2 = env.gravityMagnitude(alt2)
      const d2 = env.dragAcceleration(alt2, vMid >= 0 ? vMid : -vMid, m)
      const a2 = g2 + (vMid >= 0 ? -d2 : d2)

      v = v + a2 * dt
      h = h - vMid * dt
      hs.push(h)
      vs.push(v)
    }
    let lo = 0
    let hi = hs.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (hs[mid]! > targetAltitude) lo = mid
      else hi = mid
    }
    const h0 = hs[lo]!
    const h1 = hs[hi]!
    const v0 = vs[lo]!
    const v1 = vs[hi]!
    const span = h0 - h1
    const frac = span > 1e-9 ? (h0 - targetAltitude) / span : 1
    return v0 + (v1 - v0) * frac
  }
}

export interface IgnitionAltitudeResult {
  /** 求解得到的点火高度 (m AGL) */
  altitude: number
  converged: boolean
  iterations: number
}

/**
 * 用二分法求解点火高度 h_ign：候选点火高度 h 对应的"若无动力下坠到 h 再点火"
 * 触地速度，是关于 h 的单调函数——h 越低，无动力下坠积累的速度越大，触地
 * 越快；h 越高，可用减速距离越充裕，触地速度（含 predictTouchdownVelocity
 * 的负值折算）越负。恰好过 `targetTouchdownVelocity` 的 h 就是 h_ign。
 *
 * `targetTouchdownVelocity` 默认 0，即"恰好停在地面"的最晚可行点火点。取负值
 * 表示要求点火时刻就留出这么多减速余量——点火更早、烧得更多，换来的是整段
 * 燃烧都有节流权能。调用方为什么要这个余量、取什么值，见 `ignitionOptions`。
 */
/**
 * 热启动搜索半宽 (m)。上一周期解出的点火高度在整段下降里只漂 3 m 量级
 * （见 `sim/simulation.ts` 点火判据处的实测记录：3486 m → 1265 m 全程漂 3 m），
 * ±150 m 是这个漂移的五十倍，足够宽；同时把二分的初始区间从数千米收到 300 m，
 * 省掉四五轮全程积分。
 *
 * 不需要担心猜错：`bisect` 在区间两端同号时**立刻**返回 `converged: false`
 * （只花两次残差求值），随后照常退回全区间求解——热启动只可能更快，不可能更错。
 */
const IGNITION_HINT_WINDOW = 150

/**
 * 割线-二分混合求根（Illinois 变体）：在保证每步严格夹逼单调根的前提下，
 * 利用连续残差的局部线性性在 3~5 次求值内收敛到 `tol = 0.05 m`（纯二分在
 * 300 m 热启动区间需 13 次、全区间需 17 次），遇到非有限端点自动回退中点。
 */
function solveBracketedRoot(
  fn: (x: number) => number,
  a0: number,
  b0: number,
  fa0: number,
  fb0: number,
  tol = 0.05,
  maxIter = 40,
  fTol = 1e-12,
): { root: number; converged: boolean; iterations: number } {
  let a = a0
  let b = b0
  let fa = fa0
  let fb = fb0
  if (Math.abs(fa) <= fTol) return { root: a, converged: true, iterations: 0 }
  if (Math.abs(fb) <= fTol) return { root: b, converged: true, iterations: 0 }
  if (!Number.isFinite(fa) || !Number.isFinite(fb) || fa * fb > 0) {
    return { root: 0.5 * (a + b), converged: false, iterations: 0 }
  }

  let faEff = fa
  let fbEff = fb
  let side = 0
  let iter = 0
  while (iter < maxIter && b - a > tol) {
    iter++
    let c: number
    if (Math.abs(fbEff - faEff) < 1e-12) {
      c = 0.5 * (a + b)
    } else {
      const sec = a - (faEff * (b - a)) / (fbEff - faEff)
      const margin = 0.02 * (b - a)
      c = sec > a + margin && sec < b - margin ? sec : 0.5 * (a + b)
    }
    const fc = fn(c)
    if (!Number.isFinite(fc)) {
      const mid = 0.5 * (a + b)
      if (c === mid) return { root: mid, converged: false, iterations: iter }
      b = c
      fb = fc
      fbEff = fc
      side = 0
      continue
    }
    if (Math.abs(fc) <= fTol) return { root: c, converged: true, iterations: iter }
    if ((fa > 0 && fc > 0) || (fa < 0 && fc < 0)) {
      a = c
      fa = fc
      faEff = fc
      if (side > 0) fbEff *= 0.5
      side = 1
    } else {
      b = c
      fb = fc
      fbEff = fc
      if (side < 0) faEff *= 0.5
      side = -1
    }
  }
  return { root: 0.5 * (a + b), converged: b - a <= tol, iterations: iter }
}

export function solveIgnitionAltitude(
  current: VerticalKinematics,
  env: EnvironmentModel,
  opts: TouchdownPredictionOptions,
  targetTouchdownVelocity = 0,
  /**
   * 上一制导周期解出的点火高度，用作二分的初始区间中心（docs/05 风险表 R5
   * 给出的既定缓解手段"迭代摊到多周期"）。传 undefined 或非有限值即退化为
   * 全区间二分。
   */
  hint?: number,
  /** 调用方已算好的 `predictTouchdownVelocity(current, env, opts) - targetTouchdownVelocity`，避免重复首步积分。 */
  precomputedAtCurrent?: number,
): IgnitionAltitudeResult {
  const hi = current.altitude
  if (hi <= 0) return { altitude: 0, converged: true, iterations: 0 }

  const atCurrentRaw =
    precomputedAtCurrent !== undefined
      ? precomputedAtCurrent
      : predictTouchdownVelocity(current, env, opts) - targetTouchdownVelocity
  if (!Number.isFinite(atCurrentRaw)) {
    return { altitude: Number.NaN, converged: false, iterations: 0 }
  }
  if (atCurrentRaw >= 0) {
    // 当前高度立即点火已经触地过快（或恰好为零），说明点火时机已到甚至偏晚，无需二分
    return { altitude: hi, converged: true, iterations: 0 }
  }

  const lookupFreeFall = createFreeFallLookup(current, env)
  // 当 targetTouchdownVelocity === 0 时，负侧折算为 -sqrt(2*g*dh) 在零点处导数奇异；
  // 映射到带符号动能空间 f * |f| 后，两侧均近似为关于 h 的直线，割线法 1~2 步即可收敛。
  const useEnergyMap = targetTouchdownVelocity === 0
  const mapVal = (raw: number): number => (useEnergyMap ? raw * Math.abs(raw) : raw)
  // 能量空间 |f*|f|| <= 0.4 等价于 |dh| <= 0.4 / (2*9.8) ≈ 0.02 m（细于 tol=0.05 m）
  const fTol = useEnergyMap ? 0.4 : 0.02
  const atCurrent = mapVal(atCurrentRaw)

  const residual = (h: number): number => {
    const vAtH = lookupFreeFall(h)
    const raw =
      predictTouchdownVelocity({ ...current, altitude: h, verticalSpeed: vAtH }, env, opts) -
      targetTouchdownVelocity
    return Number.isFinite(raw) ? mapVal(raw) : raw
  }

  // 先在上一周期解的极窄邻域 (±3 m) 试一次线性化割线夹逼（单周期点火高度漂移 < 0.2 m），
  // 命中后仅需 2~3 次求值即可收敛到 0.05 m 内，且跳过 residual(0) 的多余积分。
  if (hint !== undefined && Number.isFinite(hint)) {
    const loTight = Math.max(0, hint - 3)
    const upTight = Math.min(hi, hint + 3)
    if (upTight > loTight) {
      const fLo = residual(loTight)
      const fUp = upTight === hi ? atCurrent : residual(upTight)
      if (Number.isFinite(fLo) && Number.isFinite(fUp) && fLo >= 0 && fUp <= 0) {
        const solved = solveBracketedRoot(residual, loTight, upTight, fLo, fUp, 0.05, 40, fTol)
        if (solved.converged) {
          return { altitude: solved.root, iterations: solved.iterations, converged: true }
        }
      }
    }
    const lo = Math.max(0, hint - IGNITION_HINT_WINDOW)
    const up = Math.min(hi, hint + IGNITION_HINT_WINDOW)
    if (up > lo) {
      const fLo = residual(lo)
      const fUp = up === hi ? atCurrent : residual(up)
      if (Number.isFinite(fLo) && Number.isFinite(fUp) && fLo >= 0 && fUp <= 0) {
        const solved = solveBracketedRoot(residual, lo, up, fLo, fUp, 0.05, 40, fTol)
        if (solved.converged) {
          return { altitude: solved.root, iterations: solved.iterations, converged: true }
        }
      }
    }
  }

  const atGround = residual(0)
  if (atGround < 0) {
    // 兜底：TWR_min > 1 理论上保证贴地点火必然触地过快（残差非负），出现说明参数不自洽
    return { altitude: 0, converged: false, iterations: 0 }
  }

  const result = solveBracketedRoot(residual, 0, hi, atGround, atCurrent, 0.05, 40, fTol)
  return { altitude: result.root, iterations: result.iterations, converged: result.converged }
}

// ============================================================
// 5.5 发动机台数选择 / 5.6 终端修正
// ============================================================

const V_SWITCH_3TO1 = 60 // m/s，3-1 模式下切换到单台的速度阈值
const ZHUQUE3_FINAL_DECEL = 4 // m/s²，单机接管时的标称净减速度
const TERMINAL_ALTITUDE = 50 // m，切终端模式的高度
/**
 * 终端模式横向阻尼增益 (1/s)，即 `a_lat = −kp·v_lat`，时间常数 τ = 1/kp。
 *
 * **取 0.6 的依据是串级带宽分离，不是试出来的数字**：横向环是姿态环的外环
 * （横向加速度只能靠倾斜箭体产生），τ 必须明显大于姿态环的 2.54 s，否则外环
 * 比内环还快，速度过零后反向发散。0.6 给出 τ=1.67 s，与姿态环同量级偏慢。
 *
 * 这个值曾长期是 1.5（τ=0.67 s，比姿态环快 3.8 倍）。它在**错误的动力学**下
 * 是合理的：D8 修正前 TVC 侧向推力与箭体倾倒方向同号，横向权能被虚增，外环
 * 可以整定得很快。符号修正后真实的非最小相位特性恢复，1.5 立刻表现为触地
 * 横速 3.74 m/s（判据 < 1）。
 *
 * 实测扫描（标称两剖面，修正 D8/D7 之后）：
 *
 * | kp | RTLS 落点/倾角/横速 | ASDS 落点/倾角/横速 |
 * |----|--------------------|--------------------|
 * | 0.15 | 2.33 / 1.97 / 1.11 | 2.15 / 1.73 / 2.06 |
 * | 0.4  | 1.94 / 2.83 / 0.53 | 3.51 / 3.05 / 0.97 |
 * | 0.6  | 1.54 / 3.40 / 0.05 | 3.83 / 3.68 / 0.58 |
 * | 0.9  | 0.56 / 3.88 / 0.99 | 4.31 / 4.47 / 0.14 |
 * | 1.5  | 2.41 / 3.00 / 3.74 | 5.08 / 6.14 / 1.91 |
 * | 2.5  | 3.79 / 2.34 / 5.37 | 7.39 / 5.97 / 4.06 |
 *
 * 0.4~0.9 整段都能让两个剖面同时判 SUCCESS。取中点 0.6 而不是某项最优值：
 * 落点在 0.9 最好、倾角在 0.4 最好，两端各自贴着一条判据的边；平台中段对
 * 参数漂移最不敏感，这比单项最优更值得要。
 */
const TERMINAL_LATERAL_KP = 0.6

/**
 * 升到 3 台的迟滞缓冲 (m/s)。predictTouchdownVelocity 返回值语义见该函数注释：
 * 负值 = 尚有减速余量，正值 = 已经撞地过快。直接以 0 为界会在临界点附近抖动
 * （docs/03 §3.1 点名过这类问题），也吃不住推力建立的延迟与数值积分误差；提前
 * 20 m/s 升台数，把这些留出来的安全余量让给执行机构的响应延迟，而不是让"1 台
 * 刚好不够"这种边界情况直接撞地。
 *
 * ⚠️ 这里原来写的是"吃不住点火斜坡（ignitionDelay 0.5 s 从零爬升到节流下限）"，
 * **那个机制不存在**：`updateEngine` 的斜坡分支门槛是 `enginesFiring === 0`，
 * 只在点火后第一个物理步为真，实际只跑 5 ms（0 → 0.004），下一步就被 clamp 到
 * `throttleMin`。真正决定推力建立快慢的是 `throttleRate`（1.0/s 速率限幅）与
 * `throttleTau`。这个常数本身是扫描整定出来的、数值有效，只是当初记的理由错了。
 * 详见 docs/06 E69。
 */
const ENGINE_UPSHIFT_MARGIN = -20

/**
 * 降回 1 台的迟滞缓冲 (m/s)。只有单向的 ENGINE_UPSHIFT_MARGIN 不够：margin1
 * 贴着 -20 附近来回穿越时（实测复现：900 m/s 入口闭环仿真在 h≈20~50m 区间
 * 逐帧翻转），selectEngineCount 会逐制导周期在 1↔3 之间来回翻转——3 台与
 * 1 台对应的节流差异巨大（实测同一时刻 3 台节流 0.43 对 1 台节流 0.7+），
 * 每次翻转都让 applyThrustConstraints 实际下达的推力发生跳变，几帧内积分
 * 下来足以把箭体从"仍在下降"直接打过 v=0（900 m/s 入口正是在这个窗口从
 * vv=-1.4 弹到 +2.2 m/s，此后 minLandingTWR>1 保证再也回不来，见
 * predictTouchdownVelocity 顶部 v≤0 入口哨兵的注释）。
 *
 * 修法是给"3→1"单独留一段死区：已经在 3 台时，margin1 要比 ENGINE_UPSHIFT_
 * MARGIN 更负这么多才退回 1 台。取与 ENGINE_UPSHIFT_MARGIN 同量级（而非
 * 另设一个独立调参的数）：两者要吸收的是同一件事——一次判定本身的噪声/
 * 制导周期间的摆动——没有理由假设"退台"和"升台"两个方向的噪声量级不同。
 * "3→1"方向不设更严格门槛没有下行风险：多留 3 台只是多一点推力冗余，
 * 不像"1 台不够快"那样会直接撞地。
 */
const ENGINE_DOWNSHIFT_HYSTERESIS = 20

/**
 * 点火/台数判据用的推力折减系数（不影响实际点火后下达的推力指令）。
 *
 * `predictTouchdownVelocity` 是纯竖直一维模型（docs/03 §5.4），假设点火后
 * 100% 推力全部投入竖直减速。真实执行有一处这个一维模型算不到的损耗：
 * 20° 推力方向锥（`applyThrustConstraints` 的 coneHalfAngleRad）——只要还有
 * 横向修正需求（本项目场景下几乎总是有，落点误差没收敛前 ZEM/ZEV 的横向
 * 分量不会是零），最多只有 cos(20°)≈94% 的推力能落到竖直分量上。取
 * cos(20°) 本身作为折减系数，是这处损耗唯一精确、不需要现场调参的量。
 *
 * 折减不能取太激进：实测把它调到 0.8（额外掺入点火斜坡的粗略估计）会让
 * 判据比真实晚点火边界提前太多，点火后 3 台机的真实减速能力远超打折后的
 * 预测，导致速度在触地前很高处就被打到零甚至转为爬升——1 台机在节流下限
 * 时 TWR 仍 > 1（`minLandingTWR`，docs/01 §5.1），一旦垂直速度提前归零，
 * 终端修正律没有办法把推力降到悬停以下，只能眼看着箭体被托着往上弹，
 * 白白耗光推进剂做无意义的上下拉锯。docs/03 §5.4 的点火定义本来就是
 * "v_full 由正穿零的时刻（即最晚可行点火点）"——点火本该尽量晚而不是尽量早，
 * 只留精确对应方向锥损耗的余量，不再额外叠加点火斜坡这类经验估计。
 *
 * 与其把这处三维/执行机构细节掺进 predictTouchdownVelocity 本身（会污染
 * docs/03 §5.4 定义的纯一维判据，也会破坏它与 landing.test.ts 独立验证的
 * 自洽性），不如在"要不要点火、要不要升台数"这两个决策上统一按打折后的
 * 推力算——一旦真的点火，`compute()` 里 `applyThrustConstraints` 仍然按
 * 满推力算实际指令，折减只影响决策，不影响执行。
 */
const IGNITION_DECISION_THRUST_DERATE = Math.cos(THRUST_CONE_HALF_ANGLE)

/**
 * 发动机台数选择——docs/06 "链 3" 记录的原始缺陷：`landingEngineCount` 曾经是
 * "全程锁死的台数"，选 1 就永远只给 1 台，哪怕入口速度远超 1 台的自杀燃烧边界
 * 也不会升台数，触地时还剩数吨推进剂没烧完，不是没料而是推力上限不够。
 *
 * 语义改为"末段目标台数"：
 *   - landingEngineCount === 3（3-1 模式，docs/03 §5.5）：语义不变，高速段 3 台，
 *     低于 V_SWITCH_3TO1 降到 1 台做精细收尾——这是用户主动要的对比策略，
 *     不受下面的物理判据影响。
 *   - landingEngineCount === 1：不再无条件锁 1 台。用与 ignitionMargin/
 *     solveIgnitionAltitude 完全相同的 predictTouchdownVelocity 反问一句
 *     "现在立即以 1 台满推点火，还能不能在触地前停住"——答案是"不能"就必须
 *     升到 3 台，这是 TWR_min > 1（docs/01 §5.1）在台数选择上的另一面，不是
 *     可选策略。用同一个预测函数而不是任意速度阈值，是为了不重蹈"算边界时
 *     按一种台数假设、执行时按另一种台数"的不自洽（docs/06 链 3 的教训），
 *     并让判据自然覆盖 200~1000 m/s 的入口速度范围，而不是给某个具体速度写死。
 */
function selectEngineCount(
  landingEngineCount: 1 | 3,
  speed: number,
  switchSpeed: number,
  vertical: VerticalKinematics,
  env: EnvironmentModel,
  spec: VehicleSpec,
  dryMass: number,
  thrustScale: number,
  throttleMin: number,
  previousCount: number | null,
): number {
  // 低档 / 高档台数按箭型取：猎鹰 9 号 1 / 3，超重 3 / 13（docs/13 §7.5）。下文注释里
  // 的"1 台""3 台"指的就是这两档，数值按猎鹰 9 号写。
  const low = spec.engineUsage.landingLow
  const high = spec.engineUsage.landingHigh
  if (landingEngineCount === 3) {
    return speed > switchSpeed ? high : low
  }

  // 已经被顶成上升：任何推力都只会让情况更糟，给最小权能，靠重力把它拉回来。
  // 必须拦在下面的升档判据之前——predictTouchdownVelocity 在这个入口会返回 +∞
  // 哨兵（与"燃料耗尽"同值），升档判据会把它读成"权能严重不足"而升到 3 台，
  // 正好是最坏动作：实测箭体从 h=5m 被 TWR≈3.3 顶着一路爬回 2km、烧光燃料再
  // 自由落体，触地 169 m/s。
  //
  // ⚠️ 不要在这里再加一条"3 台最小节流已经过量就降到 1 台"。推力排序是
  // 1 台满推(845kN) < 3 台最小(1014kN)，所以"3 台最小会过量"与"1 台满推停
  // 不住"可以同时成立，此时唯一能停住的构型仍然是 3 台。把降档判据放在升档
  // 判据之前，等于让"怕停住之后飘起来"压过"根本停不住"——优先级反了，
  // landing.test.ts 的 h=800m/vv=-180 用例正是守着这一点。
  if (vertical.verticalSpeed <= 0) return low

  const margin1 = predictTouchdownVelocity(vertical, env, {
    spec,
    engineCount: low,
    throttle: 1.0,
    dryMass,
    thrustScale: thrustScale * IGNITION_DECISION_THRUST_DERATE,
  })
  // 已在 3 台：门槛下移 ENGINE_DOWNSHIFT_HYSTERESIS，防止贴着 ENGINE_UPSHIFT_MARGIN
  // 来回翻转（见 ENGINE_DOWNSHIFT_HYSTERESIS 注释）。之前不是 3 台（含首次调用，
  // previousCount 为 null）时用原始门槛，不额外拖慢首次升台数的响应。
  const threshold = previousCount === high ? ENGINE_UPSHIFT_MARGIN - ENGINE_DOWNSHIFT_HYSTERESIS : ENGINE_UPSHIFT_MARGIN
  if (margin1 <= threshold) return low

  // margin1 > 0：单台机满推也**真的**停不住，必须升档，不附加任何条件。
  // docs/06 链 3 的 6.5km/900m/s 工况就在这一支，landing.test.ts 守着它。
  if (margin1 > 0) return high

  // 剩下的是 `threshold < margin1 <= 0`：单台机停得住，只是没留够缓冲。
  //
  // ⚠️ **`margin1 → 0` 是任何一次成功着陆的正常终态，不是危险信号**——h 与 v
  // 同时趋零时 `-sqrt(2g·h_剩余)` 必然趋零，所以固定的缓冲阈值迟早会被穿越。
  // 只看缓冲就升档，等于在快落地时把一台可节流的发动机换成三台不可节流的：
  // 3 台机**节流下限**净减速就有 27.8 m/s²，从 29m/-17m/s 只需 5.4m 就把速度
  // 打到零，此后 minLandingTWR>1 顶着箭体不可逆地爬升到烧干（实测复现：单台机
  // 一路节流到 0.56 的漂亮下降，在 h=29m 被这一次升档毁掉，OUT_OF_FUEL）。
  //
  // 缓冲只有在"更强的构型确实能用"时才买得到东西。加这个条件不会翻转上面
  // 那条优先级（见本函数顶部的 ⚠️）：那里说的是 `margin1 > 0` 的情形——
  // "1 台满推停不住"与"3 台最小会过量"同时成立时唯一能停住的仍是 3 台——
  // 已经被上一条 `margin1 > 0` 无条件放行接管了。
  const threeAtMinThrottle = predictTouchdownVelocity(vertical, env, {
    spec,
    engineCount: high,
    throttle: throttleMin,
    dryMass,
    thrustScale: thrustScale * IGNITION_DECISION_THRUST_DERATE,
  })
  return threeAtMinThrottle > 0 ? high : low
}

/**
 * 终端修正（h < TERMINAL_ALTITUDE）不能用固定增益的 P 律去追一个下降率
 * 目标——minLandingTWR 恒 > 1（docs/01 §5.1）意味着哪怕打到节流下限，推力
 * 仍然净向上：P 律只要把速度砸到目标附近，指令值就会跌到 minThrust 对应
 * 的加速度以下，被 applyThrustConstraints 的下限地板顶回 minThrust，执行
 * 的减速比指令的更猛，一旦顶穿 v=0 变成上升，箭体在爬升状态下同样拿不到
 * 低于 minThrust 的推力——这不是"暂时超调，回头能修正"，是真正的死路：
 * 只要还在燃烧（engineCount≥1、throttle≥throttleMin），净加速度就恒为正
 * （向上），箭体只能一路爬到燃料耗尽再自由落体砸毁。开发过程中的诊断脚本
 * 复现过这个模式：h 从数十米一路弹到十万米量级，只因中途有一步把速度
 * 砸成了 0。
 *
 * 换成对油门直接二分：假设从当前状态起以某个恒定油门一路烧到地面，找到
 * 让触地速度落在一个**小的正值目标**（TERMINAL_TARGET_TOUCHDOWN_SPEED，
 * 向下为正）而不是恰好零的那个油门——这与 solveIgnitionAltitude 用同一个
 * predictTouchdownVelocity 做单调二分是同一个思路，只是自变量从"点火
 * 高度"换成"油门"：油门越大，减速越猛，触地速度越负（早停）；油门越小，
 * 减速越弱，触地速度越正（迟停/太快）。
 *
 * 不瞄准恰好零，是因为上面这段死路本身就是"零"这个目标点的邻域——TWR_min>1
 * 意味着 v=0、h>0 是个不可能稳定停留的点，任何离散步长或积分误差把它
 * 推过零一点点，就会从"还在下降"变成"回不了头地上升"。验收判据是
 * "触地竖直速度 < 2 m/s"，不是恰好 0，把目标定在留有余量的小正值
 * （目前 1.0 m/s）就是把工作点从这个不稳定边界上挪开，用验收判据本身
 * 允许的误差换取对离散化/建模误差的鲁棒性。
 *
 * 用的是实际推力（`thrustScale` 原值，不打折）——这里已经是"点火之后要
 * 不要下达这个动作"的执行决策，不是"要不要点火"的前置判断，折减系数
 * （IGNITION_DECISION_THRUST_DERATE）只用于后者。
 */
/**
 * 曾取 1.0。气动下降段真正获得横向权能后（docs/06 E35），1.0 的余量不够了：
 * 整定扫描里 `aeroKp` 只要落在 0.8/1.0/2.0/3.0 这些点上，箭体就会在 h≈0.2 m
 * 处把下降速度收到零，随后被推着爬升直到烧干——上面那条死路。可行的增益点
 * 与失效点交替出现，整个增益空间布满悬崖。
 *
 * 改成 1.5 后，`aeroKp` 在 0.4~2.0 全区间、RTLS 与 ASDS 双模式**全部软着陆
 * 且不翻倒**，悬崖消失。触地实测竖直速度仍只有 0.05~0.21 m/s（远好于判据
 * 2 m/s）——这个目标值的作用是把二分求解的工作点从不稳定边界挪开，不是真的
 * 打算以 1.5 m/s 触地。1.8 实测同样可行，说明 1.5 不在新边界上。
 */
const TERMINAL_TARGET_TOUCHDOWN_SPEED = 1.5 // m/s，向下为正，见上方注释

/**
 * 触地关机允许的自由落体触地速度上限 (m/s)。
 *
 * 关机后剩下的高度由重力走完，触地速度就是 `sqrt(vd² + 2gh)`。取 2.0 是直接
 * 对齐 ★ 验收判据"触地竖直速度 < 2 m/s"——判据允许多少，关机就只在能兑现
 * 多少的时刻才动手，不额外留裕度也不额外收紧。
 */
const CUTOFF_MAX_TOUCHDOWN_SPEED = 2.0

/**
 * 触地关机判据。
 *
 * ⚠️ 这条通路补的是**执行机构可达集合里的一个空洞**，不是一次整定。
 *
 * `minLandingTWR > 1`（docs/01 §5.1）意味着：只要发动机还在烧，无论油门收到
 * 多低，净加速度恒为向上。也就是说"继续燃烧"这个动作族里**根本不存在净向下
 * 的选项**。一旦竖直速度在 h>0 处被打到零，箭体就不可逆地爬升到燃料耗尽再
 * 自由落体——`solveTerminalThrottle` 顶部那个 `verticalSpeed <= 0` 分支返回
 * `throttleMin`，注释写的是"把推力收到最小、让重力把箭体拉回来"，这句话是
 * 错的：最小推力同样拉不回来，它只是让爬升慢一点。唯一能让重力重新占上风的
 * 动作是**关机**，而在这条通路补上之前，制导层根本没有这个动作可选。
 *
 * 后果不是偶发失效，而是**整个增益空间的结局由抽奖决定**：`aeroKp`、再入目标
 * 速度、`TERMINAL_TARGET_TOUCHDOWN_SPEED` 这些互不相干的参数，实测都只是在重摇
 * "会不会恰好在离地几厘米处被刹停"这一个骰子。ASDS 扫描里 vT=500 软着陆、450
 * 烧干、400 软着陆、350 烧干，交替出现且与参数大小无关，正是这个抽奖的样貌。
 * RTLS 长期看起来正常，只是因为 `TERMINAL_TARGET_TOUCHDOWN_SPEED=1.5` 恰好把它
 * 摇在了安全侧——docs/06 里"1.0 时增益空间布满悬崖、1.5 后悬崖消失"的那次整定，
 * 消除的是症状而不是病灶。
 *
 * 两个条件同时成立才关机：
 *  1. `floorMargin <= 0` —— 连节流下限都会让箭体在触地前把速度打过零，
 *     即"继续烧必然停在空中"。这个量 compute() 已经算出来了，直接复用。
 *     ⚠️ 必须把 `predictTouchdownVelocity` 的 **+∞ 哨兵一并算作成立**。哨兵表示
 *     "箭体已经被顶成上升（或燃料耗尽），靠继续烧救不回来"，也就是这条判据要
 *     捕捉的情形中**最极端**的那一档；按数值大小读成"还没减速够"会恰好在最该
 *     关机的时刻拒绝关机。这个洞是被单元测试逮到的：贴地慢降 + 3 台机节流下限
 *     一步就把速度顶过零，返回 +∞，原实现因此不关机。
 *  2. 关机后的自由落体触地速度 ≤ `CUTOFF_MAX_TOUCHDOWN_SPEED` —— 关机是有
 *     代价的，剩下的高度要靠重力走完。没有这一条，"太早关机"会换成硬砸。
 *
 * 光有条件 1 不够、光有条件 2 也不够，这一点在数据上很清楚：实测两条同时成立
 * 的时刻是 h≈0.03 m、vd≈1.0 m/s，自由落体只再加 0.3 m/s。条件 1 首次成立时
 * （h≈0.10 m、vd≈2.0）自由落体是 2.42 m/s，已经超标——差的就是那两个制导周期。
 *
 * 关机后上锁：Merlin 的 TEA-TEB 点火剂份数有限，不做反复重启；且没有锁存时
 * "关机→重新下坠→判据不再成立→复燃→再次刹停"会退化成抖振。
 */
/** 此刻关机、剩余高度全由重力走完时的触地速度 (m/s)，向下为正。 */
function ballisticTouchdownSpeed(altitude: number, descentRate: number, gravityMag: number): number {
  return Math.sqrt(Math.max(0, descentRate * descentRate + 2 * gravityMag * altitude))
}

function shouldCutOff(altitude: number, descentRate: number, gravityMag: number, floorMargin: number): boolean {
  if (Number.isFinite(floorMargin) && floorMargin > 0) return false
  return ballisticTouchdownSpeed(altitude, descentRate, gravityMag) <= CUTOFF_MAX_TOUCHDOWN_SPEED
}

function solveTerminalThrottle(
  vertical: VerticalKinematics,
  env: EnvironmentModel,
  engineCount: number,
  spec: VehicleSpec,
  dryMass: number,
  thrustScale: number,
  throttleMin: number,
): { throttle: number; converged: boolean } {
  const residual = (throttle: number): number =>
    predictTouchdownVelocity(vertical, env, { spec, engineCount, throttle, dryMass, thrustScale }) -
    TERMINAL_TARGET_TOUCHDOWN_SPEED

  // 已经被顶成上升：predictTouchdownVelocity 会返回 +∞ 哨兵（与"燃料耗尽"同值），
  // 下面 `atMax >= 0` 会把它读成"满油门都来不及"而给出 100% 油门——正好是最坏
  // 动作，等于在已经往上飞的时候再踩满油门。哨兵的真实语义是"靠继续烧已经救
  // 不回来了"，对应的正确动作是把推力收到最小、让重力把箭体拉回来，而不是加推力。
  // 实测未拦截时：箭体从 h=5m 被顶回 2km，烧光燃料后自由落体触地 170 m/s。
  if (vertical.verticalSpeed <= 0) return { throttle: throttleMin, converged: true }

  const atMax = residual(1.0)
  if (atMax >= 0) return { throttle: 1.0, converged: true } // 满油门都来不及，只能全开
  const atMin = residual(throttleMin)
  if (atMin <= 0) return { throttle: throttleMin, converged: true } // 最低油门都嫌早，直接给最低

  const result = bisect(residual, throttleMin, 1.0, { tol: 1e-3, maxIter: 30 })
  return { throttle: result.root, converged: result.converged }
}

/**
 * t_go 的物理上限：竖直方向留给这次燃烧的时间预算，用"匀减速到零"的平均速度
 * 近似（平均速度 = 初速度的一半），即 2h/|vv|。
 *
 * 动机（实测复现）：`solveTGo` 的通用定义域是 [0.5, 60]s（5.2 节），这个上限是
 * 给通用的 ZEM/ZEV 场景留的，不特指着陆燃烧。当落点横向误差远超本次燃烧时间
 * 内能纠正的范围（例如 boostback 留下的数十公里级偏差），代价函数在 τ 越大时
 * 越小的方向上没有对手——牛顿迭代会一路推到 60s 这个上限并"收敛"在那里。
 * 但着陆燃烧从这一刻起物理上根本等不到 60s：竖直方向的时间预算是 2h/|vv|
 * 量级（实测 6.5km/900m/s 入口约 16s）。t_go 一旦被落点误差项拖到远超这个真实
 * 预算，`zemZevAcceleration` 算出的指令幅值会被 6/tGo²、2/tGo 这两个随 tGo
 * 增大而衰减的系数压得远低于实际可用推力——实测触地前推力只用到可用值的
 * ~65%~70%（远未打满 throttle_max），不是"没有更多推力可用"，而是解算器
 * 误以为还有充裕时间、根本没有请求更多推力。用这个物理上限去夹住 t_go，
 * 保证无论落点误差多大，竖直方向的紧迫性不会被稀释。
 *
 * 只在 compute() 内对 solveTGo 的结果做后夹紧，不改 solveTGo 本身的定义域——
 * 5.2 节的收敛性测试覆盖的是通用状态，不应该被着陆燃烧这个具体场景的物理
 * 假设污染。
 */
function verticalTimeBudget(altitude: number, verticalSpeedUp: number): number {
  const descentRate = Math.max(0, -verticalSpeedUp)
  if (altitude <= 0 || descentRate < 1) return T_GO_MAX // 近乎无下降趋势，不额外收紧
  return clamp((2 * altitude) / descentRate, T_GO_MIN, T_GO_MAX)
}

// ============================================================
// 制导调度接口
// ============================================================

interface LandingSnapshot {
  prevTGo: number | null
  prevEngineCount: number | null
  cutOff: boolean
  prevIgnitionAltitude: number | null
  prevSingleUsable: boolean | null
  catchBurn?: ReturnType<ReturnType<typeof createCatchBurnGuidance>['exportSnapshot']>
  hoverBurn?: ReturnType<ReturnType<typeof createHoverLandingGuidance>['exportSnapshot']>
}

export interface LandingGuidance {
  exportSnapshot(): LandingSnapshot
  restoreSnapshot(snap: LandingSnapshot): void
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
  /** 供 aeroDescent 复用：当前若立即全推力点火，预测触地速度 (m/s，向下为正)。 */
  ignitionMargin(derived: DerivedState): number
  /**
   * 供 aeroDescent 与装配层复用：解出的点火高度 (m)。
   *
   * 与 `ignitionMargin` 同口径（同样按最大可用台数解，理由见 `ignitionMargin`
   * 的注释），但**这个才是点火判据该用的量**——理由见 `GuidanceDebug.ignitionAltitude`。
   */
  ignitionAltitude(derived: DerivedState): number
}

/**
 * 装配层 10Hz 制导采样与"阶段切换后要再等一个周期才轮到新阶段的 compute()"
 * 这两层时序结构，会让"现在点火来不来得及"这个判断，到真正下达推力指令时
 * 已经过去将近两个制导周期——在着陆燃烧的入口速度量级（数百 m/s）下，这段
 * 延迟对应的高度降幅足以让 predictTouchdownVelocity 的余量摆动数十 m/s
 * （该函数注释里的"3~4 (m/s)/m"）。这本该用一个"反应时间投影"来补偿：把
 * ignitionMargin 评估的状态按自由落体向前推算这段延迟，再喂给
 * predictTouchdownVelocity。
 *
 * 这里最终没有采用这个补偿，是因为它引入的迟早两难在本文件的两类验收口径
 * 之间没有公共解：landing.test.ts 的闭环仿真按"制导每 dt=0.02s 就重新决策"
 * 的连续口径验证 landing.ts 自身这套算法的物理自洽性（不模拟装配层的 10Hz
 * 采样与阶段切换延迟），补偿量一旦按装配层的真实延迟（两个 10Hz 周期，
 * 0.2s）标定，对这个更高频的连续口径就是过量的提前量——实测会把箭体推进
 * TWR_min>1 的提前点火死结（900 m/s 用例从触地 4198 m/s 恶化为 OUT_OF_FUEL）；
 * 补偿量若反过来按连续口径标定（更小），又不足以覆盖装配层的真实延迟，
 * RTLS/ASDS 全流程仍然远超 2 m/s 验收线。装配层的这份延迟只应该由装配层
 * 自己的判据缓冲（`sim/simulation.ts` 的 `IGNITION_MARGIN_RESERVE`，只读）
 * 去吸收——那个常量本就是为"real-world 执行延迟"这类效应预留的，比在
 * `predictTouchdownVelocity` 这个 landing.test.ts 独立验证的纯算法判据里
 * 掺入一个只对某个调用场景成立的时间投影更合适。留在报告里给主进程：
 * 当前 −20 m/s 不足以覆盖两个 10Hz 周期（约数十 m/s）的采样延迟，建议按
 * 本文件 ignitionMargin 注释给出的量级加大。
 */

export function createLandingGuidance(ctx: GuidanceContext): LandingGuidance {
  const spec = vehicleSpec(ctx.config.vehicle)
  if (spec.id === 'NEW_SHEPARD') {
    return {
      ...createSuborbitalLanding(ctx),
      exportSnapshot: () => ({ prevTGo: null, prevEngineCount: null, cutOff: false, prevIgnitionAltitude: null, prevSingleUsable: null }),
      restoreSnapshot() {},
    }
  }
  const hoverBurn = spec.id === 'NEW_GLENN' ? createHoverLandingGuidance(ctx) : null
  const surfaceElevation = ctx.targetSite.legacyPredictionDatum ? 0 : surfaceElevationOf(ctx.targetSite)
  const surfaceHeight = ballisticSurfaceHeight(ctx.targetSite)
  const lowCount = spec.engineUsage.landingLow
  const highCount = spec.engineUsage.landingHigh
  const catchMission = ctx.config.recoveryMode === 'TOWER_CATCH'
  const netMission = ctx.config.recoveryMode === 'NET_CATCH'
  const singleEngineFlare = spec.id === 'zhuque3' || netMission
  const switchSpeed = catchMission || netMission ? ctx.config.catchSwitchSpeed : V_SWITCH_3TO1
  const finalDecel = singleEngineFlare ? ZHUQUE3_FINAL_DECEL : CATCH_FINAL_DECEL
  /**
   * 塔臂捕获与朱雀三号的两档点火判据：按"高档台数烧到切换速度、再换低档"的
   * 剖面反解点火高度，而不是猎鹰 9 号那样按单台机反解。
   *
   * 猎鹰 9 号的 3-1 模式没有这样做（点火仍按单台机判），这里不顺手改：那条路径有
   * 自己的整定与测试，改它会动到金标准之外的既有行为。
   */
  const twoStepStage: TouchdownPredictionOptions['stage'] =
    (catchMission || singleEngineFlare) && ctx.config.landingEngineCount === 3 ? { lowEngineCount: lowCount, switchSpeed } : undefined
  /** 塔臂捕获的动力下降由专门的捕获律执行。 */
  const catchBurn = catchMission && twoStepStage !== undefined ? createCatchBurnGuidance(ctx) : null
  let prevTGo: number | null = null
  // 供 selectEngineCount 的台数迟滞使用（见 ENGINE_DOWNSHIFT_HYSTERESIS 注释）；
  // null 表示尚未选过台数（本次飞行的第一次 compute() 调用）。
  let prevEngineCount: number | null = null
  /** 触地关机锁存，见 shouldCutOff 注释。一旦合上本次飞行不再复燃。 */
  let cutOff = false

  function verticalKinematics(derived: DerivedState): VerticalKinematics {
    return {
      altitude: Math.max(0, derived.terminalHeight),
      surfaceElevation,
      verticalSpeed: -derived.verticalSpeed,
      mass: derived.mass,
    }
  }

  /**
   * 只供"点火/台数"判据使用（ignitionMargin、compute() 里的 margin/ignitionResult）。
   * thrustScale 按 IGNITION_DECISION_THRUST_DERATE 打折——原因见该常量注释。
   * 点火后 compute() 实际下达的推力指令走 applyThrustConstraints，用的是
   * `ctx.config.thrustScale` 原值，不经过这里，不受这个折减影响。
   */
  function touchdownOptionsFor(engineCount: number, stage?: TouchdownPredictionOptions['stage']): TouchdownPredictionOptions {
    return {
      spec,
      engineCount,
      throttle: 1.0,
      dryMass: ctx.config.dryMass,
      thrustScale: ctx.config.thrustScale * IGNITION_DECISION_THRUST_DERATE,
      stage,
    }
  }

  /**
   * 点火判据用**单台机**预测，且要求点火时刻就已经留出 `ENGINE_UPSHIFT_MARGIN`
   * 的减速余量——与 `selectEngineCount` 同一个量、同一个阈值。
   *
   * **点火判据和台数判据问的是同一个物理问题，必须同口径**（docs/06 经验 32）。
   * 旧判据按 3 台机解"恰好停在地面"的最晚可行点，得到 739 m；而真实飞行到了
   * 那里只能全程 3 台满油门冲到地面——3 台机节流下限 TWR 恒为 3.0，**触地那一刻
   * 手里没有任何可调节的推力**，0.87 m/s 是"恰好在地面把速度耗尽"，不是控住的。
   *
   * 中间试过一版按 1 台解"恰好停在地面"（点火 3606 m），结果 OUT_OF_FUEL：判据说
   * "单台机刚好够"，`selectEngineCount` 却因为 `margin1 = 0 > -20` 判定单台不够而
   * 升到 3 台，过度减速被 TWR>1 顶上去烧干。**两个判据对同一件事给出相反答案。**
   *
   * 解到 `margin1 == ENGINE_UPSHIFT_MARGIN` 就没有这个裂缝：点火那一刻
   * `selectEngineCount` 恰好选 1 台（不满足 `> 阈值`），整段燃烧由单台机执行，
   * `minLandingTWR` 1.01 意味着净加速度只有 0.1 m/s² 量级，节流有真实权能
   * （docs/01 §5.1、falcon9.test.ts）。3 台机仍然随时可以升档兜底。
   */
  const IGNITION_TARGET_MARGIN = ENGINE_UPSHIFT_MARGIN

  /**
   * 单台机判据在**单台机根本停不住**时会退化成"立刻点火"：`predict(1)` 在所有
   * 高度都为正，残差处处非负，`solveIgnitionAltitude` 只能如实报"当前就是最晚
   * 时刻"。此时按它点火会远早于 3 台机的真实边界（实测 900 m/s 入口：在 3 台机
   * 边界之上 2.9 km 点火，3 台机过度减速把速度打到零，随后 TWR>1 顶着爬升到
   * 烧干）。这种状态下单台机终末段本就不可得，判据应当回退到 3 台机口径。
   *
   * 判别用的就是单台机裕度本身：`< 0` 说明单台机尚有余量、窗口还没开，按单台
   * 机解；否则单台机已经不够，交给 3 台机判据回答"现在是不是最后时刻"。
   * 两支各自内部连续，切换只发生在单台机可行性丧失的那一刻，而那一刻箭体
   * 要么早已点火（可行支已经触发过），要么从一开始就在回退支上。
   */
  /**
   * 判据的**便宜一半**：只回答"现在立即点火会怎样"，不解点火高度。
   *
   * 两者的成本差三个数量级：裕度是一趟 `predictTouchdownVelocity`；高度要在
   * [0, h] 上二分十几轮，每轮又是一趟自由下坠 + 一趟全程燃烧积分（dt=0.02）。
   * 拆开是因为**大部分调用只要裕度**——见 `ignitionMargin` 与 compute() 内的用法。
   */
  /**
   * 点火判据的主支：猎鹰 9 号按低档（单台机）反解；塔臂捕获两档模式按"高档满推降到
   * 切换速度、再低档以 `CATCH_FINAL_DECEL` 缓降"的剖面反解，低档段节流按当前质量
   * 折成恒定值（与 catchLanding.ts 的执行剖面同口径）。
   */
  function ignitionOptions(mass: number): TouchdownPredictionOptions {
    if (twoStepStage === undefined) return touchdownOptionsFor(lowCount)
    const surfacePressure = ctx.env.atmosphere(surfaceElevation).pressure
    const lowThrust = lowCount * engineThrust(spec, surfacePressure, ctx.config.thrustScale * IGNITION_DECISION_THRUST_DERATE)
    const lowThrottle = clamp((mass * (ctx.env.gravityMagnitude(surfaceElevation) + finalDecel)) / lowThrust, 0, 1)
    return touchdownOptionsFor(highCount, { ...twoStepStage, lowThrottle })
  }

  let marginCache: {
    derived: DerivedState
    margin: number
    singleUsable: boolean
    vertical: VerticalKinematics
  } | null = null

  function ignitionMarginOnly(derived: DerivedState): {
    margin: number
    singleUsable: boolean
    vertical: VerticalKinematics
  } {
    if (marginCache !== null && marginCache.derived === derived) return marginCache

    const vertical = verticalKinematics(derived)
    const singleMargin =
      predictTouchdownVelocity(vertical, ctx.env, ignitionOptions(vertical.mass)) - IGNITION_TARGET_MARGIN
    const singleUsable = Number.isFinite(singleMargin) && singleMargin < 0
    const margin = singleUsable
      ? singleMargin
      : predictTouchdownVelocity(vertical, ctx.env, touchdownOptionsFor(highCount))

    marginCache = { derived, margin, singleUsable, vertical }
    return marginCache
  }

  /**
   * 上一次 `ignitionCriterion` 的入参与结果。
   *
   * `aeroDescent.compute()` 每个制导周期都要问同一个 `derived` 两次
   * （`ignitionMargin` 一次、`ignitionAltitude` 一次），两次各跑一遍十几轮二分，
   * 一半的时间是白花的。`derived` 由装配层每个物理步重建、在一个制导周期内
   * 是同一个对象，按**对象引用**做单槽缓存即可命中，既不需要比较内容，也不会
   * 跨周期误命中（新周期换了新对象）。纯函数缓存，不改变任何行为。
   */
  let criterionCache: { derived: DerivedState; margin: number; altitude: number } | null = null

  /** 上一周期解出的点火高度与它所属的判据支路，供二分热启动使用（见 `IGNITION_HINT_WINDOW`）。 */
  let prevIgnitionAltitude: number | null = null
  let prevSingleUsable: boolean | null = null

  function ignitionCriterion(derived: DerivedState): { margin: number; altitude: number } {
    if (criterionCache !== null && criterionCache.derived === derived) return criterionCache

    // 复用裕度那一半的结果：两者共享同一次 `predictTouchdownVelocity`，
    // 并且**与调用先后无关**——谁先谁后都只算一遍。
    const { margin, singleUsable, vertical } = ignitionMarginOnly(derived)
    const opts = singleUsable ? ignitionOptions(vertical.mass) : touchdownOptionsFor(highCount)
    const target = singleUsable ? IGNITION_TARGET_MARGIN : 0
    // 热启动只在**同一条支路**上复用：两段式判据在单台机可行性丧失那一刻会
    // 换 opts/target，换支路后的根与上一支路无关，拿旧解当中心毫无意义
    // （夹不住时也只是白花两次残差求值，但语义上不该跨支路传）。
    const hint = singleUsable === prevSingleUsable && prevIgnitionAltitude !== null ? prevIgnitionAltitude : undefined
    const solved = solveIgnitionAltitude(vertical, ctx.env, opts, target, hint, margin)

    if (solved.converged && Number.isFinite(solved.altitude)) {
      prevIgnitionAltitude = solved.altitude
      prevSingleUsable = singleUsable
    }

    criterionCache = { derived, margin, altitude: solved.converged ? solved.altitude : Number.NaN }
    return criterionCache
  }

  function ignitionMargin(derived: DerivedState): number {
    if (hoverBurn !== null) return hoverBurn.ignitionMargin(derived)
    // 走便宜的一半：调用方只要裕度，没有理由为它解一次点火高度。
    return ignitionMarginOnly(derived).margin
  }

  /** 同上，按同一套两段式假设解点火高度；不可解时如实返回 NaN 而不是 0。 */
  function ignitionAltitude(derived: DerivedState): number {
    if (hoverBurn !== null) return hoverBurn.ignitionAltitude(derived)
    return ignitionCriterion(derived).altitude
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    if (hoverBurn !== null) return hoverBurn.compute(state, derived)
    if (catchBurn !== null) return catchBurn.compute(state, derived)
    const saturated: string[] = []
    const r = surfaceHeight === 0 ? derived.enuPosition : { ...derived.enuPosition, z: derived.enuPosition.z - surfaceHeight }
    const v = derived.enuVelocity
    const altitude = Math.max(0, derived.terminalHeight)
    // 网捕在三机交接高度前收窄推力锥，给姿态回路留出扶正时间。
    const flareConeDeg = Math.min(20, 3 + altitude / 2)
    const thrustCone = singleEngineFlare
      ? (netMission ? Math.min(flareConeDeg, 14 + Math.max(0, altitude - 230) * 0.05) : flareConeDeg) * DEG
      : THRUST_CONE_HALF_ANGLE
    const altitudeMsl = altitude + surfaceElevation
    const speed = V.length(v)
    const vertical = verticalKinematics(derived)
    // 完成三机到单机的交接后，下降率的小幅波动不应重启外侧发动机。
    const engineCount = netMission && prevEngineCount === lowCount ? lowCount : selectEngineCount(
      ctx.config.landingEngineCount,
      singleEngineFlare ? vertical.verticalSpeed : speed,
      switchSpeed,
      vertical,
      ctx.env,
      spec,
      ctx.config.dryMass,
      ctx.config.thrustScale,
      ctx.config.throttleMin,
      prevEngineCount,
    )
    prevEngineCount = engineCount
    const mass = derived.mass

    const gravityMag = ctx.env.gravityMagnitude(altitudeMsl)
    const g: Vec3 = { x: 0, y: 0, z: -gravityMag }
    const pressure = ctx.env.atmosphere(altitudeMsl).pressure
    const perEngineThrust = engineThrust(spec, pressure, ctx.config.thrustScale)

    const stage = singleEngineFlare && engineCount === highCount ? twoStepStage : undefined
    // 三机段先到达带下降速度的交接点，为单机留出完整刹车距离。
    const handoffHeight = stage ? switchSpeed ** 2 / (2 * finalDecel) : 0
    const touchdownOptions = touchdownOptionsFor(engineCount, stage)
    // 与 ignitionMargin() 同一个预测函数，只是这里的引擎台数取本周期真正
    // 选中的 engineCount，而不是固定 3 台——两者在"选中台数恰好是 3"时
    // 应给出相同的数（landing.test.ts 有条一致性断言守着这一点）。
    const margin = predictTouchdownVelocity(vertical, ctx.env, touchdownOptions)

    // ⚠️ 这里**不解点火高度**，那个问题在本函数被调用时已经有答案了。
    //
    // compute() 只在 LANDING_BURN / LEG_DEPLOY 被调度（guidance/index.ts 按阶段
    // 路由），而这两个阶段的前置条件正是装配层的点火锁存已经合上
    // （sim/simulation.ts 的 `ignitionLatched`，它是 AERO_DESCENT → LANDING_BURN
    // 的唯一出门条件）。锁存合上之后 `debug.ignitionAltitude` 全项目再无消费者
    // ——判据本身有 `!ignitionLatched` 守着。
    //
    // 代价却极高：`solveIgnitionAltitude` 要在 [0, h] 上二分十几轮，每轮跑一趟
    // 自由下坠积分加一趟全程燃烧积分（dt = 0.02 s）。实测这一段的制导周期耗时
    // **24.3 ms**（判据 2 ms），其中绝大部分就花在这里和 `ignitionAltitude()` 上，
    // 解的是一个已经作废的问题。去掉后 LANDING_BURN 降到 1 ms 量级。
    //
    // 顺带修掉一处误导：燃烧途中 `margin < 0` 会让 reason 文本显示"尚有余量…
    // 预测点火高度约 1889 m"，读起来像还没点火。现在燃烧段直接报余量，不再提
    // 点火高度。

    let aCmd: Vec3
    let zemMag = 0
    let zevMag = 0
    let tGoOut = NaN
    let tGoIterations = 0
    let terminalMode = false

    // 即便打到节流下限，是否已经会在触地前把速度打过零——TWR_min>1
    // （docs/01 §5.1）保证这一刻一旦出现就不可逆（见 predictTouchdownVelocity
    // 顶部 v≤0 哨兵注释）。这比固定的 TERMINAL_ALTITUDE 更早、更精确地捕捉
    // "该转入精确油门收敛"的时刻：只要节流下限本身已经绰绰有余
    // （floorMargin<=0），继续按 ZEM/ZEV 的能量最优目标走，就是在把这份
    // 富余的减速能力浪费成"v 提前归零、被 TWR_min>1 顶着爬升"的死结——
    // 实测 350/900 m/s 入口的闭环仿真都是在 h 还远高于 TERMINAL_ALTITUDE
    // 时就已经 floorMargin<=0，等到固定高度才切换已经来不及。用真实
    // （非折减）thrustScale 与本周期实际选中的 engineCount，因为这里问的
    // 是"照当前配置继续烧、只是把油门收到最低，会不会已经太多"，不是
    // 点火决策那个更保守的问题。
    const floorMargin = predictTouchdownVelocity(vertical, ctx.env, {
      spec,
      engineCount,
      throttle: ctx.config.throttleMin,
      dryMass: ctx.config.dryMass,
      thrustScale: ctx.config.thrustScale,
      stage,
    })

    // 触地关机（见 shouldCutOff 注释）。必须放在终端模式分支**之前**：那条分支
    // 的所有出口都会经过 applyThrustConstraints 的 minThrust 地板，`aCmd` 就算
    // 给成零向量，回来的推力仍是 minThrust——制导层没法用"指令幅值"表达关机，
    // 只能显式地把 engineCount 发成 0。
    if (cutOff || (netMission ? derived.terminalHeight <= 0 : shouldCutOff(altitude, vertical.verticalSpeed, gravityMag, floorMargin))) {
      cutOff = true
      const ballistic = ballisticTouchdownSpeed(altitude, vertical.verticalSpeed, gravityMag)
      const touchdownSpeed = ballistic.toFixed(2)
      return {
        phase: state.phase,
        aCmd: V.zero(),
        // 关机后推力向量没有意义，姿态指令给"竖直向上"，让姿态回路把箭体扶正——
        // 触地姿态角本身就是验收判据之一。
        qCmd: attitudeFromEnuThrustDirection({ x: 0, y: 0, z: 1 }, ctx.targetSite, state.t, ctx.frames),
        engineCount: 0,
        throttle: 0,
        debug: {
          tGo: NaN,
          zem: NaN,
          zev: NaN,
          ignitionMargin: ignitionMargin(derived),
          ignitionAltitude: Number.NaN,
          impactPointError: NaN,
          saturated: ['engine_cutoff'],
          iterations: 0,
          reason: `触地关机：最低油门也会在空中停住，自由落体触地速度 ${touchdownSpeed} m/s`,
          reasonEn: `Touchdown cutoff: even minimum throttle would arrest descent above ground. Ballistic touchdown speed ${touchdownSpeed} m/s`,
        },
      }
    }

    // 触发条件是**可行带的两端**，中间那段才归 ZEM/ZEV：
    //   floorMargin <= 0 —— 连节流下限都绰绰有余，继续按能量最优走只会把这份
    //                       富余浪费成"v 提前归零被 TWR_min>1 顶着爬升"的死结；
    //   margin > 0      —— 反面：满油门都已经不够，预测触地速度为正（实测这
    //                       条链上一直报 +60 m/s 量级）。这时竖直方向没有任何
    //                       余量可以让给横向，而 ZEM/ZEV 仍会按方向锥把满额的
    //                       sin(20°)≈25 m/s² 花在横向上，去追一个物理上追不到
    //                       的目标——着陆燃烧只有约 5 秒，横向最多搬 300m，而
    //                       实测 ZEM 全程稳定在 1200~1760m 几乎不降。代价是竖
    //                       直减速被 cos(20°) 折掉、水平速度反而在最后 300m 里
    //                       从 38 涨到 65 m/s，竖直和水平两头都保不住。
    //
    // 两端都没有可交易的余地，都应该把推力整体交给油门解算器；只有中间那段
    // "停得住、但还有富余可以拿去修落点"的区间才是 ZEM/ZEV 真正的用武之地。
    // 装订风场对近竖直箭体产生的侧向气动加速度前馈（零风时严格为 0）。
    // 细长圆柱体在近竖直下落时的法向力 CN(α) = 2·sin(α)·cos(α) = 2·(|v_h|/|v|)·(|v_z|/|v|)，
    // 化简得 F_N = ρ·S_ref·|v_z|·(-v_h)；取含风相对气流与无风对地速度的差量作为纯风扰前馈。
    let windDistX = 0
    let windDistY = 0
    const windEnu = ctx.env.wind(altitudeMsl)
    if (windEnu.x * windEnu.x + windEnu.y * windEnu.y > 1e-9) {
      const atm = ctx.env.atmosphere(altitudeMsl)
      const vax = v.x - windEnu.x
      const vay = v.y - windEnu.y
      const vaz = v.z - windEnu.z
      const vAirSpeed = Math.sqrt(vax * vax + vay * vay + vaz * vaz)
      const vSpeed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
      const coeff = (atm.density * spec.refArea) / mass
      const aAirX = vAirSpeed > 1e-6 ? -coeff * Math.abs(vaz) * vax : 0
      const aAirY = vAirSpeed > 1e-6 ? -coeff * Math.abs(vaz) * vay : 0
      const aNoWindX = vSpeed > 1e-6 ? -coeff * Math.abs(v.z) * v.x : 0
      const aNoWindY = vSpeed > 1e-6 ? -coeff * Math.abs(v.z) * v.y : 0
      windDistX = aAirX - aNoWindX
      windDistY = aAirY - aNoWindY
    }

    let projection: GuidanceDebug['projection']
    const singleEngineApproach = singleEngineFlare && engineCount === lowCount
    if (singleEngineApproach || (!stage && (altitude < TERMINAL_ALTITUDE || floorMargin <= 0 || margin > 0))) {
      terminalMode = true
      let verticalAccelCmd: number
      if (singleEngineApproach) {
        // 单机最低推重比小于 1，用下降率闭环给横向修正和扶正留出时间。
        const speedSlope = 0.24
        const targetContactSpeed = netMission ? 1.4 : TERMINAL_TARGET_TOUCHDOWN_SPEED
        const brakingSpeed = Math.sqrt(targetContactSpeed ** 2 + 2 * finalDecel * altitude)
        const approachSpeed = targetContactSpeed + speedSlope * altitude
        const targetSpeed = Math.min(brakingSpeed, approachSpeed)
        const targetDecel = brakingSpeed < approachSpeed ? finalDecel : speedSlope * targetSpeed
        verticalAccelCmd = Math.max(0, gravityMag + targetDecel + 0.85 * (vertical.verticalSpeed - targetSpeed))
      } else {
        const throttleSolve = solveTerminalThrottle(vertical, ctx.env, engineCount, spec, ctx.config.dryMass,
          ctx.config.thrustScale, ctx.config.throttleMin)
        verticalAccelCmd = (throttleSolve.throttle * engineCount * perEngineThrust) / mass
      }
      const maxAccelAvail = (engineCount * perEngineThrust) / mass
      const lateralCapByAngle = verticalAccelCmd * Math.tan(thrustCone)
      const lateralCapByMagnitude = Math.sqrt(Math.max(0, maxAccelAvail ** 2 - verticalAccelCmd ** 2))
      const lateralCap = Math.min(lateralCapByAngle, lateralCapByMagnitude)
      const positionGain = singleEngineApproach ? 0.05 : 0
      const velocityGain = singleEngineApproach ? 0.38 : TERMINAL_LATERAL_KP
      let lateral: Vec3
      if (netMission && singleEngineApproach) {
        lateral = V.create(-0.10 * r.x - 0.55 * v.x - windDistX, -0.10 * r.y - 0.55 * v.y - windDistY, 0)
      } else {
        lateral = V.create(-velocityGain * v.x - positionGain * r.x - windDistX,
          -velocityGain * v.y - positionGain * r.y - windDistY, 0)
      }
      const lateralCmd = V.clampMagnitude(lateral, lateralCap)
      aCmd = {
        x: lateralCmd.x,
        y: lateralCmd.y,
        z: verticalAccelCmd,
      }
    } else {
      const aim = stage ? { ...r, z: r.z - handoffHeight } : r
      const handoffVelocity = stage ? V.create(0, 0, -switchSpeed) : undefined
      let tGoConverged = true
      if (stage) {
        tGoOut = Math.max(T_GO_MIN, 2 * (altitude - handoffHeight) / (vertical.verticalSpeed + switchSpeed))
      } else {
        const tGoResult = solveTGo(r, v, g, prevTGo ?? undefined)
        tGoConverged = tGoResult.converged
        tGoIterations = tGoResult.iterations
        // 牛顿迭代发散时回退到上一周期解。
        tGoOut = tGoResult.converged ? tGoResult.tGo
          : prevTGo !== null ? clamp(prevTGo - 0.1, T_GO_MIN, T_GO_MAX) : T_GO_MIN
        tGoOut = Math.min(tGoOut, verticalTimeBudget(altitude, v.z))
        prevTGo = tGoOut
      }

      const gEff = windDistX !== 0 || windDistY !== 0 ? { x: windDistX, y: windDistY, z: g.z } : g
      const zemZev = zemZevAcceleration(aim, v, gEff, tGoOut, handoffVelocity)
      projection = { kind: 'zem', offset: V.negate(zemZev.zem), converged: tGoConverged }
      zemMag = V.length(zemZev.zem)
      zevMag = V.length(zemZev.zev)
      const maxAccelAvail = (engineCount * perEngineThrust) / mass
      // 竖直减速有富余时从满推力中预留横向配额。常规着陆只补偿风扰，
      // 网捕三机段还要在单机接管前完成归中，因此无风也预留配额。
      const windMag = Math.hypot(windDistX, windDistY)
      const netHandoff = netMission && stage !== undefined
      const reserveFrac = netHandoff
        ? clamp((-margin - 4) / 20, 0, 1)
        : windMag > 1e-6 && margin < -10 ? clamp((-margin - 10) / 30, 0, 1) : 0
      const reserveAngle = netHandoff ? 18 * DEG : 14 * DEG
      const vertCap = reserveFrac > 0 ? maxAccelAvail * Math.cos(reserveAngle * reserveFrac) : maxAccelAvail
      const gatedInputCmd =
        reserveFrac > 0 && zemZev.aCmd.z > vertCap
          ? { x: zemZev.aCmd.x, y: zemZev.aCmd.y, z: vertCap }
          : zemZev.aCmd
      // 横向可行性闸门（见 applyLateralFeasibilityGate 注释）。放在
      // applyThrustConstraints 之前，是为了让"削减"发生在横向而不是等比缩小
      // 整条指令——后者会把竖直分量一起稀释掉。
      const gate = applyLateralFeasibilityGate({
        aCmd: gatedInputCmd,
        r,
        v,
        // 网捕三机组由中心 N 型独立提供 TVC，交接前保留姿态跟踪时间。
        tGo: netHandoff ? Math.max(3.25, tGoOut) : tGoOut,
        maxAccelAvail,
        coneHalfAngleRad: thrustCone,
        disturbanceLat: windMag > 1e-6 ? { x: windDistX, y: windDistY } : undefined,
        trackHandoff: netHandoff,
      })
      if (gate.gated) saturated.push('lateral_authority')
      aCmd = gate.aCmd
    }

    const thrustMinTotal = engineCount * perEngineThrust * ctx.config.throttleMin
    const thrustMaxTotal = engineCount * perEngineThrust
    const constrained = applyThrustConstraints({
      aCmd,
      mass,
      minThrust: thrustMinTotal,
      maxThrust: thrustMaxTotal,
      coneHalfAngleRad: thrustCone,
    })
    saturated.push(...constrained.saturated)

    const throttle = clamp(constrained.thrust / (engineCount * perEngineThrust), ctx.config.throttleMin, 1.0)

    const thrustDirEnu = V.length(constrained.aCmd) > 1e-9 ? V.normalize(constrained.aCmd) : { x: 0, y: 0, z: 1 }
    let qCmd: GuidanceCommand['qCmd']
    if (singleEngineApproach) {
      // 单机末段仅跟踪推力轴，避免让滚转误差占用末段姿态机动的角速度额度。
      const bodyAxis = Q.rotate(state.q, V.create(1, 0, 0))
      const thrustDirEci = ctx.frames.enuVectorToEci(thrustDirEnu, ctx.targetSite, state.t)
      qCmd = Q.multiply(Q.fromVectors(bodyAxis, thrustDirEci), state.q)
      if (netMission && altitude < 160) {
        // 在拉网收紧前将四组钩对准井字四角，只绕推力轴转到最近的等效方位。
        const belly = Q.rotate(qCmd, V.create(0, 0, 1))
        const north = ctx.frames.enuVectorToEci(V.create(0, 1, 0), ctx.targetSite, state.t)
        const reference = V.normalize(V.rejectFrom(north, thrustDirEci))
        const turn = Math.atan2(V.dot(thrustDirEci, V.cross(belly, reference)), V.dot(belly, reference))
        const quarterTurn = Math.PI / 2
        qCmd = Q.multiply(Q.fromAxisAngle(thrustDirEci, turn - Math.round(turn / quarterTurn) * quarterTurn), qCmd)
      }
    } else {
      qCmd = attitudeFromEnuThrustDirection(thrustDirEnu, ctx.targetSite, state.t, ctx.frames)
    }

    // 报给外部的裕度走**点火判据**口径（单台机 + IGNITION_TARGET_MARGIN），与
    // 下面 debug.ignitionAltitude 是同一条曲线。上面那个 margin 是"本周期选中
    // 台数下立即点火会怎样"，只服务于本函数内部的终端模式判定，两者口径不同，
    // 不能混用：装配层的点火判据与 aeroDescent 报出的裕度必须是同一条曲线。
    const criterionMargin = ignitionMargin(derived)

    const reasons = buildReason({
      terminalMode,
      altitude,
      tGo: tGoOut,
      zem: zemMag,
      zev: zevMag,
      throttle,
      saturated,
      ignitionMargin: criterionMargin,
    })

    const debug: GuidanceDebug = {
      projection,
      tGo: tGoOut,
      zem: zemMag,
      zev: zevMag,
      ignitionMargin: criterionMargin,
      // 燃烧已经开始，"该在什么高度点火"不再是待答问题——如实报 NaN，而不是
      // 每周期花十几轮二分去算一个没有消费者的数（见上方 `margin` 处的说明）。
      // 装配层的点火判据有 `!ignitionLatched` 守着，读不到这个字段。
      ignitionAltitude: Number.NaN,
      impactPointError: NaN,
      saturated,
      iterations: tGoIterations,
      ...reasons,
    }

    return {
      // LEG_DEPLOY 阶段沿用同一套 ZEM/ZEV + 终端修正逻辑（着陆腿展开不改变
      // 制导律，只是执行机构额外展开着陆腿），回显真实的当前阶段而不是
      // 硬编码 LANDING_BURN，供 UI/遥测按阶段着色时不至于把两者混同。
      phase: state.phase,
      aCmd: constrained.aCmd,
      qCmd,
      engineCount,
      throttle,
      debug,
    }
  }

  const exportSnapshot = () => ({ prevTGo, prevEngineCount, cutOff, prevIgnitionAltitude, prevSingleUsable,
    catchBurn: catchBurn?.exportSnapshot(), ...(hoverBurn && { hoverBurn: hoverBurn.exportSnapshot() }) })
  return {
    compute, ignitionMargin, ignitionAltitude,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      ;({ prevTGo, prevEngineCount, cutOff, prevIgnitionAltitude, prevSingleUsable } = snap)
      marginCache = null
      criterionCache = null
      if (snap.catchBurn) catchBurn?.restoreSnapshot(snap.catchBurn)
      if (snap.hoverBurn) hoverBurn?.restoreSnapshot(snap.hoverBurn)
    },
  }
}

function buildReason(info: {
  terminalMode: boolean
  altitude: number
  tGo: number
  zem: number
  zev: number
  throttle: number
  saturated: string[]
  ignitionMargin: number
}): Pick<GuidanceDebug, 'reason' | 'reasonEn'> {
  const saturation = info.saturated.join('/')
  const satText = saturation ? `饱和于 ${saturation}` : '未饱和'
  const satTextEn = saturation ? `saturated at ${saturation}` : 'within limits'
  const throttlePct = (info.throttle * 100).toFixed(0)
  // 本函数只服务燃烧中的阶段（LANDING_BURN / LEG_DEPLOY），所以措辞是"减速余量"
  // 而不是"点火余量"，也不再提点火高度——点火早已发生，那个量在这里没有意义。
  // ignitionMargin 的口径不变（同 `predictTouchdownVelocity`）：负值表示照当前
  // 状态立即全推力烧下去仍有富余，正值表示已经来不及、会撞得太快。
  const margin = Number.isFinite(info.ignitionMargin) ? info.ignitionMargin.toFixed(1) : undefined
  const [marginText, marginTextEn] = margin === undefined
    ? ['减速余量不可解（燃料耗尽或超时）', 'Burn margin unavailable (out of propellant or timed out)']
    : info.ignitionMargin >= 0
      ? [`减速已不足，预测触地速度 +${margin} m/s`, `Insufficient braking, predicted touchdown speed +${margin} m/s`]
      : [`减速余量 ${margin} m/s`, `Burn margin ${margin} m/s`]

  if (info.terminalMode) {
    const altitude = info.altitude.toFixed(1)
    return {
      reason: `高度 ${altitude}m，进入终端模式抑制横向机动，节流 ${throttlePct}%（${satText}），${marginText}`,
      reasonEn: `Altitude ${altitude} m. Terminal guidance limits lateral motion, throttle ${throttlePct}% (${satTextEn}), ${marginTextEn}`,
    }
  }
  const converged = margin !== undefined && Math.abs(info.ignitionMargin) < 3
  const tGo = info.tGo.toFixed(1)
  const zem = info.zem.toFixed(1)
  const zev = info.zev.toFixed(1)
  return {
    reason: `t_go=${tGo}s，ZEM=${zem}m，ZEV=${zev}m/s，节流 ${throttlePct}%（${satText}），${marginText} → ` +
      (converged ? '收敛良好，保持当前推力剖面' : '持续修正'),
    reasonEn: `t_go=${tGo} s, ZEM=${zem} m, ZEV=${zev} m/s, throttle ${throttlePct}% (${satTextEn}), ${marginTextEn} → ` +
      (converged ? 'Converging well, holding current thrust profile' : 'Continuing corrections'),
  }
}
