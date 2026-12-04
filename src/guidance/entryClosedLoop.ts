/** 1 Hz 数值预测-校正再入制导：cos(bank) 纵程校正 + 几何横程走廊倾侧反转 + 欠程平滑变攻角。 */
import type { DerivedState, GuidanceDebug, VehicleState } from '@/types'
import { DEG, V, clamp } from '@/core/math'
import { EARTH } from '@/core/constants'
import type { GuidanceContext } from './predictor'
import { computeOpenEntry } from './entryGuidance'
import { catchDivertPoint } from './catchLanding'
import {
  createEntryPredictor,
  type EntryAeroCache,
  PREDICTION_TIME_EPSILON,
  ENTRY_AOA_OFFSET_MIN,
  ENTRY_AOA_RATE,
  ENTRY_BANK_MAX,
  ENTRY_BANK_RATE,
  reverseEntryBank,
} from './entryPredictor'

const SETTLED_Q = 150 // Pa，进入有效气动区后再启用倾侧/攻角调制，避免稀薄大气滚转滞后
const PROPORTIONAL_BANK_CAP = 12 * DEG // 小倾侧区入口门限（纵程所需倾侧低于此值时切入连续横程修偏）
const PROPORTIONAL_TRIM_MAX = 20 * DEG // 连续横程修偏允许的最大倾侧，足以在末段收掉 ±20 km 残余横程

/**
 * 沿当前对地速度大圆直飞至目标距离时的几何横程偏差 (m)：
 * 目标取当前时刻 `state.t` 的瞬时地固位置，与扣除自转的对地速度 `vGround` 同参考系。
 * 正值表示飞船已偏到目标的 +side（正倾侧推进方向）一侧，与 reverseEntryBank 约定一致。
 */
function geometricCrossrange(state: VehicleState, ctx: GuidanceContext) {
  const frames = ctx.frames
  const up = V.normalize(state.r)
  const vGround = V.sub(state.v, V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, state.r))
  const vHoriz = V.normalize(V.rejectFrom(vGround, up))
  const target = V.add(frames.siteEciPosition!(ctx.targetSite, state.t),
    frames.enuVectorToEci(catchDivertPoint(ctx.config.catchDivertOffset), ctx.targetSite, state.t))
  const targetUp = V.normalize(target)
  const rangeToGo = EARTH.equatorialRadius * Math.acos(clamp(V.dot(up, targetUp), -1, 1))
  const toTarget = V.normalize(V.rejectFrom(V.sub(target, state.r), up))
  const side = V.cross(vHoriz, up)
  // 目标在 +side 时 sinHeading > 0（飞船偏在 -side），故已偏到 +side 的横程取负号。
  const sinHeading = V.dot(toTarget, side)
  return { cross: -rangeToGo * sinHeading, rangeToGo }
}

export function createClosedEntry(ctx: GuidanceContext, sharedCache?: EntryAeroCache) {
  let predictor: ReturnType<typeof createEntryPredictor> | undefined
  let next = -Infinity, sign = 1, bankMag = 0, bank = 0, applied = 0
  let targetAoa = 0, appliedAoa = 0
  let iterations = 0, error = NaN, previous = NaN, along = NaN, cross = NaN, steps = 0, reachable = false
  let projection: GuidanceDebug['projection']
  let lastReversal = -Infinity

  function compute(state: VehicleState, derived: DerivedState) {
    predictor ??= createEntryPredictor(ctx, derived.comOffset, sharedCache)
    if (state.t + PREDICTION_TIME_EPSILON >= next) {
      next = state.t + 1
      predictor.refresh(derived.mach, derived.flapAngles ?? [Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4], targetAoa)
      const settled = derived.dynamicPressure >= SETTLED_Q
      const currentTarget = settled ? bank : 0
      const currentAoa = settled ? targetAoa : 0
      const p0 = predictor.predict(state, derived.mass, currentTarget, applied, true, undefined, 1000, currentAoa, appliedAoa)
      steps = p0.steps; iterations = 1
      let report = p0

      if (!settled) {
        bankMag = 0; bank = 0; targetAoa = 0
        reachable = p0.along <= 0
      } else {
        const remTime = Math.max(10, p0.handoff.t - state.t)
        const geom = geometricCrossrange(state, ctx)
        const aoaMode = targetAoa < -1e-4 || (bankMag <= .5 * DEG && p0.along > 3000)
        // 预测横程对倾侧角灵敏度约正比于 ½·a_lift·t_go²，用于小倾侧区平滑阻尼收横程。
        const lateralStiffness = Math.max(6000, 1.8 * remTime * remTime)
        const proportionalTrim = () => {
          let trim = clamp(currentTarget + clamp(.45 * p0.cross / lateralStiffness, -3 * DEG, 3 * DEG),
            -PROPORTIONAL_TRIM_MAX, PROPORTIONAL_TRIM_MAX)
          // 非欠程攻角模式下（纵程未启用攻角增程，仅靠倾侧守纵程），若倾侧幅值已归零且出现 500~3000 m 轻度欠程，
          // 收紧纯横程微调上限避免继续损失升力；攻角增程模式（如 150 t）由攻角负责纵程，须保留完整 ±20° 横程权能。
          if (!aoaMode && bankMag < 1 * DEG && p0.along > 500 && Math.abs(p0.cross) < 2000) {
            const shortCap = clamp(PROPORTIONAL_TRIM_MAX - (p0.along - 500) * .04 * DEG, 2 * DEG, PROPORTIONAL_TRIM_MAX)
            trim = clamp(trim, -shortCap, shortCap)
          }
          return trim
        }

        if (aoaMode) {
          // 欠程增程分支：差分仅微调攻角偏置（保持与 p0 相同的倾侧输入），再用温和连续倾侧直接归零预测横程。
          const trimBank = proportionalTrim()
          const aoaStep = 2 * DEG
          const trialAoa = p0.along > 0
            ? (targetAoa - aoaStep >= ENTRY_AOA_OFFSET_MIN ? targetAoa - aoaStep : targetAoa + aoaStep)
            : (targetAoa + aoaStep <= 0 ? targetAoa + aoaStep : targetAoa - aoaStep)
          const p1 = predictor.predict(state, derived.mass, currentTarget, applied, true, undefined, 1000, trialAoa, appliedAoa)
          steps += p1.steps; iterations++
          const slope = (p1.along - p0.along) / (trialAoa - targetAoa)
          if (Math.abs(slope) > 100) {
            const desiredAoa = clamp(targetAoa - p0.along / slope, ENTRY_AOA_OFFSET_MIN, 0)
            targetAoa = clamp(targetAoa + clamp(desiredAoa - targetAoa, -2 * DEG, 2 * DEG), ENTRY_AOA_OFFSET_MIN, 0)
          }
          bank = trimBank
          bankMag = Math.abs(bank)
          if (bankMag > 1 * DEG) sign = Math.sign(bank)
          if (targetAoa > -.05 * DEG && p0.along <= 0) targetAoa = 0
        } else {
          let reversed = false, probedReversal = false
          // 高能大倾侧段：始终遵守几何横程走廊（防止偏离大圆过远导致航程增长与倾侧塌陷）；
          // 末段 160s 内若继续保持将横程过冲，则按精确预测反转点提前完成最后一次反转（每周期最多 2 次预报）。
          if (bankMag >= PROPORTIONAL_BANK_CAP && remTime > 25 && state.t - lastReversal >= 30) {
            const corridorFlip = reverseEntryBank(sign, geom.cross, derived.groundSpeed, state.t - lastReversal) !== sign
            if (corridorFlip) {
              sign = -sign
              lastReversal = state.t
              reversed = true
              bank = sign * bankMag
              const p1 = predictor.predict(state, derived.mass, bank, applied, true, undefined, 1000, targetAoa, appliedAoa)
              steps += p1.steps; iterations++
              report = p1
            } else if (remTime < 160 && -sign * p0.cross > 1500 && Math.floor(state.t) % 2 === 0) {
              probedReversal = true
              const pRev = predictor.predict(state, derived.mass, -sign * bankMag, applied, true, undefined, 1000, targetAoa, appliedAoa)
              steps += pRev.steps; iterations++
              if (sign * pRev.cross <= 1500 && Math.abs(pRev.cross) < Math.abs(p0.cross)) {
                sign = -sign
                lastReversal = state.t
                reversed = true
                bank = sign * bankMag
                report = pRev
              }
            }
          } else if (bankMag < 3 * DEG && Math.abs(geom.cross) > 500) {
            sign = geom.cross > 0 ? -1 : 1
          }

          if (!reversed && !probedReversal) {
            // 常规倾侧预测-校正：以 p0 实际采用的幅值 baseMag 为基点在 cos(bank) 空间做一步割线，保证差分两端配对一致。
            const baseMag = Math.abs(currentTarget)
            const baseSign = baseMag > 1e-4 ? Math.sign(currentTarget) : sign
            const step = 12 * DEG
            const trialMag = p0.along < 0
              ? (baseMag + step <= ENTRY_BANK_MAX ? baseMag + step : baseMag - step)
              : (baseMag - step >= 0 ? baseMag - step : baseMag + step)
            const p1 = predictor.predict(state, derived.mass, baseSign * trialMag, applied, true, undefined, 1000, 0, appliedAoa)
            steps += p1.steps; iterations++
            const dCos = Math.cos(trialMag) - Math.cos(baseMag)
            const slope = (p1.along - p0.along) / dCos
            if (Math.abs(slope) > 100) {
              const cosNext = clamp(Math.cos(baseMag) - p0.along / slope, Math.cos(ENTRY_BANK_MAX), 1)
              const nextMag = Math.acos(cosNext)
              bankMag = clamp(baseMag + clamp(nextMag - baseMag, -25 * DEG, 25 * DEG), 0, ENTRY_BANK_MAX)
            } else if (Math.abs(p0.along) > 2000) {
              // 反转过渡期内若两端试探都未追上目标倾侧导致割线斜率退化，按纵程符号单调修正幅值避免锁死。
              bankMag = clamp(baseMag + clamp(-p0.along / 2500, -10 * DEG, 10 * DEG), 0, ENTRY_BANK_MAX)
            }
            if (bankMag < PROPORTIONAL_BANK_CAP) {
              const trimBank = proportionalTrim()
              // 保留纵程所需的最小倾侧幅值，仅在横程需求超出纵程所需或方向明确时平滑过零。
              bank = Math.abs(trimBank) >= bankMag ? trimBank : (trimBank === 0 ? sign * bankMag : Math.sign(trimBank) * bankMag)
              if (Math.abs(bank) > 1 * DEG) sign = Math.sign(bank)
            } else {
              bank = sign * bankMag
            }
          }
        }
        reachable = report.along <= 2000 || targetAoa > ENTRY_AOA_OFFSET_MIN + 1e-4
      }
      error = report.error; along = report.along; cross = report.cross
      const site = ctx.frames.siteEciPosition!(ctx.targetSite, report.t)
      projection = { kind: 'flip', offset: ctx.frames.eciVectorToEnu(V.sub(report.r, site), ctx.targetSite, report.t) }
    }

    const dt = Number.isFinite(previous) ? Math.max(0, state.t - previous) : 0
    previous = state.t
    applied += clamp(bank - applied, -ENTRY_BANK_RATE * dt, ENTRY_BANK_RATE * dt)
    appliedAoa += clamp(targetAoa - appliedAoa, -ENTRY_AOA_RATE * dt, ENTRY_AOA_RATE * dt)
    const command = computeOpenEntry(state, derived, applied, appliedAoa)
    const bankDegrees = (applied / DEG).toFixed(1)
    const aoaDegrees = Math.abs(appliedAoa) > .05 * DEG ? (appliedAoa / DEG).toFixed(1) : ''
    const errorMeters = error.toFixed(0)
    return {
      ...command,
      debug: {
        ...command.debug,
        projection,
        entryPrediction: { bank: applied, targetBank: bank, along, cross, steps, reachable },
        saturated: reachable ? [] : ['entry_range_short'],
        impactPointError: error,
        iterations,
        reason: `再入预测校正：倾侧 ${bankDegrees}°${aoaDegrees ? `，攻角偏置 ${aoaDegrees}°` : ''}，预测翻转入口误差 ${errorMeters}m`,
        reasonEn: `Entry prediction correction: bank ${bankDegrees}°${aoaDegrees ? `, angle-of-attack offset ${aoaDegrees}°` : ''}, predicted flip entry error ${errorMeters} m`,
      },
    }
  }
  const exportSnapshot = () => ({ next, sign, bankMag, bank, applied, targetAoa, appliedAoa, iterations,
    error, previous, along, cross, steps, reachable, projection: structuredClone(projection),
    lastReversal, predictor: predictor?.exportSnapshot() })
  return {
    compute,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      ;({ next, sign, bankMag, bank, applied, targetAoa, appliedAoa, iterations,
        error, previous, along, cross, steps, reachable, lastReversal } = snap)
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
