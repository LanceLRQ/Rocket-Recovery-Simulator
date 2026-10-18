/** 腹部下落：90°基准加±10°有符号俯仰偏置；正偏置跨过90°，瓦面仍为+Z。 */
import type { DerivedState, GuidanceCommand, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import type { GuidanceContext } from './predictor'
import { createEntryPredictor } from './entryPredictor'

export function bellySteering(u: number, v: number, bank: number) {
  let angle = Math.atan2(v, u)
  while (angle - bank > Math.PI) angle -= 2 * Math.PI
  while (angle - bank < -Math.PI) angle += 2 * Math.PI
  const sign = Math.abs(angle - bank) > Math.PI / 2 ? -1 : 1
  if (sign < 0) angle += angle > bank ? -Math.PI : Math.PI
  return { alpha: Math.PI / 2 - sign * Math.min(10 * DEG, Math.hypot(u, v)), bank: angle }
}

export function bellyAttitude(air: Vec3, reference: Vec3, alpha: number) {
  const nose = V.normalize(V.rejectFrom(reference, air))
  const axis = V.add(V.scale(air, Math.cos(alpha)), V.scale(nose, Math.sin(alpha)))
  const windward = V.normalize(V.rejectFrom(air, axis))
  const aligned = Q.fromVectors({ x: 1, y: 0, z: 0 }, axis)
  const z = Q.rotate(aligned, { x: 0, y: 0, z: 1 })
  const roll = Math.atan2(V.dot(axis, V.cross(z, windward)), V.dot(z, windward))
  return Q.multiply(Q.fromAxisAngle(axis, roll), aligned)
}

export function createBellyFlop(ctx: GuidanceContext, flipAltitude: () => number = () => 1000, flipAim: () => Vec3 = V.zero) {
  let predictor: ReturnType<typeof createEntryPredictor> | undefined
  let reference: Vec3 | undefined, previous = NaN, next = -Infinity
  let alpha = Math.PI / 2, targetAlpha = alpha, bank = 0, targetBank = 0
  let qCmd: VehicleState['q'] | undefined, error = NaN, along = NaN, cross = NaN, steps = 0, reachable = false
  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const air = V.normalize(Q.rotate(state.q, derived.bodyAirflow!))
    // 保存入口鼻向，不用竖直下落时退化的up投影来决定鼻向，避免180°跳变。
    reference ??= V.normalize(V.rejectFrom(Q.rotate(state.q, { x: 1, y: 0, z: 0 }), air))
    reference = V.normalize(V.rejectFrom(reference, air))
    if (!qCmd) { qCmd = state.q; alpha = derived.aoa; targetAlpha = Math.PI / 2 }
    const dt = Number.isFinite(previous) ? Math.max(0, state.t - previous) : 0
    previous = state.t
    predictor ??= createEntryPredictor(ctx, derived.comOffset)
    if (state.t >= next) {
      next = state.t + 1
      const flapAngles = derived.flapAngles!
      const forward = V.normalize(V.rejectFrom(reference, air)), side = V.cross(air, forward)
      let tableAlpha = NaN
      const predict = (candidateAlpha: number, candidateBank: number) => {
        // 两个正交灵敏度试探共用同一攻角表，倾侧不会改变气动系数。
        if (candidateAlpha !== tableAlpha) {
          predictor!.refresh(derived.mach, flapAngles, 0, candidateAlpha)
          tableAlpha = candidateAlpha
        }
        const actualNose = V.normalize(V.rejectFrom(Q.rotate(state.q, { x: 1, y: 0, z: 0 }), air))
        let initialBank = Math.atan2(V.dot(actualNose, side), V.dot(actualNose, forward))
        initialBank = bank + Math.atan2(Math.sin(initialBank - bank), Math.cos(initialBank - bank))
        const prediction = predictor!.predict(state, derived.mass, 0, 0, true,
          { nose: reference!, bank: candidateBank, initialBank, initialAlpha: derived.aoa, slew: 1 * DEG }, flipAltitude())
        const errorVector = V.add(prediction.errorVector, ctx.frames.enuVectorToEci(flipAim(), ctx.targetSite, prediction.t))
        return { ...prediction, errorVector, error: V.length(errorVector) }
      }
      // 同源正向模型给出两方向小俯仰的落点灵敏度，避免假定升力符号。
      const zero = predict(Math.PI / 2, 0)
      const x = predict(85 * DEG, 0), y = predict(85 * DEG, Math.PI / 2)
      const dx = V.scale(V.sub(zero.errorVector, x.errorVector), 1 / (5 * DEG))
      const dy = V.scale(V.sub(zero.errorVector, y.errorVector), 1 / (5 * DEG))
      const up = ctx.frames.localUp!(state.r)
      const ex = V.normalize(V.rejectFrom(forward, up)), ey = V.cross(up, ex)
      const a = V.dot(dx, ex), b = V.dot(dy, ex), c = V.dot(dx, ey), d = V.dot(dy, ey)
      const determinant = a * d - b * c
      if (Math.abs(determinant) > 1e-6) {
        const e = V.dot(zero.errorVector, ex), f = V.dot(zero.errorVector, ey)
        const u = (e * d - b * f) / determinant, v = (a * f - e * c) / determinant
        reachable = Math.hypot(u, v) <= 10 * DEG
        const target = bellySteering(u, v, bank)
        targetAlpha = target.alpha; targetBank = target.bank
      }
      const p = predict(alpha, bank)
      along = V.dot(p.errorVector, forward); cross = V.dot(p.errorVector, side)
      error = p.error; steps = zero.steps + x.steps + y.steps + p.steps
    }
    alpha += clamp(targetAlpha - alpha, -1 * DEG * dt, 1 * DEG * dt)
    bank += clamp(targetBank - bank, -1 * DEG * dt, 1 * DEG * dt)
    const nose = Q.rotate(Q.fromAxisAngle(air, bank), V.normalize(V.rejectFrom(reference, air)))
    const desired = bellyAttitude(air, nose, alpha)
    // 仅限速控制参数；来流坐标系的转动不能被总姿态slew吃掉，否则攻角会失真。
    qCmd = desired
    return { phase: state.phase, qCmd, aCmd: V.zero(), engineCount: 0, throttle: 0,
      debug: { tGo: NaN, zem: NaN, zev: NaN, ignitionMargin: NaN, ignitionAltitude: NaN,
        impactPointError: error, saturated: reachable ? [] : ['belly_range_unreachable'], iterations: 4,
        entryPrediction: { bank, targetBank, along, cross, steps, reachable },
        reason: `腹部下落：攻角${(alpha / DEG).toFixed(1)}°，倾侧${(bank / DEG).toFixed(1)}°` } }
  }
  return { compute }
}
