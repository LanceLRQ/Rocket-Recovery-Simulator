/**
 * 栅格翼作动器动力学：三轴力矩分配到 4 片偏角、速率限幅、展开过程。
 * 分配公式对应 docs/03-guidance-control-algorithms.md 第 4.2 节。
 *
 * 契约说明：`ActuatorCommand.gridfin` 的类型已经是"4 片偏角指令"（而非三轴力矩），
 * 即控制分配层已经完成了力矩→偏角的反解。`allocateGridFinAngles` 在本文件导出，
 * 既满足任务要求实现 4.2 节公式，也可供控制层复用；本文件自身的 `updateGridFin`
 * 按契约类型消费"已反解的 4 片目标偏角"，并对其做防御性的按比例限幅（防止上游给出
 * 超限值时破坏力矩方向）。
 *
 * 契约缺陷：ActuatorState 只暴露 `gridfinDeployed`（布尔），没有像 `legDeployRatio`
 * 那样的连续展开比例字段，而 updateActuator 又必须是纯函数（不能用模块级变量记录
 * "展开开始时刻"）。这里的折衷：展开未完成时把角速度上限降到
 * maxDeflect / deployDuration（远低于正常工作速率 30°/s），直到实际偏角追上指令值
 * 才判定 deployed = true，之后恢复正常速率。若指令长期为 0（尚未需要栅格翼产生力矩），
 * 会立即判定"已展开"——这只影响渲染动画的观感，不影响力矩计算，真实的气动有效性始终
 * 由动压门控（见文档 4.3 节），与这里的布尔值无关。
 */

import type { Vec3 } from '@/types'
import { clamp } from '@/core/math'
import { FALCON9 } from './falcon9'

export type GridFinAngles = [number, number, number, number]

export interface GridFinState {
  angles: GridFinAngles
  deployed: boolean
}

export function createGridFinState(): GridFinState {
  return { angles: [0, 0, 0, 0], deployed: false }
}

/** 超限时整组按比例缩小，保持各片之间的相对比例（即力矩方向）不变。 */
function scaleToLimit(angles: GridFinAngles, maxDeflect: number): GridFinAngles {
  const peak = Math.max(...angles.map((d) => Math.abs(d)))
  if (peak <= maxDeflect || peak < 1e-12) return angles
  const scale = maxDeflect / peak
  return angles.map((d) => d * scale) as GridFinAngles
}

/** 三轴力矩指令（BODY 系：x=roll, y=pitch, z=yaw）反解到 4 片偏角。 */
export function allocateGridFinAngles(torqueCmd: Vec3, maxDeflect = FALCON9.gridFin.maxDeflect): GridFinAngles {
  const raw: GridFinAngles = [
    torqueCmd.x + torqueCmd.y,
    torqueCmd.x + torqueCmd.z,
    torqueCmd.x - torqueCmd.y,
    torqueCmd.x - torqueCmd.z,
  ]
  return scaleToLimit(raw, maxDeflect)
}

export function updateGridFin(current: GridFinState, targetAngles: GridFinAngles, dt: number): GridFinState {
  const { maxDeflect, rate, deployDuration } = FALCON9.gridFin

  const target = scaleToLimit(targetAngles, maxDeflect)
  const deployRate = maxDeflect / deployDuration
  const effectiveRate = current.deployed ? rate : deployRate

  const angles = current.angles.map((angle, i) => {
    const delta = clamp(target[i]! - angle, -effectiveRate * dt, effectiveRate * dt)
    return clamp(angle + delta, -maxDeflect, maxDeflect)
  }) as GridFinAngles

  const caughtUp = angles.every((angle, i) => Math.abs(angle - target[i]!) < 1e-6)
  const deployed = current.deployed || caughtUp

  return { angles, deployed }
}
