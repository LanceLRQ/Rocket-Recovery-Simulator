import type { VehicleId } from '@/types'

/** 负数与非法值一律钉在 0。 */
export function formatClock(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
}

export function formatMissionClock(seconds: number, vehicle: VehicleId = 'FALCON9', compact = false): string {
  if (vehicle !== 'STARSHIP' && !compact) return `T+${formatClock(seconds)}`
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const prefix = vehicle === 'STARSHIP' ? 'EI' : 'T'
  return `${prefix}+${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}
