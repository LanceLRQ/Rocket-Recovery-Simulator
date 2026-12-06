import type { CatchVerdict, NetCatchMechanismState, Vec3 } from '@/types'
import { G0 } from '@/core/constants'
import { DEG, clamp, V } from '@/core/math'
import { NET_GANTRY, strikesNetGantry } from '@/core/netGeometry'
import type { VehicleSpec } from '@/vehicle/spec'

export interface NetCatchSample {
  /** 箭底相对标称挂钩触网位置的净空。 */
  height: number
  position: Pick<Vec3, 'x' | 'y'>
  velocity: Vec3
  axis: Vec3
  belly: Vec3
  hookDeployRatio: number
  propellantRemaining: number
}

interface NetCatchContact {
  pivot: Pick<Vec3, 'x' | 'y'>
  offset: Pick<Vec3, 'x' | 'y'>
  targetMiss: number
  verticalSpeed: number
  horizontalSpeed: number
  tilt: number
  propellantRemaining: number
}

export interface NetCatchState {
  mechanism: NetCatchMechanismState
  prevHeight: number
  verdict: CatchVerdict | null
  pendingVerdict: CatchVerdict | null
  contact: NetCatchContact | null
  dropSpeed: number
  pitchSpeed: number
  rollSpeed: number
  swingAtContact?: { pitch: number; roll: number; pitchSpeed: number; rollSpeed: number }
}

export function createNetCatchState(): NetCatchState {
  return {
    mechanism: {
      stage: 'STANDBY', cinchRatio: 0, netCenterOffset: { x: 0, y: 0 },
      netHeight: NET_GANTRY.netPlaneHeight, hookDrop: 0, carriageDrop: 0, tensionRatio: 0,
      pendulumPitch: 0, pendulumRoll: 0, hookEngaged: false, settleElapsed: 0,
    },
    prevHeight: -Infinity, verdict: null, pendingVerdict: null, contact: null,
    dropSpeed: 0, pitchSpeed: 0, rollSpeed: 0,
  }
}

const DROP_OMEGA = Math.sqrt(G0 / NET_GANTRY.staticSagM)
const DROP_DAMPING = 0.70
const PENDULUM_OMEGA = 1.6
const PENDULUM_DAMPING = 0.42

/** 欠阻尼振子的解析步进，坐标相对各自的静平衡点。 */
function dampedStep(x: number, v: number, omega: number, zeta: number, dt: number): [number, number] {
  const decay = zeta * omega
  const frequency = omega * Math.sqrt(1 - zeta ** 2)
  const envelope = Math.exp(-decay * dt)
  const cos = Math.cos(frequency * dt)
  const sin = Math.sin(frequency * dt) / frequency
  return [
    envelope * (x * cos + (v + decay * x) * sin),
    envelope * (v * cos - (omega ** 2 * x + decay * v) * sin),
  ]
}

export function updateNetCatch(capture: NetCatchState, sample: NetCatchSample, spec: VehicleSpec, dt: number): void {
  const net = capture.mechanism
  if (net.stage === 'SUSPENDED') return
  if (net.stage === 'DAMPING') {
    const nextElapsed = net.settleElapsed + dt
    const elapsed = nextElapsed >= NET_GANTRY.settleDurationS - 1e-9 ? NET_GANTRY.settleDurationS : nextElapsed
    const step = elapsed - net.settleElapsed
    const [drop, dropSpeed] = dampedStep(net.hookDrop - NET_GANTRY.staticSagM, capture.dropSpeed, DROP_OMEGA, DROP_DAMPING, step)
    const swing = capture.swingAtContact!
    const [pitch, pitchSpeed] = dampedStep(swing.pitch, swing.pitchSpeed, PENDULUM_OMEGA, PENDULUM_DAMPING, elapsed)
    const [roll, rollSpeed] = dampedStep(swing.roll, swing.rollSpeed, PENDULUM_OMEGA, PENDULUM_DAMPING, elapsed)
    // 最后一秒逐渐消掉摆角残余，静止锁定时摆角与角速度同时到零。
    const u = clamp(elapsed - (NET_GANTRY.settleDurationS - 1), 0, 1)
    const envelope = (1 - u) ** 2 * (1 + 2 * u)
    const envelopeRate = -6 * u * (1 - u)
    const settled = elapsed === NET_GANTRY.settleDurationS
    const hookDrop = NET_GANTRY.staticSagM + (settled ? 0 : drop)
    capture.dropSpeed = settled ? 0 : dropSpeed
    capture.pitchSpeed = settled ? 0 : pitchSpeed * envelope + pitch * envelopeRate
    capture.rollSpeed = settled ? 0 : rollSpeed * envelope + roll * envelopeRate
    capture.mechanism = {
      ...net,
      stage: settled ? 'SUSPENDED' : 'DAMPING',
      cinchRatio: Math.min(1, net.cinchRatio + step / NET_GANTRY.cinchTimeS),
      netHeight: NET_GANTRY.netPlaneHeight - hookDrop,
      hookDrop,
      carriageDrop: 0.55 * hookDrop,
      tensionRatio: settled ? 1 : clamp((DROP_OMEGA ** 2 * hookDrop + 2 * DROP_DAMPING * DROP_OMEGA * Math.max(dropSpeed, 0)) / G0, 0, 1.5),
      pendulumPitch: pitch * envelope,
      pendulumRoll: roll * envelope,
      settleElapsed: elapsed,
    }
    return
  }

  const { height, position, axis, belly, velocity } = sample
  const { height: hookHeight, span: hookSpan } = spec.hooks!
  const baseHeight = height + (NET_GANTRY.netPlaneHeight - hookHeight)
  if (capture.verdict !== 'TOWER_STRIKE' && strikesNetGantry(position.x, position.y, baseHeight, spec.diameter / 2, spec.length, axis)) {
    capture.verdict = capture.pendingVerdict = 'TOWER_STRIKE'
    capture.mechanism = { ...net, stage: 'FAILED' }
    return
  }
  if (net.stage === 'FAILED') return

  const descent = -velocity.z
  const crossedPlane = capture.prevHeight > 0 && height <= 0 && descent > 0
  capture.prevHeight = height
  let { stage, cinchRatio, netCenterOffset } = net
  if (stage === 'STANDBY' && descent > 0 && baseHeight < 300 && Math.hypot(position.x, position.y) < 60) {
    stage = 'TRACKING'
  }
  if (stage !== 'STANDBY') {
    const tracking = V.clampMagnitude({ ...position, z: 0 }, NET_GANTRY.maxTrackingOffset)
    const alpha = -Math.expm1(-dt / 0.35)
    netCenterOffset = {
      x: netCenterOffset.x + (tracking.x - netCenterOffset.x) * alpha,
      y: netCenterOffset.y + (tracking.y - netCenterOffset.y) * alpha,
    }
    const radialOffset = Math.hypot(position.x, position.y)
    const horizontalSpeed = Math.hypot(velocity.x, velocity.y)
    const aligned = radialOffset <= 8 && horizontalSpeed <= 5 && axis.z >= Math.cos(12 * DEG)
    if (stage === 'TRACKING' && aligned && descent > 0 && descent < 18
      && (height <= 26 || 2 * height / (descent + 3) <= NET_GANTRY.cinchTimeS + 0.8)) {
      stage = 'CINCHING'
    }
    if (stage === 'CINCHING') {
      cinchRatio = Math.min(1, cinchRatio + dt / NET_GANTRY.cinchTimeS)
      if (cinchRatio >= 1 - 1e-12) {
        stage = 'TENSIONED'
        cinchRatio = 1
      }
    }
    capture.mechanism = { ...net, stage, cinchRatio, netCenterOffset }
  }
  if (!crossedPlane) return

  const pivot = { x: position.x + hookHeight * axis.x, y: position.y + hookHeight * axis.y }
  const offset = { x: pivot.x - netCenterOffset.x, y: pivot.y - netCenterOffset.y }
  const horizontalSpeed = Math.hypot(velocity.x, velocity.y)
  const tilt = Math.atan2(Math.hypot(axis.x, axis.y), axis.z)
  capture.contact = {
    pivot, offset, targetMiss: Math.hypot(position.x, position.y),
    verticalSpeed: velocity.z, horizontalSpeed, tilt, propellantRemaining: sample.propellantRemaining,
  }
  // 以四个承力凹槽量到对应井字交点。名义触网面处，凹槽必须落在主绳半径内。
  const lateral = V.cross(axis, belly)
  const hookComponent = hookSpan / (2 * Math.SQRT2)
  const halfOpening = NET_GANTRY.cinchedBoxSize / 2
  const pivotHeight = height + hookHeight * (axis.z - 1)
  const locked = sample.hookDeployRatio === 1 && cinchRatio === 1 && sample.propellantRemaining > 0
    && [V.add(lateral, belly), V.sub(lateral, belly)].every(diagonal => [-1, 1].every(sign => {
      const hook = V.scale(diagonal, sign * hookComponent)
      return Math.hypot(
        offset.x + hook.x - Math.sign(hook.x) * halfOpening,
        offset.y + hook.y - Math.sign(hook.y) * halfOpening,
        pivotHeight + hook.z,
      ) <= NET_GANTRY.mainRopeRadius
    }))
  const soft = locked && descent <= 2.5 && horizontalSpeed <= 1.2
  const hard = locked && descent <= 4.5 && horizontalSpeed <= 2.2
  capture.verdict = capture.pendingVerdict = soft ? 'CAUGHT' : hard ? 'HARD_CATCH' : 'MISSED_ARMS'
  if (!hard) {
    capture.mechanism = { ...capture.mechanism, stage: 'FAILED' }
    return
  }

  const pendulumPitch = Math.atan2(axis.x, axis.z)
  const pendulumRoll = Math.asin(axis.y)
  const cosRoll = Math.cos(pendulumRoll)
  // 保持锁扣瞬间箭底的横速；此后两轴围绕固定挂钩支点衰减。
  capture.dropSpeed = descent
  capture.rollSpeed = -velocity.y / (hookHeight * cosRoll)
  capture.pitchSpeed = (-velocity.x / hookHeight + Math.sin(pendulumPitch) * Math.sin(pendulumRoll) * capture.rollSpeed)
    / (Math.cos(pendulumPitch) * cosRoll)
  capture.swingAtContact = { pitch: pendulumPitch, roll: pendulumRoll,
    pitchSpeed: capture.pitchSpeed, rollSpeed: capture.rollSpeed }
  capture.mechanism = {
    ...capture.mechanism,
    stage: 'DAMPING',
    hookEngaged: true,
    tensionRatio: clamp(2 * DROP_DAMPING * DROP_OMEGA * descent / G0, 0, 1.5),
    pendulumPitch,
    pendulumRoll,
  }
}

export function takePendingNetVerdict(capture: NetCatchState): CatchVerdict | null {
  const verdict = capture.pendingVerdict
  capture.pendingVerdict = null
  return verdict
}
