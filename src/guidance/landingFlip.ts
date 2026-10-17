/** 飞船真实三台机五次翻转；三自由度点火高度预报与单台捕获闭环。 */
import type { DerivedState, GuidanceCommand, Quat, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import { EARTH, G0 } from '@/core/constants'
import { engineThrust, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'
import { starshipAero } from '@/vehicle/aeroModel'
import { createCatchBurnGuidance } from './catchLanding'
import type { GuidanceContext } from './predictor'

export const FLIP_DURATION = 5
const SINGLE_DECEL = 2

/** 固定ECI轴最短旋转；解析导数均在ECI系，鼻向/滚转沿同一旋转连续运输。 */
export function quinticFlip(q0: Quat, up: Vec3, elapsed: number, duration = FLIP_DURATION) {
  const delta = Q.fromVectors(Q.rotate(q0, { x: 1, y: 0, z: 0 }), up)
  const angle = Q.angle(delta), axis = V.normalize({ x: delta.x, y: delta.y, z: delta.z })
  const u = clamp(elapsed / duration, 0, 1)
  const f = u ** 3 * (10 - 15 * u + 6 * u * u)
  const df = 30 * u * u * (1 - u) ** 2 / duration
  const ddf = 60 * u * (1 - u) * (1 - 2 * u) / duration ** 2
  return { q: Q.multiply(Q.fromAxisAngle(axis, angle * f), q0),
    omegaEci: V.scale(axis, angle * df), alphaEci: V.scale(axis, angle * ddf) }
}

export function canSwitchToSingle(elapsed: number, duration: number, error: number, verticalSpeed: number, switchSpeed: number) {
  return elapsed >= duration && error < 5 * DEG && verticalSpeed <= 0 && -verticalSpeed < switchSpeed
}

/** R4候选按三台TVC峰值权能估算时长；尚未覆盖作动器速率/延迟，不作为默认剖面。 */
export function solveFlipDuration(q0: Quat, up: Vec3, derived: DerivedState, spec: VehicleSpec, throttle: number, thrustScale: number) {
  const angle = V.angleBetween(Q.rotate(q0, { x: 1, y: 0, z: 0 }), up)
  const authority = 3 * spec.engine.thrustSeaLevel * throttle * thrustScale * Math.sin(spec.engine.gimbalMax) *
    derived.comOffset / Math.max(derived.inertia.y, derived.inertia.z)
  // 五次旋转 max|f''|=10/√3；不把襟翼/RCS余量算进TVC约束。
  return Math.min(FLIP_DURATION, Math.sqrt((10 / Math.sqrt(3)) * angle / (.85 * authority)))
}

/**
 * 每次完整求解均以2s ECI RK2重跑三自由度翻转、点火与单台刹车；不使用高度查表。
 * 以预测下降率1m/s时的高度相对捕获面作竖直残差；尚不保证横向捕获可达。
 */
export function createFlipAltitudeSolver(ctx: GuidanceContext, solveDuration = false) {
  const spec = vehicleSpec(ctx.config.vehicle), frames = ctx.frames
  if (!frames.altitudeOf || !frames.gravityAcceleration || !frames.airRelativeVelocity || !frames.localUp)
    throw new Error('翻转预测需要精确ECI环境能力')
  const altitudeOf = frames.altitudeOf, gravity = frames.gravityAcceleration, airVelocity = frames.airRelativeVelocity
  return (state: VehicleState, derived: DerivedState, requestedDuration = FLIP_DURATION) => {
    const start = performance.now(), up = frames.localUp!(state.r)
    const duration = solveDuration ? solveFlipDuration(state.q, up, derived, spec, ctx.config.throttleMin, ctx.config.thrustScale) : requestedDuration
    const initialAltitude = altitudeOf(state.r), targetAltitude = ctx.targetSite.elevation
    const q0 = state.q
    const flaps = derived.flapAngles ?? [Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4]
    const evaluate = (r: Vec3, v: Vec3, elapsed: number, mass: number) => {
      const h = altitudeOf(r), atmosphere = ctx.env.atmosphere(Math.max(0, h))
      const wind = frames.enuVectorToEci(ctx.env.wind(Math.max(0, h)), ctx.targetSite, state.t + elapsed)
      const air = airVelocity(r, v, wind), speed = V.length(air)
      const q = quinticFlip(q0, up, elapsed, duration).q
      const thrustPerEngine = engineThrust(spec, atmosphere.pressure, ctx.config.thrustScale)
      const flipping = elapsed < duration
      // 末段参考减速度与复用的捕获律一致，保留单台机真实推力上限和质量消耗。
      const thrust = flipping ? 3 * thrustPerEngine * ctx.config.throttleMin * Math.min(1, elapsed / spec.engine.ignitionDelay)
        : Math.min(thrustPerEngine, mass * (ctx.env.gravityMagnitude(h) + SINGLE_DECEL))
      const bodyAir = Q.rotateInverse(q, air)
      const aero = starshipAero(spec, bodyAir, speed / atmosphere.speedOfSound,
        .5 * atmosphere.density * speed * speed, derived.comOffset, flaps).forceBody
      return { acceleration: V.add(gravity(r, ctx.config.j2Enabled),
        V.scale(Q.rotate(q, V.add(aero, { x: thrust, y: 0, z: 0 })), 1 / mass)),
        flow: thrust / (spec.engine.ispSeaLevel * G0) }
    }
    const predict = (altitude: number) => {
      let r = V.add(state.r, V.scale(up, altitude - initialAltitude)), v = state.v, mass = derived.mass
      let h = altitude, descent = -V.dot(V.sub(v, V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, r)), V.normalize(r))
      for (let t = 0; t < 120; t += 2) {
        const first = evaluate(r, v, t, mass)
        const middleV = V.add(v, V.scale(first.acceleration, 1))
        const middle = evaluate(V.add(r, V.scale(v, 1)), middleV, t + 1, mass - first.flow)
        const nextR = V.add(r, V.scale(middleV, 2)), nextV = V.add(v, V.scale(middle.acceleration, 2))
        const nextH = altitudeOf(nextR), nextDescent = -V.dot(V.sub(nextV,
          V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, nextR)), V.normalize(nextR))
        if (t + 2 >= duration && nextDescent <= 1) {
          const f = clamp((descent - 1) / (descent - nextDescent), 0, 1)
          return h + f * (nextH - h) - targetAltitude
        }
        r = nextR; v = nextV; mass -= middle.flow * 2; h = nextH; descent = nextDescent
      }
      return h - targetAltitude
    }
    let low: number = targetAltitude, high = Math.max(3000, initialAltitude), residual = NaN, altitude = low, iterations = 0
    for (; iterations < 14; iterations++) {
      altitude = (low + high) / 2
      residual = predict(altitude)
      if (Math.abs(residual) < .2) break
      if (residual > 0) high = altitude
      else low = altitude
    }
    return { altitude, duration, residual, iterations: iterations + 1, elapsedMs: performance.now() - start }
  }
}

export function createLandingFlip(ctx: GuidanceContext) {
  const solve = createFlipAltitudeSolver(ctx)
  let prediction = { altitude: 1000, duration: FLIP_DURATION, residual: NaN, iterations: 0, elapsedMs: 0 }
  let nextSolve = -Infinity, started = NaN, q0: Quat | undefined, up: Vec3 | undefined
  const catchBurn = createCatchBurnGuidance(ctx, { finalDecel: SINGLE_DECEL, lowMaxTilt: 30 * DEG,
    lateralPositionGain: .3, lateralVelocityGain: .6, lateralCapture: true,
    allowLowStage: (s, d) => canSwitchToSingle(s.t - started, prediction.duration,
      Q.angle(Q.error(s.q, quinticFlip(q0!, up!, prediction.duration, prediction.duration).q)), d.verticalSpeed, ctx.config.catchSwitchSpeed) })
  function updateAltitude(state: VehicleState, derived: DerivedState) {
    if (derived.altitude < 2500 && state.t >= nextSolve) {
      prediction = solve(state, derived)
      nextSolve = state.t + 1
    }
    return prediction
  }
  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    if (!q0) { q0 = state.q; up = ctx.frames.localUp!(state.r); started = state.t }
    const elapsed = state.t - started
    const profile = quinticFlip(q0, up!, elapsed, prediction.duration)
    if (elapsed < prediction.duration) {
      return { phase: state.phase, qCmd: profile.q, omegaCmdEci: profile.omegaEci,
        alphaCmdEci: profile.alphaEci, aCmd: V.zero(), engineCount: 3, throttle: ctx.config.throttleMin,
        debug: { tGo: prediction.duration - elapsed, zem: NaN, zev: NaN,
          ignitionAltitude: prediction.altitude, ignitionMargin: NaN, impactPointError: NaN,
          saturated: [], iterations: prediction.iterations, flipPrediction: prediction, reason: '三台海平面发动机五次翻转' } }
    }
    const cmd = catchBurn.compute(state, derived)
    // 以翻转终姿态运输到推力方向，防止通用fromVectors参考带来额外滚转。
    const thrustDirection = Q.rotate(cmd.qCmd, { x: 1, y: 0, z: 0 })
    const finalQ = quinticFlip(q0, up!, prediction.duration, prediction.duration).q
    return { ...cmd, qCmd: Q.multiply(Q.fromVectors(up!, thrustDirection), finalQ),
      debug: { ...cmd.debug, flipPrediction: prediction } }
  }
  return { compute, updateAltitude, altitude: () => prediction.altitude }
}
