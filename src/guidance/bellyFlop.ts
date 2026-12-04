/** 腹部下落：90°基准加±10°有符号俯仰偏置；正偏置跨过90°，瓦面仍为+Z。 */
import type { DerivedState, GuidanceCommand, GuidanceDebug, Vec3, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'
import type { GuidanceContext } from './predictor'
import { createEntryPredictor, PREDICTION_TIME_EPSILON, type EntryAeroCache } from './entryPredictor'

export function bellySteering(u: number, v: number, bank: number, prevSign = 0) {
  let angle = Math.atan2(v, u)
  while (angle - bank > Math.PI) angle -= 2 * Math.PI
  while (angle - bank < -Math.PI) angle += 2 * Math.PI
  // 滞回死区避免目标方向恰好垂直当前鼻向（±90° 分支割线）时攻角与倾侧反复 180° 翻转抽打。
  const threshold = prevSign > 0 ? 105 * DEG : prevSign < 0 ? 75 * DEG : Math.PI / 2
  const sign = Math.abs(angle - bank) > threshold ? -1 : 1
  if (sign < 0) angle += angle > bank ? -Math.PI : Math.PI
  return { alpha: Math.PI / 2 - sign * Math.min(10 * DEG, Math.hypot(u, v)), bank: angle, sign }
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

export function createBellyFlop(ctx: GuidanceContext, flipAltitude: () => number = () => 1000, flipAim: () => Vec3 = V.zero, sharedCache?: EntryAeroCache) {
  let predictor: ReturnType<typeof createEntryPredictor> | undefined
  let reference: Vec3 | undefined, previous = NaN, next = -Infinity
  let alpha = Math.PI / 2, targetAlpha = alpha, bank = 0, targetBank = 0, steerSign = 0, bankLocked = false
  let qCmd: VehicleState['q'] | undefined, error = NaN, along = NaN, cross = NaN, steps = 0, iterations = 0, reachable = false
  let projection: GuidanceDebug['projection']
  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const air = V.normalize(Q.rotate(state.q, derived.bodyAirflow!))
    // 保存入口鼻向，不用竖直下落时退化的up投影来决定鼻向，避免180°跳变；仅在非退化投影时更新。
    if (!reference) {
      const initialRef = V.rejectFrom(Q.rotate(state.q, { x: 1, y: 0, z: 0 }), air)
      reference = V.length(initialRef) > 1e-9 ? V.normalize(initialRef) : { x: 1, y: 0, z: 0 }
    }
    const projectedRef = V.rejectFrom(reference, air)
    if (V.length(projectedRef) > 1e-9) reference = V.normalize(projectedRef)
    if (!qCmd) { qCmd = state.q; alpha = derived.aoa; targetAlpha = Math.PI / 2 }
    const dt = Number.isFinite(previous) ? Math.max(0, state.t - previous) : 0
    previous = state.t
    predictor ??= createEntryPredictor(ctx, derived.comOffset, sharedCache)
    if (state.t + PREDICTION_TIME_EPSILON >= next) {
      next = state.t + 1
      const flapAngles = derived.flapAngles!
      const forward = V.normalize(V.rejectFrom(reference, air)), side = V.cross(air, forward)
      let tableAlpha = NaN
      const actualNose = V.normalize(V.rejectFrom(Q.rotate(state.q, { x: 1, y: 0, z: 0 }), air))
      let actualBank = Math.atan2(V.dot(actualNose, side), V.dot(actualNose, forward))
      actualBank = bank + Math.atan2(Math.sin(actualBank - bank), Math.cos(actualBank - bank))
      const rawFlipAlt = flipAltitude()
      // 6 km 以上翻转求解器尚未启动（altitude 为 NaN），腹降段预报先用中档标称翻转估计高度 650 m。
      const targetFlipAlt = Number.isFinite(rawFlipAlt) ? rawFlipAlt : 650
      const predict = (candidateAlpha: number, candidateBank: number, initBank = actualBank, initAlpha = derived.aoa) => {
        // 两个正交灵敏度试探共用同一攻角表，倾侧不会改变气动系数。
        if (candidateAlpha !== tableAlpha) {
          predictor!.refresh(derived.mach, flapAngles, 0, candidateAlpha)
          tableAlpha = candidateAlpha
        }
        const prediction = predictor!.predict(state, derived.mass, 0, 0, true,
          { nose: reference!, bank: candidateBank, initialBank: initBank, initialAlpha: initAlpha, slew: 1 * DEG }, targetFlipAlt)
        const errorVector = V.add(prediction.errorVector, ctx.frames.enuVectorToEci(flipAim(), ctx.targetSite, prediction.t))
        return { ...prediction, errorVector, error: V.length(errorVector) }
      }
      steps = 0; iterations = 0
      // 翻转点火前最后 150 m 冻结制导目标更新，直接跳过 5 次无消费的灵敏度预测。
      if (derived.altitude > targetFlipAlt + 150) {
        // 零控制残差保留真实当前攻角与倾侧；雅可比灵敏度在同倾侧 95°/85° 中心差分上求取，
        // 既消除大负倾侧下 dx/dy 共线锁死，又抵消 90° 处锥形前襟翼引起的非零残余升力耦合。
        const zero = predict(Math.PI / 2, actualBank)
        const xPlus = predict(85 * DEG, 0, 0, Math.PI / 2), xMinus = predict(95 * DEG, 0, 0, Math.PI / 2)
        const yPlus = predict(85 * DEG, Math.PI / 2, Math.PI / 2, Math.PI / 2)
        const yMinus = predict(95 * DEG, Math.PI / 2, Math.PI / 2, Math.PI / 2)
        steps += zero.steps + xPlus.steps + xMinus.steps + yPlus.steps + yMinus.steps
        iterations += 5
        const dx = V.scale(V.sub(xMinus.errorVector, xPlus.errorVector), 1 / (10 * DEG))
        const dy = V.scale(V.sub(yMinus.errorVector, yPlus.errorVector), 1 / (10 * DEG))
        const up = ctx.frames.localUp!(state.r)
        const ex = V.normalize(V.rejectFrom(forward, up)), ey = V.cross(up, ex)
        const a = V.dot(dx, ex), b = V.dot(dy, ex), c = V.dot(dx, ey), d = V.dot(dy, ey)
        const determinant = a * d - b * c
        if (Math.abs(determinant) > 1e-6) {
          const e = V.dot(zero.errorVector, ex), f = V.dot(zero.errorVector, ey)
          const u = (e * d - b * f) / determinant, v = (a * f - e * c) / determinant
          const mag = Math.hypot(u, v)
          reachable = mag <= 10 * DEG
          const target = bellySteering(u, v, bank, steerSign)
          const unlockThreshold = derived.altitude < 2500 ? 2.5 * DEG : 1.5 * DEG
          if (bankLocked ? mag > unlockThreshold : mag > .8 * DEG) {
            bankLocked = false
            targetAlpha = target.alpha
            targetBank = target.bank
            steerSign = target.sign
          } else {
            // 贴近瞄准点时 atan2(v,u) 存在奇点；带滞回锁定当前倾侧角、仅沿当前鼻向做线性俯仰微调，
            // 避免低空 aimOffset 小抖动触发倾侧方波反转而激发滚转-偏航耦合失稳。
            bankLocked = true
            targetBank = bank
            targetAlpha = Math.PI / 2 - clamp(u * Math.cos(bank) + v * Math.sin(bank), -10 * DEG, 10 * DEG)
          }
        }
      }
      const p = predict(alpha, bank)
      const site = ctx.frames.siteEciPosition!(ctx.targetSite, p.t)
      projection = { kind: 'flip', offset: ctx.frames.eciVectorToEnu(V.sub(p.r, site), ctx.targetSite, p.t) }
      along = V.dot(p.errorVector, forward); cross = V.dot(p.errorVector, side)
      error = p.error; steps += p.steps; iterations += 1
    }
    // 贴近目标角时按比例收柔速率，消除 ±1°/s 方波反转在低空引发的襟翼撞限与滚转-偏航耦合失稳。
    alpha += clamp((targetAlpha - alpha) * .5, -1 * DEG, 1 * DEG) * dt
    bank += clamp((targetBank - bank) * .25, -1 * DEG, 1 * DEG) * dt
    const nose = Q.rotate(Q.fromAxisAngle(air, bank), V.normalize(V.rejectFrom(reference, air)))
    const desired = bellyAttitude(air, nose, alpha)
    // 仅限速控制参数；来流坐标系的转动不能被总姿态slew吃掉，否则攻角会失真。
    qCmd = desired
    return { phase: state.phase, qCmd, aCmd: V.zero(), engineCount: 0, throttle: 0,
      debug: { projection, tGo: NaN, zem: NaN, zev: NaN, ignitionMargin: NaN, ignitionAltitude: NaN,
        impactPointError: error, saturated: reachable ? [] : ['belly_range_unreachable'], iterations,
        entryPrediction: { bank, targetBank, along, cross, steps, reachable },
        reason: `腹部下落：攻角${(alpha / DEG).toFixed(1)}°，倾侧${(bank / DEG).toFixed(1)}°`,
        reasonEn: `Belly flop: angle of attack ${(alpha / DEG).toFixed(1)}°, bank ${(bank / DEG).toFixed(1)}°` } }
  }
  // 在 compute 更新 previous 与 next 之前查询。本次外环跨过腹降预测后的半秒才运行翻转预报。
  function isFlipPredictionTick(t: number) {
    const midpoint = next - .5
    const now = t + PREDICTION_TIME_EPSILON
    return previous + PREDICTION_TIME_EPSILON < midpoint && now >= midpoint && now < next
  }
  const exportSnapshot = () => ({ reference: structuredClone(reference), previous, next, alpha, targetAlpha,
    bank, targetBank, steerSign, bankLocked, qCmd: structuredClone(qCmd), error, along, cross, steps, iterations,
    reachable, projection: structuredClone(projection), predictor: predictor?.exportSnapshot() })
  return {
    compute, isFlipPredictionTick,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      ;({ previous, next, alpha, targetAlpha, bank, targetBank, steerSign, bankLocked,
        error, along, cross, steps, iterations, reachable } = snap)
      reference = structuredClone(snap.reference)
      qCmd = structuredClone(snap.qCmd)
      projection = structuredClone(snap.projection)
      if (snap.predictor) {
        if (predictor?.exportSnapshot().comOffset !== snap.predictor.comOffset) {
          predictor = createEntryPredictor(ctx, snap.predictor.comOffset, sharedCache)
        }
        predictor!.restoreSnapshot(snap.predictor)
      } else {
        predictor = undefined
      }
    },
  }
}
