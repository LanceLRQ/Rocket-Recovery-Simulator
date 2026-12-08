import { DEG, V, clamp } from '@/core/math'
import type { DerivedState, GuidanceCommand, VehicleState } from '@/types'
import { engineThrust, vehicleSpec } from '@/vehicle/spec'
import { attitudeFromEnuThrustDirection, type GuidanceContext } from './predictor'

const TOUCHDOWN_SPEED = 1.8
const TERMINAL_DECEL = 2
const APPROACH_DECEL = 5.4
const PROFILE_BLEND_HEIGHT = 75
const MAX_TILT = 14 * DEG

/** 单机连续减速，按剩余高度跟踪下降率，同时收敛水平位置与速度。 */
export function createSuborbitalLanding(ctx: GuidanceContext) {
  const spec = vehicleSpec(ctx.config.vehicle)

  function ignitionAltitude(derived: DerivedState): number {
    const speed = -derived.verticalSpeed
    // 进入稠密大气后再估算停车距离，高空自由落体速度会先由减速板消除。
    if (speed <= 0 || derived.terminalHeight > 6000) return NaN
    const { altitude, mass } = derived
    const thrust = engineThrust(spec, ctx.env.atmosphere(altitude).pressure, ctx.config.thrustScale)
    const availableDecel = thrust * Math.cos(MAX_TILT) / mass - ctx.env.gravityMagnitude(altitude)
    if (availableDecel <= 0) return NaN
    // 留出发动机建立推力、姿态对中和末端缓降的距离。
    const decel = Math.min(APPROACH_DECEL, availableDecel * 0.7)
    const delay = spec.engine.ignitionDelay + spec.engine.throttleTau
    return Math.max(1000, speed * delay + (speed ** 2 - TOUCHDOWN_SPEED ** 2) / (2 * decel) + PROFILE_BLEND_HEIGHT)
  }

  function ignitionMargin(derived: DerivedState): number {
    return (ignitionAltitude(derived) - derived.terminalHeight) * APPROACH_DECEL / Math.max(1, -derived.verticalSpeed)
  }

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const { enuPosition: r, enuVelocity: v, altitude, mass, verticalSpeed } = derived
    const height = Math.max(0, derived.terminalHeight)
    const blend = height / (height + PROFILE_BLEND_HEIGHT)
    const decelRange = APPROACH_DECEL - TERMINAL_DECEL
    const targetSpeed = Math.sqrt(TOUCHDOWN_SPEED ** 2 + 2 * height * (TERMINAL_DECEL + decelRange * blend))
    const profileDecel = TERMINAL_DECEL + decelRange * blend * (2 - blend)
    const gravity = ctx.env.gravityMagnitude(altitude)
    const air = V.sub(v, ctx.env.wind(altitude))
    const airSpeed = V.length(air)
    const drag = airSpeed > 0 ? ctx.env.dragAcceleration(altitude, airSpeed, mass, 1) * (-air.z / airSpeed) : 0
    const thrust = engineThrust(spec, ctx.env.atmosphere(altitude).pressure, ctx.config.thrustScale)
    const desiredUp = gravity - drag + profileDecel * Math.max(0, -verticalSpeed / targetSpeed)
      + 1.6 * (-targetSpeed - verticalSpeed)
    const up = Math.max(desiredUp, thrust * ctx.config.throttleMin / mass * Math.cos(MAX_TILT))
    const lateral = V.clampMagnitude(V.create(-0.24 * r.x - 0.98 * v.x, -0.24 * r.y - 0.98 * v.y), up * Math.tan(MAX_TILT))
    const aCmd = V.create(lateral.x, lateral.y, up)
    const throttle = clamp(V.length(aCmd) * mass / thrust, ctx.config.throttleMin, 1)
    const speedText = targetSpeed.toFixed(1)
    return {
      phase: state.phase,
      aCmd,
      qCmd: attitudeFromEnuThrustDirection(aCmd, ctx.targetSite, state.t, ctx.frames),
      engineCount: spec.engineUsage.landingLow,
      throttle,
      debug: {
        tGo: 2 * height / (targetSpeed + TOUCHDOWN_SPEED),
        zem: Math.hypot(r.x, r.y), zev: Math.hypot(v.x, v.y),
        ignitionMargin: NaN, ignitionAltitude: NaN, impactPointError: Math.hypot(r.x, r.y),
        saturated: throttle === 1 ? ['throttle_max'] : throttle === ctx.config.throttleMin ? ['throttle_min'] : [],
        iterations: 0,
        reason: `单机连续减速对中，目标下沉率 ${speedText} m/s`,
        reasonEn: `Single-engine deceleration to pad center, target descent rate ${speedText} m/s`,
      },
    }
  }

  return { compute, ignitionAltitude, ignitionMargin }
}
