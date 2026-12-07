/**
 * 重力模型。
 *
 * 平方反比为主，J2 带谐项可选。J2 对 8 分钟的亚轨道弹道影响很小，
 * 保留它是为了让上升段的入轨计算不至于系统性偏差。
 *
 * ⚠️ 本文件是阶段 0 锁定的签名骨架，函数体由阶段 1A 填充。
 *    实现时只删除 `void` 行与 `throw`，不要改动签名。
 */

import type { SpheroidBodySpec } from '@/core/bodies'
import type { Vec3 } from '@/types'
import { V } from '@/core/math'
import { EARTH } from '@/core/constants'

/**
 * 体积平均地球半径 (m)，(2·赤道半径 + 极半径) / 3。
 * gravityMagnitude 是无姿态、无经纬度的一维标量模型，用椭球的等效球半径
 * 而非赤道半径，避免系统性偏向赤道值（赤道处 g≈9.798，比全球平均值偏低）。
 */
const MEAN_EARTH_RADIUS = (2 * EARTH.equatorialRadius + EARTH.polarRadius) / 3

/** ECI 位置处的重力加速度矢量 (m/s²)，指向地心。 */
export function gravityAcceleration(rEci: Vec3, j2Enabled = false): Vec3 {
  const r = Math.sqrt(rEci.x * rEci.x + rEci.y * rEci.y + rEci.z * rEci.z)
  if (r < 1e-6) return V.zero()

  const invR = 1 / r
  const baseCoeff = -EARTH.mu * invR * invR * invR

  if (!j2Enabled) {
    return { x: rEci.x * baseCoeff, y: rEci.y * baseCoeff, z: rEci.z * baseCoeff }
  }

  // 标准 J2 带谐项摄动公式。z 分量沿地轴，ECI 与 ECEF 绕 Z 轴的相对转动
  // 不改变 z/r，故直接用 ECI 坐标计算与用 ECEF 坐标计算等价。
  const zr = rEci.z * invR
  const reOverR = EARTH.equatorialRadius * invR
  const reOverR2 = reOverR * reOverR
  const j2Term = 1.5 * EARTH.j2 * reOverR2
  const radialFactor = 1 + j2Term * (1 - 5 * zr * zr)
  const axialFactor = 1 + j2Term * (3 - 5 * zr * zr)

  return {
    x: baseCoeff * rEci.x * radialFactor,
    y: baseCoeff * rEci.y * radialFactor,
    z: baseCoeff * rEci.z * axialFactor,
  }
}

/**
 * 给定海拔的重力加速度大小 (m/s²)，恒为正。
 * 供制导层的一维预报器使用（EnvironmentModel.gravityMagnitude）。
 * 海平面应给出 9.80~9.83 之间的值。
 */
export function gravityMagnitude(altitude: number): number {
  const r = MEAN_EARTH_RADIUS + altitude
  return EARTH.mu / (r * r)
}

/** 按天体的 μ、赤道半径与 J2 建立重力场；标量重力沿用平均半径约定。 */
export function createSpheroidGravity(body: SpheroidBodySpec) {
  const meanRadius = (2 * body.equatorialRadius + body.polarRadius) / 3
  return {
    gravityMagnitude(altitude: number): number {
      const r = meanRadius + altitude
      return body.mu / (r * r)
    },
    gravityAcceleration(rEci: Vec3, j2Enabled = false): Vec3 {
      const { x, y, z } = rEci
      const r = Math.sqrt(x * x + y * y + z * z)
      if (r < 1e-6) return V.zero()
      const invR = 1 / r
      const base = -body.mu * invR * invR * invR
      if (!j2Enabled) return { x: x * base, y: y * base, z: z * base }
      const zr = z * invR
      const reOverR = body.equatorialRadius * invR
      const j2Term = 1.5 * body.j2 * (reOverR * reOverR)
      const radial = 1 + j2Term * (1 - 5 * zr * zr)
      const axial = 1 + j2Term * (3 - 5 * zr * zr)
      return { x: base * x * radial, y: base * y * radial, z: base * z * axial }
    },
  }
}
