/**
 * 气动力与气动力矩。
 *
 * 气动系数来自 vehicle/falcon9.ts（细长圆柱体经验曲线，标记为工程近似）。
 * 力矩由压心与质心的力臂产生——跨音速时压心前移约 8% 箭长，静稳定裕度剧变，
 * 这是姿态环增益必须按动压调度的物理来源。
 *
 * ⚠️ 本文件是阶段 0 锁定的签名骨架，函数体由阶段 1A 填充。
 *    实现时只删除 `void` 行与 `throw`，不要改动签名。
 */

import type { Vec3, Quat, AtmosphereState, MassProperties } from '@/types'

export interface AeroInput {
  /** ECI 位置 (m) */
  rEci: Vec3
  /** 相对大气的速度 (m/s，ECI 系)，已扣除自转牵连与风 */
  vAir: Vec3
  /** 姿态四元数 BODY → ECI */
  q: Quat
  /** 当前大气状态 */
  atmosphere: AtmosphereState
  /** 4 片栅格翼实际偏角 (rad) */
  gridfinDeflections: [number, number, number, number]
  /** 栅格翼是否已展开。未展开时不产生控制力矩 */
  gridfinDeployed: boolean
  /** 着陆腿展开比例 [0,1]，影响阻力系数 */
  legDeployRatio: number
  /** 当前质量特性，力矩计算需要质心位置 */
  massProps: MassProperties
}

export interface AeroResult {
  /** 气动合力 (N，ECI 系) */
  force: Vec3
  /** 气动合力矩 (N·m，BODY 系)，含箭体压心力矩与栅格翼控制力矩 */
  moment: Vec3
  /** 攻角 (rad) */
  aoa: number
  /** 马赫数 */
  mach: number
  /** 动压 (Pa) */
  dynamicPressure: number
}

/** 完整的气动力与力矩计算。 */
export function aerodynamics(input: AeroInput): AeroResult {
  void input
  throw new Error('aerodynamics: 待实现（阶段 1A）')
}

/**
 * 一维阻力加速度大小 (m/s²)，恒为正，方向与速度相反。
 *
 * 供制导层的快速预报器使用（EnvironmentModel.dragAcceleration）——
 * suicide burn 点火判据与落点预报每周期要跑数百步积分，用不起完整的
 * 姿态相关气动计算，这里按零攻角的纯轴向阻力估算。
 */
export function dragAcceleration(altitude: number, speed: number, mass: number): number {
  void altitude
  void speed
  void mass
  throw new Error('dragAcceleration: 待实现（阶段 1A）')
}
