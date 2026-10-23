/** 飞船真实三台机五次翻转；三自由度点火高度预报与单台捕获闭环。 */
import type { DerivedState, GuidanceCommand, Quat, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import { EARTH, G0, TIMING } from '@/core/constants'
import { engineThrust, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'
import { starshipAero } from '@/vehicle/aeroModel'
import { createEngineState, updateEngine } from '@/vehicle/engine'
import { createCatchBurnGuidance } from './catchLanding'
import type { GuidanceContext } from './predictor'

export const FLIP_DURATION = 5
const SINGLE_DECEL = 2
const LATERAL_VELOCITY_GAIN = .3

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
 * ECI RK2预报翻转与单台刹车；点火使用真实作动器，积分步不能跨越切台事件。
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
    // 同一次高度求解只平移初始位置，翻转姿态与候选高度无关。
    const attitudes = new Map<number, Quat>()
    const flaps = derived.flapAngles ?? [Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4]
    const evaluate = (r: Vec3, v: Vec3, elapsed: number, mass: number, count: number, throttle: number) => {
      const h = altitudeOf(r), atmosphere = ctx.env.atmosphere(Math.max(0, h))
      const wind = frames.enuVectorToEci(ctx.env.wind(Math.max(0, h)), ctx.targetSite, state.t + elapsed)
      const air = airVelocity(r, v, wind), speed = V.length(air)
      const attitudeTime = Math.min(elapsed, duration)
      let q = attitudes.get(attitudeTime)
      if (!q) { q = quinticFlip(q0, up, attitudeTime, duration).q; attitudes.set(attitudeTime, q) }
      const thrustPerEngine = engineThrust(spec, atmosphere.pressure, ctx.config.thrustScale)
      const thrust = count * thrustPerEngine * throttle
      const bodyAir = Q.rotateInverse(q, air)
      const aero = starshipAero(spec, bodyAir, speed / atmosphere.speedOfSound,
        .5 * atmosphere.density * speed * speed, derived.comOffset, flaps).forceBody
      return { acceleration: V.add(gravity(r, ctx.config.j2Enabled),
        V.scale(Q.rotate(q, V.add(aero, { x: thrust, y: 0, z: 0 })), 1 / mass)),
        flow: thrust / (spec.engine.ispSeaLevel * G0) }
    }
    let aimOffset = V.zero()
    const predict = (altitude: number) => {
      let r = V.add(state.r, V.scale(up, altitude - initialAltitude)), v = state.v, mass = derived.mass
      const initialR = r
      const inertMass = derived.mass - state.mProp
      let h = altitude, descent = -V.dot(V.sub(v, V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, r)), V.normalize(r))
      let engine = createEngineState()
      for (let t = 0; t < 120;) {
        if (mass <= inertMass) return NaN
        const flipping = t < duration
        let dt = Math.min(engine.throttleActual < ctx.config.throttleMin ? TIMING.physicsDt : .25,
          flipping ? duration - t : t < duration + 1 ? .02 : .25)
        const perEngine = engineThrust(spec, ctx.env.atmosphere(Math.max(0, h)).pressure, ctx.config.thrustScale)
        engine = updateEngine(engine, { engineCount: flipping ? 3 : 1,
          throttle: flipping ? ctx.config.throttleMin : mass * (ctx.env.gravityMagnitude(h) + SINGLE_DECEL) / perEngine,
          gimbalPitch: 0, gimbalYaw: 0 }, dt, spec, ctx.config.throttleMin)
        const first = evaluate(r, v, t, mass, engine.enginesFiring, engine.throttleActual)
        dt = Math.min(dt, (mass - inertMass) / first.flow)
        const middleV = V.add(v, V.scale(first.acceleration, dt / 2))
        const middle = evaluate(V.add(r, V.scale(v, dt / 2)), middleV, t + dt / 2,
          mass - first.flow * dt / 2, engine.enginesFiring, engine.throttleActual)
        if (middle.flow * dt > mass - inertMass) return NaN
        const nextR = V.add(r, V.scale(middleV, dt)), nextV = V.add(v, V.scale(middle.acceleration, dt))
        const nextH = altitudeOf(nextR), nextDescent = -V.dot(V.sub(nextV,
          V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, nextR)), V.normalize(nextR))
        if (flipping && t + dt >= duration) {
          // 在地固系累计翻转侧移，再按横速环的衰减时间估计制动位移；这是瞄准前馈，非捕获可达证明。
          const transported = Q.rotate(Q.fromAxisAngle(V.create(0, 0, 1), EARTH.rotationRate * duration), initialR)
          const groundVelocity = V.sub(nextV, V.cross(V.create(0, 0, EARTH.rotationRate), nextR))
          const displacement = frames.eciVectorToEnu(V.add(V.sub(nextR, transported),
            V.scale(groundVelocity, 1 / LATERAL_VELOCITY_GAIN)), ctx.targetSite, state.t + duration)
          aimOffset = V.create(-displacement.x, -displacement.y, 0)
        }
        if (t + dt >= duration && nextDescent <= 1) {
          const f = clamp((descent - 1) / (descent - nextDescent), 0, 1)
          return h + f * (nextH - h) - targetAltitude
        }
        r = nextR; v = nextV; mass -= middle.flow * dt; h = nextH; descent = nextDescent; t += dt
      }
      return NaN
    }
    let low: number = targetAltitude, high = Math.max(3000, initialAltitude), residual = NaN
    let altitude = clamp(initialAltitude, low, high), iterations = 0
    for (; iterations < 14; iterations++) {
      residual = predict(altitude)
      if (!Number.isFinite(residual) || Math.abs(residual) < .2 || iterations === 13) break
      if (residual > 0) high = altitude
      else low = altitude
      // 平移初高对末高的导数接近1；保留括区回退，避免每周期重复积分十余次。
      const corrected = altitude - residual
      altitude = corrected > low && corrected < high ? corrected : (low + high) / 2
    }
    if (!Number.isFinite(residual) || Math.abs(residual) >= .2) { altitude = NaN; aimOffset = V.zero() }
    return { altitude, duration, residual, aimOffset, iterations: iterations + 1, elapsedMs: performance.now() - start }
  }
}

export function createLandingFlip(ctx: GuidanceContext) {
  const solve = createFlipAltitudeSolver(ctx)
  let prediction = { altitude: 1000, duration: FLIP_DURATION, residual: NaN, aimOffset: V.zero(), iterations: 0, elapsedMs: 0 }
  let nextSolve = -Infinity, started = NaN, q0: Quat | undefined, up: Vec3 | undefined
  const catchBurn = createCatchBurnGuidance(ctx, { finalDecel: SINGLE_DECEL, lowMaxTilt: 30 * DEG,
    // 尾部TVC先产生反向侧力，横向外环须慢于姿态环，避免末段小误差振荡。
    lateralPositionGain: .3, lateralVelocityGain: LATERAL_VELOCITY_GAIN, lateralCapture: true,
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
  return { compute, updateAltitude, altitude: () => prediction.altitude, aimOffset: () => prediction.aimOffset }
}
