import type { AsteroidActuatorState, AsteroidGuidanceCommand, AsteroidSimConfig, ProbeState } from '@/core/asteroid/types'
import { Q, V, clamp } from '@/core/math'
import type { Vec3 } from '@/types'
import { computeAttitudeTorque } from './attitude'

interface ThrusterLayout {
  inertia: Vec3
  forceAuthorityN: Vec3
  torqueAuthorityNm: Vec3
  thrusters: readonly {
    directionBody: Vec3
    thrustN: number
    ispS: number
    minPulseS: number
    thrustBodyN: Vec3
    torqueBodyNm: Vec3
  }[]
}

type ValveMemory = { errorS: number; open: boolean; holdS: number }
export function createThrusterMemory(): ValveMemory[] { return [] }

// 使用已有姿态控制器的惯性系前馈分支。COAST 仅用于选择默认增益。
const gains = { attitudeKp: { default: 0.08 }, attitudeKd: { default: 0.4 }, aeroKp: 0, aeroKd: 0 }

export function computeAsteroidActuators(
  state: Pick<ProbeState, 'q' | 'w' | 'mProp' | 'sampleMassG'>,
  command: Pick<AsteroidGuidanceCommand, 'aCmdInertial' | 'qCmd' | 'omegaCmdInertial' | 'alphaCmdInertial'>,
  config: AsteroidSimConfig, spec: ThrusterLayout, memory: ValveMemory[], dt: number,
): AsteroidActuatorState {
  const alpha = computeAttitudeTorque({ qCurrent: state.q, qCmd: command.qCmd, omega: state.w,
    omegaCmdEci: command.omegaCmdInertial, alphaCmdEci: command.alphaCmdInertial,
    phase: 'COAST', gains, dynamicPressure: 0, maxAngularAccel: 0 }).angularAccelCmd
  const mass = config.dryMassKg + Math.max(0, state.mProp) + state.sampleMassG / 1000
  const force = V.scale(Q.rotateInverse(state.q, command.aCmdInertial), mass)
  const torque = V.add(V.mulComponents(spec.inertia, alpha), V.cross(state.w, V.mulComponents(spec.inertia, state.w)))
  const f = V.divComponents(force, spec.forceAuthorityN), m = V.divComponents(torque, spec.torqueAuthorityNm)
  let thrustBodyN = V.zero(), torqueBodyNm = V.zero(), massFlowKgS = 0
  let saturated = false
  const duty = spec.thrusters.map((jet, i) => {
    // 镜像喷口的公共分量驱动平移，差动分量驱动旋转。在单喷口处执行占空比限幅。
    const requested = V.dot(jet.directionBody, f) + V.dot(V.normalize(jet.torqueBodyNm), m)
    if (requested > config.thrustScale) saturated = true
    if (config.thrustScale <= 0 || state.mProp <= 0) return 0
    const demand = clamp(requested / config.thrustScale, 0, 1)
    let firing = demand
    if (config.pwpfEnabled) {
      const valve = memory[i] ??= { errorS: 0, open: false, holdS: 0 }
      // 调制器积分期望与实喷时长之差，超过上门限点火、低于下门限且已满最小脉宽才关阀。
      valve.errorS += demand * dt
      if (!valve.open && valve.errorS >= jet.minPulseS * 0.5) {
        valve.open = true
        valve.holdS = jet.minPulseS
      } else if (valve.open && valve.holdS <= 1e-12 && valve.errorS <= 0) {
        valve.open = false
      }
      firing = Number(valve.open)
      valve.errorS -= firing * dt
      valve.holdS = Math.max(0, valve.holdS - dt)
    }
    const scale = firing * config.thrustScale
    thrustBodyN = V.add(thrustBodyN, V.scale(jet.thrustBodyN, scale))
    torqueBodyNm = V.add(torqueBodyNm, V.scale(jet.torqueBodyNm, scale))
    massFlowKgS += jet.thrustN * scale / (jet.ispS * 9.80665)
    return firing
  })
  // 最后一个控制步可能中途耗尽推进剂；输出整步平均占空比、力和质量流率。
  const available = massFlowKgS > 0 ? Math.min(1, state.mProp / (massFlowKgS * dt)) : 1
  return { thrusterDuty: available < 1 ? duty.map(value => value * available) : duty,
    thrustBodyN: V.scale(thrustBodyN, available), torqueBodyNm: V.scale(torqueBodyNm, available),
    massFlowKgS: massFlowKgS * available, firing: massFlowKgS > 0, saturated: saturated || available < 1 }
}
