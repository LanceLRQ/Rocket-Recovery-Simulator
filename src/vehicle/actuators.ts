/**
 * 聚合作动器动力学：把发动机、栅格翼、RCS、着陆腿的独立动力学组装成完整的
 * ActuatorState。纯函数——相同输入必得相同输出，且不修改入参，这是仿真可复现性
 * 与状态回放的前提。
 */

import type { ActuatorCommand, ActuatorState, SimConfig } from '@/types'
import { clamp } from '@/core/math'
import { vehicleSpec, type VehicleSpec } from './spec'
import { updateFlaps } from './flap'
import { updateEngine } from './engine'
import { updateGridFin } from './gridfin'
import { updateRcs } from './rcs'

export function createActuatorState(spec?: VehicleSpec): ActuatorState {
  return {
    ...(spec?.hooks ? { hookDeployRatio: 0 } : {}),
    ...(spec?.dragBrakes ? { dragBrakeDeploy: 0 } : {}),
    ...(spec?.flaps ? { flapActual: [Math.PI/4, Math.PI/4, Math.PI/4, Math.PI/4] as [number, number, number, number] } : {}),
    throttleActual: 0,
    enginesFiring: 0,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: spec?.id === 'NEW_GLENN' || spec?.id === 'NEW_SHEPARD' ? 1 : 0,
  }
}

/**
 * @param mRcs 剩余 RCS 氮气 (kg)。耗尽后推力器不再产生力矩——少了这道闸，
 *   姿态控制会在氮气烧光后继续凭空造出力矩，仿真结果彻底失真。
 */
export function updateActuator(
  current: ActuatorState,
  cmd: ActuatorCommand,
  dt: number,
  config: SimConfig,
  mRcs: number,
): ActuatorState {
  const spec = vehicleSpec(config.vehicle)
  const engine = updateEngine(
    {
      throttleActual: current.throttleActual,
      enginesFiring: current.enginesFiring,
      gimbalPitch: current.gimbalPitch,
      gimbalYaw: current.gimbalYaw,
    },
    cmd,
    dt,
    spec,
    config.throttleMin,
  )

  const gridfin = updateGridFin(
    { angles: current.gridfinActual, deployRatio: current.gridfinDeployRatio },
    cmd.gridfin,
    cmd.deployGridfins,
    dt,
    spec,
  )

  // 氮气耗尽即失去姿态控制能力。这是真实的失效模式，不是要绕开的边界情况：
  // RCS 装载量只有 200 kg，长时间大角度机动完全可能烧光。
  const rcs = mRcs > 0 ? updateRcs(spec, cmd.rcsTorque) : { torque: { x: 0, y: 0, z: 0 }, firing: false }

  const legRate = 1 / spec.landingLegs.deployDuration
  const legTarget = cmd.deployLegs ? 1 : current.legDeployRatio
  const legDeployRatio = clamp(
    current.legDeployRatio + clamp(legTarget - current.legDeployRatio, 0, legRate * dt),
    0,
    1,
  )

  return {
    ...(spec.dragBrakes ? {
      dragBrakeDeploy: Math.min(1, (current.dragBrakeDeploy ?? 0) +
        (cmd.deployDragBrakes || (current.dragBrakeDeploy ?? 0) > 0 ? dt / spec.dragBrakes.deployDuration : 0)),
    } : {}),
    ...(spec.hooks ? {
      hookDeployRatio: Math.min(1, (current.hookDeployRatio ?? 0) + (cmd.deployHooks ? dt / spec.hooks.deployDuration : 0)),
    } : {}),
    ...(spec.flaps && current.flapActual ? { flapActual: updateFlaps(current.flapActual, cmd.flap ?? current.flapActual, dt, spec) } : {}),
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
