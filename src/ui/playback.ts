import type { BilingualText } from '@/i18n'
import type { AsteroidProfileId } from '@/core/asteroid/types'

/** 单步一次推进的仿真时间。取 0.5 s：看得见姿态变化，又不会一步跨过一个阶段切换。 */
export const STEP_SECONDS = 0.5
export const REWIND_PAUSE_HINT: BilingualText = ['回退后将暂停，需重新实时演算', 'Pauses on rewind; future flight re-simulates']
export const REWIND_PRESETS = [5, 15, 30, 60] as const

export const ASTEROID_SPEEDS = [0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512] as const
export const ASTEROID_PLAYBACK_SPEEDS: Record<AsteroidProfileId, readonly number[]> = {
  TW2_SAMPLING: ASTEROID_SPEEDS.slice(0, 6),
  TW2_REHEARSAL_300M: ASTEROID_SPEEDS.slice(0, -1),
  TW2_REHEARSAL_REPLAY: ASTEROID_SPEEDS.slice(1),
}

export function playbackSpeedShortcut(event: KeyboardEvent): 'speedDown' | 'speedUp' | undefined {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
  if (event.key === '[') return 'speedDown'
  if (event.key === ']') return 'speedUp'
}

export function parseRewindTime(value: string): number {
  const text = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text)
  const match = /^(\d+):([0-5]\d(?:\.\d+)?)$/.exec(text)
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN
}
