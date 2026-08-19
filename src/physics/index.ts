/**
 * 物理层对外出口。
 *
 * 制导层只通过 EnvironmentModel 访问物理环境，不直接 import 具体实现——
 * 这样制导算法可以在理想环境（无阻力、常重力）下用解析解做单元测试。
 *
 * ⚠️ createEnvironmentModel 的函数体由阶段 1A 填充，签名已锁定。
 */

import type { EnvironmentModel } from '@/types'
import { atmosphereAt } from './atmosphere'
import { gravityMagnitude } from './gravity'
import { dragAcceleration } from './aerodynamics'
import { enuVectorToEci, eciVectorToEnu } from './frames'

export * from './frames'
export * from './atmosphere'
export * from './gravity'
export * from './aerodynamics'
export * from './rigidbody'

/** 生产环境的真实物理模型，直接转发到各子模块。 */
export function createEnvironmentModel(): EnvironmentModel {
  return {
    gravityMagnitude,
    dragAcceleration,
    atmosphere: atmosphereAt,
  }
}

/**
 * 生产环境的精确坐标变换（含地球自转角 ω·t），供装配层注入制导层
 * （guidance/predictor.ts 的 GuidanceContext.frames，修复 D4）。
 * 返回类型结构化匹配 guidance 层的 GuidanceFrames 接口，这里不 import
 * guidance 的类型，避免形成 physics → guidance 的反向依赖。
 */
export function createGuidanceFrames() {
  return { enuVectorToEci, eciVectorToEnu }
}
