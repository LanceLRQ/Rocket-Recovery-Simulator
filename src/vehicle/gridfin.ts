/**
 * 栅格翼作动器动力学：三轴力矩分配到 4 片偏角、速率限幅、展开过程。
 * 分配公式对应 docs/03-guidance-control-algorithms.md 第 4.2 节。
 *
 * 契约说明：`ActuatorCommand.gridfin` 的类型已经是"4 片偏角指令"（而非三轴力矩），
 * 即控制分配层已经完成了力矩→偏角的反解。`allocateGridFinAngles` 在本文件导出，
 * 既满足任务要求实现 4.2 节公式，也可供控制层复用；本文件自身的 `updateGridFin`
 * 按契约类型消费"已反解的 4 片目标偏角"，并对其做防御性的按比例限幅（防止上游给出
 * 超限值时破坏力矩方向）。
 */

import type { Vec3 } from '@/types'
import { clamp } from '@/core/math'
import type { VehicleSpec } from './spec'

export type GridFinAngles = [number, number, number, number]

export interface GridFinState {
  angles: GridFinAngles
  /** 展开比例 [0,1]，与 ActuatorState.gridfinDeployRatio 同构。展开不可逆，只增不减。 */
  deployRatio: number
}

export function createGridFinState(): GridFinState {
  return { angles: [0, 0, 0, 0], deployRatio: 0 }
}

/** 超限时整组按比例缩小，保持各片之间的相对比例（即力矩方向）不变。 */
function scaleToLimit(angles: GridFinAngles, maxDeflect: number): GridFinAngles {
  const peak = Math.max(...angles.map((d) => Math.abs(d)))
  if (peak <= maxDeflect || peak < 1e-12) return angles
  const scale = maxDeflect / peak
  return angles.map((d) => d * scale) as GridFinAngles
}

/** 三轴力矩指令（BODY 系：x=roll, y=pitch, z=yaw）反解到 4 片偏角。 */
export function allocateGridFinAngles(torqueCmd: Vec3, maxDeflect: number): GridFinAngles {
  const raw: GridFinAngles = [
    torqueCmd.x + torqueCmd.y,
    torqueCmd.x + torqueCmd.z,
    torqueCmd.x - torqueCmd.y,
    torqueCmd.x - torqueCmd.z,
  ]
  return scaleToLimit(raw, maxDeflect)
}

/**
 * 展开与偏转是两件独立的事：deploy 驱动 deployRatio 单调爬升（与着陆腿同构，
 * 不可逆——为假时只是保持当前比例，不会回缩），偏角能否跟随 targetAngles 则由
 * deployRatio 是否已达到 1 决定。未展开完成时栅格翼物理上转不动，这里直接把
 * 角速度上限置零，而非像旧实现那样给一个"缓慢但非零"的过渡速率。
 */
export function updateGridFin(
  current: GridFinState,
  targetAngles: GridFinAngles,
  deploy: boolean,
  dt: number,
  spec: VehicleSpec,
): GridFinState {
  const { maxDeflect, rate, deployDuration } = spec.gridFin

  const deployRate = 1 / deployDuration
  const deployTarget = deploy ? 1 : current.deployRatio
  const deployRatio = clamp(
    current.deployRatio + clamp(deployTarget - current.deployRatio, 0, deployRate * dt),
    0,
    1,
  )

  const target = scaleToLimit(targetAngles, maxDeflect)
  const effectiveRate = deployRatio >= 1 ? rate : 0

  const angles = current.angles.map((angle, i) => {
    const delta = clamp(target[i]! - angle, -effectiveRate * dt, effectiveRate * dt)
    return clamp(angle + delta, -maxDeflect, maxDeflect)
  }) as GridFinAngles

  return { angles, deployRatio }
}
