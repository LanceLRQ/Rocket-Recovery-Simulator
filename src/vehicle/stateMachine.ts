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

import type { DerivedState, FlightEvent, Phase, RecoveryMode, SimConfig, TouchdownVerdict, VehicleState } from '@/types'
import { DEG, V, Q } from '@/core/math'
import { PHASE_TRIGGERS } from '@/core/constants'
import { FALCON9 } from './falcon9'

export interface StateMachineOptions {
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
}

export interface StateMachine {
  update(state: VehicleState, derived: DerivedState): { phase: Phase; events: FlightEvent[] }
}

const V_LIMIT_ENTRY = 1_100 // m/s，COAST → ENTRY_BURN 判据用到的再入速度上限
const V_TARGET_ENTRY: Record<RecoveryMode, number> = { RTLS: 1_000, ASDS: 1_100 }
const ATTITUDE_ERROR_LIMIT = 30 * DEG
const OMEGA_LIMIT = 5 * DEG
const SEPARATION_DELAY = 4 // s，固定延时，文档明确允许
const LEG_DEPLOY_ALTITUDE = 1_000 // m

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
  const thrust = FALCON9.stage1.thrustSeaLevel * engineCount * config.throttleMin
  const g = 9.80665
  const decel = thrust / derived.mass - g
  if (decel <= 0) return true // 物理上无法减速，越早点火越好

  const stoppingDistance = (derived.verticalSpeed * derived.verticalSpeed) / (2 * decel)
  const margin = 1.3 // 保守系数：提前于理论极限点火，把余量留给闭环制导吸收
  return derived.altitude <= stoppingDistance * margin && state.mProp > 0
}

function defaultMecoBudget(config: SimConfig): number {
  const ratio = config.recoveryMode === 'RTLS' ? 0.3 : 0.15
  return FALCON9.stage1.propellantMass * ratio
}

/** 触地结局判定，docs/02 第 6 节的 6 种结局，按严重程度排序。 */
export function evaluateTouchdown(state: VehicleState, derived: DerivedState): TouchdownVerdict {
  const verticalSpeed = Math.abs(derived.verticalSpeed)
  const enuV = derived.enuVelocity
  const horizontalSpeed = Math.hypot(enuV.x, enuV.y)
  const enuP = derived.enuPosition
  const targetMiss = Math.hypot(enuP.x, enuP.y)
  const tiltAngle = V.angleBetween(bodyXAxisEci(state), localUpEci(state))
  const missLimit = FALCON9.landingLegs.span / 2

  if (state.mProp <= 0) return 'OUT_OF_FUEL'
  if (verticalSpeed > 6) return 'CRASH'
  if (tiltAngle > 5 * DEG) return 'TIPPED_OVER'
  if (targetMiss > missLimit) return 'MISSED_TARGET'
  if (verticalSpeed >= 2) return 'HARD_LANDING'
  if (horizontalSpeed < 1 && targetMiss < 5) return 'SUCCESS'
  return 'HARD_LANDING'
}

export function createStateMachine(config: SimConfig, options: StateMachineOptions = {}): StateMachine {
  let trackedPhase: Phase | null = null
  let phaseEnteredAt = 0

  return {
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

      // 撞地检测对所有飞行中的阶段生效，而不只是 LEG_DEPLOY。
      //
      // 任何一段失控都可能让箭体在预期之外的阶段落地——上升段推力异常、翻转
      // 机动收敛不了、着陆点火过晚。若只在 LEG_DEPLOY 拦截，其余情形会带着
      // 箭体穿透地面继续积分：地心距小于地球半径后重力模型失去意义（平方反比
      // 在此区间外推会给出巨大的错误加速度），大气模型也会外推出荒谬的密度，
      // 状态在几十步内爆炸成 Infinity，掩盖真正的失效原因。
      //
      // 要求 verticalSpeed < 0 是为了排除发射台上的初始时刻（此时高度恰为 0
      // 而箭体尚未离地），终态阶段则不再重复判定。
      if (
        derived.altitude <= 0 &&
        derived.verticalSpeed < 0 &&
        state.phase !== 'PRELAUNCH' &&
        state.phase !== 'TOUCHDOWN' &&
        state.phase !== 'FAILED'
      ) {
        return goTo('TOUCHDOWN', `Touchdown - ${evaluateTouchdown(state, derived)}`)
      }

      switch (state.phase) {
        case 'PRELAUNCH':
          return goTo('LIFTOFF', 'Liftoff')

        case 'LIFTOFF':
          if (derived.altitude > PHASE_TRIGGERS.pitchKickAltitude) return goTo('PITCH_KICK', 'Pitch Kick')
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
          if (flightPathDeviation > config.gravityTurnTrigger) {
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
          const budget = options.mecoPropellantBudget?.() ?? defaultMecoBudget(config)
          if (state.mProp <= budget) return goTo('MECO', 'MECO')
          break
        }

        case 'MECO':
          if (elapsed >= SEPARATION_DELAY) return goTo('SEPARATION', 'Stage Separation')
          break

        case 'SEPARATION':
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
          const injected = options.shouldTriggerEntryBurn
          if (injected) {
            if (injected()) return goTo('ENTRY_BURN', 'Entry Burn Ignition')
            break
          }
          // 兜底判据：忽略阻力的能量法估算 40 km 高度处的速度（保守高估，提前进入减速）
          if (derived.altitude < 70_000) {
            const g = 9.80665
            const dh = derived.altitude - 40_000
            const vAt40km = Math.sqrt(Math.max(0, derived.speed * derived.speed + 2 * g * dh))
            if (vAt40km > V_LIMIT_ENTRY) return goTo('ENTRY_BURN', 'Entry Burn Ignition')
          }
          break
        }

        case 'ENTRY_BURN': {
          const vTarget = V_TARGET_ENTRY[config.recoveryMode]
          if (derived.speed < vTarget || derived.altitude < 40_000) return goTo('AERO_DESCENT', 'Aero Descent Start')
          break
        }

        case 'AERO_DESCENT': {
          const ignite = options.shouldIgniteLanding?.() ?? defaultIgnitionEstimate(state, derived, config)
          if (ignite) return goTo('LANDING_BURN', 'Landing Burn Ignition')
          break
        }

        case 'LANDING_BURN':
          if (derived.altitude < LEG_DEPLOY_ALTITUDE) return goTo('LEG_DEPLOY', 'Leg Deploy')
          break

        case 'LEG_DEPLOY':
          // 正常着陆的触地由上方的全局撞地检测统一处理，此处无需重复判定
          break

        case 'TOUCHDOWN':
        case 'FAILED':
          break
      }

      return { phase: state.phase, events }
    },
  }
}
