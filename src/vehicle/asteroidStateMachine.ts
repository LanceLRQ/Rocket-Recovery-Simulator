import {
  HO3_SAMPLING_SITE, type AsteroidPhase, type AsteroidSimConfig, type AsteroidVerdict,
  type ProbeDerivedState, type ProbeState,
} from '@/core/asteroid'
import { Q, V } from '@/core/math'
import { TIANWEN2_SPEC } from './tianwen2'

function siteLateralErrorM(state: ProbeState, derived: ProbeDerivedState): number {
  return V.length(V.rejectFrom(V.sub(state.r, derived.sitePosInertial), derived.siteNormalInertial))
}

export function asteroidAbortReason(state: ProbeState, d: ProbeDerivedState): readonly [string, string] | null {
  if (d.surfaceAltitudeM >= 10) return null
  if (d.tiltAngleRad > 14 * Math.PI / 180) return ['倾角超过 14°', 'Tilt exceeds 14 degrees']
  if (d.lateralSlipMs > 0.08) return ['侧滑速度超过 0.08 m/s', 'Lateral slip exceeds 0.08 m/s']
  if (siteLateralErrorM(state, d) > 1.2) return ['采样点横向偏差超过 1.2 m', 'Lateral site error exceeds 1.2 m']
  if (d.solarArrayMinClearanceM < 1.2) return ['太阳翼净空低于 1.2 m', 'Solar array clearance is below 1.2 m']
  return null
}

export function advanceAsteroidPhase(
  state: ProbeState, d: ProbeDerivedState, config: AsteroidSimConfig, leg: { t: number },
): AsteroidPhase {
  const age = state.t - leg.t
  const phase = state.phase
  if (config.abortEnabled && phase !== 'ABORT_ASCENT' && phase !== 'COMPLETE' && phase !== 'FAILED' &&
    asteroidAbortReason(state, d)) return 'ABORT_ASCENT'

  switch (phase) {
    case 'HOVER_300M': return age >= 40 ? 'DESCENT_100M' : phase
    case 'DESCENT_100M': return d.rangeToComM <= 100.1 ? 'HOVER_100M' : phase
    case 'HOVER_100M': return age >= 40 ? 'APPROACH_34M' : phase
    case 'APPROACH_34M': return V.distance(state.r, V.create(0, 0, 34)) <= 0.15 ? 'HOVER_ALIGN' : phase
    case 'HOVER_ALIGN': return age >= (config.profile === 'TW2_SAMPLING' ? 50 : 180) ? 'CO_ROTATING_DESCENT' : phase
    case 'CO_ROTATING_DESCENT':
      if (config.profile === 'TW2_REHEARSAL_300M') {
        // 给推进器留出反推制动距离，让最低点落在激光高度地标附近。
        return d.surfaceAltitudeM <= HO3_SAMPLING_SITE.rehearsalMinAltitudeM + 0.15 ? 'ASCENT_RECOVERY' : phase
      }
      return d.contactForceN > 0 && d.boomCompressionM > 0 ? 'SAMPLING_CONTACT' : phase
    case 'SAMPLING_CONTACT':
      return state.sampleMassG >= config.targetSampleMassG || age >= 60 ? 'ASCENT_RECOVERY' : phase
    default: return phase
  }
}

export function evaluateAsteroidOutcome(
  state: ProbeState, d: ProbeDerivedState, config: AsteroidSimConfig, _leg: { t: number },
): AsteroidVerdict | null {
  if (!V.isFinite(state.r) || !V.isFinite(state.v) || !V.isFinite(state.w) ||
    !Number.isFinite(Q.norm(state.q) + Q.norm(state.asteroidQ) + state.mProp + state.sampleMassG +
      d.surfaceAltitudeM + d.contactForceN + d.solarArrayMinClearanceM + d.busMinClearanceM)) return 'NUMERICAL'
  if (d.solarArrayMinClearanceM <= 0) return 'SOLAR_ARRAY_STRIKE'
  if (d.busMinClearanceM <= 0 || d.boomCompressionM >= TIANWEN2_SPEC.boomStrokeM) return 'HARD_CONTACT'
  if (d.boomCompressionM > 0 && (config.profile === 'TW2_REHEARSAL_300M' ||
    d.tipNormalSpeedMs < -0.15 || d.tipSlipMs > 0.08 || d.tiltAngleRad > Math.PI / 12)) return 'HARD_CONTACT'
  if (state.mProp <= 0) return 'OUT_OF_PROPELLANT'
  if (state.phase === 'ABORT_ASCENT' && d.surfaceAltitudeM >= 45) return 'ABORTED_SAFE'
  if (state.phase === 'ASCENT_RECOVERY') {
    if (config.profile === 'TW2_REHEARSAL_300M') return d.surfaceAltitudeM >= 120 ? 'REHEARSAL_COMPLETE' : null
    if (d.surfaceAltitudeM >= 45) return state.sampleMassG >= config.targetSampleMassG ? 'SAMPLING_SUCCESS' : 'PARTIAL_SAMPLE'
  }
  return null
}
