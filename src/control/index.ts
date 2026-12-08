/**
 * 控制层出口：把制导指令（期望姿态/加速度）转换成执行机构指令。
 * 三步走：姿态 PD（attitude.ts）→ 三级分配（allocation.ts）→ 节流反解（throttle.ts）。
 */

import type {
  ActuatorCommand,
  ActuatorState,
  DerivedState,
  GuidanceCommand,
  Phase,
  SimConfig,
  VehicleState,
} from '@/types'
import { DEG } from '@/core/math'
import { starshipAero } from '@/vehicle/aeroModel'
import { TIMING } from '@/core/constants'
import { computeAttitudeTorque } from './attitude'
import { allocateControl } from './allocation'
import { computeThrottle } from './throttle'
import { activeGimballedCount, rcsMaxTorquePerAxis, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'

interface ControllerSnapshot { nextBellyAuthority: number; bellyAuthority: number }

export interface Controller {
  exportSnapshot(): ControllerSnapshot
  restoreSnapshot(snap: ControllerSnapshot): void
  /**
   * @param actuator 执行机构**当前实际状态**。分配层需要它才能知道栅格翼真实
   *   展开了多少——只看阶段会把"正在展开的 2 秒"当成已经 100% 可用（D7）。
   */
  compute(
    state: VehicleState,
    derived: DerivedState,
    cmd: GuidanceCommand,
    actuator: ActuatorState,
  ): ActuatorCommand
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
 * 超重着陆点火的姿态机动律参数（见 attitude.ts `slewOmegaMax` / `slewLinearGain`），按
 * 点火台数分两档 [近似]。猎鹰 9 号摆角只有 ±5°，标准 PD 的要求落在能力内，不需要。
 *
 * 高档 13 台的摆动推力是 3 台的 4 倍多，姿态可以快一倍：低档参数用在高档段时转 20°
 * 要 2.5 s，占去高档段三分之一，横向收不掉（实测鲁棒性矩阵 11/18 → 15/18）。两组数都
 * 取扫描平台的中段：低档线性段 1.2 以上、高档 2.0 以上开始出现末段横向振荡。
 */
const SUPER_HEAVY_LANDING_SLEW = {
  low: { omegaMax: 8 * DEG, linearGain: 0.7 },
  high: { omegaMax: 15 * DEG, linearGain: 1.2 },
} as const

/**
 * 当前可用的最大横向角加速度 (rad/s²) = 可用力矩 / 当前横向惯量。
 *
 * 发动机点火时 TVC 是主力矩源（力臂为质心到箭底的距离），关机时只剩 RCS。
 * 姿态环的减速曲线靠这个值反算刹车点，必须反映真实能力而不是标称常量——
 * RCS 单轴 16 kN·m 配上分离后约 8e6 kg·m² 的惯量，实际只有 0.12°/s²，
 * 与曾经写死的 5°/s² 差 40 倍，直接导致翻转机动刹不住。
 */
function availableAngularAccel(
  spec: VehicleSpec,
  derived: DerivedState,
  cmd: GuidanceCommand,
  config: SimConfig,
): number {
  const rcsTorque = rcsMaxTorquePerAxis(spec)

  const engineOn = cmd.engineCount > 0 && cmd.throttle > 0
  const tvcTorque = engineOn
    ? activeGimballedCount(spec, cmd.engineCount) *
      spec.engine.thrustSeaLevel *
      cmd.throttle *
      config.thrustScale *
      Math.sin(spec.engine.gimbalMax) *
      derived.comOffset
    : 0

  // 横向惯量（y/z 同值），滚转轴惯量小得多但 TVC 对滚转无贡献，不参与此处估算
  const inertia = Math.max(derived.inertia.y, 1)
  return (rcsTorque + tvcTorque) / inertia
}

/**
 * 栅格翼最终指令 = **配平前馈 + 姿态闭环分配**，两者相加而非二选一。
 *
 * 前馈（`cmd.gridfinCmd`，只有气动下降段有值）负责把工作点搬到配平位置，
 * 闭环只处理它周围的残差。这里曾经把前馈整个丢掉，理由写的是"姿态闭环优先级
 * 高于转向前馈，用闭环结果更安全"——那是个假二选一：PD 结构上守不住非零配平
 * 攻角（稳态 `α_act/α_cmd = I·Kp/(I·Kp + q̄·C)` 随动压塌向零），丢掉前馈就是
 * 让 PD 独自对抗整个气动恢复力矩，20 km 以下实测攻角被压到 0.2°，横向权能
 * 完全用不上（docs/08）。
 *
 * **先相加、后限幅**：反过来会让前馈在饱和时被闭环悄悄吃掉。超限时整组等比
 * 缩放，保持合成力矩方向不变——逐片钳位会扭转方向。
 */
function combineGridfinCommand(
  spec: VehicleSpec,
  feedback: [number, number, number, number],
  feedforward: [number, number, number, number] | undefined,
): [number, number, number, number] {
  if (feedforward === undefined) return feedback

  const sum: [number, number, number, number] = [
    feedback[0] + feedforward[0],
    feedback[1] + feedforward[1],
    feedback[2] + feedforward[2],
    feedback[3] + feedforward[3],
  ]
  const maxDeflect = spec.gridFin.maxDeflect
  const maxAbs = Math.max(Math.abs(sum[0]), Math.abs(sum[1]), Math.abs(sum[2]), Math.abs(sum[3]))
  if (maxAbs <= maxDeflect) return sum

  const scale = maxDeflect / maxAbs
  return [sum[0] * scale, sum[1] * scale, sum[2] * scale, sum[3] * scale]
}

export function createController(config: SimConfig): Controller {
  const spec = vehicleSpec(config.vehicle)
  const newGlenn = spec.id === 'NEW_GLENN'
  const suborbital = spec.id === 'NEW_SHEPARD'
  let nextBellyAuthority = -Infinity, bellyAuthority = 0
  function compute(
    state: VehicleState,
    derived: DerivedState,
    cmd: GuidanceCommand,
    actuator: ActuatorState,
  ): ActuatorCommand {
    // 飞船再入的缓变姿态使用小误差线性限速，避免标准 PD 驱动襟翼往复饱和。
    const belly = config.vehicle === 'STARSHIP' && cmd.phase === 'BELLY_FLOP'
    if (belly && state.t >= nextBellyAuthority && derived.bodyAirflow && actuator.flapActual) {
      nextBellyAuthority = state.t + .5
      const positive = { x: 0, y: 0, z: 0 }, negative = { x: 0, y: 0, z: 0 }
      const base = starshipAero(spec, derived.bodyAirflow, derived.mach, 1, derived.comOffset, actuator.flapActual).moment
      // 从实际襟翼位置±5°的同源力矩差估计保守刹车余量；作动器需0.25s，
      // 不把标称全行程的力矩当作瞬时可用能力，也不改变实际分配或物理力。
      for (let i = 0; i < 4; i++) {
        const low = [...actuator.flapActual] as [number, number, number, number]
        const high = [...low] as typeof low
        low[i] = Math.max(0, low[i]! - 5 * DEG); high[i] = Math.min(Math.PI / 2, high[i]! + 5 * DEG)
        const a = starshipAero(spec, derived.bodyAirflow, derived.mach, 1, derived.comOffset, low).moment
        const b = starshipAero(spec, derived.bodyAirflow, derived.mach, 1, derived.comOffset, high).moment
        for (const axis of ['x', 'y', 'z'] as const) {
          positive[axis] += Math.max(0, a[axis] - base[axis], b[axis] - base[axis])
          negative[axis] += Math.max(0, base[axis] - a[axis], base[axis] - b[axis])
        }
      }
      bellyAuthority = Math.min(positive.x / derived.inertia.x, negative.x / derived.inertia.x,
        positive.y / derived.inertia.y, negative.y / derived.inertia.y,
        positive.z / derived.inertia.z, negative.z / derived.inertia.z) * derived.dynamicPressure
    }
    const poweredShip = config.vehicle === 'STARSHIP' && (cmd.phase === 'LANDING_FLIP' || cmd.phase === 'LANDING_BURN')
    const zhuque3Landing = config.vehicle === 'zhuque3' && cmd.phase === 'LEG_DEPLOY' && cmd.engineCount === spec.engineUsage.landingLow
    const netLanding = config.recoveryMode === 'NET_CATCH' && cmd.phase === 'LANDING_BURN'
    const hoverLanding = newGlenn ? cmd.debug.hoverLandingStage : undefined
    const slew = netLanding ? (cmd.engineCount > spec.engineUsage.landingLow
      ? { omegaMax: 15 * DEG, linearGain: 1.2 } : { omegaMax: 8 * DEG, linearGain: 0.8 })
      : hoverLanding ? (hoverLanding === 'APPROACH_3ENG'
        ? { omegaMax: 18 * DEG, linearGain: 1.35 } : { omegaMax: 8 * DEG, linearGain: 1.0 })
      : zhuque3Landing ? { omegaMax: 8 * DEG, linearGain: 0.65 }
      : poweredShip ? { omegaMax: 12 * DEG, linearGain: .8 } : belly ? { omegaMax: 4 * DEG, linearGain: 1 } : config.vehicle === 'STARSHIP' ? { omegaMax: 2 * DEG, linearGain: 0.5 } :
      config.vehicle === 'SUPER_HEAVY' && cmd.phase === 'LANDING_BURN'
        ? SUPER_HEAVY_LANDING_SLEW[cmd.engineCount > spec.engineUsage.landingLow ? 'high' : 'low']
        : undefined
    const attitude = computeAttitudeTorque({
      qCurrent: state.q,
      qCmd: cmd.qCmd,
      omega: state.w,
      omegaCmdEci: cmd.omegaCmdEci,
      alphaCmdEci: cmd.alphaCmdEci,
      phase: cmd.phase,
      gains: config.gains,
      dynamicPressure: derived.dynamicPressure,
      maxAngularAccel: availableAngularAccel(spec, derived, cmd, config) + (belly ? bellyAuthority : 0),
      rollAngularAccel: config.vehicle === 'STARSHIP' && cmd.phase === 'LANDING_BURN'
        ? rcsMaxTorquePerAxis(spec) / derived.inertia.x : undefined,
      slewOmegaMax: slew?.omegaMax,
      slewLinearGain: slew?.linearGain,
    })

    // 指令层面的"该不该展开"仍按阶段判定，但分配层要用的是**实际展开进度**：
    // 展开要花 2 秒，期间偏角锁死。只看阶段会让分配层把力矩记作"栅格翼已达成"
    // 并从残差里扣掉，而栅格翼纹丝不动，控制力矩凭空丢失（D7）。
    const gridfinDeployed = GRIDFIN_DEPLOYED_PHASES.has(cmd.phase)
    const stowFlaps = cmd.phase === 'CATCH' || (cmd.phase === 'LANDING_BURN' && derived.dynamicPressure < 500 &&
      Math.hypot(derived.enuPosition.x, derived.enuPosition.y) < 15 &&
      Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y) < 5)

    const allocation = allocateControl({
      spec,
      ...(spec.flaps ? { bodyAirflow: derived.bodyAirflow, mach: derived.mach, flapActual: actuator.flapActual,
        flapDt: TIMING.physicsDt, stowFlaps } : {}),
      angularAccelCmd: attitude.angularAccelCmd,
      comOffset: derived.comOffset,
      inertia: derived.inertia,
      dynamicPressure: derived.dynamicPressure,
      engineCount: cmd.engineCount,
      // TVC 可用推力用制导给出的节流做近似——节流本身在下面按 aCmd 精确反解，
      // 这里只是估计分配时"这一级有多少力可用"，量级正确即可，不追求逐比特一致
      throttle: cmd.throttle,
      thrustScale: config.thrustScale,
      gridfinDeployRatio: gridfinDeployed ? actuator.gridfinDeployRatio : 0,
    })

    // 新格伦按当地压强反解油门，使动压节流、过载限幅与悬停平衡采用同一推进模型。
    const throttleResult = newGlenn || suborbital ? cmd : computeThrottle({
      spec,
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
      gridfin: gridfinDeployed ? combineGridfinCommand(spec, allocation.gridfin, cmd.gridfinCmd) : allocation.gridfin,
      ...(allocation.flap ? { flap: allocation.flap } : {}),
      rcsTorque: allocation.rcsTorque,
      // 新格伦前舵始终外露，上升段保持中立；其他箭型在级间分离后展开。
      deployGridfins: newGlenn || suborbital || gridfinDeployed,
      deployLegs: LEG_DEPLOY_PHASES.has(cmd.phase),
      ...(cmd.deployDragBrakes ? { deployDragBrakes: true } : {}),
      ...(config.recoveryMode === 'NET_CATCH' && cmd.phase === 'LANDING_BURN' && derived.terminalHeight < 350
        ? { deployHooks: true } : {}),
    }
  }

  const exportSnapshot = () => ({ nextBellyAuthority, bellyAuthority })
  return {
    compute,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      nextBellyAuthority = snap.nextBellyAuthority
      bellyAuthority = snap.bellyAuthority
    },
  }
}
