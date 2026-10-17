/** 1 Hz 预测校正，姿态目标仍按制导时钟连续更新。 */
import type { DerivedState, VehicleState } from '@/types'
import { DEG, clamp } from '@/core/math'
import type { GuidanceContext } from './predictor'
import { computeOpenEntry, entryAttitude, entryAngleOfAttack } from './entryGuidance'
import { createEntryPredictor, reverseEntryBank } from './entryPredictor'

export function createClosedEntry(ctx: GuidanceContext) {
  let predictor: ReturnType<typeof createEntryPredictor> | undefined
  let next = -Infinity, bank = 0, sign = 1, iterations = 0, error = NaN
  let applied = 0, previous = NaN, along = NaN, cross = NaN, steps = 0, reachable = false
  let lastReversal = -Infinity
  function compute(state: VehicleState, derived: DerivedState) {
    predictor ??= createEntryPredictor(ctx, derived.comOffset)
    if (state.t >= next) {
      next = state.t + 1
      predictor.refresh(derived.mach, derived.flapAngles ?? [Math.PI/4, Math.PI/4, Math.PI/4, Math.PI/4], derived.aoa - entryAngleOfAttack(derived.mach))
      const pa = predictor.predict(state, derived.mass, 0, applied)
      const candidate = reverseEntryBank(sign, -pa.cross, derived.groundSpeed, state.t - lastReversal)
      if (candidate !== sign) { sign = candidate; lastReversal = state.t }
      reachable = pa.along <= 0
      // EI 稀薄大气中襟翼配平支路尚未稳定，避免早期倾侧改变后续预测支路。
      const settled = derived.dynamicPressure >= 100
      let prediction = pa
      bank = reachable && settled ? sign * Math.max(Math.abs(bank), 3 * DEG) : 0
      steps = pa.steps; iterations = 1
      if (reachable && settled) {
        const x = Math.cos(bank)
        prediction = predictor.predict(state, derived.mass, bank, applied)
        steps += prediction.steps; iterations++
        const slope = (prediction.along - pa.along) / (x - 1)
        if (Math.abs(slope) > 1) bank = sign * (.7 * Math.abs(bank) + .3 * Math.acos(clamp(1 - pa.along / slope, Math.cos(80 * DEG), 1)))
      } else if (settled) {
        // 最大升力仍欠纵程时，完全锁零倾侧会把横程误差留到下落段之外。
        // 用纵程的偶对称损失和横程的一阶灵敏度，权衡两方向剩余误差。
        const trial = 3 * DEG
        prediction = predictor.predict(state, derived.mass, trial, applied)
        steps += prediction.steps; iterations++
        const loss = Math.max(0, (prediction.along - pa.along) / (1 - Math.cos(trial)))
        const lateral = (prediction.cross - pa.cross) / trial
        if (Math.abs(lateral) > 1) {
          bank = clamp(-pa.cross / lateral, -80 * DEG, 80 * DEG)
          for (let i = 0; i < 3; i++) {
            const longitudinal = pa.along + loss * (1 - Math.cos(bank))
            const transverse = pa.cross + lateral * bank
            const derivative = loss * Math.sin(bank)
            const curvature = derivative * derivative + longitudinal * loss * Math.cos(bank) + lateral * lateral
            bank = clamp(bank - (longitudinal * derivative + transverse * lateral) / curvature, -80 * DEG, 80 * DEG)
          }
        }
      }
      error = prediction.error; along = prediction.along; cross = prediction.cross
    }
    const dt = Number.isFinite(previous) ? Math.max(0, state.t - previous) : 0
    previous = state.t
    applied += clamp(bank - applied, -.3 * DEG * dt, .3 * DEG * dt)
    const command = computeOpenEntry(state, derived)
    return { ...command, qCmd: entryAttitude(state, derived, applied),
      debug: { ...command.debug, entryPrediction: { bank: applied, targetBank: bank, along, cross, steps, reachable },
        saturated: reachable ? [] : ['entry_range_short'], impactPointError: error, iterations,
        reason: `再入预测校正：倾侧 ${(applied / DEG).toFixed(1)}°，预测翻转入口误差 ${error.toFixed(0)}m` } }
  }
  return { compute }
}
