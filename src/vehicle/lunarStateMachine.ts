import { LUNAR_LANDER, LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import type { LunarNavigation, LunarOutcome, LunarPhase, LunarState } from '@/core/lunar/types'
import { lunarTiltRad } from '@/physics/lunar/lunarDynamics'

export function nextLunarPhase(
  phase: LunarPhase, nav: LunarNavigation, readyToTranslate: boolean, readyToDescend: boolean,
): LunarPhase {
  switch (phase) {
    case 'APPROACH_DESCENT':
      return Math.abs(nav.altitudeM - 100) <= 1.6 && Math.abs(nav.velocity.z) < 0.9 ? 'HOVER_SCAN' : phase
    case 'HOVER_SCAN': return readyToTranslate ? 'AVOIDANCE_TRANSLATE' : phase
    case 'AVOIDANCE_TRANSLATE': return readyToDescend ? 'SLOW_DESCENT' : phase
    default: return phase
  }
}

export function lunarTerminalOutcome(state: LunarState): LunarOutcome | undefined {
  if (state.nozzleClearanceM <= 0) return 'NOZZLE_STRIKE'
  if (state.propellantKg <= 0 && !state.gammaLatched && !state.touchdown) return 'PROPELLANT_EXHAUSTED'
  if (!state.touchdown) return undefined
  const tilt = lunarTiltRad(state)
  if (tilt > Math.PI / 4) return 'TIP_OVER'
  if (state.stableForS < LUNAR_LIMITS.settlingS && state.t - state.touchdown.t < 8) return undefined
  if (tilt > LUNAR_LIMITS.staticTiltRad) return 'TIP_OVER'
  if (state.touchdown.verticalSpeed > LUNAR_LIMITS.touchdownVerticalMps
    || state.touchdown.horizontalSpeed > LUNAR_LIMITS.touchdownHorizontalMps
    || state.stableForS < LUNAR_LIMITS.settlingS
    || state.legs.some(leg => leg.maxCompressionM > LUNAR_LANDER.legStrokeM)) return 'HARD_LANDING'
  return 'SAFE_TOUCHDOWN'
}
