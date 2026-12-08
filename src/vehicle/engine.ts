/**
 * Merlin 发动机作动器动力学：节流响应、点火/关机斜坡、TVC 摆角响应。
 * 对应 docs/03-guidance-control-algorithms.md 第 8.2 节。
 *
 * 只建模执行机构的动态响应，不涉及推力/流量的物理换算（那是 spec.ts 与
 * physics 层的职责）。
 */

import type { EngineCount } from '@/types'
import { clamp } from '@/core/math'
import { isValidEngineCount, type VehicleSpec } from './spec'

export interface EngineActuatorState {
  /** 实际节流 [0, 1]。点火/关机斜坡期间可低于 throttleMin */
  throttleActual: number
  /** 实际点火台数。与 ActuatorState.enginesFiring 同域 */
  enginesFiring: EngineCount
  /** TVC 实际俯仰摆角 (rad) */
  gimbalPitch: number
  /** TVC 实际偏航摆角 (rad) */
  gimbalYaw: number
}

export interface EngineCommand {
  throttle: number
  engineCount: EngineCount
  gimbalPitch: number
  gimbalYaw: number
}

export function createEngineState(): EngineActuatorState {
  return { throttleActual: 0, enginesFiring: 0, gimbalPitch: 0, gimbalYaw: 0 }
}

/**
 * 一阶滞后 + 速率限幅的通用响应模型。
 * 先按时间常数算出连续时间精确解（对任意 dt 都稳定），再用速率上限截断这一步的变化量——
 * 两个约束独立生效，符合"一阶滞后 + 变化率限幅"的物理描述。
 */
function trackWithLagAndRate(current: number, target: number, tau: number, rate: number, dt: number): number {
  const lagged = target - (target - current) * Math.exp(-dt / tau)
  const delta = clamp(lagged - current, -rate * dt, rate * dt)
  return current + delta
}

export function updateEngine(
  current: EngineActuatorState,
  cmd: EngineCommand,
  dt: number,
  spec: VehicleSpec,
  throttleMin: number = spec.engine.throttleMin,
): EngineActuatorState {
  // 非法台数是上游的逻辑错误（制导/控制给出了该箭型没有的点火组合），不静默钳位
  if (!isValidEngineCount(spec, cmd.engineCount)) {
    throw new Error(`${spec.id} 不支持 ${cmd.engineCount} 台点火，合法取值 ${spec.engineCounts.join('/')}`)
  }
  const { throttleTau, throttleRate, ignitionDelay, shutdownDelay, gimbalMax, gimbalTau, gimbalRate } = spec.engine

  let throttleActual: number
  let enginesFiring: EngineCount

  const igniting = current.enginesFiring === 0
    || ((spec.id === 'NEW_GLENN' || spec.id === 'NEW_SHEPARD') && current.throttleActual < throttleMin)
  if (cmd.engineCount > 0 && igniting) {
    // 点火斜坡：从零线性爬升到节流下限，尚未达到下限前不进入正常滞后跟踪
    const rampRate = throttleMin / ignitionDelay
    throttleActual = Math.min(current.throttleActual + rampRate * dt, throttleMin)
    enginesFiring = cmd.engineCount
  } else if (cmd.engineCount === 0 && current.throttleActual > 0) {
    // 关机斜坡：线性衰减到零，速率取"满量程在 shutdownDelay 内衰减完"
    const decayRate = 1 / shutdownDelay
    throttleActual = Math.max(current.throttleActual - decayRate * dt, 0)
    // 台数在推力尚未衰减完前保持上一次点火的台数，衰减完毕后归零
    enginesFiring = throttleActual > 0 ? current.enginesFiring : 0
  } else if (cmd.engineCount === 0) {
    throttleActual = 0
    enginesFiring = 0
  } else {
    // 稳定点火中：正常一阶滞后 + 速率限幅跟踪指令节流
    const target = clamp(cmd.throttle, throttleMin, 1)
    throttleActual = clamp(trackWithLagAndRate(current.throttleActual, target, throttleTau, throttleRate, dt), throttleMin, 1)
    enginesFiring = cmd.engineCount
  }

  const gimbalPitchTarget = clamp(cmd.gimbalPitch, -gimbalMax, gimbalMax)
  const gimbalYawTarget = clamp(cmd.gimbalYaw, -gimbalMax, gimbalMax)
  const gimbalPitch = clamp(
    trackWithLagAndRate(current.gimbalPitch, gimbalPitchTarget, gimbalTau, gimbalRate, dt),
    -gimbalMax,
    gimbalMax,
  )
  const gimbalYaw = clamp(
    trackWithLagAndRate(current.gimbalYaw, gimbalYawTarget, gimbalTau, gimbalRate, dt),
    -gimbalMax,
    gimbalMax,
  )

  return { throttleActual, enginesFiring, gimbalPitch, gimbalYaw }
}
