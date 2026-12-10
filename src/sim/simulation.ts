/**
 * 仿真主循环。这是唯一同时看得见全部六层的地方，因此也是各层接线的唯一位置。
 *
 * 三个必须守住的性质（对应 docs/04 第 5 节与 docs/06 §2.1）：
 *
 * 1. **物理步长固定 5 ms**，用累加器消费墙钟时间。绝不能直接拿帧间隔当积分步长——
 *    那样掉一帧就会改变仿真结果，可复现性失效（core/integrator.test.ts 有一条
 *    可复现性断言守着这个前提）。
 * 2. **墙钟增量先按 TIMING.maxFrameTime 截断再乘 timeScale**。顺序反了的话，
 *    切后台标签页几分钟再回来会一次推进上万步，直接卡死。
 * 3. **制导 10 Hz / 控制 100 Hz / 遥测 20 Hz 与物理步长解耦**，用步计数器分频。
 *
 * 数值守护：每步检查状态有限性，一旦出现 NaN 立即停机、置 FAILED，并记录发生
 * 在哪个阶段——阶段 3 调试时这是第一手线索。
 */

import type {
  ActuatorCommand,
  ActuatorState,
  CatchMechanismState,
  CompanionFocusTarget,
  CompanionPhase,
  CompanionSnapshot,
  DerivedState,
  FlightOutcome,
  GuidanceCommand,
  NetCatchMechanismState,
  Phase,
  RenderInterpolation,
  SimConfig,
  Vec3,
  VehicleState,
} from '@/types'
import type { TelemetryView } from './telemetry'
import { createTelemetryStore, formatDecision } from './telemetry'
import {
  altitudeOf,
  createEnvironmentModel,
  createGuidanceFrames,
  createInitialState,
  deriveState,
  enuToEci,
  enuVectorToEci,
  localUp,
  makeDerivativeFn,
  siteEciPosition,
  siteEciVelocity,
} from '@/physics'
import { rk4Step, isStateFinite } from '@/core/integrator'
import { CATCH_SETTLE_TIME_S, EARTH, G0, TIMING } from '@/core/constants'
import { launchSiteFor, siteDatumEquals, surfaceElevationOf, targetSiteFor } from '@/core/sites'
import { clamp, DEG, V, Q } from '@/core/math'
import { catchSettleMotion, contactSurfaceHeight } from '@/core/towerGeometry'
import { NET_GANTRY, netContactSurfaceHeight } from '@/core/netGeometry'
import { createGuidance, shouldEndSuborbitalAscent, type Guidance, type GuidanceContext } from '@/guidance'
import { CATCH_LANDING_DELTA_V, computeMecoPropellantBudget } from '@/guidance/ascent'
import { shouldTriggerEntryBurn as triggerEntryBurn } from '@/guidance/entry'
import { ballisticReferenceElevation } from '@/guidance/predictor'
import { createController, type Controller } from '@/control'
import { allocateFlaps } from '@/control/allocation'
import { starshipAero } from '@/vehicle/aeroModel'
import { vehicleSpec } from '@/vehicle/spec'
import { NEW_SHEPARD_DRAG_BRAKE_ALTITUDE, NEW_SHEPARD_SPEC } from '@/vehicle/newShepard'
import { createActuatorState, updateActuator } from '@/vehicle/actuators'
import { createStateMachine, evaluateTouchdown, type StateMachine } from '@/vehicle/stateMachine'
import {
  createCatchState,
  loweringComplete,
  pinnedBaseHeight,
  takePendingVerdict,
  updateCatch,
  type CatchState,
} from './catch'
import { createNetCatchState, takePendingNetVerdict, updateNetCatch, type NetCatchState } from './netCatch'
import { createTouchdownSettle } from './touchdownSettle'
import { createCompanionCapsule } from './companionCapsule'

/** 仿真停机原因。null 表示仍在运行，含触地和捕获后的缓冲。 */
export type StopReason = 'TOUCHDOWN' | 'CATCH' | 'FAILED' | 'NUMERICAL' | null

const CAPSULE_EVENT_LABELS: Partial<Record<CompanionPhase, string>> = {
  DROGUE_DESCENT: 'Capsule Drogue Deploy',
  MAIN_CHUTE_DESCENT: 'Capsule Main Chutes Deploy',
  RETRO_CUSHION: 'Capsule Retro Cushion',
  TOUCHDOWN: 'Capsule Touchdown',
}

export interface Simulation {
  readonly renderInterpolation: RenderInterpolation | null
  readonly state: VehicleState
  readonly derived: DerivedState
  readonly actuator: ActuatorState
  readonly command: GuidanceCommand
  readonly telemetry: TelemetryView
  /** 终局结果，未结束时为 null */
  readonly outcome: FlightOutcome | null
  /** 首次触地的 ENU 坐标，供落点统计使用。 */
  readonly touchdownPosition: Vec3 | null
  /** 停机原因，null 表示仍在推进 */
  readonly stopReason: StopReason
  /** 数值发散或未实现剖面触地时的原因，供诊断 */
  readonly failureNote: string | null
  /** 发射塔机构状态（夹臂、滑车、加注臂），只有塔臂捕获任务有，供渲染层同步 */
  readonly catchMechanism: CatchMechanismState | null
  readonly netCatchMechanism: NetCatchMechanismState | null
  readonly companion: CompanionSnapshot | null
  readonly cameraFocus: CompanionFocusTarget
  readonly boosterTouchdownTimeS: number | null
  setCameraFocus(target: CompanionFocusTarget): void

  /** 推进一个固定物理步（TIMING.physicsDt）。已停机时为空操作。 */
  step(): void
  rewindTo(targetTimeS: number): { rewound: boolean; t: number }

  /**
   * 按墙钟增量推进。内部完成截断、倍速缩放与累加器消费。
   * @param wallDtSeconds 距上一帧的墙钟秒数
   * @returns 本次实际推进的物理步数
   */
  advance(wallDtSeconds: number): number

  /**
   * 按**仿真时间**推进一段，供暂停状态下的单步观察使用。
   *
   * 与 advance 的区别有三：不看 paused（暂停时单步才有意义）、不乘 timeScale
   * （单步的语义是"往前走这么多仿真秒"，不是"走这么多墙钟秒"）、不碰 advance
   * 的累加器。已停机时为空操作。
   *
   * @returns 本次实际推进的物理步数
   */
  stepBy(seconds: number): number

  /** 暂停/恢复。暂停时 advance 不消费累加器。 */
  setPaused(paused: boolean): void
  readonly paused: boolean
  readonly accumulatedTimeS: number

  /**
   * 原地更新配置。增益、倍速、风场等可在飞行中即时生效。
   *
   * 箭型、回收剖面或起降站点基准变化时自动重开飞行。
   */
  updateConfig(patch: Partial<SimConfig>): void
  readonly config: SimConfig

  /** 回到发射台初始状态，清空遥测。传入新配置则一并替换。 */
  reset(config?: SimConfig): void

  /**
   * 预测轨迹（ENU，相对目标着陆点）。供渲染层虚线显示。
   * 无动力弹道前向积分，点数有界；当前阶段不适用时返回空数组。
   */
  predictedPathEnu(): readonly Vec3[]
}

// ============================================================
// 分频步数（由 TIMING 换算成"每隔多少个物理步执行一次"）
// ============================================================

const GUIDANCE_STEP_INTERVAL = Math.round(1 / (TIMING.guidanceHz * TIMING.physicsDt))
const CONTROL_STEP_INTERVAL = Math.round(1 / (TIMING.controlHz * TIMING.physicsDt))
const TELEMETRY_STEP_INTERVAL = Math.round(1 / (TIMING.telemetryHz * TIMING.physicsDt))
const MAX_STEPS_PER_ADVANCE = Math.ceil(TIMING.maxFrameTime * TIMING.maxTimeScale / TIMING.physicsDt)

function clampTimeScale(timeScale: number): number {
  return clamp(Number.isNaN(timeScale) ? 1 : timeScale, TIMING.minTimeScale, TIMING.maxTimeScale)
}

/**
 * 累加器比较容差。0.1、0.005 等十进制小数在 IEEE-754 双精度下不能精确表示，
 * 反复"累加再相减"会积累浮点误差——实测 accumulator=0.1 时连续减 0.005 二十次，
 * 到第 20 次前 accumulator 会因误差略小于 0.005 而被判定"不够一步"，少推进一步。
 * 用一个远小于单步时长的容差抵消这类浮点噪声，不影响真实的步数判断。
 */
const ACCUMULATOR_EPSILON = 1e-9
const KEYFRAME_INTERVAL_TICKS = 400
// 星舰制导与超重气动下降段的点火预报较重，缩短同步补算。
const STARSHIP_KEYFRAME_INTERVAL_TICKS = 100
const BOOSTER_DESCENT_KEYFRAME_INTERVAL_TICKS = 200
const MAX_KEYFRAMES = 2500
const SUBORBITAL_TIME_LIMIT_S = 900

/** 低于此高度时着陆制导按物理步频率运行，见 step() 内的说明。 */
const TERMINAL_GUIDANCE_ALTITUDE = 20 // m

// ============================================================
// 注入判据与预测轨迹参数
// ============================================================

/** 必须留给再入与着陆两段的 Δv (m/s)，与 guidance/ascent.ts 的预算口径一致。 */
const DOWNSTREAM_RESERVE_DELTA_V = 650 + 425

/** 预测弹道前向积分总时长 (s)，供渲染层虚线显示。 */
const PREDICT_HORIZON_SEC = 30
/** 预测轨迹点数上限，保持在百点量级。 */
const PREDICT_POINTS = 100
const PREDICT_INTERVAL_TICKS = Math.ceil(0.2 / TIMING.physicsDt)
const EMPTY_PREDICTED_PATH: readonly Vec3[] = []
const PREDICT_INAPPLICABLE_PHASES = new Set<Phase>(['PRELAUNCH', 'TOUCHDOWN', 'CATCH', 'FAILED'])
const PREDICT_NEAR_TARGET_M = 30_000

/**
 * 着陆点火高度余量 (m)，正值表示比解出的临界高度**更高**就点火。
 *
 * 要吸收的是三件预报器算不到的东西：判据评估的时间量化、阶段切换到指令真正
 * 下达的延迟、以及推力从零建立起来的那段时间（预报器把点火当成瞬时满推）。
 *
 * ⚠️ 第三件事这里原先写的是"发动机点火斜坡（`ignitionDelay` 0.5 s 内推力从零
 * 爬到节流下限）"，**那个机制不存在**：`updateEngine` 的斜坡分支门槛是
 * `enginesFiring === 0`，只在点火后第一个物理步为真，实际只跑 5 ms
 * （0 → 0.004），下一步就被 clamp 到 `throttleMin`。推力建立的快慢实际由
 * `throttleRate`（1.0/s 速率限幅）与 `throttleTau` 决定。下面那条实测可行带
 * 是在真实（无斜坡）行为下扫出来的，数值仍然有效，过期的只是这段理由。
 * 点火斜坡是死代码这件事单独登记在 docs/06 E69。
 *
 * 实测可行带（逐物理步评估判据）：
 *
 *   RTLS   0 ~ 250 全部软着陆，触地 0.16~0.27 m/s ← **对这个常数已不敏感**
 *   ASDS   +50 及以下 OUT_OF_FUEL · +70 ~ +120 软着陆 · +130 及以上 翻倒
 *
 * 取 ASDS 可行带中点 95，RTLS 在该点远离两端。
 *
 * **这里曾经不得不按回收模式取两个值（RTLS 36 / ASDS 90），登记为 D9。**
 * 当时的判断是：这个余量声称补偿的三件事都与弹道无关，需要两个值说明
 * `solveIgnitionAltitude` 还有一份随弹道变化的系统性偏差被它顺带吸收了，
 * 修法是把横向需求算进求解器而不是往常数上堆工况。实际的根因更靠上游——
 * 点火判据与台数判据口径不一致（docs/06 E34）。那一处修好后 RTLS 的可行带
 * 从 28 m 张开到整个扫描区间，两个模式随之收敛到同一个常数，D9 就地消解。
 *
 * ⚠️ 不能取太大。ASDS 在 +130 以上翻倒：点早了要在空中多停留，横向速度
 * （触地 7 m/s 量级）有更长时间把箭体推歪。
 */
const IGNITION_ALTITUDE_RESERVE = 95
const ZHUQUE3_IGNITION_ALTITUDE_RESERVE = 500
const NET_IGNITION_ALTITUDE_RESERVE = 500

/**
 * 塔臂捕获的点火高度余量 (m) [近似]。点火高度按"13 台满推降到切换速度、再 3 台缓降"
 * 反解，这是最晚可行点；再提前 1.5 km 点火，高档段就按较低的减速度飞得更久，13 台的侧向
 * 权能才有时间把几百米的横向偏差收掉（实测余量 150 m 时高档段只有 2~3 s，横向冲过头
 * 一百多米；1000 m 时撞塔；1500~2000 m 能夹住）。代价是重力损失多烧几吨推进剂。
 */
const CATCH_IGNITION_ALTITUDE_RESERVE = 1500

/**
 * 箭体倾斜角：箭体 +X 轴（箭头方向）与当地垂直方向的夹角。
 * 与 vehicle/stateMachine.ts 内部 evaluateTouchdown 使用的判据完全同口径
 * （同样以 state.r 的径向方向近似当地垂直），保证 FlightOutcome.tiltAngle
 * 与触地判据看到的是同一个数。
 */
function tiltAngleOf(state: VehicleState): number {
  const xAxisEci = Q.rotate(state.q, V.create(1, 0, 0))
  const up = V.normalize(state.r)
  return V.angleBetween(xAxisEci, up)
}

export function createSimulation(config: SimConfig, options: { openEntry?: boolean } = {}): Simulation {
  // ⚠️ `env` 必须随配置重建，不能像以前那样建一次用到底：它的 `wind` 这一项
  // 要读 `windSpeed` / `windEnabled` / `windEstimateScale`，飞行中改这几项时
  // 制导装订的风廓线必须跟着变（见 physics/index.ts createEnvironmentModel）。
  let env = createEnvironmentModel(config)

  // 下列变量在 initFlight / rebuildAlgorithms 中被(重新)赋值；本函数入口处
  // 紧接着就会调用 initFlight(config) 完成首次初始化，closures（step/advance/
  // 返回的方法）实际执行时这些变量必已就绪。
  let cfg: SimConfig = config
  let launchSite = launchSiteFor(cfg)
  let targetSite = targetSiteFor(cfg)
  let ctx: GuidanceContext = { env, config: cfg, targetSite, frames: createGuidanceFrames() }
  let guidance: Guidance = createGuidance(ctx, options.openEntry)
  let controller: Controller = createController(cfg)
  let stateMachine: StateMachine

  let state: VehicleState
  let derived: DerivedState
  let actuator: ActuatorState
  let command: GuidanceCommand
  let actuatorCmd: ActuatorCommand

  let tick = 0
  let prediction: { tick: number; phase: Phase; points: readonly Vec3[] } | undefined
  let canInterpolate = false
  let accumulator = 0
  let paused = false
  let stopReason: StopReason = null
  let failureNote: string | null = null
  let outcome: FlightOutcome | null = null
  let pendingTouchdownOutcome: FlightOutcome | null = null
  let touchdownSettle: ReturnType<typeof createTouchdownSettle> | null = null
  let catchAtRestTick: number | null = null
  let companionCapsule: ReturnType<typeof createCompanionCapsule> | null = null
  let cameraFocus: CompanionFocusTarget = 'booster'
  let boosterTouchdownTimeS: number | null = null
  let parkedBooster: { state: VehicleState; contactPosition: Vec3 } | null = null

  /**
   * 发射台压紧装置：单向闩锁，一旦为 true 永不复位（除了 reset）。
   * 不按阶段门控——LIFTOFF 阶段跨 0~500 m，按阶段门控会让 400 m 处丧失推力
   * 掉回地面的箭体被误接住，把本该判坠毁的情形悄悄救下来。
   */
  let padHoldReleased = false

  /**
   * 着陆点火判据（注入点 1）。
   *
   * **判据消费的是点火高度而不是点火裕度。** 两者由制导层同一次
   * `solveIgnitionAltitude` 给出，但作为阈值判据的数值条件天差地别：裕度对高度的
   * 灵敏度实测 3~4 (m/s)/m，一个 0.1 s 制导周期就能跳数十 m/s（实测相邻两周期
   * −19.8 → +63.6）；而解出的点火高度在整段下降里只漂 3 m。同一个物理判断，
   * 换个坐标表达，一个每周期跳 83 m/s，另一个两公里内漂 3 m。判据用后者，
   * 顺带使它可以被物理步循环安全复用（见 step() 内的说明）。
   *
   * ⚠️ **换判据本身不拓宽可行窗口**。曾假设"两端都失败是因为陡曲线上截不准"，
   * 实测证伪：高度判据给出的地形与裕度判据逐点对应。窗口宽窄由物理决定，
   * 与用什么量去截无关——真正拓宽它的是上游到达条件（见 stateMachine.ts 的
   * ENTRY_BURN 出门判据），那一处修好后触地竖直速度由 27.1 降到 2.0 m/s。
   *
   * 判据是**电平**（`altitude <= ignitionAltitude`）而不是穿越**沿**。早先用沿
   * 检测是错的：箭体若在进入 AERO_DESCENT 时就已经越过点火边界——上游任何一段
   * 留料不足或减速不够都会导致这种情况——从第一个采样起条件就已成立，永远等不到
   * "由未满足变满足"，点火判据**永不触发**，箭体一路自由落体撞地。沿检测的本意是
   * 防止上升段误触发，但状态机只在 AERO_DESCENT 分支查询这个判据
   * （stateMachine.ts 的 case 'AERO_DESCENT'），那层防御本就多余。
   *
   * 锁存是因为箭体持续下坠、条件单调变为满足，一旦成立就不该再撤销；显式锁存
   * 也让判据不依赖制导周期与状态机步进的相对时序。
   */

  let ignitionLatched = false

  /** 塔臂捕获的机构与判决状态，其余任务为 null */
  let catchState: CatchState | null = null
  let netCatchState: NetCatchState | null = null

  const telemetry = createTelemetryStore()
  const keyframes: ReturnType<typeof captureKeyframe>[] = []

  function captureKeyframe() {
    return {
      t: state.t, tick, algorithmConfig: ctx.config,
      flight: structuredClone({ state, derived, actuator, command, actuatorCmd, cfg, catchState, netCatchState }),
      padHoldReleased, ignitionLatched, catchAtRestTick,
      stateMachine: stateMachine.exportSnapshot(),
      guidance: guidance.exportSnapshot(),
      controller: controller.exportSnapshot(),
      companion: companionCapsule?.exportSnapshot(),
      parkedBooster,
      boosterTouchdownTimeS,
      outcome,
      telemetryCounts: {
        totalRecorded: telemetry.totalRecorded(),
        totalDecisionsRecorded: telemetry.totalDecisionsRecorded(),
      },
    }
  }

  function recordKeyframe(): void {
    if (keyframes.at(-1)?.tick === tick) keyframes.pop()
    keyframes.push(captureKeyframe())
    // 保留零秒入口，常规飞行的所有关键帧均在上限内。
    if (keyframes.length > MAX_KEYFRAMES) keyframes.splice(1, 1)
  }

  function shouldIgniteLanding(): boolean {
    return ignitionLatched
  }

  /** 注入点 2：MECO 回收燃料预算，直接转发制导层的反向规划结果。 */
  function mecoPropellantBudget(): number {
    return computeMecoPropellantBudget(derived, ctx).budget
  }

  /**
   * 注入点 3：再入点火判据。用制导层基于弹道预报器的精确判断，替换状态机内部
   * 忽略阻力的能量法兜底估算。
   *
   * 状态机不得反向依赖 guidance（docs/04 §8 依赖矩阵），所以这条线只能在装配层接。
   */
  function shouldTriggerEntryBurn(): boolean {
    return triggerEntryBurn(derived, ctx)
  }

  /**
   * 注入点 4：返场燃烧结束判据。
   *
   * **直接取制导层的关机动作（`throttle === 0`），不在这里重新推导判据。**
   *
   * 早先这里写的是"落点预报误差 < 500 m 即认为完成"。那是错的——残差小只说明
   * **存在**一个能命中目标的解，不说明**这个解已经执行完了**。求解器给出的是
   * "再烧 t_burn 秒即可命中"，`t_burn` 还没烧掉时残差就已经是小的。`boostback.ts`
   * 自己的 `burnComplete` 同时要求 `residual < 阈值` **且** `tBurn <= T_BURN_MIN`，
   * 两个条件缺一不可；装配层只抄了前一半。
   *
   * 这个缺口长期没暴露，是因为补上横程权能之前残差恒定卡在十几万米、这条分支
   * 从未被触发过。权能补齐后求解器不到一秒就能算出合法解，残差立刻跌破阈值，
   * 于是规划好的三十几秒燃烧还没开始执行就被状态机切去 COAST，落点反而更差。
   *
   * 教训是通用的：**同一个判据不要在两层各写一遍**。制导层已经用"把节流打到 0"
   * 表达了"我烧完了"，装配层照着这个动作走即可，不必也不该复述它的推理。
   */
  function boostbackConverged(): boolean {
    if (command.phase === 'BOOSTBACK' && command.throttle === 0) return true

    // 燃料闸：返场燃烧不得吃掉再入与着陆的预算。这是独立于制导判据的兜底——
    // 万一落点收敛不了，没有这道闸它会一路烧到推进剂见底、把下游两段彻底饿死，
    // 那样看到的失败原因是"没油了"，真正的病灶反而被掩盖。
    const spec = vehicleSpec(cfg.vehicle)
    // 排气速度用真空比冲，齐奥尔科夫斯基公式反推所需推进剂
    const exhaustVelocity = spec.engine.ispVacuum * G0
    // 超重不打再入点火，只给着陆段留料
    const reserveDeltaV = cfg.recoveryMode === 'TOWER_CATCH' ? CATCH_LANDING_DELTA_V : DOWNSTREAM_RESERVE_DELTA_V
    const reserve = spec.dryMass * (Math.exp(reserveDeltaV / exhaustVelocity) - 1)
    return state.mProp <= reserve
  }

  /**
   * 注入点 5：再入燃烧结束判据。与上面的 `boostbackConverged` 同构——
   * **取制导层的关机动作，不重新推导判据**。
   *
   * `guidance/entry.ts` 每个制导周期反解"还需再烧多久"，`tBurn` 落到 0.05 s 以下
   * 时把 `engineCount`/`throttle` 一起打到 0（reason 写作"当前速度已满足 40km 处
   * 限速要求，无需点火"）。那就是"烧完了"的正式表态。
   *
   * 状态机原先自己复述这件事（投影速度 < 目标 或 高度 < 40 km），实测滞后
   * RTLS 20.35 s、ASDS 14.90 s：关机后箭体在近真空里自由落体，速度不降反升
   * （RTLS 805 → 982 m/s），速度那一支永远够不到，只能等高度掉到 40 km 才转出去。
   * 这十几二十秒里发动机早已关闭而气动段制导尚未接管，栅格翼的横向修正窗口白丢。
   *
   * `command.phase` 必须一并校验：状态机与制导在同一 tick 内的推进次序不保证，
   * 只看 `throttle === 0` 会读到上一阶段（COAST 全程无动力）残留的指令，
   * 刚进 ENTRY_BURN 就被判定为"已烧完"。
   */
  function entryBurnComplete(): boolean {
    return command.phase === 'ENTRY_BURN' && command.throttle === 0
  }

  function buildOutcome(): FlightOutcome {
    const netContact = netCatchState?.contact
    if (netCatchState?.verdict != null && netContact && netCatchState.verdict !== 'TOWER_STRIKE') {
      return {
        verdict: netCatchState.verdict,
        verticalSpeed: netContact.verticalSpeed,
        horizontalSpeed: netContact.horizontalSpeed,
        targetMiss: netContact.targetMiss,
        tiltAngle: netContact.tilt,
        propellantRemaining: netContact.propellantRemaining,
        catchOffset: { closing: netContact.offset.x, alongArm: netContact.offset.y },
      }
    }
    const catchAt = catchState?.atCatch ?? null
    if (catchState?.verdict != null && catchAt !== null) {
      // 塔臂捕获（含没夹住后掉下去的情形）：数字取捕获销到达臂顶那一刻，判决以夹臂为准
      return {
        verdict: catchState.verdict,
        verticalSpeed: catchAt.verticalSpeed,
        horizontalSpeed: catchAt.horizontalSpeed,
        targetMiss: Math.hypot(catchAt.offsets.closing, catchAt.offsets.alongArm),
        tiltAngle: catchAt.tilt,
        propellantRemaining: state.mProp,
        catchOffset: { closing: catchAt.offsets.closing, alongArm: catchAt.offsets.alongArm },
      }
    }
    const touchdown = evaluateTouchdown(vehicleSpec(cfg.vehicle), state, derived, targetSite)
    const horizontalSpeed = Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y)
    const targetMiss = Math.hypot(derived.enuPosition.x, derived.enuPosition.y)
    return {
      // 撞塔、撞臂在空中就已终局，触地判决不再覆盖它
      verdict: catchState?.verdict ?? netCatchState?.verdict ?? touchdown,
      verticalSpeed: derived.verticalSpeed,
      horizontalSpeed,
      targetMiss,
      tiltAngle: tiltAngleOf(state),
      propellantRemaining: state.mProp,
    }
  }

  function enginesOff(): boolean {
    return actuator.enginesFiring === 0 && actuator.throttleActual <= 1e-4
  }

  function pinToCarriage(capture: CatchState): void {
    const t = state.t
    const height = pinnedBaseHeight(capture, vehicleSpec(cfg.vehicle))
    // 夹臂约束闭合轴，沿臂方向保留接触位置。
    const position = V.create(0, -capture.atCatch!.offsets.alongArm, height)
    const r = enuToEci(position, targetSite, t)
    const up = enuVectorToEci(V.create(0, 0, 1), targetSite, t)
    const north = enuVectorToEci(V.create(0, 1, 0), targetSite, t)
    const bellySign = capture.attitudeOffset?.bellySign ?? (V.dot(Q.rotate(state.q, V.create(0, 0, 1)), north) >= 0 ? 1 : -1)
    const upright = Q.fromVectors(V.create(1, 0, 0), up)
    const uprightBelly = Q.rotate(upright, V.create(0, 0, 1))
    const lockedBelly = V.scale(north, bellySign)
    const turn = Math.atan2(V.dot(up, V.cross(uprightBelly, lockedBelly)), V.dot(uprightBelly, lockedBelly))
    const locked = Q.multiply(Q.fromAxisAngle(up, turn), upright)
    if (!capture.attitudeOffset) {
      const error = Q.error(state.q, locked)
      capture.attitudeOffset = { bellySign, axis: V.normalize(error), angle: 2 * Math.atan2(V.length(error), error.w) }
    }
    // 接触反力可改变角速度。保留接触姿态，让导轨在液压行程内收完残余角度。
    const { axis, angle } = capture.attitudeOffset
    const u = clamp(capture.settleElapsed / CATCH_SETTLE_TIME_S, 0, 1)
    const q = u === 0 ? state.q : Q.multiply(locked, Q.fromAxisAngle(axis, angle * (1 - u) ** 2 * (1 + 2 * u)))
    const angularVelocity = V.scale(Q.rotate(locked, axis), -6 * angle * u * (1 - u) / CATCH_SETTLE_TIME_S)
    const spin = V.create(0, 0, EARTH.rotationRate)
    const { verticalSpeed } = catchSettleMotion(capture.settleElapsed)
    state = {
      ...state,
      r,
      v: V.add(V.cross(spin, r), V.scale(up, verticalSpeed)),
      q,
      w: Q.rotateInverse(q, V.add(spin, angularVelocity)),
    }
    derived = {
      ...deriveState(state, actuator, cfg, targetSite),
      terminalHeight: height,
      enuPosition: position,
      // 缓冲停稳时，仪表用导轨基准消除当地铅垂与塔轴的微小夹角。
      ...(u === 1 ? { pitch: Math.PI / 2, yaw: 0, roll: bellySign === 1 ? 0 : Math.PI } : {}),
    }
  }

  function advanceNetMechanism(capture: NetCatchState): void {
    if (derived.terminalHeight >= 300 && !capture.mechanism.hookEngaged) return
    const { nose: axis, belly } = derived.targetEnuFrame!
    updateNetCatch(capture, {
      height: derived.terminalHeight,
      position: { x: derived.enuPosition.x, y: derived.enuPosition.y },
      velocity: { ...derived.enuVelocity, z: derived.verticalSpeed },
      axis,
      belly,
      hookDeployRatio: actuator.hookDeployRatio ?? 0,
      propellantRemaining: state.mProp,
    }, vehicleSpec(cfg.vehicle), TIMING.physicsDt)
  }

  function pinToNet(capture: NetCatchState): void {
    const { netHeight, pendulumPitch, pendulumRoll, settleElapsed } = capture.mechanism
    const { pivot } = capture.contact!
    const t = state.t
    const hookHeight = vehicleSpec(cfg.vehicle).hooks!.height
    const sinPitch = Math.sin(pendulumPitch)
    const cosPitch = Math.cos(pendulumPitch)
    const sinRoll = Math.sin(pendulumRoll)
    const cosRoll = Math.cos(pendulumRoll)
    const axis = V.create(sinPitch * cosRoll, sinRoll, cosPitch * cosRoll)
    const axisRate = V.create(
      cosPitch * cosRoll * capture.pitchSpeed - sinPitch * sinRoll * capture.rollSpeed,
      cosRoll * capture.rollSpeed,
      -sinPitch * cosRoll * capture.pitchSpeed - cosPitch * sinRoll * capture.rollSpeed,
    )
    const deckHeight = surfaceElevationOf(targetSite) - targetSite.elevation
    const position = V.sub(V.create(pivot.x, pivot.y, deckHeight + netHeight), V.scale(axis, hookHeight))
    const velocity = V.sub(V.create(0, 0, -capture.dropSpeed), V.scale(axisRate, hookHeight))
    const r = enuToEci(position, targetSite, t)
    const newAxis = enuVectorToEci(axis, targetSite, t)
    // 锁扣后两轴始终近同向，直接构造最短弧以保留每个 5 ms 步内的微小摆动。
    const currentAxis = Q.rotate(state.q, V.create(1, 0, 0))
    const swing = V.cross(currentAxis, newAxis)
    const correction = Q.normalize({ w: 1 + V.dot(currentAxis, newAxis), ...swing })
    const q = settleElapsed === 0 ? state.q : Q.normalize(Q.multiply(correction, state.q))
    const spin = V.create(0, 0, EARTH.rotationRate)
    const angularVelocity = enuVectorToEci(V.cross(axis, axisRate), targetSite, t)
    state = {
      ...state, r, q,
      v: V.add(V.cross(spin, r), enuVectorToEci(velocity, targetSite, t)),
      w: Q.rotateInverse(q, V.add(spin, angularVelocity)),
    }
    derived = deriveState(state, actuator, cfg, targetSite)
  }

  /** 用当前 cfg 重建制导/控制算法实例，不触碰飞行状态——供在飞行中调参使用。 */
  function rebuildAlgorithms(): void {
    env = createEnvironmentModel(cfg)
    // 站点原点保持在甲板，制导预报的接触面量到挂钩触网时的箭底高度。
    const guidanceSite = cfg.recoveryMode === 'NET_CATCH' ? {
      ...targetSite,
      surfaceElevation: surfaceElevationOf(targetSite) + NET_GANTRY.netPlaneHeight - vehicleSpec(cfg.vehicle).hooks!.height,
    } : targetSite
    ctx = { env, config: cfg, targetSite: guidanceSite, frames: createGuidanceFrames() }
    guidance = createGuidance(ctx, options.openEntry)
    controller = createController(cfg)
  }

  /** 完整地(重新)开始一次飞行：目标站点、算法实例、载具状态、遥测全部重置。 */
  function initFlight(nextConfig: SimConfig): void {
    prediction = undefined
    const timeScale = clampTimeScale(nextConfig.timeScale)
    cfg = timeScale === nextConfig.timeScale ? nextConfig : { ...nextConfig, timeScale }
    launchSite = launchSiteFor(cfg)
    targetSite = targetSiteFor(cfg)
    rebuildAlgorithms()
    stateMachine = createStateMachine(cfg, {
      shouldIgniteLanding,
      shouldTriggerLandingFlip: () => derived.altitude <= (guidance.flipAltitude?.() ?? 1000),
      landingFlipComplete: () => command.engineCount === 1,
      mecoPropellantBudget,
      shouldEndSuborbitalAscent: () => shouldEndSuborbitalAscent(derived, ctx),
      // 超重不打再入点火，状态机走自己的动压判据，不注入
      shouldTriggerEntryBurn: cfg.recoveryMode === 'TOWER_CATCH' ? undefined : shouldTriggerEntryBurn,
      boostbackConverged,
      entryBurnComplete,
      shouldDeployLegs: () => {
        const stage = command.debug.hoverLandingStage
        if (stage === 'FINAL_DESCENT') return true
        // 贴合 NG-2 实拍：单机悬停侧移过半且高度降至 34 m 以下时同步展开六条着陆腿，飞进甲板时已完成展开。
        const aim = command.debug.hoverLandingAimpoint
        return stage === 'HOVER_TRANSLATE'
          && aim !== undefined && Math.hypot(aim.x, aim.y) < 28
          && derived.terminalHeight < 34
      },
      catchResult: () => netCatchState !== null ? takePendingNetVerdict(netCatchState)
        : catchState === null ? null : takePendingVerdict(catchState),
    })

    state = createInitialState(cfg)
    companionCapsule = cfg.vehicle === 'NEW_SHEPARD' ? createCompanionCapsule(state, cfg, targetSite) : null
    cameraFocus = 'booster'
    boosterTouchdownTimeS = null
    parkedBooster = null
    actuator = createActuatorState(vehicleSpec(cfg.vehicle))
    derived = deriveState(state, actuator, cfg, targetSite)
    if (actuator.flapActual && derived.bodyAirflow) {
      const spec = vehicleSpec(cfg.vehicle)
      // EI 配平是初始条件，之后每步仍严格受真实作动速率限制。
      const body = starshipAero(spec, derived.bodyAirflow, derived.mach, 1000, derived.comOffset, actuator.flapActual).bodyMoment
      actuator.flapActual = allocateFlaps(spec, V.scale(body, -1), derived.bodyAirflow, derived.mach,
        1000, derived.comOffset, actuator.flapActual).angles
      derived = deriveState(state, actuator, cfg, targetSite)
    }

    tick = 0
    canInterpolate = false
    accumulator = 0
    stopReason = null
    failureNote = null
    outcome = null
    pendingTouchdownOutcome = null
    touchdownSettle = null
    catchAtRestTick = null
    ignitionLatched = false
    padHoldReleased = cfg.vehicle === 'STARSHIP'
    catchState = cfg.recoveryMode === 'TOWER_CATCH' ? createCatchState(vehicleSpec(cfg.vehicle)) : null
    netCatchState = cfg.recoveryMode === 'NET_CATCH' ? createNetCatchState() : null

    telemetry.reset()

    // 预先跑一次制导与控制，避免 tick=0 时命令处于未初始化状态——
    // 分频计数器要到 tick 达到各自周期才会重算，第一批物理步之前必须
    // 已经有一份合理的初始指令。
    command = guidance.compute(state, derived)
    actuatorCmd = controller.compute(state, derived, command, actuator)
    keyframes.length = 0
    recordKeyframe()
  }

  initFlight(config)
  const renderFrom: {
    state: VehicleState
    derived: DerivedState
    alpha: number
    companion: CompanionSnapshot | null
  } = { state: state!, derived: derived!, alpha: 0, companion: null }

  function stepCompanion(): void {
    if (!companionCapsule) return
    const previousPhase = companionCapsule.snapshot.phase
    companionCapsule.step(state, cfg)
    const next = companionCapsule.snapshot
    const label = CAPSULE_EVENT_LABELS[next.phase]
    if (next.phase === previousPhase || label === undefined) return
    telemetry.pushEvent({
      t: next.state.t,
      phase: state.phase,
      companionPhase: next.phase,
      label,
      snapshot: {
        altitude: next.altitudeM, speed: next.speedMs, mach: next.mach,
        dynamicPressure: next.dynamicPressurePa, mass: NEW_SHEPARD_SPEC.upperStage.dryMass,
      },
    })
  }

  function step(): void {
    canInterpolate = false
    if (stopReason !== null) return

    tick++

    if (parkedBooster !== null) {
      const t = state.t + TIMING.physicsDt
      const rest = parkedBooster.state
      const rotation = Q.fromAxisAngle(V.create(0, 0, 1), EARTH.rotationRate * (t - rest.t))
      state = { ...rest, t, r: Q.rotate(rotation, rest.r), v: Q.rotate(rotation, rest.v), q: Q.multiply(rotation, rest.q) }
      stepCompanion()
      finishSuborbitalRecovery()
      if (tick % TELEMETRY_STEP_INTERVAL === 0 || stopReason !== null) {
        telemetry.record({ t, state, derived, actuator, debug: command.debug })
      }
      if (stopReason === null && tick % KEYFRAME_INTERVAL_TICKS === 0) recordKeyframe()
      return
    }

    if (touchdownSettle !== null) {
      const dt = TIMING.physicsDt
      actuator = updateActuator(actuator, actuatorCmd, dt, cfg, state.mRcs)
      // 接触反力约束运动。关机斜坡仍按真实推力消耗剩余推进剂。
      if (actuator.enginesFiring > 0) {
        const { dmProp } = makeDerivativeFn(actuator, cfg)(state)
        state = { ...state, mProp: Math.max(0, state.mProp + dmProp * dt) }
      }
      const settled = touchdownSettle.step(state, dt, enginesOff())
      const previousHeatLoad = derived.heatLoad
      const previousHeatFlux = derived.heatFlux
      state = settled.state
      derived = deriveState(state, actuator, cfg, targetSite)
      if (previousHeatLoad !== undefined) {
        derived.heatLoad = previousHeatLoad + (previousHeatFlux! + derived.heatFlux!) * 0.5 * dt
      }
      derived.altitude = settled.altitude
      derived.groundContact = settled.contact
      stepCompanion()
      if (tick % TELEMETRY_STEP_INTERVAL === 0 || settled.complete) {
        telemetry.record({ t: state.t, state, derived, actuator, debug: command.debug })
      }
      if (settled.complete) {
        outcome = pendingTouchdownOutcome
        if (companionCapsule && companionCapsule.snapshot.phase !== 'ATTACHED') {
          parkedBooster = { state, contactPosition: touchdownSettle.contactPosition }
          touchdownSettle = null
          finishSuborbitalRecovery()
          if (stopReason === null) recordKeyframe()
        } else {
          stopReason = state.phase === 'FAILED' ? 'FAILED' : 'TOUCHDOWN'
        }
      }
      return
    }

    // 着陆终末段把制导提到物理步频率。10 Hz 在这里比过程本身还慢：实测箭体从
    // h=1.98m/vv=17m/s 到 h=0.09m/vv=2m/s 只用 0.2 s，一个制导周期就跨掉其中一半，
    // 最后一次油门指令按 1.98 m 算出、生效时箭体已在 0.3 m。对上游各段 10 Hz
    // 完全够用（弹道时间尺度是几十到几百秒），只有这最后两三米不够。
    const terminalApproach =
      (state.phase === 'LANDING_BURN' || state.phase === 'LEG_DEPLOY') && derived.terminalHeight < TERMINAL_GUIDANCE_ALTITUDE
    if (tick % GUIDANCE_STEP_INTERVAL === 0 || terminalApproach) {
      command = guidance.compute(state, derived)
      telemetry.pushDecision(
        formatDecision(state.t, state.phase, command.debug, command.throttle, command.engineCount, cfg.vehicle),
      )
    }

    // 点火判据按**物理步**（200 Hz）评估，不跟着制导的 10 Hz 走：可选的点火高度
    // 会被评估频率量化，10 Hz 在 347 m/s 下降率下量化成 35 m 的格点，而可行窗口
    // 只有一格宽——理想点火点落在两格之间就取不到（实测卡在触地 2.02 m/s，
    // 验收线 2.0）。200 Hz 把格点细到 1.7 m。
    //
    // 用上一周期算出的 `ignitionAltitude` 是安全的：实测它在 3486 m → 1265 m 的
    // 整段下降里只漂 3 m，一个制导周期内的陈旧度远小于格点本身。这也正是当初把
    // 判据从"裕度"换成"高度"的收益——裕度每周期跳数十 m/s，根本不能这样复用。
    //
    // NaN 表示制导层还没解出有效的点火高度（窗口未开启或二分不收敛），不作判据。
    const ignitionAltitude = command.debug.ignitionAltitude
    const ignitionReserve = cfg.vehicle === 'zhuque3' ? ZHUQUE3_IGNITION_ALTITUDE_RESERVE
      : cfg.recoveryMode === 'TOWER_CATCH' ? CATCH_IGNITION_ALTITUDE_RESERVE
      : cfg.recoveryMode === 'NET_CATCH' ? NET_IGNITION_ALTITUDE_RESERVE
      : cfg.vehicle === 'NEW_GLENN' || companionCapsule ? 0 : IGNITION_ALTITUDE_RESERVE
    if (
      !ignitionLatched &&
      Number.isFinite(ignitionAltitude) &&
      derived.terminalHeight <= ignitionAltitude + ignitionReserve
    ) {
      ignitionLatched = true
    }

    if (tick % CONTROL_STEP_INTERVAL === 0) {
      actuatorCmd = controller.compute(state, derived, command, actuator)
    }

    if (state.phase === 'CATCH') actuatorCmd.rcsTorque = V.zero()
    actuator = updateActuator(actuator, actuatorCmd, TIMING.physicsDt, cfg, state.mRcs)

    let nextState = rk4Step(state, TIMING.physicsDt, makeDerivativeFn(actuator, cfg))

    // 数值守护：出现 NaN/Inf 立即停机，记录发生在哪个阶段（用积分前已知的阶段，
    // 此时状态机尚未跑，state.phase 就是失效发生时刻的阶段）。
    if (!isStateFinite(nextState)) {
      failureNote = `数值发散于 ${state.phase} 阶段，T+${state.t.toFixed(3)}s`
      state = nextState
      stopReason = 'NUMERICAL'
      return
    }

    // 发射台压紧装置：点火初期推重比 < 1，自由积分会让箭体从台面往下掉。
    // 只钉 r/v，姿态与质量继续正常积分。
    if (!padHoldReleased) {
      if (altitudeOf(nextState.r) < launchSite.elevation) {
        nextState = {
          ...nextState,
          r: siteEciPosition(launchSite, nextState.t),
          v: siteEciVelocity(launchSite, nextState.t),
        }
      } else {
        padHoldReleased = true
      }
    }

    state = nextState
    const previousHeatFlux = derived.heatFlux ?? 0
    const previousHeatLoad = derived.heatLoad ?? 0
    const wasCaught = state.phase === 'CATCH'
    if (wasCaught && catchState !== null) {
      // 先推进滑车，再用同一时刻的高度约束箭体。
      updateCatch(catchState, vehicleSpec(cfg.vehicle), state, derived, TIMING.physicsDt)
      pinToCarriage(catchState)
    } else if (wasCaught && netCatchState !== null) {
      advanceNetMechanism(netCatchState)
      pinToNet(netCatchState)
    } else {
      derived = deriveState(state, actuator, cfg, targetSite)
      if (netCatchState !== null && (state.phase === 'AERO_DESCENT' || state.phase === 'LANDING_BURN')) {
        advanceNetMechanism(netCatchState)
      }
      if (catchState !== null) updateCatch(catchState, vehicleSpec(cfg.vehicle), state, derived, TIMING.physicsDt)
    }

    const phaseBeforeContact = state.phase
    const result = stateMachine.update(state, derived)
    if (result.phase === 'TOUCHDOWN' && cfg.recoveryMode !== 'TOWER_CATCH' && cfg.recoveryMode !== 'NET_CATCH') {
      const surfaceElevation = surfaceElevationOf(state.phase === 'LIFTOFF' ? launchSite : targetSite)
      const penetration = surfaceElevation - derived.altitude
      // 异高程场坪贴合接触面。海平面剖面保留金标准的步末状态。
      if (surfaceElevation !== 0 && penetration > 0) {
        state = { ...state, r: V.add(state.r, V.scale(localUp(state.r), penetration)) }
        derived = deriveState(state, actuator, cfg, targetSite)
      }
    }
    if (result.phase !== state.phase) {
      state = { ...state, phase: result.phase }
    }
    stepCompanion()
    for (const event of result.events) telemetry.pushEvent(event)

    if (!wasCaught && state.phase === 'CATCH' && catchState !== null) {
      // 事件和判决已保存接触前状态，本步渲染立即与导轨贴合。
      pinToCarriage(catchState)
      command = guidance.compute(state, derived)
      actuatorCmd = controller.compute(state, derived, command, actuator)
    }
    if (!wasCaught && state.phase === 'CATCH' && netCatchState !== null) {
      pinToNet(netCatchState)
      command = guidance.compute(state, derived)
      actuatorCmd = controller.compute(state, derived, command, actuator)
    }
    if (cfg.vehicle === 'STARSHIP') {
      derived.heatLoad = previousHeatLoad + (previousHeatFlux + derived.heatFlux!) * 0.5 * TIMING.physicsDt
    }

    if (tick % TELEMETRY_STEP_INTERVAL === 0) {
      telemetry.record({ t: state.t, state, derived, actuator, debug: command.debug })
    }

    if (state.phase === 'CATCH' && catchState !== null) {
      if (loweringComplete(catchState, vehicleSpec(cfg.vehicle)) && enginesOff()) {
        catchAtRestTick ??= tick
        if ((tick - catchAtRestTick) * TIMING.physicsDt >= 0.8) {
          outcome = buildOutcome()
          stopReason = 'CATCH'
        }
      } else {
        catchAtRestTick = null
      }
    } else if (state.phase === 'CATCH' && netCatchState?.mechanism.stage === 'SUSPENDED' && enginesOff()) {
      outcome = buildOutcome()
      stopReason = 'CATCH'
    } else if (state.phase === 'TOUCHDOWN'
      || (state.phase === 'FAILED' && result.events.some(event => event.label === 'Ballistic Ground Impact'))) {
      pendingTouchdownOutcome = state.phase === 'TOUCHDOWN' ? buildOutcome() : null
      if (companionCapsule) boosterTouchdownTimeS = state.t
      const spec = vehicleSpec(cfg.vehicle)
      const { x, y } = derived.enuPosition
      const onLaunchPad = phaseBeforeContact === 'LIFTOFF'
      const surface = onLaunchPad ? surfaceElevationOf(launchSite) : surfaceElevationOf(targetSite)
        + (cfg.recoveryMode === 'TOWER_CATCH' ? contactSurfaceHeight(x, y)
          : cfg.recoveryMode === 'NET_CATCH' ? netContactSurfaceHeight(x, y) : 0)
      if (state.phase === 'FAILED') failureNote = '飞船动力下降未进入捕获盒，箭体触地'
      touchdownSettle = createTouchdownSettle(state, derived, pendingTouchdownOutcome?.verdict ?? 'CRASH', spec, targetSite, surface)
      derived = { ...derived, groundContact: touchdownSettle.contact }
      command = guidance.compute(state, derived)
      actuatorCmd = { ...controller.compute(state, derived, command, actuator), rcsTorque: V.zero() }
    } else if (state.phase === 'FAILED') {
      failureNote = failureNote ?? `派生量非有限，状态机于 T+${state.t.toFixed(3)}s 判定飞行失败`
      stopReason = 'FAILED'
    } else if (companionCapsule && state.t >= SUBORBITAL_TIME_LIMIT_S) {
      stopReason = 'FAILED'
      failureNote = '双体回收超过任务安全时限'
    }
    const keyframeInterval = cfg.vehicle === 'STARSHIP' ? STARSHIP_KEYFRAME_INTERVAL_TICKS
      : cfg.vehicle === 'SUPER_HEAVY' && state.phase === 'AERO_DESCENT' ? BOOSTER_DESCENT_KEYFRAME_INTERVAL_TICKS
      : KEYFRAME_INTERVAL_TICKS
    if (stopReason === null && touchdownSettle === null
      && (tick % keyframeInterval === 0 || result.phase !== phaseBeforeContact)) {
      recordKeyframe()
    }
  }

  function finishSuborbitalRecovery(): void {
    if (companionCapsule!.snapshot.phase === 'TOUCHDOWN') {
      stopReason = 'TOUCHDOWN'
    } else if (state.t >= SUBORBITAL_TIME_LIMIT_S) {
      stopReason = 'FAILED'
      failureNote = '双体回收超过任务安全时限'
    }
  }

  function rewindTo(targetTimeS: number): { rewound: boolean; t: number } {
    const target = clamp(targetTimeS, 0, state.t)
    const halfStep = TIMING.physicsDt * 0.5
    if (!(target < state.t - halfStep)) return { rewound: false, t: state.t }

    while (keyframes.at(-1)!.t > target + 1e-9) keyframes.pop()
    const keyframe = keyframes.at(-1)!
    const timeScale = cfg.timeScale
    ;({ state, derived, actuator, command, actuatorCmd, cfg, catchState, netCatchState } = structuredClone(keyframe.flight))
    cfg.timeScale = timeScale
    if (ctx.config !== keyframe.algorithmConfig) rebuildAlgorithms()
    tick = keyframe.tick
    padHoldReleased = keyframe.padHoldReleased
    ignitionLatched = keyframe.ignitionLatched
    catchAtRestTick = keyframe.catchAtRestTick
    stateMachine.restoreSnapshot(keyframe.stateMachine)
    guidance.restoreSnapshot(keyframe.guidance)
    controller.restoreSnapshot(keyframe.controller)
    touchdownSettle = null
    outcome = keyframe.outcome
    parkedBooster = keyframe.parkedBooster
    boosterTouchdownTimeS = keyframe.boosterTouchdownTimeS
    if (keyframe.companion) companionCapsule!.restoreSnapshot(keyframe.companion)
    pendingTouchdownOutcome = null
    stopReason = null
    failureNote = null
    prediction = undefined
    accumulator = 0
    canInterpolate = false
    telemetry.truncateAfter(keyframe.t, keyframe.telemetryCounts)
    while (state.t < target - halfStep && stopReason === null) step()
    paused = true
    return { rewound: true, t: state.t }
  }

  function advance(wallDtSeconds: number): number {
    if (paused || stopReason !== null || !(wallDtSeconds > 0)) return 0

    // 先截断墙钟增量，再乘倍速——顺序反了的话，切后台标签页几分钟再回来
    // 会用巨大的 wallDt 乘倍速，一次性推进上万步。
    const clamped = Math.min(wallDtSeconds, TIMING.maxFrameTime)
    accumulator += clamped * cfg.timeScale

    let steps = 0
    while (steps < MAX_STEPS_PER_ADVANCE && accumulator >= TIMING.physicsDt - ACCUMULATOR_EPSILON && stopReason === null) {
      renderFrom.state = state
      renderFrom.derived = derived
      renderFrom.companion = companionCapsule?.snapshot ?? null
      step()
      accumulator -= TIMING.physicsDt
      steps++
    }
    if (steps === MAX_STEPS_PER_ADVANCE && accumulator >= TIMING.physicsDt) {
      accumulator %= TIMING.physicsDt
    }
    const companionReady = !companionCapsule || (
      renderFrom.companion !== null && renderFrom.companion.phase === companionCapsule.snapshot.phase
    )
    if (steps > 0) canInterpolate = renderFrom.state.phase === state.phase && companionReady && stopReason === null
    renderFrom.alpha = clamp(accumulator / TIMING.physicsDt, 0, 1)
    return steps
  }

  function stepBy(seconds: number): number {
    // 用局部余量而非共享的 accumulator：单步是"按仿真时间推进一段"，与 advance
    // 的墙钟累加器是两套时基，混用会让暂停期间的单步偷偷改变恢复播放后的相位。
    let remaining = seconds
    let steps = 0
    while (remaining >= TIMING.physicsDt - ACCUMULATOR_EPSILON && stopReason === null) {
      step()
      remaining -= TIMING.physicsDt
      steps++
    }
    return steps
  }

  return {
    get accumulatedTimeS() { return accumulator },
    get renderInterpolation() {
      return canInterpolate ? renderFrom : null
    },
    get state() {
      return state
    },
    get derived() {
      return derived
    },
    get actuator() {
      return actuator
    },
    get command() {
      return command
    },
    telemetry,
    get outcome() {
      return outcome
    },
    get touchdownPosition() {
      return parkedBooster?.contactPosition ?? touchdownSettle?.contactPosition ?? null
    },
    get stopReason() {
      return stopReason
    },
    get failureNote() {
      return failureNote
    },
    get catchMechanism() {
      return catchState?.arms ?? null
    },
    get netCatchMechanism() {
      return netCatchState?.mechanism ?? null
    },
    get companion() { return companionCapsule?.snapshot ?? null },
    get cameraFocus() { return cameraFocus },
    get boosterTouchdownTimeS() { return boosterTouchdownTimeS },
    setCameraFocus(target) {
      if (companionCapsule) cameraFocus = target
    },

    step,
    advance,
    stepBy,
    rewindTo,

    setPaused(p: boolean) {
      if (p) canInterpolate = false
      paused = p
    },
    get paused() {
      return paused
    },

    updateConfig(patch: Partial<SimConfig>) {
      prediction = undefined
      const merged: SimConfig = { ...cfg, ...patch }

      if (merged.vehicle !== cfg.vehicle || merged.recoveryMode !== cfg.recoveryMode
        || !siteDatumEquals(launchSite, launchSiteFor(merged)) || !siteDatumEquals(targetSite, targetSiteFor(merged))) {
        // 起降基准变动时，初始状态、制导和历史轨迹一起重建。
        initFlight(merged)
      } else {
        merged.timeScale = clampTimeScale(merged.timeScale)
        cfg = merged
        // 播放速度与重跑初值不影响本次飞行，保留制导的倾侧/翻转等内部状态。
        if (Object.keys(patch).some(key => key !== 'timeScale' && key !== 'initialPropellantMass')) {
          const snapshot = cfg.vehicle === 'NEW_GLENN' ? guidance.exportSnapshot() : null
          rebuildAlgorithms()
          if (snapshot) guidance.restoreSnapshot(snapshot)
        }
        if (stopReason === null && touchdownSettle === null && Object.keys(patch).some(key => key !== 'timeScale')) {
          recordKeyframe()
        }
      }
    },
    get config() {
      return cfg
    },

    reset(nextConfig?: SimConfig) {
      initFlight(nextConfig ?? cfg)
    },

    predictedPathEnu(): readonly Vec3[] {
      if (PREDICT_INAPPLICABLE_PHASES.has(state.phase)) {
        prediction = undefined
        return EMPTY_PREDICTED_PATH
      }
      if (prediction?.phase === state.phase && tick - prediction.tick < PREDICT_INTERVAL_TICKS) {
        return prediction.points
      }

      const dt = PREDICT_HORIZON_SEC / PREDICT_POINTS
      const radius = EARTH.equatorialRadius
      const centerDepth = radius + ballisticReferenceElevation(ctx.targetSite)
      const targetSurface = ctx.targetSite.legacyPredictionDatum ? 0 : surfaceElevationOf(ctx.targetSite)
      const latitude = ctx.targetSite.latitude * DEG
      const omega = V.create(0, EARTH.rotationRate * Math.cos(latitude), EARTH.rotationRate * Math.sin(latitude))
      // 远离着陆点时，站心 ENU 的 z 包含地球曲率下沉，需沿地心径向量海拔。
      const radialDistance = (p: Vec3) => Math.hypot(p.x, p.y, centerDepth + p.z)
      const nearTarget = (p: Vec3) => Math.hypot(p.x, p.y) < PREDICT_NEAR_TARGET_M
      const stopAltitudeMsl = (p: Vec3) => nearTarget(p) ? targetSurface : 0
      // 用当前 WGS-84 海拔校准远场的球面零位。沿用旧零位的起飞段也需校准，
      // 例如超重的发射台在目标捕获面下方，实际仍高于海平面。
      const legacyLiftoff = state.phase === 'LIFTOFF' && ctx.targetSite.legacyPredictionDatum
      const altitudeOffset = derived.altitude - (radialDistance(derived.enuPosition) - radius)
      const referenceRadius = (p: Vec3) => legacyLiftoff || !nearTarget(p) ? radius - altitudeOffset : radius
      const clearanceAt = (p: Vec3) => radialDistance(p) - referenceRadius(p) - stopAltitudeMsl(p)
      const brakesDeployed = actuator.dragBrakeDeploy ?? 0
      const acceleration = (p: Vec3, v: Vec3): Vec3 => {
        const distance = radialDistance(p)
        const altitude = Math.max(0, distance - referenceRadius(p))
        const gravity = V.scale(V.create(-p.x, -p.y, -(centerDepth + p.z)), env.gravityMagnitude(altitude) / distance)
        const airVelocity = V.sub(v, env.wind(altitude))
        const airSpeed = V.length(airVelocity)
        const brakeRatio = companionCapsule && v.z < 0 && altitude - targetSurface <= NEW_SHEPARD_DRAG_BRAKE_ALTITUDE
          ? 1 : brakesDeployed
        const drag = airSpeed > 1e-9
          ? V.scale(airVelocity, -(companionCapsule
            ? env.dragAcceleration(altitude, airSpeed, derived.mass, brakeRatio)
            : env.dragAcceleration(altitude, airSpeed, derived.mass)) / airSpeed)
          : V.zero()
        const coriolis = V.scale(V.cross(omega, v), -2)
        return V.add(V.add(gravity, drag), coriolis)
      }

      let position = V.clone(derived.enuPosition)
      let velocity = derived.enuVelocity
      let clearance = clearanceAt(position)
      const points: Vec3[] = [position]
      for (let i = 0; i < PREDICT_POINTS && clearance > 0; i++) {
        const midpoint = V.add(position, V.scale(velocity, dt / 2))
        const midpointVelocity = V.add(velocity, V.scale(acceleration(position, velocity), dt / 2))
        const next = V.add(position, V.scale(midpointVelocity, dt))
        const nextClearance = clearanceAt(next)
        if (nextClearance <= 0) {
          const contact = V.lerp(position, next, clearance / (clearance - nextClearance))
          const surfaceRadius = referenceRadius(contact) + stopAltitudeMsl(contact)
          contact.z = Math.sign(centerDepth + contact.z) * Math.sqrt(surfaceRadius ** 2 - contact.x ** 2 - contact.y ** 2) - centerDepth
          points.push(contact)
          break
        }
        velocity = V.add(velocity, V.scale(acceleration(midpoint, midpointVelocity), dt))
        position = next
        clearance = nextClearance
        points.push(position)
      }
      prediction = { tick, phase: state.phase, points }
      return points
    },
  }
}
