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
  DerivedState,
  FlightOutcome,
  GeodeticSite,
  GuidanceCommand,
  Phase,
  SimConfig,
  Vec3,
  VehicleState,
} from '@/types'
import type { TelemetryView } from './telemetry'
import { createTelemetryStore, formatDecision } from './telemetry'
import { createEnvironmentModel, createGuidanceFrames, createInitialState, deriveState, makeDerivativeFn } from '@/physics'
import { rk4Step, isStateFinite } from '@/core/integrator'
import { G0, SITES, TIMING } from '@/core/constants'
import { V, Q } from '@/core/math'
import { createGuidance, type Guidance, type GuidanceContext } from '@/guidance'
import { computeMecoPropellantBudget } from '@/guidance/ascent'
import { shouldTriggerEntryBurn as triggerEntryBurn } from '@/guidance/entry'
import { rk2BallisticStep, type BallisticState } from '@/guidance/predictor'
import { createController, type Controller } from '@/control'
import { FALCON9 } from '@/vehicle/falcon9'
import { createActuatorState, updateActuator } from '@/vehicle/actuators'
import { createStateMachine, evaluateTouchdown, type StateMachine } from '@/vehicle/stateMachine'

/** 仿真停机原因。null 表示仍在运行。 */
export type StopReason = 'TOUCHDOWN' | 'FAILED' | 'NUMERICAL' | null

export interface Simulation {
  readonly state: VehicleState
  readonly derived: DerivedState
  readonly actuator: ActuatorState
  readonly command: GuidanceCommand
  readonly telemetry: TelemetryView
  /** 终局结果，未结束时为 null */
  readonly outcome: FlightOutcome | null
  /** 停机原因，null 表示仍在推进 */
  readonly stopReason: StopReason
  /** 数值发散时记录发生的阶段，供诊断 */
  readonly failureNote: string | null

  /** 推进一个固定物理步（TIMING.physicsDt）。已停机时为空操作。 */
  step(): void

  /**
   * 按墙钟增量推进。内部完成截断、倍速缩放与累加器消费。
   * @param wallDtSeconds 距上一帧的墙钟秒数
   * @returns 本次实际推进的物理步数
   */
  advance(wallDtSeconds: number): number

  /** 暂停/恢复。暂停时 advance 不消费累加器。 */
  setPaused(paused: boolean): void
  readonly paused: boolean

  /**
   * 原地更新配置。增益、倍速、风场等可在飞行中即时生效。
   *
   * ⚠️ recoveryMode 变更会改变目标站点，必须配合 reset 使用；
   * 实现应在检测到 recoveryMode 变化时自动 reset，避免留下不一致状态。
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

/**
 * 累加器比较容差。0.1、0.005 等十进制小数在 IEEE-754 双精度下不能精确表示，
 * 反复"累加再相减"会积累浮点误差——实测 accumulator=0.1 时连续减 0.005 二十次，
 * 到第 20 次前 accumulator 会因误差略小于 0.005 而被判定"不够一步"，少推进一步。
 * 用一个远小于单步时长的容差抵消这类浮点噪声，不影响真实的步数判断。
 */
const ACCUMULATOR_EPSILON = 1e-9

// ============================================================
// 注入判据与预测轨迹参数
// ============================================================

/** 排气速度 (m/s)，齐奥尔科夫斯基公式用。 */
const EXHAUST_VELOCITY = FALCON9.stage1.ispVacuum * G0

/** 必须留给再入与着陆两段的 Δv (m/s)，与 guidance/ascent.ts 的预算口径一致。 */
const DOWNSTREAM_RESERVE_DELTA_V = 650 + 425

/** 预测弹道前向积分总时长 (s)，供渲染层虚线显示。 */
const PREDICT_HORIZON_SEC = 30
/** 预测轨迹点数上限，保持在百点量级。 */
const PREDICT_POINTS = 100
/** 这些阶段的弹道预测没有意义：尚未起飞、已触地、已失败。 */
const PREDICT_INAPPLICABLE_PHASES = new Set<Phase>(['PRELAUNCH', 'TOUCHDOWN', 'FAILED'])

/**
 * 按回收模式选择目标着陆站点：RTLS 用陆上着陆区，ASDS 用海上驳船。
 *
 * LZ-1 是真实存在的固定设施，写死是对的；驳船不是——它按每次任务的弹道布放，
 * 所以走 `config.droneShipSite`，为空时才退回 `SITES.droneShip` 那个典型值
 * （见 `SimConfig.droneShipSite` 的注释）。
 */
function pickTargetSite(config: SimConfig): GeodeticSite {
  if (config.recoveryMode === 'RTLS') return SITES.landingZone
  return config.droneShipSite ?? SITES.droneShip
}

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

export function createSimulation(config: SimConfig): Simulation {
  const env = createEnvironmentModel()

  // 下列变量在 initFlight / rebuildAlgorithms 中被(重新)赋值；本函数入口处
  // 紧接着就会调用 initFlight(config) 完成首次初始化，closures（step/advance/
  // 返回的方法）实际执行时这些变量必已就绪。
  let cfg: SimConfig = config
  let targetSite: GeodeticSite = pickTargetSite(cfg)
  let ctx: GuidanceContext = { env, config: cfg, targetSite, frames: createGuidanceFrames() }
  let guidance: Guidance = createGuidance(ctx)
  let controller: Controller = createController(cfg)
  let stateMachine: StateMachine

  let state: VehicleState
  let derived: DerivedState
  let actuator: ActuatorState
  let command: GuidanceCommand
  let actuatorCmd: ActuatorCommand

  let tick = 0
  let accumulator = 0
  let paused = false
  let stopReason: StopReason = null
  let failureNote: string | null = null
  let outcome: FlightOutcome | null = null

  /**
   * 着陆点火判据（注入点 1）。
   *
   * **判据消费的是点火高度而不是点火裕度。** 两者由制导层同一次
   * `solveIgnitionAltitude` 给出，但作为阈值判据的数值条件天差地别：
   *
   *   裕度对高度的灵敏度实测 3~4 (m/s)/m，而 10 Hz 制导周期在 450 m/s 下降率
   *   下每周期跨 45 m 高度，于是裕度每周期跳数十 m/s——实测点火决策那一周期
   *   margin=−19.8，下一周期就是 +63.6，**一个 0.1 s 周期跳了 83 m/s**。
   *   用固定阈值去截这样一条陡曲线，落点只能是"要么晚一大截、要么早一大截"，
   * 而解出的点火高度在 3486 m → 1265 m 的整段下降里稳定在 **1201~1204 m**（波动 3 m）。
   * 同一个物理判断，换个坐标去表达，一个每周期跳 83 m/s，另一个两公里内漂 3 m。
   *
   * ⚠️ **但这没有拓宽可行窗口**。换判据前曾假设"两端都失败是因为陡曲线上截不准"，
   * 实测证伪：高度判据给出的地形与裕度判据完全一致（余量 +30/+60 都是触地 27.1 m/s，
   * +85 就 OUT_OF_FUEL）。**窗口本身只有约 46 m 宽**，与用什么量去截无关。窗口窄的
   * 真因在上游——箭体到达着陆燃烧时 h=1226 m 仍有 449 m/s 下降率，而 3 台机节流下限
   * 的 TWR 恒为 3.0（`minLandingTWR>1`，docs/01 §5.1），既停不慢也悬不住，只能把
   * 点火时刻卡到几十米精度。真实猎鹰 9 号靠**单台机**着陆（TWR 1.01，可悬停）绕开
   * 这件事，前提是到达速度低得多。
   *
   * ⚠️ 更要紧的是：可选的点火高度被 10 Hz 制导采样**量化**成约 45 m 的格点
   * （实测只能取到 1182 / 1226 / 1272 三个值，正是 449 m/s × 0.1 s）。窗口宽约 46 m
   * ≈ **恰好一格**，系统能工作是因为有一个格点碰巧落在窗口内。这不是裕度，是巧合，
   * 上游到达条件一变就可能整体错格。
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
  /**
   * 点火高度余量 (m)，正值表示比解出的临界高度**更高**就点火。
   *
   * 要吸收的是三件预报器算不到的东西：制导 10 Hz 采样（约 45 m）、阶段切换到指令
   * 真正下达的延迟（又一个周期）、以及发动机点火斜坡（`FALCON9.stage1.ignitionDelay`
   * 0.5 s 内推力从零爬到节流下限，预报器把点火当成瞬时满推）。
   *
   * 实测平台区 **+30 ~ +70**（都落到点火高度 1226 m、触地 27.1 m/s），取中点 50。
   * 两侧紧邻的格点都失败：+20 → 1182 m 点晚，触地 72.3 m/s；+85 → 1272 m 点早，
   * 被 TWR>1 顶着悬停到燃料耗尽，触地 142.0 m/s。
   *
   * ⚠️ **不要以为 +30~+70 这 40 m 是裕度**。可选点火高度被采样率量化成 45 m 格点，
   * 这段区间只对应**同一个格点**——真实裕度是零，见上方判据注释。
   *
   * ⚠️ 不能取太大。`minLandingTWR > 1` 意味着即使打到节流下限、净加速度仍向上：
   * 一旦提前把垂直速度打到零，箭体只会被推着爬升直到燃料耗尽再自由落体砸毁，
   * 这是**不可逆**的。宁可略晚也不能略早。
   */
  const IGNITION_ALTITUDE_RESERVE = 50
  let ignitionLatched = false

  const telemetry = createTelemetryStore()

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
    const reserve = FALCON9.stage1.dryMass * (Math.exp(DOWNSTREAM_RESERVE_DELTA_V / EXHAUST_VELOCITY) - 1)
    return state.mProp <= reserve
  }

  function buildOutcome(): FlightOutcome {
    const verdict = evaluateTouchdown(state, derived)
    const horizontalSpeed = Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y)
    const targetMiss = Math.hypot(derived.enuPosition.x, derived.enuPosition.y)
    return {
      verdict,
      verticalSpeed: derived.verticalSpeed,
      horizontalSpeed,
      targetMiss,
      tiltAngle: tiltAngleOf(state),
      propellantRemaining: state.mProp,
    }
  }

  /** 用当前 cfg 重建制导/控制算法实例，不触碰飞行状态——供在飞行中调参使用。 */
  function rebuildAlgorithms(): void {
    ctx = { env, config: cfg, targetSite, frames: createGuidanceFrames() }
    guidance = createGuidance(ctx)
    controller = createController(cfg)
  }

  /** 完整地(重新)开始一次飞行：目标站点、算法实例、载具状态、遥测全部重置。 */
  function initFlight(nextConfig: SimConfig): void {
    cfg = nextConfig
    targetSite = pickTargetSite(cfg)
    rebuildAlgorithms()
    stateMachine = createStateMachine(cfg, {
      shouldIgniteLanding,
      mecoPropellantBudget,
      shouldTriggerEntryBurn,
      boostbackConverged,
    })

    state = createInitialState(cfg)
    actuator = createActuatorState()
    derived = deriveState(state, actuator, cfg, targetSite)

    tick = 0
    accumulator = 0
    stopReason = null
    failureNote = null
    outcome = null
    ignitionLatched = false

    telemetry.reset()

    // 预先跑一次制导与控制，避免 tick=0 时命令处于未初始化状态——
    // 分频计数器要到 tick 达到各自周期才会重算，第一批物理步之前必须
    // 已经有一份合理的初始指令。
    command = guidance.compute(state, derived)
    actuatorCmd = controller.compute(state, derived, command)
  }

  initFlight(config)

  function step(): void {
    if (stopReason !== null) return

    tick++

    if (tick % GUIDANCE_STEP_INTERVAL === 0) {
      command = guidance.compute(state, derived)

      const ignitionAltitude = command.debug.ignitionAltitude
      // NaN 表示制导层还没解出有效的点火高度（窗口未开启或二分不收敛），不作判据。
      if (
        !ignitionLatched &&
        Number.isFinite(ignitionAltitude) &&
        derived.altitude <= ignitionAltitude + IGNITION_ALTITUDE_RESERVE
      ) {
        ignitionLatched = true
      }

      telemetry.pushDecision(
        formatDecision(state.t, state.phase, command.debug, command.throttle, command.engineCount),
      )
    }

    if (tick % CONTROL_STEP_INTERVAL === 0) {
      actuatorCmd = controller.compute(state, derived, command)
    }

    actuator = updateActuator(actuator, actuatorCmd, TIMING.physicsDt, cfg, state.mRcs)

    const nextState = rk4Step(state, TIMING.physicsDt, makeDerivativeFn(actuator, cfg))

    // 数值守护：出现 NaN/Inf 立即停机，记录发生在哪个阶段（用积分前已知的阶段，
    // 此时状态机尚未跑，state.phase 就是失效发生时刻的阶段）。
    if (!isStateFinite(nextState)) {
      failureNote = `数值发散于 ${state.phase} 阶段，T+${state.t.toFixed(3)}s`
      state = nextState
      stopReason = 'NUMERICAL'
      return
    }
    state = nextState

    derived = deriveState(state, actuator, cfg, targetSite)

    const result = stateMachine.update(state, derived)
    if (result.phase !== state.phase) {
      state = { ...state, phase: result.phase }
    }
    for (const event of result.events) telemetry.pushEvent(event)

    if (tick % TELEMETRY_STEP_INTERVAL === 0) {
      telemetry.record({ t: state.t, state, derived, actuator, debug: command.debug })
    }

    if (state.phase === 'TOUCHDOWN') {
      outcome = buildOutcome()
      stopReason = 'TOUCHDOWN'
    } else if (state.phase === 'FAILED') {
      // 正常情况下不会走到这里——上面的数值守护会更早拦截。这是状态机自身
      // 对"派生量非有限"的兜底检测（例如物理层某个中间量出现 0/0），留作
      // 防御性覆盖。
      failureNote = failureNote ?? `派生量非有限，状态机于 T+${state.t.toFixed(3)}s 判定飞行失败`
      stopReason = 'FAILED'
    }
  }

  function advance(wallDtSeconds: number): number {
    if (paused) return 0

    // 先截断墙钟增量，再乘倍速——顺序反了的话，切后台标签页几分钟再回来
    // 会用巨大的 wallDt 乘倍速，一次性推进上万步。
    const clamped = Math.min(wallDtSeconds, TIMING.maxFrameTime)
    accumulator += clamped * cfg.timeScale

    let steps = 0
    while (accumulator >= TIMING.physicsDt - ACCUMULATOR_EPSILON && stopReason === null) {
      step()
      accumulator -= TIMING.physicsDt
      steps++
    }
    return steps
  }

  return {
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
    get stopReason() {
      return stopReason
    },
    get failureNote() {
      return failureNote
    },

    step,
    advance,

    setPaused(p: boolean) {
      paused = p
    },
    get paused() {
      return paused
    },

    updateConfig(patch: Partial<SimConfig>) {
      const recoveryModeChanged =
        patch.recoveryMode !== undefined && patch.recoveryMode !== cfg.recoveryMode
      const merged: SimConfig = { ...cfg, ...patch }

      if (recoveryModeChanged) {
        // 目标站点变了，必须整体重开一次飞行，否则会留下"新站点 + 旧轨迹"的
        // 不一致状态。
        initFlight(merged)
      } else {
        cfg = merged
        rebuildAlgorithms()
      }
    },
    get config() {
      return cfg
    },

    reset(nextConfig?: SimConfig) {
      initFlight(nextConfig ?? cfg)
    },

    predictedPathEnu(): readonly Vec3[] {
      if (PREDICT_INAPPLICABLE_PHASES.has(state.phase)) return []

      const dt = PREDICT_HORIZON_SEC / PREDICT_POINTS
      let s: BallisticState = {
        t: 0,
        position: V.clone(derived.enuPosition),
        velocity: V.clone(derived.enuVelocity),
        mass: derived.mass,
      }

      const points: Vec3[] = [V.clone(s.position)]
      for (let i = 0; i < PREDICT_POINTS && s.position.z > 0; i++) {
        s = rk2BallisticStep(s, env, targetSite, dt)
        points.push(V.clone(s.position))
      }
      return points
    },
  }
}
