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
}

export interface StateMachine {
  update(state: VehicleState, derived: DerivedState): { phase: Phase; events: FlightEvent[] }
}

const V_LIMIT_ENTRY = 1_100 // m/s，COAST → ENTRY_BURN 判据用到的再入速度上限
const V_TARGET_ENTRY: Record<RecoveryMode, number> = { RTLS: 1_000, ASDS: 1_100 }
const ATTITUDE_ERROR_LIMIT = 5 * DEG
const OMEGA_LIMIT = 1 * DEG
const SEPARATION_DELAY = 4 // s，固定延时，文档明确允许
const LEG_DEPLOY_ALTITUDE = 1_000 // m
const PITCH_KICK_ALTITUDE = 500 // m
const PITCH_DEVIATION_LIMIT = 2 * DEG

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

      switch (state.phase) {
        case 'PRELAUNCH':
          return goTo('LIFTOFF', 'Liftoff')

        case 'LIFTOFF':
          if (derived.altitude > PITCH_KICK_ALTITUDE) return goTo('PITCH_KICK', 'Pitch Kick')
          break

        case 'PITCH_KICK': {
          const deviation = Math.abs(Math.PI / 2 - derived.pitch)
          if (deviation > PITCH_DEVIATION_LIMIT) return goTo('GRAVITY_TURN', 'Gravity Turn')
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
          // 兜底判据：水平速度已基本被反推抵消，视为返场燃烧收敛
          const horizontalSpeed = Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y)
          if (horizontalSpeed < 50) return goTo('COAST', 'Coast Start')
          break
        }

        case 'COAST': {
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
          if (derived.altitude <= 0) {
            const verdict = evaluateTouchdown(state, derived)
            return goTo('TOUCHDOWN', `Touchdown - ${verdict}`)
          }
          break

        case 'TOUCHDOWN':
        case 'FAILED':
          break
      }

      return { phase: state.phase, events }
    },
  }
}
