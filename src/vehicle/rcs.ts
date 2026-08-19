/**
 * 冷气 RCS 推力器：死区 + 力矩上限 + 氮气消耗速率。
 * 参数见 docs/01-falcon9-parameters.md 第 2.5 节。
 *
 * 死区解读：FALCON9.rcs.deadband（0.5°）在文档中定义为姿态误差死区，本属于上游
 * 姿态控制环（control/attitude.ts）的职责。本层只拿到已经算好的力矩指令
 * （ActuatorCommand.rcsTorque），没有姿态误差角可用，因此把它换算成力矩域的死区
 * 比例，与本层另一个小角度执行机构 TVC 的满量程（gimbalMax=5°）做比：
 * deadbandFraction = deadband / gimbalMax = 10%。低于此比例的指令视为噪声，不点火。
 */

import type { Vec3 } from '@/types'
import { clamp } from '@/core/math'
import { FALCON9 } from './falcon9'
import { G0 } from '@/core/constants'

export interface RcsOutput {
  /** 实际产生的力矩（体系，N·m） */
  torque: Vec3
  /** 是否正在喷气 */
  firing: boolean
}

const DEADBAND_FRACTION = FALCON9.rcs.deadband / FALCON9.stage1.gimbalMax

/** 单轴力矩输出上限：单组推力 × 力臂。 */
export const RCS_MAX_TORQUE_PER_AXIS = FALCON9.rcs.thrustPerCluster * FALCON9.rcs.armFromCoM

/** bang-bang + 死区：死区内不点火，死区外按指令幅值钳制到力矩上限（PWM 占空比的宏观等效）。 */
export function updateRcs(torqueCmd: Vec3): RcsOutput {
  const maxTorque = RCS_MAX_TORQUE_PER_AXIS
  const deadbandTorque = maxTorque * DEADBAND_FRACTION

  const axis = (value: number): number => {
    if (Math.abs(value) < deadbandTorque) return 0
    return clamp(value, -maxTorque, maxTorque)
  }

  const torque: Vec3 = { x: axis(torqueCmd.x), y: axis(torqueCmd.y), z: axis(torqueCmd.z) }
  const firing = torque.x !== 0 || torque.y !== 0 || torque.z !== 0
  return { torque, firing }
}

/**
 * 氮气质量流率 (kg/s)，由实际达成的力矩折算成等效推力再套用比冲公式。
 * ActuatorState 没有携带质量流率的字段，此函数导出给需要氮气消耗的上层（物理/遥测）调用。
 */
export function rcsMassFlowRate(torque: Vec3): number {
  const equivalentForce = (Math.abs(torque.x) + Math.abs(torque.y) + Math.abs(torque.z)) / FALCON9.rcs.armFromCoM
  return equivalentForce / (FALCON9.rcs.isp * G0)
}
