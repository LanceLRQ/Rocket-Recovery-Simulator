/**
 * 控制层出口：把制导指令（期望姿态/加速度）转换成执行机构指令。
 * 三步走：姿态 PD（attitude.ts）→ 三级分配（allocation.ts）→ 节流反解（throttle.ts）。
 */

import type { ActuatorCommand, DerivedState, GuidanceCommand, Phase, SimConfig, VehicleState } from '@/types'
import { computeAttitudeTorque } from './attitude'
import { allocateControl } from './allocation'
import { computeThrottle } from './throttle'
import { FALCON9 } from '@/vehicle/falcon9'

export interface Controller {
  compute(state: VehicleState, derived: DerivedState, cmd: GuidanceCommand): ActuatorCommand
}

/** 栅格翼在级间分离后展开，此前（上升段）不可用（docs/02 第 5 节：分离后立即展开）。 */
const GRIDFIN_DEPLOYED_PHASES = new Set<Phase>([
  'SEPARATION',
  'FLIP',
  'BOOSTBACK',
  'COAST',
  'ENTRY_BURN',
  'AERO_DESCENT',
  'LANDING_BURN',
  'LEG_DEPLOY',
  'TOUCHDOWN',
])

const LEG_DEPLOY_PHASES = new Set<Phase>(['LEG_DEPLOY', 'TOUCHDOWN'])

/**
 * 当前可用的最大横向角加速度 (rad/s²) = 可用力矩 / 当前横向惯量。
 *
 * 发动机点火时 TVC 是主力矩源（力臂为质心到箭底的距离），关机时只剩 RCS。
 * 姿态环的减速曲线靠这个值反算刹车点，必须反映真实能力而不是标称常量——
 * RCS 单轴 16 kN·m 配上分离后约 8e6 kg·m² 的惯量，实际只有 0.12°/s²，
 * 与曾经写死的 5°/s² 差 40 倍，直接导致翻转机动刹不住。
 */
function availableAngularAccel(derived: DerivedState, cmd: GuidanceCommand, config: SimConfig): number {
  const rcsTorque = FALCON9.rcs.thrustPerCluster * FALCON9.rcs.armFromCoM

  const engineOn = cmd.engineCount > 0 && cmd.throttle > 0
  const tvcTorque = engineOn
    ? cmd.engineCount *
      FALCON9.stage1.thrustSeaLevel *
      cmd.throttle *
      config.thrustScale *
      Math.sin(FALCON9.stage1.gimbalMax) *
      derived.comOffset
    : 0

  // 横向惯量（y/z 同值），滚转轴惯量小得多但 TVC 对滚转无贡献，不参与此处估算
  const inertia = Math.max(derived.inertia.y, 1)
  return (rcsTorque + tvcTorque) / inertia
}

export function createController(config: SimConfig): Controller {
  function compute(state: VehicleState, derived: DerivedState, cmd: GuidanceCommand): ActuatorCommand {
    const attitude = computeAttitudeTorque({
      qCurrent: state.q,
      qCmd: cmd.qCmd,
      omega: state.w,
      phase: cmd.phase,
      gains: config.gains,
      dynamicPressure: derived.dynamicPressure,
      maxAngularAccel: availableAngularAccel(derived, cmd, config),
    })

    const gridfinDeployed = GRIDFIN_DEPLOYED_PHASES.has(cmd.phase)

    const allocation = allocateControl({
      angularAccelCmd: attitude.angularAccelCmd,
      comOffset: derived.comOffset,
      inertia: derived.inertia,
      dynamicPressure: derived.dynamicPressure,
      engineCount: cmd.engineCount,
      // TVC 可用推力用制导给出的节流做近似——节流本身在下面按 aCmd 精确反解，
      // 这里只是估计分配时"这一级有多少力可用"，量级正确即可，不追求逐比特一致
      throttle: cmd.throttle,
      thrustScale: config.thrustScale,
      gridfinDeployed,
    })

    const throttleResult = computeThrottle({
      aCmd: cmd.aCmd,
      mass: derived.mass,
      engineCount: cmd.engineCount,
      throttleMin: config.throttleMin,
      thrustScale: config.thrustScale,
      fallbackThrottle: cmd.throttle,
    })

    return {
      throttle: throttleResult.throttle,
      engineCount: throttleResult.engineCount,
      gimbalPitch: allocation.gimbalPitch,
      gimbalYaw: allocation.gimbalYaw,
      // GuidanceCommand.gridfinCmd（aeroDescent.ts 的开环转向前馈）不在此直接
      // 采用：气动下降段栅格翼是唯一的姿态控制手段，姿态闭环的优先级高于
      // 转向前馈，用 allocateControl 的闭环分配结果作为最终执行指令更安全；
      // gridfinCmd 保留在 GuidanceCommand 里供 UI 面板展示制导层的转向意图。
      // 见任务报告"关键设计决策"一节。
      gridfin: allocation.gridfin,
      rcsTorque: allocation.rcsTorque,
      // 与传给 allocateControl 的 gridfinDeployed 同源：级间分离后即展开。
      deployGridfins: gridfinDeployed,
      deployLegs: LEG_DEPLOY_PHASES.has(cmd.phase),
    }
  }

  return { compute }
}
