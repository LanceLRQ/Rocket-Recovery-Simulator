/**
 * 发动机节流指令生成（docs/03 第 8.1 节）：加速度指令 → 推力 → 节流。
 *
 * 节流响应的一阶滞后、启停延迟（docs/03 8.2 节）与推进剂消耗积分（8.3 节）
 * 按 docs/04 架构文档属于 vehicle/engine.ts 与 physics/rigidbody.ts 的职责
 * （"actuatorDynamics.update"发生在 simulation 主循环，晚于本层输出）——本
 * 文件只产出未经滞后的节流**指令**，即 ActuatorCommand.throttle。
 *
 * ⚠️ 契约缺口：`createController(config)` 没有 EnvironmentModel，算不出
 * 当前大气压强，`thrust(h) = T_vac-(T_vac-T_sl)×(p(h)/p0)` 里的 p(h) 拿不到。
 * 这里退化为恒用海平面推力，真空段会因此把所需节流高估最多约 16%
 * （845kN → 981kN 的比例）。见任务报告"契约问题"一节。
 */

import type { Vec3 } from '@/types'
import { V, clamp } from '@/core/math'
import type { EngineCount } from '@/types'
import { isValidEngineCount, type VehicleSpec } from '@/vehicle/spec'

export interface ThrottleInput {
  spec: VehicleSpec
  /** 制导给出的期望加速度（ENU，m/s²） */
  aCmd: Vec3
  /** 当前总质量 (kg) */
  mass: number
  /** 制导给出的点火台数 */
  engineCount: EngineCount
  throttleMin: number
  thrustScale: number
  /**
   * 制导层已经算好的节流兜底值（GuidanceCommand.throttle）。
   * 当 |aCmd| 过小（惯性滑行、entry/boostback 的开关式点火等场景，aCmd 不
   * 是主控信号）时直接采用，避免对着一个接近零的矢量做除法。
   */
  fallbackThrottle: number
}

export interface ThrottleResult {
  throttle: number
  engineCount: EngineCount
  saturated: string[]
}

const A_CMD_EPSILON = 1e-3 // m/s²，低于此值认为制导没有给出有意义的加速度指令

/** 有效发动机台数集合，异常输入兜底为 0（关机），不产生非法台数。 */
function normalizeEngineCount(spec: VehicleSpec, engineCount: number): EngineCount {
  return isValidEngineCount(spec, engineCount) ? engineCount : 0
}

export function computeThrottle(input: ThrottleInput): ThrottleResult {
  const engineCount = normalizeEngineCount(input.spec, input.engineCount)
  if (engineCount === 0) return { throttle: 0, engineCount: 0, saturated: [] }

  const aMag = V.length(input.aCmd)
  const saturated: string[] = []

  if (aMag < A_CMD_EPSILON) {
    const throttle = clamp(input.fallbackThrottle, 0, 1.0)
    return { throttle, engineCount, saturated }
  }

  const thrustPerEngine = input.spec.engine.thrustSeaLevel * input.thrustScale
  const thrustCmd = input.mass * aMag
  const rawThrottle = thrustCmd / (engineCount * thrustPerEngine)

  if (rawThrottle > 1.0) saturated.push('throttle_max')
  if (rawThrottle < input.throttleMin) saturated.push('throttle_min')

  const throttle = clamp(rawThrottle, input.throttleMin, 1.0)
  return { throttle, engineCount, saturated }
}
