/**
 * 再入段制导（docs/03 第 3 节）：再入点火的目标是热防护而非落点精度。
 * 一维反解燃烧时长，使 40km 高度处的速度落到目标值，同时对峰值动压做保护。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, SimConfig, Vec3, VehicleState } from '@/types'
import { V, bisect } from '@/core/math'
import { ENTRY_TARGET_SPEED } from '@/core/constants'
import { engineIsp, engineThrust, massFlowRate, vehicleSpec } from '@/vehicle/spec'
import {
  attitudeFromEnuThrustDirection,
  predictImpactPoint,
  ballisticReferenceElevation,
  ballisticSurfaceHeight,
  predictStateAfterApogeeAtAltitude,
  predictStateAtAltitude,
  rk2BallisticStep,
  type BallisticState,
  type GuidanceContext,
  type ImpactPrediction,
} from './predictor'

const BURN_STEP_DT = 0.2
const TARGET_ALTITUDE = 40_000 // m，docs/03 第 3 节
export const ENTRY_TRIGGER_ALTITUDE = 70_000 // m
export const ENTRY_VELOCITY_LIMIT = 1_100 // m/s，docs：v_limit ≈ 1,100 m/s
const MAX_BURN_DURATION = 40 // s，docs 典型值 ~20~30s，留余量
const PEAK_Q_LIMIT = 70_000 // Pa，docs/03 第 3 节
const PEAK_Q_SCAN_HORIZON = 60 // s
const PEAK_Q_SCAN_DT = 0.5
const BURN_EXTENSION_STEP = 2 // s，超过峰值动压保护限值时的延长步长
const MAX_EXTENSION_ATTEMPTS = 5

function targetVelocity(config: SimConfig): number {
  return config.entryTargetSpeed ?? ENTRY_TARGET_SPEED[config.recoveryMode]
}

/** 按箭型的再入点火编组沿反向速度矢量减速，返回燃烧结束时的弹道状态。 */
function simulateEntryBurn(
  position: Vec3,
  velocity: Vec3,
  mass: number,
  burnDuration: number,
  ctx: GuidanceContext,
): BallisticState {
  const spec = vehicleSpec(ctx.config.vehicle)
  const dryMass = ctx.config.dryMass
  const thrustScale = ctx.config.thrustScale
  const engineCount = spec.engineUsage.entry
  const env = ctx.env
  const referenceElevation = ballisticReferenceElevation(ctx.targetSite)
  let px = position.x
  let py = position.y
  let pz = position.z
  let vx = velocity.x
  let vy = velocity.y
  let vz = velocity.z
  let m = mass
  let remaining = burnDuration > 0 ? burnDuration : 0

  while (remaining > 0) {
    if (m <= dryMass) break

    const dt = remaining < BURN_STEP_DT ? remaining : BURN_STEP_DT
    const altitude = Math.max(0, pz + referenceElevation)
    const pressure = env.atmosphere(altitude).pressure
    const thrust = engineCount * engineThrust(spec, pressure, thrustScale)
    const isp = engineIsp(spec, pressure)
    const g = env.gravityMagnitude(altitude)
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz)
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
    let tax = 0
    let tay = 0
    let taz = aThrust
    if (speed > 1e-6) {
      tax = (-vx / speed) * aThrust
      tay = (-vy / speed) * aThrust
      taz = (-vz / speed) * aThrust
    }

    vx += (tax + dax) * dt
    vy += (tay + day) * dt
    vz += (taz - g + daz) * dt
    px += vx * dt
    py += vy * dt
    pz += vz * dt
    const mNext = m - massFlowRate(thrust, isp) * dt
    m = mNext > dryMass ? mNext : dryMass
    remaining -= dt
  }

  return { t: 0, position: { x: px, y: py, z: pz }, velocity: { x: vx, y: vy, z: vz }, mass: m }
}

/** 燃烧 burnDuration 秒后继续无动力下坠，返回到达 40km 高度时的速度大小 (m/s)。 */
export function speedAt40km(position: Vec3, velocity: Vec3, mass: number, burnDuration: number, ctx: GuidanceContext): number {
  const afterBurn = simulateEntryBurn(position, velocity, mass, burnDuration, ctx)
  const crossing = predictStateAtAltitude(afterBurn, TARGET_ALTITUDE, ctx.env, ctx.targetSite)
  return V.length(crossing.state.velocity)
}

/**
 * 燃烧后继续无动力下坠，扫描一段时间内的动压峰值——再入点火真正关心的
 * 是"减速够不够快，能不能在稠密大气层前把速度压下来"，需要看燃烧结束后
 * 继续下坠一段的动压走势，而不只是燃烧瞬间的值。
 *
 * 扫描下限是 TARGET_ALTITUDE（40km，交接给 AERO_DESCENT 的高度），不是地面：
 * 40km 以下的减速与姿态整形是气动下降段（栅格翼主动控气动力）的职责，不归
 * 再入点火管。之前这里一直扫到地面（或 60s 超时），任何弹道式（无升力）下坠
 * 到低空都必然穿过 70kPa——那是海平面附近稠密大气的物理必然结果，不是再入
 * 点火没烧够——于是这个保护逻辑会误判"需要延长燃烧"，一路烧到几乎耗尽推进
 * 剂也压不住那个本就不归它管的低空动压峰值，把后续着陆段的燃料预算吃光。
 */
function predictPeakDynamicPressureAfterBurn(afterBurn: BallisticState, ctx: GuidanceContext): number {
  const referenceElevation = ballisticReferenceElevation(ctx.targetSite)
  const surfaceHeight = ballisticSurfaceHeight(ctx.targetSite)
  let s = afterBurn
  const density0 = ctx.env.atmosphere(Math.max(s.position.z + referenceElevation, 0)).density
  let peak = 0.5 * density0 * V.lengthSq(s.velocity)
  const steps = PEAK_Q_SCAN_HORIZON / PEAK_Q_SCAN_DT
  for (let i = 0; i < steps; i++) {
    s = rk2BallisticStep(s, ctx.env, ctx.targetSite, PEAK_Q_SCAN_DT)
    if (s.position.z <= surfaceHeight) break
    // 高度判定必须先于动压采样：粗步长（0.5s×数百 m/s）可能一步就跨过
    // TARGET_ALTITUDE，若先采样再判定，会把"已经越过交接高度之后"那个点
    // 的大气密度也算进峰值——越界样本天然更稠密，会把峰值污染成本不属于
    // 再入点火职责范围的数字。
    const altitude = s.position.z + referenceElevation
    if (altitude <= TARGET_ALTITUDE) break
    const density = ctx.env.atmosphere(altitude).density
    const q = 0.5 * density * V.lengthSq(s.velocity)
    if (q > peak) peak = q
  }
  return peak
}

export interface EntryBurnSolveResult {
  tBurn: number
  converged: boolean
  iterations: number
  peakDynamicPressure: number
}

/**
 * 一维二分法反解燃烧时长（docs/03 第 3 节），随后检查峰值动压：超限时按
 * 固定步长延长燃烧时间——延长燃烧等价于把 40km 处的目标速度压得更低，
 * 直接在"燃烧时长"这一个变量上做扩展，避免再引入第二个求解维度。
 */
export function solveEntryBurnDuration(
  position: Vec3,
  velocity: Vec3,
  mass: number,
  ctx: GuidanceContext,
): EntryBurnSolveResult {
  const vTarget = targetVelocity(ctx.config)
  const maxBurnDuration = ctx.config.entryMaxBurnDuration ?? MAX_BURN_DURATION
  const residual = (tBurn: number) => speedAt40km(position, velocity, mass, tBurn, ctx) - vTarget

  const f0 = residual(0)
  let tBurn: number
  let converged: boolean
  let iterations = 0
  if (f0 <= 0) {
    // 当前速度已经不超过目标值，不需要点火
    tBurn = 0
    converged = true
  } else {
    const fMax = residual(maxBurnDuration)
    if (fMax >= 0) {
      // 即使烧满上限也降不到目标速度：取上限作为尽力而为的解
      tBurn = maxBurnDuration
      converged = false
    } else {
      const result = bisect(residual, 0, maxBurnDuration, { tol: 0.5, maxIter: 30 })
      tBurn = result.root
      converged = result.converged
      iterations = result.iterations
    }
  }

  let afterBurn = simulateEntryBurn(position, velocity, mass, tBurn, ctx)
  let peakQ = predictPeakDynamicPressureAfterBurn(afterBurn, ctx)
  let extensions = 0
  while (peakQ > PEAK_Q_LIMIT && tBurn < maxBurnDuration && extensions < MAX_EXTENSION_ATTEMPTS) {
    tBurn = Math.min(maxBurnDuration, tBurn + BURN_EXTENSION_STEP)
    afterBurn = simulateEntryBurn(position, velocity, mass, tBurn, ctx)
    peakQ = predictPeakDynamicPressureAfterBurn(afterBurn, ctx)
    extensions++
  }

  return { tBurn, converged, iterations: iterations + extensions, peakDynamicPressure: peakQ }
}

/**
 * 预报**下降段**穿过再入交接高度（70km）时的弹道状态。
 * 这条弹道在预报窗口内到不了交接高度时返回 null。
 *
 * 两处实现要点：
 *
 * 1. **必须先滑过远地点**。predictStateAtAltitude 有一条"当前高度已低于目标
 *    就原样返回"的短路，而返场燃烧结束时箭体常常在 70km 以下**正在爬升**
 *    （返场弹道远地点在 180km 量级），直接调用会把交接点误判成当下这一刻。
 * 2. **步长可调，两个调用场景对精度的要求差一个量级**。姿态预摆只需要一个
 *    方向（滑行段在 70km 以上几乎无阻力、轨迹平滑，粗步长的影响远小于姿态环
 *    自身的跟踪误差），而返场落点预报要拿这里的**位置**继续往下积分，步长粗
 *    了会直接变成落点偏差。默认取粗值服务前者，后者显式传细步长。
 */
export function predictEntryInterfaceState(
  initial: BallisticState,
  ctx: GuidanceContext,
  opts: { dt?: number; maxTime?: number } = {},
): BallisticState | null {
  return predictStateAfterApogeeAtAltitude(initial, ctx.config.entryBurnAltitude ?? ENTRY_TRIGGER_ALTITUDE, ctx.env, ctx.targetSite, opts)
}

/**
 * 预报下降段穿过再入交接高度时的 ENU 速度矢量。
 * 供滑行段提前摆好再入姿态使用，见 guidance/index.ts 的 COAST 分支。
 */
export function predictEntryInterfaceVelocity(initial: BallisticState, ctx: GuidanceContext): Vec3 | null {
  return predictEntryInterfaceState(initial, ctx)?.velocity ?? null
}

/**
 * 把再入减速燃烧算进落点预报：滑过远地点 → 下降穿过 70km 交接高度 →
 * 沿逆速度方向减速燃烧 burnDuration 秒 → 继续无动力弹道直到落地。
 *
 * 供返场目标函数使用（boostback.ts）。纯弹道预报会系统性高估射程——逆速度
 * 减速让实际落点比弹道落点前移上千米，返场若瞄着弹道落点烧，等于把这段
 * 前移量整个留给下游去补。
 *
 * **burnDuration 由调用方传入而不在这里反解**，两个原因：
 * 1. 反解一次要跑十几趟燃烧+滑行积分，而返场目标函数每个制导周期要调用
 *    八次（4 次有限差分 × 2 次牛顿迭代），成本会乘八。
 * 2. 更要紧的是**数值**：solveEntryBurnDuration 的二分容差是 0.5s，把它塞进
 *    目标函数意味着输出被量化到 0.5s 的台阶上。而返场的有限差分步长
 *    DELTA_T_BURN 恰好也是 0.5s，落点对燃烧时长的敏感度可达 2~3 万 m/s
 *    量级（见 boostback.ts 注释）——台阶跳变会直接污染雅可比。
 * 调用方每周期解一次、在整个周期内冻结，既省成本又让目标函数保持光滑。
 *
 * 若给进来的状态**已经在交接高度以下且正在下降**，交接点就是此刻——减速燃烧
 * 从当前状态起算，这是 predictEntryInterfaceState 的既有语义（见 entry.test.ts
 * 对应用例），不是退化处理。
 */
export function predictImpactPointFromEntryInterface(
  atInterface: BallisticState | null,
  initial: BallisticState,
  burnDuration: number,
  ctx: GuidanceContext,
): ImpactPrediction {
  if (atInterface === null) {
    // 预报窗口内根本落不了地（例如轨迹接近水平）：没有交接点可言，退回纯弹道。
    return predictImpactPoint(initial, ctx.env, ctx.targetSite)
  }
  const afterBurn = simulateEntryBurn(
    atInterface.position,
    atInterface.velocity,
    atInterface.mass,
    burnDuration,
    ctx,
  )
  return predictImpactPoint({ ...afterBurn, t: atInterface.t }, ctx.env, ctx.targetSite)
}

export function predictImpactPointThroughEntryBurn(
  initial: BallisticState,
  burnDuration: number,
  ctx: GuidanceContext,
): ImpactPrediction {
  // 交接点的位置要继续往下积分成落点，用与落点预报同量级的细步长。
  const atInterface = predictEntryInterfaceState(initial, ctx, { dt: 0.5 })
  return predictImpactPointFromEntryInterface(atInterface, initial, burnDuration, ctx)
}

/** 下降穿过任务再入高度门限后，若预测 40 km 处速度超限则点火。 */
export function shouldTriggerEntryBurn(derived: DerivedState, ctx: GuidanceContext): boolean {
  if (ctx.config.entryBurnAltitude !== undefined && derived.verticalSpeed >= 0) return false
  if (derived.altitude >= (ctx.config.entryBurnAltitude ?? ENTRY_TRIGGER_ALTITUDE)) return false
  const crossing = predictStateAtAltitude(
    { t: 0, position: derived.enuPosition, velocity: derived.enuVelocity, mass: derived.mass },
    TARGET_ALTITUDE,
    ctx.env,
    ctx.targetSite,
  )
  const speedLimit = ctx.config.vehicle === 'NEW_GLENN' ? targetVelocity(ctx.config) : ENTRY_VELOCITY_LIMIT
  return V.length(crossing.state.velocity) > speedLimit
}

export interface EntryGuidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
}

export function createEntryGuidance(ctx: GuidanceContext): EntryGuidance {
  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const position = derived.enuPosition
    const velocity = derived.enuVelocity
    const mass = derived.mass

    const solved = solveEntryBurnDuration(position, velocity, mass, ctx)
    const burning = solved.tBurn > 0.05
    const thrustDir = V.length(velocity) > 1e-6 ? V.normalize(V.negate(velocity)) : V.create(0, 0, 1)
    const qCmd = attitudeFromEnuThrustDirection(thrustDir, ctx.targetSite, state.t, ctx.frames)

    const saturated: string[] = []
    if (!solved.converged) saturated.push('burn_duration_max')
    if (solved.peakDynamicPressure > PEAK_Q_LIMIT) saturated.push('dynamic_pressure_limit')

    const vTarget = targetVelocity(ctx.config)
    const burn = solved.tBurn.toFixed(1)
    const peakPressure = (solved.peakDynamicPressure / 1000).toFixed(1)
    const saturation = saturated.join('/')

    const debug: GuidanceDebug = {
      tGo: NaN,
      zem: NaN,
      zev: NaN,
      ignitionMargin: NaN,
      ignitionAltitude: NaN,
      impactPointError: NaN,
      saturated,
      iterations: solved.iterations,
      reason: burning
        ? `再入减速燃烧 ${burn}s（目标 40km 处速度 ${vTarget}m/s），预测峰值动压 ${peakPressure}kPa${saturation ? `（${saturation}）` : ''}`
        : '当前速度已满足 40km 处限速要求，无需点火',
      reasonEn: burning
        ? `Entry burn ${burn} s (target ${vTarget} m/s at 40 km), predicted peak dynamic pressure ${peakPressure} kPa${saturation ? ` (${saturation})` : ''}`
        : 'Speed is already within the 40 km limit, so no burn is needed',
    }

    return {
      phase: 'ENTRY_BURN',
      aCmd: V.zero(),
      qCmd,
      engineCount: burning ? vehicleSpec(ctx.config.vehicle).engineUsage.entry : 0,
      throttle: burning ? 1.0 : 0,
      debug,
    }
  }

  return { compute }
}
