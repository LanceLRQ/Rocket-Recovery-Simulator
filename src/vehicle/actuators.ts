/**
 * 聚合作动器动力学：把发动机、栅格翼、RCS、着陆腿的独立动力学组装成完整的
 * ActuatorState。纯函数——相同输入必得相同输出，且不修改入参，这是仿真可复现性
 * 与状态回放的前提。
 */

import type { ActuatorCommand, ActuatorState, SimConfig } from '@/types'
import { clamp } from '@/core/math'
import { FALCON9 } from './falcon9'
import { updateEngine } from './engine'
import { updateGridFin } from './gridfin'
import { updateRcs } from './rcs'

export function createActuatorState(): ActuatorState {
  return {
    throttleActual: 0,
    enginesFiring: 0,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
  }
}

export function updateActuator(
  current: ActuatorState,
  cmd: ActuatorCommand,
  dt: number,
  config: SimConfig,
): ActuatorState {
  const engine = updateEngine(
    {
      throttleActual: current.throttleActual,
      enginesFiring: current.enginesFiring,
      gimbalPitch: current.gimbalPitch,
      gimbalYaw: current.gimbalYaw,
    },
    cmd,
    dt,
    config.throttleMin,
  )

  const gridfin = updateGridFin(
    { angles: current.gridfinActual, deployRatio: current.gridfinDeployRatio },
    cmd.gridfin,
    cmd.deployGridfins,
    dt,
  )

  const rcs = updateRcs(cmd.rcsTorque)

  const legRate = 1 / FALCON9.landingLegs.deployDuration
  const legTarget = cmd.deployLegs ? 1 : current.legDeployRatio
  const legDeployRatio = clamp(
    current.legDeployRatio + clamp(legTarget - current.legDeployRatio, 0, legRate * dt),
    0,
    1,
  )

  return {
    throttleActual: engine.throttleActual,
    enginesFiring: engine.enginesFiring,
    gimbalPitch: engine.gimbalPitch,
    gimbalYaw: engine.gimbalYaw,
    gridfinActual: gridfin.angles,
    rcsTorque: rcs.torque,
    rcsFiring: rcs.firing,
    legDeployRatio,
    gridfinDeployRatio: gridfin.deployRatio,
  }
}
