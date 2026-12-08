/**
 * 飞行阶段状态机。对应 docs/02-flight-profile.md 第 4/5/6 节。
 *
 * 全部转换以 VehicleState/DerivedState 的物理量触发，唯一例外是 MECO → SEPARATION
 * 的 4 秒固定延时——文档明确允许这一项作为真实时序的延时，而非"硬编码时间戳"。
 *
 * 两个核心判据（着陆点火时机、MECO 回收预算）由制导层反向规划得出，本状态机不做
 * 弹道预报。通过可选回调注入真实判据，未注入时使用保守的物理估算兜底，保证状态机
 * 单独可测、可独立跑通全流程。
 */

import type { CatchVerdict, DerivedState, FlightEvent, Phase, SimConfig, Site, TouchdownVerdict, VehicleState } from '@/types'
import { DEG, V, Q } from '@/core/math'
import { ENTRY_TARGET_SPEED, PHASE_TRIGGERS } from '@/core/constants'
import { JACKLYN_DECK, launchSiteFor, siteDatumEquals, surfaceElevationOf, targetSiteFor } from '@/core/sites'
import { contactSurfaceHeight } from '@/core/towerGeometry'
import { netContactSurfaceHeight } from '@/core/netGeometry'
import { tipsOver, vehicleSpec, type VehicleSpec } from './spec'

export interface StateMachineOptions {
  shouldEndSuborbitalAscent?: () => boolean
  shouldTriggerLandingFlip?: () => boolean
  landingFlipComplete?: () => boolean
  /**
   * 着陆点火判据。由制导层提供，语义是"GuidanceDebug.ignitionMargin 是否刚由负穿零"。
   * 不带参数——由调用方（拿得到最新 GuidanceCommand.debug 的那一层）自行闭包所需状态
   * 并追踪穿零沿。未提供时退回到基于高度/竖直速度的保守估算（见 defaultIgnitionEstimate）。
   */
  shouldIgniteLanding?: () => boolean
  /**
   * MECO 回收预算判据，返回"低于此推进剂余量（kg）即可关机"的阈值。
   * 由制导层的离线+在线预算规划提供；未提供时退回固定比例（RTLS 30%、ASDS 15%），
   * 与 docs/02 第 1 节给出的运力损失区间一致。
   */
  mecoPropellantBudget?: () => number
  /**
   * 再入点火判据（COAST → ENTRY_BURN）。由制导层的 `guidance/entry.ts`
   * `shouldTriggerEntryBurn` 提供——它用真实的弹道预报器算出 40 km 高度处的
   * 穿越速度，比本状态机的兜底估算精确得多。
   *
   * 未提供时退回忽略阻力的能量法估算（见 COAST 分支），那个估算会系统性高估
   * 穿越速度、导致提前点火，精度不足以支撑增益整定。
   */
  shouldTriggerEntryBurn?: () => boolean
  /**
   * 返场燃烧收敛判据（BOOSTBACK → COAST）。docs/02 第 5 节定义为
   * "落点预报收敛，|落点误差| < 500 m"，数据来自制导层的落点预报器。
   *
   * 未提供时退回"水平速度 < 50 m/s"的兜底——那个判据只保证水平速度被抵消，
   * **不保证落点回到发射场**：RTLS 需要的是反向速度把箭体推回去，水平速度
   * 归零时箭体只会在原地垂直上下。阶段 3 实测该兜底导致落点偏差 160 km，
   * 下游 ZEM/ZEV 制导试图横向机动这个距离，必然失败。
   */
  boostbackConverged?: () => boolean
  /**
   * 再入燃烧结束判据（ENTRY_BURN → AERO_DESCENT）。语义与 `boostbackConverged`
   * 完全同构：**取制导层的关机动作（`throttle === 0`），不在状态机里重新推导**。
   *
   * 未提供时退回下方 case 'ENTRY_BURN' 的投影速度 / 参考高度判据，保证状态机
   * 单独可测。
   */
  entryBurnComplete?: () => boolean
  /** 新格伦进入甲板对中缓降后允许展开着陆腿。 */
  shouldDeployLegs?: () => boolean
  /**
   * 塔臂捕获的判决（docs/13 §7.8），由装配层的夹臂机构逻辑给出：只在判决发生的那一步
   * 返回非 null，其余时刻返回 null。`CAUGHT` / `HARD_CATCH` 进入 `CATCH`；撞塔、撞臂视同触地终局；`MISSED_ARMS`
   * 只记一条事件，箭体继续下落，由接触面检测给出终局。
   */
  catchResult?: () => CatchVerdict | null
}

interface StateMachineSnapshot { trackedPhase: Phase | null; phaseEnteredAt: number }

export interface StateMachine {
  exportSnapshot(): StateMachineSnapshot
  restoreSnapshot(snap: StateMachineSnapshot): void
  update(state: VehicleState, derived: DerivedState): { phase: Phase; events: FlightEvent[] }
}

const V_LIMIT_ENTRY = 1_100 // m/s，COAST → ENTRY_BURN 判据用到的再入速度上限

/**
 * 再入减速的参考高度 (m)。ENTRY_BURN 的进门与出门判据**必须都以这个高度为准**，
 * 见 case 'ENTRY_BURN' 的注释。
 *
 * 取 40 km 是因为再入燃烧的物理目的是限制穿越稠密大气时的气动加热与载荷，
 * 而那发生在 40~50 km，不是 60 km 以上的近真空区。
 */
const ENTRY_REFERENCE_ALTITUDE = 40_000

/**
 * 忽略阻力的能量法：把当前速度投影到参考高度。`v² = v₀² + 2g·Δh`。
 *
 * 忽略阻力使结果偏高，方向是保守的（早点火、多减速）。进出两处判据共用同一个
 * 函数，就不会再出现"一端用投影、另一端用瞬时"的口径分裂。
 */
function speedAtReferenceAltitude(derived: DerivedState): number {
  const dh = derived.altitude - ENTRY_REFERENCE_ALTITUDE
  return Math.sqrt(Math.max(0, derived.speed * derived.speed + 2 * 9.80665 * dh))
}
const ATTITUDE_ERROR_LIMIT = 30 * DEG
const OMEGA_LIMIT = 5 * DEG
const SEPARATION_DELAY = 4 // s，固定延时，文档明确允许
const LEG_DEPLOY_ALTITUDE = 1_000 // m

/**
 * 超重主关机到热分离点火的间隔 (s) [遥测]：Flight 5 / 7 的时间线都是 MECO 后约 8 s
 * 热分离（docs/13 §3.6 参考时间线），这段里外环与中环已关机、中心 3 台稳住姿态。
 * 与猎鹰 9 号的分离延时一样是真实时序里的固定延时；加上热分离段 1 s 正好 8 s。
 */
const SUPER_HEAVY_MECO_DURATION = 7
/**
 * 热分离段时长 (s) [近似]：飞船点火后 1 s 内上面级仍压在箭顶，段末移除其质量
 * （docs/13 §7.3；方案草图写的 2 s 含了上面这 1 s 的主关机过渡）。
 */
const HOT_STAGING_DURATION = 1
/**
 * 超重滑行段进入气动下降的动压门限 (Pa) [近似]。超重不打再入点火，下降段动压一上来
 * 栅格翼就有权能，直接交给气动下降段（docs/13 §7.4）。
 */
const SUPER_HEAVY_AERO_DESCENT_Q = 2_000

/**
 * PITCH_KICK 阶段的最长持续时间 (s)，死锁安全网。
 * 正常工况下速度矢量在数十秒内就会偏离过阈值；取 120 s 是留足余量，
 * 只在参数被配成"阈值高于渐近上限"这种不可能满足的组合时才会触发。
 */
const PITCH_KICK_TIMEOUT = 120

function snapshotOf(derived: DerivedState): FlightEvent['snapshot'] {
  return {
    altitude: derived.altitude,
    speed: derived.speed,
    mach: derived.mach,
    dynamicPressure: derived.dynamicPressure,
    mass: derived.mass,
  }
}

/** 箭体 +X 轴（箭头方向）在 ECI 系下的指向。 */
function bodyXAxisEci(state: VehicleState) {
  return Q.rotate(state.q, { x: 1, y: 0, z: 0 })
}

/** 当地垂直方向（径向朝外），用近似 ECI 原点=地心求得，触地姿态判定与 FLIP 姿态判定都用它。 */
function localUpEci(state: VehicleState) {
  return V.normalize(state.r)
}

/**
 * 着陆点火时机的保守兜底估算：假设以一个偏保守（低于真实能力）的减速度全力刹车，
 * 反推所需停车距离，并留出安全余量提前点火。用海平面推力（低于真空推力）和当前配置
 * 的着陆机数估算减速度，天然给出偏早的点火时刻——早点火意味着有更多富余时间被
 * ZEM/ZEV 闭环吸收误差，比晚点火安全。
 */
function defaultIgnitionEstimate(state: VehicleState, derived: DerivedState, config: SimConfig): boolean {
  if (derived.verticalSpeed >= 0) return false

  const engineCount = config.landingEngineCount
  const thrust = vehicleSpec(config.vehicle).engine.thrustSeaLevel * engineCount * config.throttleMin
  const g = 9.80665
  const decel = thrust / derived.mass - g
  if (decel <= 0) return true // 物理上无法减速，越早点火越好

  const stoppingDistance = (derived.verticalSpeed * derived.verticalSpeed) / (2 * decel)
  const margin = 1.3 // 保守系数：提前于理论极限点火，把余量留给闭环制导吸收
  return derived.terminalHeight <= stoppingDistance * margin && state.mProp > 0
}

function defaultMecoBudget(config: SimConfig): number {
  const ratio = config.recoveryMode === 'RTLS' ? 0.3 : 0.15
  return vehicleSpec(config.vehicle).propellantMass * ratio
}

/**
 * 成功着陆允许的最大触地倾角 (rad)，docs/02 第 6 节"成功着陆"行。
 *
 * 这是**质量指标**，不是生存指标：5° 表示"落得端正"，而箭体真正翻倒要到 17° 左右
 * （见 spec.tipsOver）。两者差 3.4 倍，必须分开用——docs/02 原先把倾覆写成
 * 「倾斜角 > 5°，或触地后倾覆力矩超限」，前半句实际是本常量的补集，被误当成了
 * 倾覆判据，导致一次 5.3° 的软着陆在严重度阶梯上排到脱靶和硬着陆之上。
 */
const MAX_SUCCESS_TILT = 5 * DEG

/** 触地结局判定，docs/02 第 6 节的 6 种结局，按严重程度排序。 */
export function evaluateTouchdown(
  spec: VehicleSpec, state: VehicleState, derived: DerivedState, pad?: Pick<Site, 'padShape' | 'padHalfSize'>,
): TouchdownVerdict {
  const verticalSpeed = Math.abs(derived.verticalSpeed)
  const enuV = derived.enuVelocity
  const horizontalSpeed = Math.hypot(enuV.x, enuV.y)
  const enuP = derived.enuPosition
  const targetMiss = Math.hypot(enuP.x, enuP.y)
  const tiltAngle = V.angleBetween(bodyXAxisEci(state), localUpEci(state))
  const missLimit = spec.id === 'NEW_SHEPARD' ? pad?.padHalfSize ?? 22 : spec.landingLegs.span / 2
  const squareHalfSize = pad?.padShape === 'square' ? pad.padHalfSize ?? missLimit : undefined
  const onSquare = squareHalfSize !== undefined
    && Math.abs(enuP.x) <= squareHalfSize && Math.abs(enuP.y) <= squareHalfSize

  if (state.mProp <= 0) return squareHalfSize === undefined ? 'OUT_OF_FUEL' : 'CRASH'
  if (verticalSpeed > 6 || (squareHalfSize !== undefined && !onSquare)) return 'CRASH'
  if (
    tipsOver(spec, {
      mass: derived.mass,
      comHeight: derived.comOffset,
      transverseInertia: derived.inertia.y,
      tiltAngle,
      horizontalSpeed,
    })
  ) {
    return squareHalfSize === undefined ? 'TIPPED_OVER' : 'CRASH'
  }
  const missedTarget = spec.id === 'NEW_GLENN' && pad?.padShape === 'ship'
    ? Math.abs(enuP.x) > JACKLYN_DECK.length / 2 || Math.abs(enuP.y) > (pad.padHalfSize ?? JACKLYN_DECK.width / 2)
    : squareHalfSize === undefined && targetMiss > missLimit
  if (missedTarget) return 'MISSED_TARGET'
  if (spec.id === 'NEW_SHEPARD') {
    return verticalSpeed < 2.5 && horizontalSpeed < 0.5 && targetMiss < 2.5 && tiltAngle < 2 * DEG ? 'SUCCESS' : 'HARD_LANDING'
  }
  if (verticalSpeed < 2 && horizontalSpeed < 1 && (onSquare || targetMiss < 5) && tiltAngle < MAX_SUCCESS_TILT) return 'SUCCESS'
  return 'HARD_LANDING'
}

export function createStateMachine(config: SimConfig, options: StateMachineOptions = {}): StateMachine {
  const suborbital = config.vehicle === 'NEW_SHEPARD'
  const launchSite = launchSiteFor(config)
  const launchElevation = launchSite.elevation
  const launchSurfaceElevation = surfaceElevationOf(launchSite)
  const targetSite = targetSiteFor(config)
  const targetElevation = surfaceElevationOf(targetSite)
  // 既有上升剖面标定在 MSL 500 m，换算成当地 AGL 后保留同一转换点。
  const legacyPitchKickDatum = launchElevation < PHASE_TRIGGERS.pitchKickAltitude
    && siteDatumEquals(launchSite, launchSiteFor(config.vehicle))
  const pitchKickHeight = PHASE_TRIGGERS.pitchKickAltitude - (legacyPitchKickDatum ? launchElevation : 0)
  const flipHeight = 1000 - (targetSite.legacyPredictionDatum ? targetElevation : 0)
  let trackedPhase: Phase | null = null
  let phaseEnteredAt = 0

  return {
    exportSnapshot() { return { trackedPhase, phaseEnteredAt } },
    restoreSnapshot(snap) {
      trackedPhase = snap.trackedPhase
      phaseEnteredAt = snap.phaseEnteredAt
    },
    update(state, derived) {
      if (trackedPhase !== state.phase) {
        trackedPhase = state.phase
        phaseEnteredAt = state.t
      }
      const elapsed = state.t - phaseEnteredAt
      const events: FlightEvent[] = []

      const goTo = (phase: Phase, label: string): { phase: Phase; events: FlightEvent[] } => {
        events.push({ t: state.t, phase, label, snapshot: snapshotOf(derived) })
        return { phase, events }
      }

      if (!Number.isFinite(derived.altitude) || !Number.isFinite(derived.speed) || !Q.isFinite(state.q)) {
        if (state.phase !== 'FAILED') return goTo('FAILED', 'Numerical Instability')
        return { phase: state.phase, events }
      }

      if (config.recoveryMode === 'NET_CATCH') {
        const verdict = options.catchResult?.() ?? null
        if (verdict === 'CAUGHT' || verdict === 'HARD_CATCH') return goTo('CATCH', `Catch - ${verdict}`)
        if (verdict === 'TOWER_STRIKE') return goTo('TOUCHDOWN', 'Strike - TOWER_STRIKE')
        if (verdict === 'MISSED_ARMS') return goTo(state.phase, 'Missed Net')
      }

      // 撞地检测对所有飞行中的阶段生效，而不只是 LEG_DEPLOY。
      //
      // 任何一段失控都可能让箭体在预期之外的阶段落地——上升段推力异常、翻转
      // 机动收敛不了、着陆点火过晚。若只在 LEG_DEPLOY 拦截，其余情形会带着
      // 箭体穿透地面继续积分：地心距小于地球半径后重力模型失去意义（平方反比
      // 在此区间外推会给出巨大的错误加速度），大气模型也会外推出荒谬的密度，
      // 状态在几十步内爆炸成 Infinity，掩盖真正的失效原因。
      //
      // ⚠️ 排除"发射台上高度恰为 0"要按**阶段**做，不能按速度符号做。
      //
      // 原实现要求 `verticalSpeed < 0`，副作用是**下降段的箭体穿过地面再弹回来
      // 不算触地**：实测着陆燃烧把箭体刹到 h=0 时竖直速度已经转成 +4 m/s（向上），
      // 判据不认，仿真继续飞它——箭体被 minLandingTWR>1 顶着一路爬回 969 m，
      // 单台机 40% 节流烧到燃料耗尽，最后自由落体砸出 122 m/s。真实结果是一次
      // 4 m/s 的硬着陆，却被记成坠毁，把着陆段的整定完全带偏。
      // （同一个洞在 ZEM/ZEV 横向失控那轮也显形过：箭体横着蹭过地面不触发。）
      //
      // 净空 ≤ 0 即接地，与此刻往哪个方向动无关。唯一的例外是箭体还在
      // 发射台上没离地——那只发生在 PRELAUNCH 与 LIFTOFF（该阶段跨 0~500m）。
      // 这两个阶段仍保留速度符号判据，好让"点火后掉回发射台"这种真失效被抓到。
      const onPad = state.phase === 'PRELAUNCH' || state.phase === 'LIFTOFF'
      const surfaceElevation = onPad ? launchSurfaceElevation : targetElevation
      // 塔臂捕获的接触面不在海拔 0：发射台台面或地面，都量到捕获面（core/towerGeometry.ts）
      const onGround =
        config.recoveryMode === 'TOWER_CATCH'
          ? derived.terminalHeight <= contactSurfaceHeight(derived.enuPosition.x, derived.enuPosition.y)
          : derived.altitude <= (config.recoveryMode === 'NET_CATCH' && !onPad
            ? surfaceElevation + netContactSurfaceHeight(derived.enuPosition.x, derived.enuPosition.y)
            : surfaceElevation)
      if (
        onGround &&
        (!onPad || derived.verticalSpeed < 0) &&
        state.phase !== 'PRELAUNCH' &&
        state.phase !== 'TOUCHDOWN' &&
        state.phase !== 'CATCH' &&
        state.phase !== 'FAILED'
      ) {
        if (config.vehicle === 'STARSHIP') return goTo('FAILED', 'Ballistic Ground Impact')
        return goTo('TOUCHDOWN', `Touchdown - ${evaluateTouchdown(vehicleSpec(config.vehicle), state, derived, targetSite)}`)
      }

      const pitchKickReached = derived.altitude - launchElevation > pitchKickHeight
      if (config.vehicle === 'STARSHIP') {
        switch (state.phase) {
          case 'HYPERSONIC_ENTRY':
            if (derived.mach <= 3 || derived.altitude < 30_000) return goTo('BELLY_FLOP', 'Belly Flop')
            break
          case 'BELLY_FLOP':
            if (options.shouldTriggerLandingFlip?.() ?? derived.terminalHeight < flipHeight) return goTo('LANDING_FLIP', 'Landing Flip')
            break
          case 'LANDING_BURN': {
            const verdict = options.catchResult?.() ?? null
            if (verdict === 'CAUGHT' || verdict === 'HARD_CATCH') return goTo('CATCH', `Catch - ${verdict}`)
            if (verdict === 'MISSED_ARMS') return goTo(state.phase, 'Missed Arms')
            if (verdict !== null) return goTo('TOUCHDOWN', `Strike - ${verdict}`)
            break
          }
          case 'LANDING_FLIP':
            if (options.landingFlipComplete?.() ?? elapsed >= 5) return goTo('LANDING_BURN', 'Landing Burn')
            break
        }
        return { phase: state.phase, events }
      }
      if (config.vehicle === 'SUPER_HEAVY') {
        const next = superHeavyTransition(state, derived, elapsed, config, options, goTo, pitchKickReached)
        return next ?? { phase: state.phase, events }
      }

      switch (state.phase) {
        case 'PRELAUNCH':
          return goTo('LIFTOFF', 'Liftoff')

        case 'LIFTOFF':
          if (pitchKickReached) return goTo('PITCH_KICK', 'Pitch Kick')
          break

        case 'PITCH_KICK': {
          // 判据取对地速度矢量偏离当地竖直的角度，而非姿态角——制导在本阶段把
          // 姿态钉在固定偏置 1.5°（docs/03），姿态偏离到不了 2° 阈值，用姿态
          // 判据会让本阶段永不退出。详见 PHASE_TRIGGERS.gravityTurnTrigger。
          //
          // verticalSpeed 是对地速度在当地 up 上的投影，groundSpeed 是其模长，
          // 两者同源（均已扣除地球自转牵连），故水平分量可由勾股求得。
          const horizontalSpeed = Math.sqrt(
            Math.max(0, derived.groundSpeed ** 2 - derived.verticalSpeed ** 2),
          )
          const flightPathDeviation = Math.atan2(horizontalSpeed, derived.verticalSpeed)
          // 长十乙和新格伦按发射场净空接管引力转弯，避免近地风扰提前跨过航迹角门限。
          const turnReady = config.vehicle === 'CZ10B'
            ? derived.altitude - launchElevation > 3_650
            : config.vehicle === 'NEW_GLENN' ? derived.altitude - launchElevation > 4_530
              : suborbital ? derived.altitude - launchElevation > 850 : flightPathDeviation > config.gravityTurnTrigger
          if (turnReady) {
            return goTo('GRAVITY_TURN', 'Gravity Turn')
          }
          // 兜底：姿态固定偏置 θ 时速度矢量偏角只能渐近到某个上限，若把阈值
          // 配得比这个上限还大，判据永远不满足。这里用持续时长强制脱出，
          // 避免重演阶段 2 那次"空烧到燃料耗尽"的死锁。安全网而已，不是设计。
          if (elapsed > PITCH_KICK_TIMEOUT) {
            return goTo('GRAVITY_TURN', 'Gravity Turn (超时脱出)')
          }
          break
        }

        case 'GRAVITY_TURN': {
          if (suborbital && options.shouldEndSuborbitalAscent?.()) return goTo('MECO', 'MECO')
          const budget = options.mecoPropellantBudget?.() ?? defaultMecoBudget(config)
          if (state.mProp <= budget) return goTo('MECO', 'MECO')
          break
        }

        case 'MECO':
          // 新谢泼德在 MECO 后滑行至 ~70 km 近真空区再分离，避免稠密大气阻力差导致推进模块追尾载人舱。
          if (elapsed >= (suborbital ? 24 : SEPARATION_DELAY)) return goTo('SEPARATION', 'Stage Separation')
          break

        case 'SEPARATION':
          if (suborbital) return goTo('COAST', 'Coast Start')
          return goTo('FLIP', 'Flip Maneuver Start')

        case 'FLIP': {
          const angleErr = V.angleBetween(bodyXAxisEci(state), V.negate(state.v))
          const omega = V.length(state.w)
          if (angleErr < ATTITUDE_ERROR_LIMIT && omega < OMEGA_LIMIT) {
            return config.recoveryMode === 'RTLS'
              ? goTo('BOOSTBACK', 'Boostback Burn Ignition')
              : goTo('COAST', 'Coast Start')
          }
          break
        }

        case 'BOOSTBACK': {
          const converged = options.boostbackConverged
          if (converged) {
            if (converged()) return goTo('COAST', 'Coast Start')
            // 推进剂见底时必须停火，否则后续再入与着陆无料可用
            if (state.mProp <= 0) return goTo('COAST', 'Coast Start (推进剂耗尽)')
            break
          }
          // 兜底判据：水平速度已基本被反推抵消。注意它不保证落点回到发射场，
          // 精度不足以支撑整定，接线后应走上面的落点收敛判据。
          const horizontalSpeed = Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y)
          if (horizontalSpeed < 50) return goTo('COAST', 'Coast Start')
          break
        }

        case 'COAST': {
          if (suborbital) {
            if (derived.verticalSpeed < -50 && (derived.terminalHeight <= 35_000 || derived.dynamicPressure >= 1500)) {
              return goTo('AERO_DESCENT', 'Aero Descent Start')
            }
            break
          }
          const injected = options.shouldTriggerEntryBurn
          if (injected) {
            if (injected()) return goTo('ENTRY_BURN', 'Entry Burn Ignition')
            break
          }
          // 兜底判据：忽略阻力的能量法估算参考高度处的速度（保守高估，提前进入减速）
          if (derived.altitude < 70_000 && speedAtReferenceAltitude(derived) > V_LIMIT_ENTRY) {
            return goTo('ENTRY_BURN', 'Entry Burn Ignition')
          }
          break
        }

        case 'ENTRY_BURN': {
          // ---- 接线后的正常出口：制导层说烧完了 ----
          //
          // 与 BOOSTBACK 同款的教训（见 sim/simulation.ts 的 boostbackConverged）：
          // **同一个判据不要在两层各写一遍**。制导层解出"还需再烧 t_burn 秒"，
          // t_burn 归零时它把节流打到 0，那就是"我烧完了"的正式表态；状态机照着
          // 这个动作走即可，不必也不该复述它的推理。
          //
          // 下面那套投影速度 / 参考高度的判据就是那份复述，代价实测量到过：
          // 主发动机关闭后箭体仍挂在 ENTRY_BURN 名下 **RTLS 20.35 s、ASDS 14.90 s**，
          // 全靠 `altitude < 40 km` 那一支才转出去（速度支在 ASDS 上从未成立过，
          // 见下方口径债务说明；RTLS 则因为关机后在近真空里自由落体、速度反而
          // 从 805 涨回 982，同样够不到门限）。这段空转期里发动机早已关闭、气动段
          // 制导却还没接管，等于白白丢掉十几二十秒的栅格翼横向修正窗口。
          const complete = options.entryBurnComplete
          if (complete) {
            if (complete()) return goTo('AERO_DESCENT', 'Aero Descent Start')
            // 高度安全网：制导若因求解器不收敛（burn_duration_max 饱和）始终不关机，
            // 箭体也不该带着 3 台机烧穿参考高度。与 BOOSTBACK 的推进剂闸同性质——
            // 是兜底，不是判据，所以标签要标出来，免得看事件流时误以为是正常出口。
            if (derived.altitude < ENTRY_REFERENCE_ALTITUDE) {
              return goTo('AERO_DESCENT', 'Aero Descent Start (高度兜底)')
            }
            break
          }

          // ⚠️ 出门判据必须与进门判据**同口径**——都比较"投影到参考高度的速度"，
          // 不能一端用投影、另一端用瞬时。
          //
          // 曾经写成 `derived.speed < vTarget`（瞬时值）。RTLS 剖面因此在 **59.8 km**
          // 就关机：那一刻瞬时速度 984 < 1000 达标，但该高度几乎没有大气，投影到
          // 40 km 其实是 √(984² + 2g·19800) = **1165 m/s**，远超门限。关机后箭体在
          // 近真空里又自由落 20 km，速度**涨回 1209 m/s**——比关机时还快，等于这次
          // 燃烧白烧。
          //
          // 后果一路传导到着陆段：箭体带着过高的速度冲进稠密大气，8 km 处仍有
          // 945 m/s（该高度终端速度只有约 320 m/s），需要约 50 m/s² 减速而单台机
          // 含阻力只给得起约 23，**任何高度都上不了单台机**；只能用 3 台，而 3 台
          // 节流下限 TWR 恒为 3.0、没有节流余量，点火时机就被逼到几十米精度
          // （docs/06 E29 量到可行窗口仅约 46 m 宽）。真实猎鹰 9 号正是烧到 40 km
          // 才关机、并以单台机着陆。
          //
          // ASDS 剖面当时一直正常，是因为它的门限（那时取 1100）更高，实际由
          // `altitude < ENTRY_REFERENCE_ALTITUDE` 那一支兜住——同一个缺陷只在 RTLS 上显形。
          //
          // ⚠️ ASDS 的目标速度后来降到 370（docs/06 E40），于是**两个模式现在都由
          // 高度那一支兜底**：速度这一支在 ASDS 上从未成立过，实测出口速度比目标高
          // 约 280 m/s，且该偏差在各档目标值上几乎恒定。这不影响正确性（高度支是
          // 更强的约束），但意味着 `ENTRY_TARGET_SPEED.ASDS` 的**标称值不等于达成值**，
          // 它实际是在通过"规划更长的燃烧 + 抬高 MECO 预算"两条通路起作用。
          // 口径债务已登记，见 docs/06 E40 的"一处已登记的口径偏差"。
          const vTarget = ENTRY_TARGET_SPEED[config.recoveryMode]
          if (speedAtReferenceAltitude(derived) < vTarget || derived.altitude < ENTRY_REFERENCE_ALTITUDE) {
            return goTo('AERO_DESCENT', 'Aero Descent Start')
          }
          break
        }

        case 'AERO_DESCENT': {
          const ignite = options.shouldIgniteLanding?.() ?? defaultIgnitionEstimate(state, derived, config)
          if (ignite) return goTo('LANDING_BURN', 'Landing Burn Ignition')
          break
        }

        case 'LANDING_BURN':
          if (suborbital) {
            if (derived.terminalHeight <= 35 && Math.abs(derived.verticalSpeed) <= 25) return goTo('LEG_DEPLOY', 'Leg Deploy')
          } else if (config.vehicle === 'NEW_GLENN') {
            if (options.shouldDeployLegs?.()) return goTo('LEG_DEPLOY', 'Leg Deploy')
          } else if (config.recoveryMode !== 'NET_CATCH' && derived.terminalHeight < LEG_DEPLOY_ALTITUDE) return goTo('LEG_DEPLOY', 'Leg Deploy')
          break

        case 'LEG_DEPLOY':
          // 正常着陆的触地由上方的全局撞地检测统一处理，此处无需重复判定
          break

        case 'HOT_STAGING':
        case 'TOUCHDOWN':
        case 'CATCH':
        case 'FAILED':
          break
      }

      return { phase: state.phase, events }
    },
  }
}

type GoTo = (phase: Phase, label: string) => { phase: Phase; events: FlightEvent[] }

/**
 * 超重的转移表（docs/13 §4.3）：
 *
 *   PRELAUNCH → LIFTOFF → PITCH_KICK → GRAVITY_TURN → MECO → HOT_STAGING → FLIP
 *   → BOOSTBACK → COAST → AERO_DESCENT → LANDING_BURN → CATCH
 *
 * 上升段三个阶段与猎鹰 9 号同判据；分开写一张表而不是在上面的 switch 里堆分支，
 * 免得猎鹰 9 号的每个 case 都要多读一层箭型判断。返回 null 表示本步不转移。
 */
function superHeavyTransition(
  state: VehicleState,
  derived: DerivedState,
  elapsed: number,
  config: SimConfig,
  options: StateMachineOptions,
  goTo: GoTo,
  pitchKickReached: boolean,
): { phase: Phase; events: FlightEvent[] } | null {
  switch (state.phase) {
    case 'PRELAUNCH':
      return goTo('LIFTOFF', 'Liftoff')

    case 'LIFTOFF':
      return pitchKickReached ? goTo('PITCH_KICK', 'Pitch Kick') : null

    case 'PITCH_KICK': {
      const horizontalSpeed = Math.sqrt(Math.max(0, derived.groundSpeed ** 2 - derived.verticalSpeed ** 2))
      if (Math.atan2(horizontalSpeed, derived.verticalSpeed) > config.gravityTurnTrigger) {
        return goTo('GRAVITY_TURN', 'Gravity Turn')
      }
      return elapsed > PITCH_KICK_TIMEOUT ? goTo('GRAVITY_TURN', 'Gravity Turn (超时脱出)') : null
    }

    case 'GRAVITY_TURN': {
      const budget = options.mecoPropellantBudget?.() ?? defaultMecoBudget(config)
      return state.mProp <= budget ? goTo('MECO', 'MECO') : null
    }

    case 'MECO':
      return elapsed >= SUPER_HEAVY_MECO_DURATION ? goTo('HOT_STAGING', 'Hot Staging') : null

    case 'HOT_STAGING':
      return elapsed >= HOT_STAGING_DURATION ? goTo('FLIP', 'Flip Maneuver Start') : null

    case 'FLIP': {
      const angleErr = V.angleBetween(bodyXAxisEci(state), V.negate(state.v))
      if (angleErr < ATTITUDE_ERROR_LIMIT && V.length(state.w) < OMEGA_LIMIT) {
        return goTo('BOOSTBACK', 'Boostback Burn Ignition')
      }
      return null
    }

    case 'BOOSTBACK': {
      if (options.boostbackConverged?.()) return goTo('COAST', 'Coast Start')
      return state.mProp <= 0 ? goTo('COAST', 'Coast Start (推进剂耗尽)') : null
    }

    case 'COAST':
      // 超重不打再入点火：下降段动压上来就交给栅格翼
      return derived.verticalSpeed < 0 && derived.dynamicPressure > SUPER_HEAVY_AERO_DESCENT_Q
        ? goTo('AERO_DESCENT', 'Aero Descent Start')
        : null

    case 'AERO_DESCENT': {
      const ignite = options.shouldIgniteLanding?.() ?? defaultIgnitionEstimate(state, derived, config)
      return ignite ? goTo('LANDING_BURN', 'Landing Burn Ignition') : null
    }

    case 'LANDING_BURN': {
      const verdict = options.catchResult?.() ?? null
      if (verdict === null) return null
      if (verdict === 'CAUGHT' || verdict === 'HARD_CATCH') return goTo('CATCH', `Catch - ${verdict}`)
      // 没夹住只记一条事件、不转移：箭体继续下落，由接触面检测给出终局。装配层只在
      // 判决发生的那一步返回非 null，事件不会重复记
      if (verdict === 'MISSED_ARMS') return goTo(state.phase, 'Missed Arms')
      return goTo('TOUCHDOWN', `Strike - ${verdict}`)
    }

    default:
      return null
  }
}
