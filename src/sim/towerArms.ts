/**
 * 发射塔机构运动学（docs/13 §6.2、§7.7）：夹臂开合、滑车升降、加注臂摆动。
 *
 * 纯运动学，按仿真时间推进（暂停即冻结）。三者都只做速率限幅跟踪：真实机构由
 * 液压/电机驱动，到位前近似匀速，没有值得建模的惯性。什么时候合臂、滑车停在哪，
 * 由调用方（P2 的捕获逻辑）决定，这里不做判断。
 */

import type { CatchMechanismState } from '@/types'
import { TOWER } from '@/core/constants'
import { clamp } from '@/core/math'

export interface TowerArmsCommand {
  /** true = 合臂，false = 张开到最大角 */
  closeArms: boolean
  /** 滑车目标高度（导轨承力面离地，m），超出行程时钳到端点 */
  carriageTarget: number
  /** true = 加注臂收回贴塔，false = 伸向箭体 */
  retractQuickDisconnect: boolean
}

/** 加注臂从伸出到收回的耗时 (s) [近似] */
const QUICK_DISCONNECT_SWING_TIME = 8
const QUICK_DISCONNECT_RETRACTED = Math.PI / 2

export function createTowerArmsState(carriageHeight: number): CatchMechanismState {
  return {
    armOpenAngle: TOWER.armMaxOpenAngle,
    carriageHeight: clamp(carriageHeight, TOWER.carriageMinHeight, TOWER.carriageMaxHeight),
    quickDisconnectAngle: 0,
  }
}

function approach(current: number, target: number, maxStep: number): number {
  return current + clamp(target - current, -maxStep, maxStep)
}

export function updateTowerArms(state: CatchMechanismState, command: TowerArmsCommand, dt: number): CatchMechanismState {
  const armRate = TOWER.armMaxOpenAngle / TOWER.armCloseTime
  const armTarget = command.closeArms ? 0 : TOWER.armMaxOpenAngle
  const carriageTarget = clamp(command.carriageTarget, TOWER.carriageMinHeight, TOWER.carriageMaxHeight)
  const quickDisconnectTarget = command.retractQuickDisconnect ? QUICK_DISCONNECT_RETRACTED : 0
  return {
    armOpenAngle: approach(state.armOpenAngle, armTarget, armRate * dt),
    carriageHeight: approach(state.carriageHeight, carriageTarget, TOWER.carriageSpeed * dt),
    quickDisconnectAngle: approach(
      state.quickDisconnectAngle,
      quickDisconnectTarget,
      (QUICK_DISCONNECT_RETRACTED / QUICK_DISCONNECT_SWING_TIME) * dt,
    ),
  }
}

/**
 * 某一张开角下两臂内侧在箭体轴线处的间隙 (m)。两臂铰点在塔面上、闭合时平行，
 * 张开时各自外摆 θ，轴线处每侧外移 `faceToAxis·tanθ`。捕获判决（P2）与渲染层
 * 的几何单测都按这个口径量间隙。
 */
export function armGapAtAxis(armOpenAngle: number): number {
  return TOWER.armClosedGap + 2 * TOWER.faceToAxis * Math.tan(armOpenAngle)
}
