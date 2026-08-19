/**
 * 6-DOF 刚体动力学：质量特性、合力合力矩、状态导数。
 *
 * 变质量处理：质量、质心与转动惯量随推进剂消耗实时变化。无公开数据，
 * 采用变截面细长体近似——均质圆柱壳（干重）叠加随液面下降的推进剂柱体。
 *
 * ⚠️ 本文件是阶段 0 锁定的签名骨架，函数体由阶段 1A 填充。
 *    实现时只删除 `void` 行与 `throw`，不要改动签名。
 */

import type {
  VehicleState,
  DerivedState,
  ActuatorState,
  ForceMoment,
  MassProperties,
  SimConfig,
  GeodeticSite,
} from '@/types'
import type { DerivativeFn } from '@/core/integrator'

/**
 * 当前质量特性。
 * 推进剂液面下降会同时改变总质量、质心位置与转动惯量——三者必须一致地更新，
 * 否则力矩计算与角加速度会对不上。
 */
export function massProperties(mProp: number, config: SimConfig): MassProperties {
  void mProp
  void config
  throw new Error('massProperties: 待实现（阶段 1A）')
}

/**
 * 合力与合力矩。
 * 力在 ECI 系（推力 + 重力 + 气动），力矩在 BODY 系（TVC + 栅格翼 + RCS + 气动）。
 */
export function computeForceMoment(
  state: VehicleState,
  actuator: ActuatorState,
  config: SimConfig,
): ForceMoment {
  void state
  void actuator
  void config
  throw new Error('computeForceMoment: 待实现（阶段 1A）')
}

/**
 * 由状态向量计算全部派生量。
 * 制导与 UI 都消费这里的结果，避免各自重复推导导致口径不一致。
 */
export function deriveState(
  state: VehicleState,
  config: SimConfig,
  targetSite: GeodeticSite,
): DerivedState {
  void state
  void config
  void targetSite
  throw new Error('deriveState: 待实现（阶段 1A）')
}

/**
 * 构造供积分器使用的导数函数。
 *
 * 执行机构状态在一个积分步内视为常量——控制频率 100 Hz 高于物理步长 200 Hz 的
 * 一半，这个近似带来的误差远小于气动模型本身的不确定度。
 */
export function makeDerivativeFn(actuator: ActuatorState, config: SimConfig): DerivativeFn {
  void actuator
  void config
  throw new Error('makeDerivativeFn: 待实现（阶段 1A）')
}

/** 构造发射台上的初始状态：静止、竖直、满推进剂。 */
export function createInitialState(config: SimConfig): VehicleState {
  void config
  throw new Error('createInitialState: 待实现（阶段 1A）')
}
