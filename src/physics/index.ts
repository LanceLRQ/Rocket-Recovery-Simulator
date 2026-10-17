/**
 * 物理层对外出口。
 *
 * 制导层只通过 EnvironmentModel 访问物理环境，不直接 import 具体实现——
 * 这样制导算法可以在理想环境（无阻力、常重力）下用解析解做单元测试。
 *
 * ⚠️ createEnvironmentModel 的签名在阶段 4 增加了 config 入参——`wind` 这一项
 *    要按 `windEstimateScale` 缩放，见该函数注释。
 */

import type { EnvironmentModel, SimConfig } from '@/types'
import { atmosphereAt, windAt } from './atmosphere'
import { gravityAcceleration, gravityMagnitude } from './gravity'
import { vehicleSpec } from '@/vehicle/spec'
import { dragAcceleration } from './aerodynamics'
import { enuVectorToEci, eciVectorToEnu, altitudeOf, siteEciPosition, airRelativeVelocity, localUp } from './frames'

export * from './frames'
export * from './atmosphere'
export * from './gravity'
export * from './aerodynamics'
export * from './rigidbody'

/**
 * 制导层用的环境模型，转发到各子模块。
 *
 * ⚠️ **风这一项给的是装订值不是真值**：按 `config.windEstimateScale` 缩放。
 * 物理层（`makeDerivativeFn` → `stateDynamics`）从不经过本模型，它直接用
 * `windAt(altitude, config)` 取真风。这个分离是 `EnvironmentModel.wind` 契约
 * 的核心，改动前先读那段注释。
 *
 * 因为要读 `config`，本函数**必须在配置变化时重建**（`sim/simulation.ts` 的
 * `rebuildAlgorithms`），不能像以前那样在飞行开始时建一次就一直用。
 */
export function createEnvironmentModel(config: SimConfig): EnvironmentModel {
  const spec = vehicleSpec(config.vehicle)
  return {
    gravityMagnitude,
    dragAcceleration: (altitude, speed, mass) => dragAcceleration(spec, altitude, speed, mass, config.atmosphereDensityScale ?? 1),
    atmosphere: (altitude) => atmosphereAt(altitude, config.atmosphereDensityScale ?? 1),
    wind: (altitude) => {
      const scale = config.windEstimateScale
      if (scale === 0) return { x: 0, y: 0, z: 0 }
      const w = windAt(altitude, config)
      return scale === 1 ? w : { x: w.x * scale, y: w.y * scale, z: w.z * scale }
    },
  }
}

/**
 * 生产环境的精确坐标变换（含地球自转角 ω·t），供装配层注入制导层
 * （guidance/predictor.ts 的 GuidanceContext.frames，修复 D4）。
 * 返回类型结构化匹配 guidance 层的 GuidanceFrames 接口，这里不 import
 * guidance 的类型，避免形成 physics → guidance 的反向依赖。
 */
export function createGuidanceFrames() {
  return { enuVectorToEci, eciVectorToEnu, altitudeOf, siteEciPosition, airRelativeVelocity, gravityAcceleration, localUp }
}
