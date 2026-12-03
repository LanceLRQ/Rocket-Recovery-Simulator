/**
 * 星舰基地发射塔的几何（docs/13 §6.1、§7.7、§7.8），仿真的捕获判决与状态机的接触面
 * 检测共用。渲染层 `render/starbase.ts` 按同一组 `TOWER` 常量建模。
 *
 * 坐标取捕获站点的 ENU（x 东、y 北、z 上，原点在发射台轴线上的捕获面）。渲染层把
 * 塔放在场景 −z 方向（`enuToThreeVector3` 下即 ENU +y，正北）：
 *
 * - 塔身截面：x ∈ [−w/2, w/2]，y ∈ [faceToAxis, faceToAxis + w]。
 * - 夹臂从塔面伸向发射台（−y 方向），闭合轴是 x：两臂分列 ±x。
 * - "沿臂方向"的偏差取 −y 为正，即背离塔面。
 */

import { CATCH_SETTLE_STROKE_M, CATCH_SETTLE_TIME_S, TOWER } from './constants'
import { clamp } from './math'

/** ENU 高度（相对捕获面）换算成离地高度要加的量 (m)。 */
export const CATCH_PLANE_HEIGHT = TOWER.catchPlaneHeight

/** 捕获后的短行程缓冲：位移连续、下沉速度匀减至零。 */
export function catchSettleMotion(elapsed: number): { drop: number; verticalSpeed: number } {
  const remaining = 1 - clamp(elapsed / CATCH_SETTLE_TIME_S, 0, 1)
  return {
    drop: CATCH_SETTLE_STROKE_M * (1 - remaining ** 2),
    verticalSpeed: (-2 * CATCH_SETTLE_STROKE_M / CATCH_SETTLE_TIME_S) * remaining,
  }
}

/** 某一张开角下，夹臂内侧在箭体轴线处离轴线的距离 (m)，即半间隙。 */
export function armInnerHalfGap(armOpenAngle: number): number {
  return TOWER.armClosedGap / 2 + TOWER.faceToAxis * Math.tan(armOpenAngle)
}

/**
 * 箭体轴线上一点（ENU，相对捕获面）到塔身截面的水平距离 (m)，在塔内为 0。
 * 塔高覆盖全部飞行高度段，只比水平截面。
 */
export function horizontalDistanceToTower(x: number, y: number): number {
  const halfWidth = TOWER.width / 2
  const dx = Math.max(Math.abs(x) - halfWidth, 0)
  const dy = Math.max(TOWER.faceToAxis - y, 0, y - (TOWER.faceToAxis + TOWER.width))
  return Math.hypot(dx, dy)
}

/** 发射台台面外缘半径 (m)，与 `render/starbase.ts` 的车床截面一致 */
const MOUNT_TOP_RADIUS = 11

/**
 * 箭底正下方的接触面相对捕获面的高度 (m)：发射台台面范围内是台面，其余是地面。
 * 捕获失败后箭体就落在这里。
 */
export function contactSurfaceHeight(x: number, y: number): number {
  const onMount = Math.hypot(x, y) <= MOUNT_TOP_RADIUS
  return (onMount ? TOWER.mountTopHeight : 0) - CATCH_PLANE_HEIGHT
}
