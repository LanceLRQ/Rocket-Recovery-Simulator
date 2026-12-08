/** 新格伦终端制导：船舷侧三机减速、单机低空悬停并边缓降边侧移进甲板、对中触地（docs/16 §3）。 */
import type { DerivedState, GuidanceCommand, HoverLandingStage, VehicleState } from '@/types'
import { DEG, V, clamp } from '@/core/math'
import { surfaceElevationOf } from '@/core/sites'
import { engineThrust, vehicleSpec } from '@/vehicle/spec'
import { attitudeFromEnuThrustDirection, type GuidanceContext } from './predictor'

// Jacklyn 沿东西向（ENU X）长 115.9 m，沿南北向（ENU Y）宽 45.72 m（半宽 22.86 m）。
// 安全偏置点设在船舷南侧 48 m 开阔海面上空（距船舷约 25 m），避开船艏桥楼与船艉 ROV 舱。
export const OFF_BARGE_AIMPOINT = { x: 0, y: -48, z: 0 } as const
const HOVER_HEIGHT = 42
const TRANSFER_END_HEIGHT = 18
const LOW_STAGE_DECEL = 6
const APPROACH_TILT = 18 * DEG
const HOVER_TILT = 11 * DEG
const TRANSFER_DURATION = 13
const DESCENT_FUEL_RESERVE = 4_800

interface HoverLandingSnapshot {
  stage: HoverLandingStage
  transferStart: number | null
  reserveDescent: boolean
}

export function createHoverLandingGuidance(ctx: GuidanceContext) {
  const spec = vehicleSpec(ctx.config.vehicle)
  const { landingHigh, landingLow } = spec.engineUsage
  const surfaceElevation = surfaceElevationOf(ctx.targetSite)
  const switchSpeed = ctx.config.catchSwitchSpeed
  let stage: HoverLandingStage = 'APPROACH_3ENG'
  let transferStart: number | null = null
  let reserveDescent = false

  const thrustAt = (altitude: number) => engineThrust(spec, ctx.env.atmosphere(altitude).pressure, ctx.config.thrustScale)
  const lowDecel = (mass: number) => Math.min(LOW_STAGE_DECEL,
    landingLow * thrustAt(surfaceElevation + HOVER_HEIGHT) * Math.cos(HOVER_TILT) / mass
    - ctx.env.gravityMagnitude(surfaceElevation + HOVER_HEIGHT))

  function ignitionAltitude(derived: DerivedState): number {
    const descent = -derived.verticalSpeed
    const decel = lowDecel(derived.mass)
    if (descent <= 0 || decel <= 0) return NaN

    // 从悬停面反推 h(v)，先积分单机段，再以三机竖直推力积分到当前下降速度。
    // 反解时保持当前质量，预留倾转与点火建压所需的高度。
    const lead = spec.engine.ignitionDelay + 0.25
    const g = ctx.env.gravityMagnitude(derived.altitude)
    const speedAtThrust = descent + g * lead
    const lowSpeed = Math.min(switchSpeed, speedAtThrust)
    let height = HOVER_HEIGHT + lowSpeed ** 2 / (2 * decel)
    for (let speed = lowSpeed; speed < speedAtThrust;) {
      const next = Math.min(speed + 10, speedAtThrust)
      const altitude = surfaceElevation + height
      const highDecel = 0.88 * landingHigh * thrustAt(altitude) * Math.cos(APPROACH_TILT) / derived.mass
        - ctx.env.gravityMagnitude(altitude) + 0.75 * ctx.env.dragAcceleration(altitude, (speed + next) / 2, derived.mass)
      if (highDecel <= 0) return NaN
      height += (next ** 2 - speed ** 2) / (2 * highDecel)
      speed = next
    }
    return height + lead * (descent + 0.5 * g * lead)
  }

  function ignitionMargin(derived: DerivedState): number {
    const deficit = ignitionAltitude(derived) - derived.terminalHeight
    return Math.sign(deficit) * Math.sqrt(2 * LOW_STAGE_DECEL * Math.abs(deficit))
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const h = Math.max(0, derived.terminalHeight)
    const { x, y } = derived.enuPosition
    const v = derived.enuVelocity
    const horizontalVelocity = V.create(v.x, v.y, 0)
    const horizontalSpeed = V.length(horizontalVelocity)
    const descent = Math.max(0, -derived.verticalSpeed)
    const deckError = Math.hypot(x, y)
    const offsetError = Math.hypot(x - OFF_BARGE_AIMPOINT.x, y - OFF_BARGE_AIMPOINT.y)
    const mass = derived.mass
    const g = ctx.env.gravityMagnitude(derived.altitude)
    const thrust = thrustAt(derived.altitude)
    const decel = Math.max(0.1, lowDecel(mass))
    const switchHeight = HOVER_HEIGHT + switchSpeed ** 2 / (2 * decel)
    const singleEngineCanBrake = h > HOVER_HEIGHT && descent ** 2 <= 2 * decel * (h - HOVER_HEIGHT)
    if (stage === 'APPROACH_3ENG' && (descent <= switchSpeed || (h <= switchHeight && singleEngineCanBrake))) {
      stage = 'HOVER_TRANSLATE'
    }
    if (stage === 'HOVER_TRANSLATE' && h <= HOVER_HEIGHT + 5) {
      if (transferStart === null && offsetError < 10 && horizontalSpeed < 3.2 && Math.abs(v.z) < 3.5) transferStart = state.t
      const aligned = transferStart !== null && deckError < 2.5 && horizontalSpeed < 0.8 && h <= TRANSFER_END_HEIGHT + 6 && Math.abs(v.z) < 4
      reserveDescent = state.mProp <= DESCENT_FUEL_RESERVE
      if (aligned || reserveDescent) stage = 'FINAL_DESCENT'
    }

    const high = stage === 'APPROACH_3ENG'
    const final = stage === 'FINAL_DESCENT'
    const engineCount = high ? landingHigh : landingLow
    const maxAccel = engineCount * thrust / mass
    const speed = V.length(v)
    const dragUp = speed > 0 ? ctx.env.dragAcceleration(derived.altitude, speed, mass) * (-v.z / speed) : 0

    const progress = transferStart === null ? 0 : clamp((state.t - transferStart) / TRANSFER_DURATION, 0, 1)
    // 五次曲线在两端速度与加速度均为零：先在船舷外短暂停稳，再边缓降边平滑滑入甲板中心。
    const blend = progress ** 3 * (10 + progress * (-15 + 6 * progress))
    const blendRate = 30 * (progress * (1 - progress)) ** 2 / TRANSFER_DURATION
    const ahead = clamp(progress + Math.min(progress, 1.4 / TRANSFER_DURATION), 0, 1)
    const aheadAccel = 60 * ahead * (1 - ahead) * (1 - 2 * ahead) / TRANSFER_DURATION ** 2
    const refAccel = 60 * progress * (1 - progress) * (1 - 2 * progress) / TRANSFER_DURATION ** 2

    const targetHeight = final ? 0 : HOVER_HEIGHT + (TRANSFER_END_HEIGHT - HOVER_HEIGHT) * blend
    const targetVz = transferStart === null || final ? 0 : (TRANSFER_END_HEIGHT - HOVER_HEIGHT) * blendRate
    // 三机跟踪切换速度的能量剖面；单机悬停段随侧移从 42 m 平滑缓降至 18 m；终段最后三米收至 1.2 m/s。
    const captureSpeedLimit = Math.max(12, Math.sqrt(2 * decel * Math.max(h - HOVER_HEIGHT, 0)) - 8)
    const verticalSpeedCmd = final ? -Math.min(4.5, 1.2 + 0.32 * Math.max(h - 3, 0))
      : clamp(targetVz + 0.52 * (targetHeight - h), -captureSpeedLimit, 3)
    const verticalRequest = g - dragUp + (high
      ? (descent ** 2 - switchSpeed ** 2) / (2 * Math.max(h - switchHeight, 1))
      : 1.55 * (verticalSpeedCmd - v.z))

    const aimX = final ? 0 : OFF_BARGE_AIMPOINT.x * (1 - blend)
    const aimY = final ? 0 : OFF_BARGE_AIMPOINT.y * (1 - blend)
    const aimVelocityX = final ? 0 : -OFF_BARGE_AIMPOINT.x * blendRate
    const aimVelocityY = final ? 0 : -OFF_BARGE_AIMPOINT.y * blendRate
    const aimAccelX = final ? 0 : -OFF_BARGE_AIMPOINT.x * aheadAccel
    const aimAccelY = final ? 0 : -OFF_BARGE_AIMPOINT.y * aheadAccel
    const tilt = high ? APPROACH_TILT : final ? Math.min(6, h / 2) * DEG : HOVER_TILT
    const capturingOffset = !high && !final && transferStart === null
    const positionGain = high ? 0.3 : capturingOffset ? 0.16 : 0.18
    const lookahead = capturingOffset ? 2 : 0
    // 接近船舷点之前按单机可用侧向制动量限速，避免带着过大的水平动量切入悬停。
    const captureSpeed = Math.sqrt(2 * 1.2 * offsetError)
    const lateralSpeedLimit = high ? Math.min(30, captureSpeed) : capturingOffset ? Math.min(35, captureSpeed) : 12
    const lateralSpeedCmd = V.clampMagnitude(V.create(
      aimVelocityX + positionGain * (aimX - x - lookahead * v.x),
      aimVelocityY + positionGain * (aimY - y - lookahead * v.y),
      0,
    ), lateralSpeedLimit)
    const lateralRequest = V.scale(V.sub(lateralSpeedCmd, horizontalVelocity), high ? 0.85 : final ? 0.65 : 0.58)
    lateralRequest.x += aimAccelX
    lateralRequest.y += aimAccelY
    if (!high && derived.targetEnuFrame) {
      // 单机倾转存在响应时间。提前给出平移加速度前馈，用当前倾斜产生的水平推力阻尼超调。
      const { nose } = derived.targetEnuFrame
      const refAccelX = final ? 0 : -OFF_BARGE_AIMPOINT.x * refAccel
      const refAccelY = final ? 0 : -OFF_BARGE_AIMPOINT.y * refAccel
      lateralRequest.x += 0.65 * (refAccelX - g * nose.x)
      lateralRequest.y += 0.65 * (refAccelY - g * nose.y)
    }
    const minAccel = maxAccel * ctx.config.throttleMin
    const vertical = clamp(verticalRequest, minAccel, maxAccel)
    const lateralCap = Math.min(vertical * Math.tan(tilt), Math.sqrt(Math.max(0, maxAccel ** 2 - vertical ** 2)))
    const lateral = V.clampMagnitude(lateralRequest, lateralCap)
    const aCmd = V.create(lateral.x, lateral.y, vertical)
    const saturated: string[] = []
    if (verticalRequest > maxAccel) saturated.push('throttle_max')
    if (verticalRequest < minAccel) saturated.push('throttle_min')
    if (V.length(lateralRequest) > lateralCap) saturated.push('lateral_authority')

    const offset = Math.hypot(aimX, aimY).toFixed(1)
    const miss = deckError.toFixed(1)
    const [reason, reasonEn] = high
      ? ['三机减速，瞄准船舷南侧安全点（48 m）', 'Off-barge beam aimpoint (48 m south), three-engine braking']
      : final
        ? reserveDescent ? ['推进剂到达缓降储备，开始垂直缓降', 'Descent reserve reached, starting final descent']
          : ['甲板对准 → FINAL_DESCENT，垂直扶正触地', 'Deck aligned → FINAL_DESCENT, vertical upright touchdown']
        : transferStart === null
          ? ['3→1 切单机 → HOVER_TRANSLATE，捕获船舷悬停点', '3→1 engine downshift → HOVER_TRANSLATE, acquiring the beam-side hover point']
          : [`单机悬停侧移进船，目标偏置 ${offset} m，距船心 ${miss} m`,
            `Single-engine hover slide onto deck, aim offset ${offset} m, deck center ${miss} m away`]

    return {
      phase: state.phase,
      aCmd,
      qCmd: attitudeFromEnuThrustDirection(V.normalize(aCmd), ctx.targetSite, state.t, ctx.frames),
      engineCount,
      throttle: clamp(V.length(aCmd) / maxAccel, ctx.config.throttleMin, 1),
      debug: {
        hoverLandingStage: stage, hoverLandingAimpoint: { x: aimX, y: aimY },
        tGo: NaN, zem: NaN, zev: NaN, ignitionMargin: NaN, ignitionAltitude: NaN,
        impactPointError: NaN, saturated, iterations: 0, reason, reasonEn,
      },
    }
  }

  return {
    compute, ignitionAltitude, ignitionMargin,
    exportSnapshot: (): HoverLandingSnapshot => ({ stage, transferStart, reserveDescent }),
    restoreSnapshot(snap: HoverLandingSnapshot) {
      ;({ stage, transferStart, reserveDescent } = snap)
    },
  }
}
