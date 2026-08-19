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
import { DEG, V, bisect, clamp, newtonSolve, solveQuarticReal } from '@/core/math'
import { engineIsp, engineThrust, massFlowRate } from '@/vehicle/falcon9'
import { attitudeFromEnuThrustDirection, type GuidanceContext } from './predictor'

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
export function zemZevAcceleration(r: Vec3, v: Vec3, g: Vec3, tGo: number): ZemZevResult {
  const tGo2 = tGo * tGo
  // ZEM = r_f - (r + v·tgo + ½g·tgo²)，r_f = 0
  const zem = V.negate(V.add(r, V.add(V.scale(v, tGo), V.scale(g, 0.5 * tGo2))))
  // ZEV = v_f - (v + g·tgo)，v_f = 0
  const zev = V.negate(V.add(v, V.scale(g, tGo)))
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
  /** 海拔 (m)，>= 0 */
  altitude: number
  /** 竖直速度，向下为正 (m/s) */
  verticalSpeed: number
  /** 当前总质量 (kg) */
  mass: number
}

export interface TouchdownPredictionOptions {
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
}

/** (h,v,m) 处的竖直加速度（向下为正）与当时的推力/比冲，供 RK2 中点法复用。 */
function verticalAccel(
  h: number,
  v: number,
  m: number,
  env: EnvironmentModel,
  opts: TouchdownPredictionOptions,
  thrustScale: number,
): { a: number; thrust: number; isp: number } {
  const pressure = env.atmosphere(Math.max(h, 0)).pressure
  const thrust = opts.engineCount * engineThrust(pressure, thrustScale) * opts.throttle
  const isp = engineIsp(pressure)
  const g = env.gravityMagnitude(Math.max(h, 0))
  const dragMag = env.dragAcceleration(Math.max(h, 0), Math.abs(v), m)
  // 阻力恒与运动方向相反：下落（v>0）时阻力向上，需要从下行加速度里减去
  const dragAccel = v >= 0 ? -dragMag : dragMag
  const a = -thrust / m + g + dragAccel
  return { a, thrust, isp }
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

  let h = initial.altitude
  let v = initial.verticalSpeed
  let m = initial.mass
  let t = 0

  if (h <= 0) return Math.max(v, 0)

  while (t < maxTime) {
    if (m <= opts.dryMass) return Number.POSITIVE_INFINITY

    // RK2（中点法）：触地速度对点火时机的局部灵敏度很陡（实测约 3~4 (m/s)/m），
    // 一阶半隐式欧拉即便配合末步插值，全程累积的截断误差仍能达到 5 m/s 量级，
    // 足以让 suicide burn 判据失准。二阶格式把同样步长下的误差压低一个量级，
    // 不需要把步长缩到不现实的地步就能满足触地精度要求。
    const k1 = verticalAccel(h, v, m, env, opts, thrustScale)
    const gAt = env.gravityMagnitude(Math.max(h, 0))
    const vMid = v + k1.a * (dt / 2)
    const hMid = h - v * (dt / 2)
    const mMid = m - massFlowRate(k1.thrust, k1.isp) * (dt / 2)
    const k2 = verticalAccel(hMid, vMid, mMid, env, opts, thrustScale)

    const vNext = v + k2.a * dt
    const hNext = h - vMid * dt
    const mNext = m - massFlowRate(k2.thrust, k2.isp) * dt

    // 跨越临界条件的那一步内做线性插值，把结果对齐到临界时刻，避免步长本身
    // 引入的量化偏差（自由下坠段速度可达 200+ m/s，粗步长对应每步数米跨度）。
    if (vNext <= 0 && hNext > 0) {
      const denom = v - vNext
      const frac = Math.abs(denom) > 1e-9 ? v / denom : 0
      const hAtZeroV = h + (hNext - h) * frac
      return -Math.sqrt(2 * gAt * Math.max(hAtZeroV, 0))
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

function verticalFreeFallAccel(h: number, v: number, m: number, env: EnvironmentModel): number {
  const alt = Math.max(h, 0)
  const g = env.gravityMagnitude(alt)
  const dragMag = env.dragAcceleration(alt, Math.abs(v), m)
  const dragAccel = v >= 0 ? -dragMag : dragMag
  return g + dragAccel
}

/**
 * 从当前状态无动力自由下坠到目标高度，返回到达时的竖直速度（向下为正）。
 * 同样用 RK2 中点法 + 末步线性插值，原因与 predictTouchdownVelocity 一致：
 * 自由下坠段速度可达 200+ m/s，精度不够会让 solveIgnitionAltitude 的二分
 * 搜索收敛到偏差数米到十几米的错误点火高度。
 */
function freeFallVelocityAt(
  targetAltitude: number,
  from: VerticalKinematics,
  env: EnvironmentModel,
  dt = 0.02,
): number {
  let h = from.altitude
  let v = from.verticalSpeed
  const m = from.mass
  if (h <= targetAltitude) return v
  while (h > targetAltitude) {
    const a1 = verticalFreeFallAccel(h, v, m, env)
    const vMid = v + a1 * (dt / 2)
    const hMid = h - v * (dt / 2)
    const a2 = verticalFreeFallAccel(hMid, vMid, m, env)

    const vNext = v + a2 * dt
    const hNext = h - vMid * dt
    if (hNext <= targetAltitude) {
      const span = h - hNext
      const frac = span > 1e-9 ? (h - targetAltitude) / span : 1
      return v + (vNext - v) * frac
    }
    v = vNext
    h = hNext
  }
  return v
}

export interface IgnitionAltitudeResult {
  /** 求解得到的点火高度 (m) */
  altitude: number
  converged: boolean
  iterations: number
}

/**
 * 用二分法求解点火高度 h_ign：候选点火高度 h 对应的"若无动力下坠到 h 再点火"
 * 触地速度，是关于 h 的单调函数——h 越低，无动力下坠积累的速度越大，触地
 * 越快；h 越高，可用减速距离越充裕，触地速度（含 predictTouchdownVelocity
 * 的负值折算）越负。恰好过零的 h 就是 h_ign：早于它点火是浪费，晚于它点火
 * 会以正速度撞地。
 */
export function solveIgnitionAltitude(
  current: VerticalKinematics,
  env: EnvironmentModel,
  opts: TouchdownPredictionOptions,
): IgnitionAltitudeResult {
  const residual = (h: number): number => {
    const vAtH = freeFallVelocityAt(h, current, env)
    return predictTouchdownVelocity({ altitude: h, verticalSpeed: vAtH, mass: current.mass }, env, opts)
  }

  const hi = current.altitude
  if (hi <= 0) return { altitude: 0, converged: true, iterations: 0 }

  const atCurrent = residual(hi)
  if (atCurrent >= 0) {
    // 当前高度立即点火已经触地过快（或恰好为零），说明点火时机已到甚至偏晚，无需二分
    return { altitude: hi, converged: true, iterations: 0 }
  }
  const atGround = residual(0)
  if (atGround < 0) {
    // 兜底：TWR_min > 1 理论上保证贴地点火必然触地过快（残差非负），出现说明参数不自洽
    return { altitude: 0, converged: false, iterations: 0 }
  }

  const result = bisect(residual, 0, hi, { tol: 0.05, maxIter: 40 })
  return { altitude: result.root, iterations: result.iterations, converged: result.converged }
}

// ============================================================
// 5.5 发动机台数选择 / 5.6 终端修正
// ============================================================

const V_SWITCH_3TO1 = 60 // m/s，3-1 模式下切换到单台的速度阈值
const TERMINAL_ALTITUDE = 50 // m，切终端模式的高度
const TERMINAL_KP = 2.0 // 1/s，终端模式竖直速度环增益
const TERMINAL_LATERAL_KP = 1.5 // 1/s，终端模式横向阻尼增益

function selectEngineCount(landingEngineCount: 1 | 3, speed: number): 1 | 3 {
  if (landingEngineCount === 1) return 1
  return speed > V_SWITCH_3TO1 ? 3 : 1
}

/** 终端模式目标下降率：高度越低，目标下降率越小，避免 t_go→0 的数值奇异。 */
function terminalTargetSinkRate(altitude: number): number {
  return -Math.min(2.0, 0.4 * Math.sqrt(Math.max(altitude, 0)))
}

// ============================================================
// 制导调度接口
// ============================================================

export interface LandingGuidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
  /** 供 aeroDescent 复用：当前若立即全推力点火，预测触地速度 (m/s，向下为正)。 */
  ignitionMargin(derived: DerivedState): number
}

export function createLandingGuidance(ctx: GuidanceContext): LandingGuidance {
  let prevTGo: number | null = null

  function verticalKinematics(derived: DerivedState): VerticalKinematics {
    return {
      altitude: Math.max(0, derived.altitude),
      verticalSpeed: -derived.verticalSpeed,
      mass: derived.mass,
    }
  }

  function touchdownOptionsFor(engineCount: 1 | 3): TouchdownPredictionOptions {
    return {
      engineCount,
      throttle: 1.0,
      dryMass: ctx.config.dryMass,
      thrustScale: ctx.config.thrustScale,
    }
  }

  function ignitionMargin(derived: DerivedState): number {
    const speed = V.length(derived.enuVelocity)
    const engineCount = selectEngineCount(ctx.config.landingEngineCount, speed)
    return predictTouchdownVelocity(verticalKinematics(derived), ctx.env, touchdownOptionsFor(engineCount))
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const saturated: string[] = []
    const r = derived.enuPosition
    const v = derived.enuVelocity
    const altitude = Math.max(0, derived.altitude)
    const speed = V.length(v)
    const engineCount = selectEngineCount(ctx.config.landingEngineCount, speed)
    const mass = derived.mass

    const gravityMag = ctx.env.gravityMagnitude(altitude)
    const g: Vec3 = { x: 0, y: 0, z: -gravityMag }
    const pressure = ctx.env.atmosphere(altitude).pressure
    const perEngineThrust = engineThrust(pressure, ctx.config.thrustScale)

    const touchdownOptions = touchdownOptionsFor(engineCount)
    const vertical = verticalKinematics(derived)
    const margin = predictTouchdownVelocity(vertical, ctx.env, touchdownOptions)
    const ignitionResult = solveIgnitionAltitude(vertical, ctx.env, touchdownOptions)

    let aCmd: Vec3
    let zemMag = 0
    let zevMag = 0
    let tGoOut = NaN
    let tGoIterations = 0
    let terminalMode = false

    if (altitude < TERMINAL_ALTITUDE) {
      terminalMode = true
      const targetSink = terminalTargetSinkRate(altitude)
      aCmd = {
        x: -TERMINAL_LATERAL_KP * v.x,
        y: -TERMINAL_LATERAL_KP * v.y,
        z: gravityMag + TERMINAL_KP * (targetSink - v.z),
      }
    } else {
      const tGoResult = solveTGo(r, v, g, prevTGo ?? undefined)
      tGoIterations = tGoResult.iterations
      if (tGoResult.converged) {
        tGoOut = tGoResult.tGo
      } else {
        // 牛顿迭代发散：回退到上一周期解，绝不把发散结果当有效值往下传
        tGoOut = prevTGo !== null ? clamp(prevTGo - 0.1, T_GO_MIN, T_GO_MAX) : T_GO_MIN
      }
      prevTGo = tGoOut

      const zemZev = zemZevAcceleration(r, v, g, tGoOut)
      zemMag = V.length(zemZev.zem)
      zevMag = V.length(zemZev.zev)
      aCmd = zemZev.aCmd
    }

    const thrustMinTotal = engineCount * perEngineThrust * ctx.config.throttleMin
    const thrustMaxTotal = engineCount * perEngineThrust
    const constrained = applyThrustConstraints({
      aCmd,
      mass,
      minThrust: thrustMinTotal,
      maxThrust: thrustMaxTotal,
      coneHalfAngleRad: 20 * DEG,
    })
    saturated.push(...constrained.saturated)

    const throttle = clamp(constrained.thrust / (engineCount * perEngineThrust), ctx.config.throttleMin, 1.0)

    const thrustDirEnu = V.length(constrained.aCmd) > 1e-9 ? V.normalize(constrained.aCmd) : { x: 0, y: 0, z: 1 }
    const qCmd = attitudeFromEnuThrustDirection(thrustDirEnu, ctx.targetSite, state.t, ctx.frames)

    const reason = buildReason({
      terminalMode,
      altitude,
      tGo: tGoOut,
      zem: zemMag,
      zev: zevMag,
      throttle,
      saturated,
      ignitionMargin: margin,
      ignitionAltitude: ignitionResult.altitude,
    })

    const debug: GuidanceDebug = {
      tGo: tGoOut,
      zem: zemMag,
      zev: zevMag,
      ignitionMargin: margin,
      impactPointError: NaN,
      saturated,
      iterations: tGoIterations + ignitionResult.iterations,
      reason,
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

  return { compute, ignitionMargin }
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
  ignitionAltitude: number
}): string {
  const satText = info.saturated.length > 0 ? `饱和于 ${info.saturated.join('/')}` : '未饱和'
  const throttlePct = (info.throttle * 100).toFixed(0)
  // ignitionMargin 由负转正即点火时刻：负值表示"当前立即点火尚有余量"，
  // 正值表示"当前立即点火已触地过快"，数值本身即预测触地速度
  const marginText = Number.isFinite(info.ignitionMargin)
    ? info.ignitionMargin >= 0
      ? `点火窗口已开启，预测触地速度 +${info.ignitionMargin.toFixed(1)} m/s`
      : `尚有余量（等效 ${info.ignitionMargin.toFixed(1)} m/s），预测点火高度约 ${info.ignitionAltitude.toFixed(0)} m`
    : `点火窗口尚未打开，预测点火高度约 ${info.ignitionAltitude.toFixed(0)} m`

  if (info.terminalMode) {
    return `高度 ${info.altitude.toFixed(1)}m，进入终端模式抑制横向机动，节流 ${throttlePct}%（${satText}），${marginText}`
  }
  const convergenceNote =
    Number.isFinite(info.ignitionMargin) && Math.abs(info.ignitionMargin) < 3
      ? '收敛良好，保持当前推力剖面'
      : '持续修正'
  return `t_go=${info.tGo.toFixed(1)}s，ZEM=${info.zem.toFixed(1)}m，ZEV=${info.zev.toFixed(1)}m/s，节流 ${throttlePct}%（${satText}），${marginText} → ${convergenceNote}`
}
