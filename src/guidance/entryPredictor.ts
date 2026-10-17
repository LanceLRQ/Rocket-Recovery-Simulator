/** ECI 三自由度再入与剩余下落航程预测；系数由唯一气动正向模型预采样。 */
import type { VehicleState, Vec3 } from '@/types'
import type { GuidanceContext } from './predictor'
import { V, DEG, clamp } from '@/core/math'
import { EARTH } from '@/core/constants'
import { starshipAero, starshipSymmetricTrim } from '@/vehicle/aeroModel'
import { vehicleSpec } from '@/vehicle/spec'
import { catchDivertPoint } from './catchLanding'
import { entryAngleOfAttack } from './entryGuidance'

export const entryCorridor = (speed: number) => 500 + 12000 * clamp((speed - 900) / 6500, 0, 1)
export const reverseEntryBank = (sign: number, cross: number, speed: number, sinceReversal = Infinity) =>
  sinceReversal >= 30 && cross * sign > entryCorridor(speed) ? -sign : sign

export function createEntryPredictor(ctx: GuidanceContext, comOffset: number) {
  const frames = ctx.frames
  if (!frames.altitudeOf || !frames.siteEciPosition || !frames.airRelativeVelocity || !frames.gravityAcceleration || !frames.localUp)
    throw new Error('再入预测需要精确 ECI 环境能力')
  const altitudeOf = frames.altitudeOf, sitePosition = frames.siteEciPosition
  const airVelocity = frames.airRelativeVelocity, gravity = frames.gravityAcceleration, localUp = frames.localUp
  const spec = vehicleSpec(ctx.config.vehicle)
  let coefficients: Vec3[] = []
  const bellyCoefficients: Vec3[] = []
  let topMach = 30, targetBellyAlpha = Math.PI / 2
  let actualFlaps: [number, number, number, number] = [Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4]
  let entrySample: { mach: number; offset: number; flaps: typeof actualFlaps; trim: typeof actualFlaps } | undefined
  function refresh(machNow: number, actual: [number, number, number, number], alphaOffset = 0, bellyAlpha = Math.PI / 2) {
    targetBellyAlpha = bellyAlpha; actualFlaps = actual
    topMach = Math.max(3.01, machNow)
    let angles: typeof actual
    if (entrySample?.mach === topMach && entrySample.offset === alphaOffset && actual.every((angle, i) => angle === entrySample!.flaps[i])) {
      angles = [...entrySample.trim]
    } else {
      angles = [...actual]
      for (let i = 12; i >= 0; i--) {
        const mach = 3 + (topMach - 3) * i / 12, alpha = entryAngleOfAttack(mach) + alphaOffset
        const air = { x: Math.cos(alpha), y: 0, z: Math.sin(alpha) }
        angles = starshipSymmetricTrim(spec, alpha, mach, comOffset, angles)
        const force = starshipAero(spec, air, mach, 1, comOffset, angles).forceBody
        coefficients[i] = { x: -V.dot(force, air),
          y: V.dot(force, { x: Math.sin(alpha), y: 0, z: -Math.cos(alpha) }), z: 0 }
      }
      // 同一求解周期只改变下落攻角时，再入表与传入下落配平的种子均不变。
      entrySample = { mach: topMach, offset: alphaOffset, flaps: [...actual], trim: [...angles] }
    }
    for (let i = 12; i >= 0; i--) {
      const mach = i / 4, alpha = bellyAlpha
      angles = starshipSymmetricTrim(spec, alpha, mach, comOffset, angles)
      const air = alpha === Math.PI / 2 ? { x: 0, y: 0, z: 1 } : { x: Math.cos(alpha), y: 0, z: Math.sin(alpha) }
      const force = starshipAero(spec, air, mach, 1, comOffset, angles).forceBody
      bellyCoefficients[i] = alpha === Math.PI / 2 ? { x: -force.z, y: force.x, z: 0 } :
        { x: -V.dot(force, air), y: force.x * Math.sin(alpha) - force.z * Math.cos(alpha), z: 0 }
    }
  }
  function evaluate(r: Vec3, v: Vec3, t: number, mass: number, bank: number, belly = false, nose?: Vec3, alpha = targetBellyAlpha) {
    const altitude = altitudeOf(r), atmosphere = ctx.env.atmosphere(altitude)
    const up = V.normalize(r)
    const windEnu = ctx.env.wind(altitude)
    const wind = windEnu.x === 0 && windEnu.y === 0 && windEnu.z === 0 ? windEnu :
      frames.enuVectorToEci(windEnu, { name: '预测当地', latitude: Math.asin(localUp(r).z) / DEG,
        longitude: (Math.atan2(r.y, r.x) - EARTH.rotationRate * t) / DEG, elevation: altitude }, t)
    const air = airVelocity(r, v, wind), speed = V.length(air), direction = V.scale(air, 1 / speed)
    const mach = speed / atmosphere.speedOfSound
    const x = clamp(belly ? mach * 4 : (mach - 3) / (topMach - 3) * 12, 0, 11.999999), i = Math.floor(x), f = x - i
    const table = belly ? bellyCoefficients : coefficients
    let c = V.add(V.scale(table[i]!, 1 - f), V.scale(table[i + 1]!, f))
    if (belly && Math.abs(alpha - targetBellyAlpha) > 1e-8) {
      const airflow = { x: Math.cos(alpha), y: 0, z: Math.sin(alpha) }
      const trim = starshipSymmetricTrim(spec, alpha, mach, comOffset, actualFlaps)
      const force = starshipAero(spec, airflow, mach, 1, comOffset, trim).forceBody
      c = { x: -V.dot(force, airflow), y: force.x * Math.sin(alpha) - force.z * Math.cos(alpha), z: 0 }
    }
    const liftUp = V.normalize(V.rejectFrom(nose ?? up, direction)), side = V.cross(direction, liftUp)
    const qMass = .5 * atmosphere.density * speed * speed / mass
    const aero = V.add(V.scale(direction, -c.x * qMass),
      V.scale(V.add(V.scale(liftUp, Math.cos(bank)), V.scale(side, Math.sin(bank))), c.y * qMass))
    return { acceleration: V.add(gravity(r, ctx.config.j2Enabled), aero), altitude, mach, speed, liftReference: liftUp }
  }
  function predict(state: VehicleState, mass: number, bank: number, initialBank = bank, toFlip = true, belly?: { nose: Vec3; bank: number; initialBank?: number; initialAlpha?: number; slew?: number }, flipAltitude = 1000) {
    if (coefficients.length === 0) refresh(30, actualFlaps)
    let r = state.r, v = state.v, t = state.t, steps = 0, appliedBank = initialBank
    const dt = 2
    let previous = { r, v, t, altitude: altitudeOf(r), mach: Infinity }
    for (; !belly && steps < 1200; steps++) {
      appliedBank += clamp(bank - appliedBank, -.3 * DEG * dt, .3 * DEG * dt)
      const first = evaluate(r, v, t, mass, appliedBank)
      if (first.mach <= 3 || first.altitude <= 30000) {
        if (t > previous.t) {
          const f = Math.min(first.mach <= 3 ? (previous.mach - 3) / (previous.mach - first.mach) : 1,
            first.altitude <= 30000 ? (previous.altitude - 30000) / (previous.altitude - first.altitude) : 1)
          r = V.add(previous.r, V.scale(V.sub(r, previous.r), f))
          v = V.add(previous.v, V.scale(V.sub(v, previous.v), f)); t = previous.t + (t - previous.t) * f
        }
        break
      }
      const middleV = V.add(v, V.scale(first.acceleration, dt / 2))
      const middle = evaluate(V.add(r, V.scale(v, dt / 2)), middleV, t + dt / 2, mass, appliedBank)
      previous = { r, v, t, altitude: first.altitude, mach: first.mach }
      r = V.add(r, V.scale(middleV, dt)); v = V.add(v, V.scale(middle.acceleration, dt)); t += dt
    }
    const handoff = { r, v, t }
    // 下落段仅用于剩余航程预测，真实作动器执行仍由后续制导负责。
    if (toFlip && altitudeOf(r) > flipAltitude) {
      let previousR = r, previousV = v, previousT = t, previousAltitude = altitudeOf(r), bellyNose = belly?.nose
      let bellyBank = belly?.initialBank ?? belly?.bank ?? 0, bellyAlpha = belly?.initialAlpha ?? targetBellyAlpha
      const rate = belly?.slew ?? 2 * DEG
      for (; steps < 1800; steps++) {
        const first = evaluate(r, v, t, mass, bellyBank, true, bellyNose, bellyAlpha)
        if (first.altitude <= flipAltitude) {
          const f = clamp((previousAltitude - flipAltitude) / (previousAltitude - first.altitude), 0, 1)
          r = V.add(previousR, V.scale(V.sub(r, previousR), f))
          v = V.add(previousV, V.scale(V.sub(v, previousV), f)); t = previousT + (t - previousT) * f
          break
        }
        const middleV = V.add(v, V.scale(first.acceleration, dt / 2))
        const middleBank = bellyBank + clamp((belly?.bank ?? 0) - bellyBank, -rate * dt / 2, rate * dt / 2)
        const middleAlpha = bellyAlpha + clamp(targetBellyAlpha - bellyAlpha, -rate * dt / 2, rate * dt / 2)
        const middle = evaluate(V.add(r, V.scale(v, dt / 2)), middleV, t + dt / 2, mass, middleBank, true, belly ? first.liftReference : undefined, middleAlpha)
        bellyBank += clamp((belly?.bank ?? 0) - bellyBank, -rate * dt, rate * dt)
        bellyAlpha += clamp(targetBellyAlpha - bellyAlpha, -rate * dt, rate * dt)
        if (belly) bellyNose = middle.liftReference
        previousR = r; previousV = v; previousT = t; previousAltitude = first.altitude
        r = V.add(r, V.scale(middleV, dt)); v = V.add(v, V.scale(middle.acceleration, dt)); t += dt
      }
    }
    const target = V.add(sitePosition(ctx.targetSite, t), frames.enuVectorToEci(catchDivertPoint(ctx.config.catchDivertOffset), ctx.targetSite, t))
    const up = V.normalize(r), tangent = V.normalize(V.rejectFrom(V.sub(handoff.v, V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, handoff.r)), up))
    const error = V.rejectFrom(V.sub(target, r), up)
    return { r, v, t, handoff, steps, errorVector: error, along: V.dot(error, tangent), cross: V.dot(error, V.cross(tangent, up)), error: V.length(error) }
  }
  return { predict, refresh }
}
