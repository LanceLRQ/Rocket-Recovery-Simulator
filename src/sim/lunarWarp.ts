import type { LunarProfileId } from '@/core/lunar/types'
import type { AlarmPreset } from './alarmClock'

export interface LunarSchedule {
  readonly deorbitIgnitionS?: number
  readonly pdiIgnitionS?: number
  readonly pitchUpS?: number
  readonly coarseScanS?: number
  readonly hoverScanS: number
  readonly gammaCutoffS: number
}

const hover = [0.25, 0.5, 1, 2, 4, 8, 16]
const descent = [...hover, 32]
const approach = [...descent, 64]
export const LUNAR_RATES: Record<LunarProfileId, readonly number[]> = {
  CE4_HOVER_HDA: hover, CE4_FULL_DESCENT: descent,
  CE4_ELLIPTICAL_APPROACH: approach, CE4_ORBITAL_DESCENT: [...approach, 128, 256],
}

export function lunarAlarms(schedule: LunarSchedule): AlarmPreset[] {
  const alarms: AlarmPreset[] = []
  if (schedule.deorbitIgnitionS !== undefined) {
    alarms.push({ timeS: schedule.deorbitIgnitionS, label: '远月点降轨', labelEn: 'Deorbit burn' })
  }
  if (schedule.pdiIgnitionS) alarms.push({ timeS: schedule.pdiIgnitionS, label: '近月点主减速', labelEn: 'Perilune braking' })
  if (schedule.pitchUpS !== undefined && schedule.coarseScanS !== undefined) {
    alarms.push({ timeS: schedule.pitchUpS, label: '快速调整', labelEn: 'Pitch-up' },
      { timeS: schedule.coarseScanS, label: '2 km 光学粗避障', labelEn: '2 km optical avoidance' })
  }
  alarms.push({ timeS: schedule.hoverScanS, label: '100 m 激光精避障', labelEn: '100 m LiDAR avoidance' },
    { timeS: schedule.gammaCutoffS, label: '4 m 关机', labelEn: '4 m engine cutoff', terminalHold: true })
  return alarms.map(alarm => ({ ...alarm, holdScale: .4 }))
}
