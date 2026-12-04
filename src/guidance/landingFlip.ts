/** 飞船真实三台机五次翻转；三自由度点火高度预报与单台捕获闭环。 */
import type { DerivedState, GuidanceCommand, Quat, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import { EARTH, G0, TIMING } from '@/core/constants'
import { engineThrust, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'
import { prepareStarshipFlapNormals, starshipAeroForceBodyPrecomputed } from '@/vehicle/aeroModel'
import { createEngineState, updateEngine } from '@/vehicle/engine'
import { createCatchBurnGuidance } from './catchLanding'
import { PREDICTION_TIME_EPSILON } from './entryPredictor'
import type { GuidanceContext } from './predictor'

export const FLIP_DURATION = 5
const SINGLE_DECEL = 2
const LATERAL_VELOCITY_GAIN = .3

function flipRotation(q0: Quat, up: Vec3) {
  const delta = Q.fromVectors(Q.rotate(q0, { x: 1, y: 0, z: 0 }), up)
  return { angle: Q.angle(delta), axis: V.normalize(delta) }
}

function flipAttitude(q0: Quat, axis: Vec3, angle: number, u: number) {
  const f = u ** 3 * (10 - 15 * u + 6 * u * u)
  return Q.multiply(Q.fromAxisAngle(axis, angle * f), q0)
}

/** 固定ECI轴最短旋转；解析导数均在ECI系，鼻向/滚转沿同一旋转连续运输。 */
export function quinticFlip(q0: Quat, up: Vec3, elapsed: number, duration = FLIP_DURATION) {
  const { angle, axis } = flipRotation(q0, up)
  return flipProfile(q0, axis, angle, elapsed, duration)
}

function flipProfile(q0: Quat, axis: Vec3, angle: number, elapsed: number, duration: number) {
  const u = clamp(elapsed / duration, 0, 1)
  const df = 30 * u * u * (1 - u) ** 2 / duration
  const ddf = 60 * u * (1 - u) * (1 - 2 * u) / duration ** 2
  return { q: flipAttitude(q0, axis, angle, u),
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

// Q.rotate 的同序标量展开。翻转预报在每个 RK 子步做一次正转与一次逆转。
function rotateInto(w: number, x: number, y: number, z: number, v: Vec3, out: Vec3) {
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x)
  const rx = v.x + w * tx + (y * tz - z * ty)
  const ry = v.y + w * ty + (z * tx - x * tz)
  out.z = v.z + w * tz + (x * ty - y * tx)
  out.x = rx; out.y = ry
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
  const localUp = frames.localUp
  const r = V.zero(), v = V.zero(), force = V.zero(), acceleration = V.zero()
  const flapNormals = new Float64Array(12)
  const attitudes = new Map<number, Quat>()
  const defaultFlaps: [number, number, number, number] = [Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4]
  let curState!: VehicleState, curDerived!: DerivedState, curUp!: Vec3, curQ0!: Quat, curAxis!: Vec3, curQEnd!: Quat
  let curAngle = 0, curDuration = FLIP_DURATION, curInitialAlt = 0, curTargetAlt = 0
  let aimOffset = V.zero()

  function evaluate(elapsed: number, mass: number, count: number, throttle: number, h: number,
    atmosphere: ReturnType<GuidanceContext['env']['atmosphere']>, perEngine: number) {
    const windEnu = ctx.env.wind(Math.max(0, h))
    const wind = windEnu.x === 0 && windEnu.y === 0 && windEnu.z === 0 ? windEnu :
      frames.enuVectorToEci(windEnu, ctx.targetSite, curState.t + elapsed)
    const air = airVelocity(r, v, wind), speed = Math.sqrt(air.x * air.x + air.y * air.y + air.z * air.z)
    let q = curQEnd
    if (elapsed < curDuration) {
      const cached = attitudes.get(elapsed)
      if (cached) q = cached
      else {
        q = flipAttitude(curQ0, curAxis, curAngle, elapsed / curDuration)
        attitudes.set(elapsed, q)
      }
    }
    rotateInto(q.w, -q.x, -q.y, -q.z, air, force)
    starshipAeroForceBodyPrecomputed(spec, force.x, force.y, force.z, speed / atmosphere.speedOfSound,
      .5 * atmosphere.density * speed * speed, flapNormals, force)
    const thrust = count * perEngine * throttle
    force.x += thrust
    rotateInto(q.w, q.x, q.y, q.z, force, acceleration)
    const g = gravity(r, ctx.config.j2Enabled), inverseMass = 1 / mass
    acceleration.x = g.x + acceleration.x * inverseMass
    acceleration.y = g.y + acceleration.y * inverseMass
    acceleration.z = g.z + acceleration.z * inverseMass
    return thrust / (spec.engine.ispSeaLevel * G0)
  }

  function predict(altitude: number) {
    const shift = altitude - curInitialAlt
    let rx = curState.r.x + curUp.x * shift, ry = curState.r.y + curUp.y * shift, rz = curState.r.z + curUp.z * shift
    let { x: vx, y: vy, z: vz } = curState.v, mass = curDerived.mass
    r.x = rx; r.y = ry; r.z = rz
    const initialR = { x: rx, y: ry, z: rz }, initialUp = localUp(r)
    const inertMass = curDerived.mass - curState.mProp, omega = EARTH.rotationRate
    let h = altitude, descent = -((vx + omega * ry) * initialUp.x + (vy - omega * rx) * initialUp.y + vz * initialUp.z)
    let engine = createEngineState(), switchedAt = Infinity
    for (let t = 0; t < 120;) {
      if (mass <= inertMass) return NaN
      const flipping = t < curDuration
      // 预报姿态在翻转末端竖直，姿态误差为零；速度条件满足后锁存单台。
      if (switchedAt === Infinity && canSwitchToSingle(t, curDuration, 0, -descent, ctx.config.catchSwitchSpeed)) switchedAt = t
      const single = t >= switchedAt
      const atmosphere = ctx.env.atmosphere(Math.max(0, h))
      const perEngine = engineThrust(spec, atmosphere.pressure, ctx.config.thrustScale)
      const targetThrottle = single ? clamp(mass * (ctx.env.gravityMagnitude(h) + SINGLE_DECEL) / perEngine, ctx.config.throttleMin, 1) : ctx.config.throttleMin
      const smoothSingle = single && t >= switchedAt + 1 && Math.abs(engine.throttleActual - targetThrottle) <= 1e-3
      let dt = engine.throttleActual < ctx.config.throttleMin ? TIMING.physicsDt
        : flipping ? .5
        : smoothSingle && descent > 4 ? 1 : .25
      if (flipping) dt = Math.min(dt, curDuration - t)
      else if (!single) dt = descent > ctx.config.catchSwitchSpeed + .5 ? .05 : TIMING.physicsDt
      else if (t < switchedAt + 1 && Math.abs(engine.throttleActual - targetThrottle) > 1e-3) dt = Math.min(dt, .02)
      engine = updateEngine(engine, { engineCount: single ? 1 : 3,
        throttle: targetThrottle,
        gimbalPitch: 0, gimbalYaw: 0 }, dt, spec, ctx.config.throttleMin)
      v.x = vx; v.y = vy; v.z = vz
      const count = engine.enginesFiring, throttle = engine.throttleActual
      const flow = evaluate(t, mass, count, throttle, h, atmosphere, perEngine)
      dt = Math.min(dt, (mass - inertMass) / flow)
      const half = dt / 2
      const mx = vx + acceleration.x * half, my = vy + acceleration.y * half, mz = vz + acceleration.z * half
      r.x = rx + vx * half; r.y = ry + vy * half; r.z = rz + vz * half
      v.x = mx; v.y = my; v.z = mz
      // 中点重新求取注入坐标系高度、大气、单机推力与重力，保证完整二阶 RK2 精度并兼容任意 mock 坐标系。
      const midH = altitudeOf(r), midAir = ctx.env.atmosphere(Math.max(0, midH))
      const midPerEngine = engineThrust(spec, midAir.pressure, ctx.config.thrustScale)
      const midMass = mass - flow * half
      const midThrottle = smoothSingle ? clamp(midMass * (ctx.env.gravityMagnitude(midH) + SINGLE_DECEL) / midPerEngine, ctx.config.throttleMin, 1) : throttle
      const midFlow = evaluate(t + half, midMass, count, midThrottle, midH, midAir, midPerEngine)
      if (midFlow * dt > mass - inertMass) return NaN
      rx += mx * dt; ry += my * dt; rz += mz * dt
      vx += acceleration.x * dt; vy += acceleration.y * dt; vz += acceleration.z * dt
      r.x = rx; r.y = ry; r.z = rz
      const nextH = altitudeOf(r), nextUp = localUp(r)
      const groundX = vx + omega * ry, groundY = vy - omega * rx
      const nextDescent = -(groundX * nextUp.x + groundY * nextUp.y + vz * nextUp.z)
      if (flipping && t + dt >= curDuration) {
        // 在地固系累计翻转侧移，再按横速环的衰减时间估计制动位移；这是瞄准前馈，非捕获可达证明。
        const transported = Q.rotate(Q.fromAxisAngle(V.create(0, 0, 1), EARTH.rotationRate * curDuration), initialR)
        const groundVelocity = { x: groundX, y: groundY, z: vz }
        const displacement = frames.eciVectorToEnu(V.add(V.sub(r, transported),
          V.scale(groundVelocity, 1 / LATERAL_VELOCITY_GAIN)), ctx.targetSite, curState.t + curDuration)
        aimOffset = V.create(-displacement.x, -displacement.y, 0)
      }
      if (t + dt >= curDuration && nextDescent <= 1) {
        const f = clamp((descent - 1) / (descent - nextDescent), 0, 1)
        return h + f * (nextH - h) - curTargetAlt
      }
      mass -= midFlow * dt; h = nextH; descent = nextDescent; t += dt
    }
    return NaN
  }

  return (state: VehicleState, derived: DerivedState, requestedDuration = FLIP_DURATION, initialGuess?: number, tolerance = .2) => {
    const start = performance.now()
    curState = state; curDerived = derived
    curUp = localUp(state.r)
    curDuration = solveDuration ? solveFlipDuration(state.q, curUp, derived, spec, ctx.config.throttleMin, ctx.config.thrustScale) : requestedDuration
    curInitialAlt = altitudeOf(state.r); curTargetAlt = ctx.targetSite.elevation
    curQ0 = state.q
    // 同一次高度求解只平移初始位置，翻转姿态与候选高度无关。
    const rot = flipRotation(curQ0, curUp)
    curAxis = rot.axis; curAngle = rot.angle; curQEnd = flipAttitude(curQ0, curAxis, curAngle, 1)
    attitudes.clear()
    prepareStarshipFlapNormals(derived.flapAngles ?? defaultFlaps, flapNormals)
    aimOffset = V.zero()
    let low: number = curTargetAlt, high = Math.max(3000, curInitialAlt), residual = NaN
    let altitude = clamp(initialGuess !== undefined && Number.isFinite(initialGuess) ? initialGuess : curInitialAlt, low, high), iterations = 0
    let prevAlt = NaN, prevRes = NaN
    for (; iterations < 14; iterations++) {
      residual = predict(altitude)
      if (!Number.isFinite(residual) || Math.abs(residual) < tolerance || iterations === 13) break
      if (residual > 0) high = altitude
      else low = altitude
      // 平移初高对末高的导数接近 1，第 2 步起改用割线斜率吸收密度随高度变化，减少多余迭代。
      const slope = !Number.isNaN(prevAlt) && Math.abs(altitude - prevAlt) > 1e-6
        ? clamp((residual - prevRes) / (altitude - prevAlt), .5, 2)
        : 1
      prevAlt = altitude; prevRes = residual
      const corrected = altitude - residual / slope
      altitude = corrected > low && corrected < high ? corrected : (low + high) / 2
    }
    if (!Number.isFinite(residual) || Math.abs(residual) >= tolerance) { altitude = NaN; aimOffset = V.zero() }
    return { altitude, duration: curDuration, residual, aimOffset, iterations: iterations + 1, elapsedMs: performance.now() - start }
  }
}

export function createLandingFlip(ctx: GuidanceContext) {
  const solve = createFlipAltitudeSolver(ctx)
  // 首次成功求解前高度保持 NaN，避免无有效解（如推进剂不足）时伪造点火高度触发翻转。
  let prediction = { altitude: NaN, duration: FLIP_DURATION, residual: NaN, aimOffset: V.zero(), iterations: 0, elapsedMs: 0 }
  let nextSolve = -Infinity, started = NaN
  let flip: { q0: Quat; up: Vec3; axis: Vec3; angle: number; qEnd: Quat } | undefined
  const catchBurn = createCatchBurnGuidance(ctx, { finalDecel: SINGLE_DECEL, lowMaxTilt: 30 * DEG,
    // 尾部TVC先产生反向侧力，横向外环须慢于姿态环，避免末段小误差振荡。
    lateralPositionGain: .3, lateralVelocityGain: LATERAL_VELOCITY_GAIN, lateralCapture: true,
    allowLowStage: (s, d) => canSwitchToSingle(s.t - started, prediction.duration,
      Q.angle(Q.error(s.q, flip!.qEnd)), d.verticalSpeed, ctx.config.catchSwitchSpeed) })
  function updateAltitude(state: VehicleState, derived: DerivedState, defer = false) {
    if (!defer && derived.altitude < 6000 && state.t + PREDICTION_TIME_EPSILON >= nextSolve) {
      let queryState = state
      // 距离预估翻转高度超过 400 m 时按大气密度比把当前末速折算到翻转高度终端速度，
      // 既让腹部下落提前 50~60s 获得准确侧移瞄准点，又避免 2400 m 稀薄空气偏快速度导致重箭体求解返回 NaN。
      const guessAlt = Number.isFinite(prediction.altitude) ? prediction.altitude : 650
      const refAlt = clamp(guessAlt, 300, 1500)
      if (derived.altitude > refAlt + 400) {
        const rhoNow = ctx.env.atmosphere(derived.altitude).density
        const rhoRef = ctx.env.atmosphere(refAlt).density
        const scale = Math.sqrt(clamp(rhoNow / Math.max(rhoRef, 1e-6), .1, 1))
        const rot = V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, state.r)
        queryState = { ...state, v: V.add(rot, V.scale(V.sub(state.v, rot), scale)) }
      }
      // 距离翻转高度 > 2.5 km 时速度本身按密度比折算，1.5 m 容差已远优于折算误差；2.5 km 以下收紧至 0.2 m。
      const next = solve(queryState, derived, FLIP_DURATION, guessAlt, derived.altitude > 2500 ? 1.5 : .2)
      // 仅在已有有效解时抵御瞬时 NaN（并保持旧高度与旧残差成对一致），首次即无解时保留 NaN。
      prediction = Number.isFinite(next.altitude) || !Number.isFinite(prediction.altitude)
        ? next
        : { ...prediction, iterations: next.iterations, elapsedMs: next.elapsedMs }
      nextSolve = state.t + (derived.altitude < 2500 ? 1 : 2)
    }
    return prediction
  }
  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    if (!flip) {
      const q0 = state.q, up = ctx.frames.localUp!(state.r), { axis, angle } = flipRotation(q0, up)
      flip = { q0, up, axis, angle, qEnd: flipAttitude(q0, axis, angle, 1) }
      started = state.t
    }
    const elapsed = state.t - started
    if (elapsed < prediction.duration) {
      const profile = flipProfile(flip.q0, flip.axis, flip.angle, elapsed, prediction.duration)
      return { phase: state.phase, qCmd: profile.q, omegaCmdEci: profile.omegaEci,
        alphaCmdEci: profile.alphaEci, aCmd: V.zero(), engineCount: 3, throttle: ctx.config.throttleMin,
        debug: { tGo: prediction.duration - elapsed, zem: NaN, zev: NaN,
          ignitionAltitude: prediction.altitude, ignitionMargin: NaN, impactPointError: NaN,
          saturated: [], iterations: prediction.iterations, flipPrediction: prediction, reason: '三台海平面发动机五次翻转',
          reasonEn: 'Quintic flip with three sea-level engines' } }
    }
    const cmd = catchBurn.compute(state, derived)
    // 以翻转终姿态运输到推力方向，防止通用fromVectors参考带来额外滚转。
    const thrustDirection = Q.rotate(cmd.qCmd, { x: 1, y: 0, z: 0 })
    return { ...cmd, qCmd: Q.multiply(Q.fromVectors(flip.up, thrustDirection), flip.qEnd),
      debug: { ...cmd.debug, flipPrediction: prediction } }
  }
  const exportSnapshot = () => ({ prediction: structuredClone(prediction), nextSolve, started,
    flip: structuredClone(flip), catchBurn: catchBurn.exportSnapshot() })
  return {
    compute, updateAltitude, altitude: () => prediction.altitude, aimOffset: () => prediction.aimOffset,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      prediction = structuredClone(snap.prediction)
      nextSolve = snap.nextSolve
      started = snap.started
      flip = structuredClone(snap.flip)
      catchBurn.restoreSnapshot(snap.catchBurn)
    },
  }
}
