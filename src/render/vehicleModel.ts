/**
 * 箭体模型的公共接口（docs/13 §6）：尾焰、粒子、相机只认这一组方法，不关心是
 * 猎鹰 9 号、超重还是飞船。
 *
 * 坐标约定与 `rocket.ts` 一致：`getBasePosition()` 是 `derived.enuPosition` 对应的
 * 那个点（箭体结构底面），箭体 +Y 朝箭头；`getBodyPosition()` 是相机跟随的几何中心。
 */

import type * as THREE from 'three'
import type { ActuatorState, CompanionSnapshot, DerivedState, EngineCount, NetCatchMechanismState, VehicleState } from '@/types'
import type { PropellantType } from '@/vehicle/spec'
import type { ReentryParticles } from './particles'

export type PlumePropellant = PropellantType

/** 尾焰外形参数，由箭体按自己的发动机给出。 */
export interface PlumeProfile {
  propellant: PlumePropellant
  /** 每个排气挂点的喷口半径 (m)，与 `getEngineExhaustMounts()` 一一对应 */
  exitRadii: readonly number[]
  /** 节流最低 / 满节流时的尾焰长度 (m) */
  minLength: number
  maxLength: number
  /** 点火台数 → 出焰的排气挂点索引 */
  firingIndices(count: EngineCount): readonly number[]
  /** 单台尾焰亮度系数：台数越多单台越暗，免得加色叠加成一片死白 */
  perEngineIntensity(count: EngineCount): number
}

export interface VehicleModel {
  readonly object: THREE.Group
  readonly plumeProfile: PlumeProfile
  readonly stackLength?: number
  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt: number, netCatchMechanism?: NetCatchMechanismState | null): void
  /** 重跑仿真时恢复初始装配状态 */
  reset(): void
  rewindTo?(timeS: number): void
  getReentryParticles?(): ReentryParticles | undefined
  /** 可选：切换再入熏黑涂装（默认关闭，保持出厂洁净涂装）。 */
  setSootEnabled?(enabled: boolean): void
  setDragBrakeDeploy?(ratio: number): void
  /** 更新附着或分离舱，返回舱底节点供相机取景。 */
  setCompanionState?(snapshot: CompanionSnapshot | null): THREE.Object3D
  dispose(): void
  getEngineExhaustMounts(): THREE.Object3D[]
  /** 4 组 RCS 挂点，局部 +X 径向朝外 */
  getRcsMounts(): THREE.Object3D[]
  /** 可选的外部取景中心，包含仍在堆叠状态的上面级。 */
  getFramingPosition?(): THREE.Vector3
  /** 几何中心世界坐标（热路径，返回内部复用的暂存向量，只读） */
  getBodyPosition(): THREE.Vector3
  /** 结构底面世界坐标，即 `derived.enuPosition` 对应的点 */
  getBasePosition(): THREE.Vector3
  getBodyQuaternion(): THREE.Quaternion
  /** 机载相机安装点 / 瞄准点，相对 `getBodyPosition()` 的箭体固连偏移 */
  getOnboardCameraOffset(): THREE.Vector3
  getOnboardCameraAim(): THREE.Vector3
}
