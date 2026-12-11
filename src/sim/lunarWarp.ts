import { LUNAR_COARSE_CAMERA, LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import type { LunarRenderFrame } from '@/core/lunar/types'
import { AlarmClock, type AlarmPreset } from './alarmClock'
import { AutoWarp } from './autoWarp'

export const LUNAR_RATES = [0.25, 0.5, 1, 2, 4, 8, 16] as const
export const LUNAR_FULL_DESCENT_RATES = [...LUNAR_RATES, 32] as const

const ALARM_PRESETS = {
  PITCH_UP: { label: '快速调整', labelEn: 'Pitch-up' },
  COARSE_SCAN: { label: '2 km 光学粗避障', labelEn: '2 km optical avoidance' },
  HOVER_SCAN: { label: '100 m 激光精避障', labelEn: '100 m LiDAR avoidance' },
  GAMMA_CUTOFF: { label: '4 m 关机', labelEn: '4 m engine cutoff', terminalHold: true },
} satisfies Record<string, Omit<AlarmPreset, 'timeS'>>

const COARSE_DESCENT_WATCH_SPEED_MPS = 60

export function createLunarWarp() {
  const clock = new AlarmClock()
  const warp = new AutoWarp(LUNAR_FULL_DESCENT_RATES, { maxRate: 32, holdSeconds: 0 }, { leadInSeconds: 5 })

  function reset(enabled = warp.enabled) {
    clock.presetAlarms([])
    warp.reset()
    warp.setEnabled(enabled)
  }

  return {
    reset,
    get enabled() { return warp.enabled },
    tick(frame: LunarRenderFrame, verticalSpeedMps: number, pitchUpAtS: number | undefined, wallDt: number) {
      const { t, phase, altitudeM, opticalScanStartedAt } = frame
      const descentSpeed = -verticalSpeedMps
      let preset: AlarmPreset | undefined
      if (phase === 'MAIN_BRAKING' && pitchUpAtS !== undefined) {
        preset = { ...ALARM_PRESETS.PITCH_UP, timeS: pitchUpAtS }
      } else if (phase === 'COARSE_AVOIDANCE' && opticalScanStartedAt === undefined) {
        // A conservative descent speed allows for a late frame and for variations in the guidance profile.
        preset = { ...ALARM_PRESETS.COARSE_SCAN,
          timeS: t + Math.max(0, altitudeM - LUNAR_COARSE_CAMERA.altitudeM) / Math.max(COARSE_DESCENT_WATCH_SPEED_MPS, descentSpeed) }
      } else if (phase === 'APPROACH_DESCENT' || phase === 'COARSE_AVOIDANCE' && opticalScanStartedAt !== undefined && t - opticalScanStartedAt >= 7) {
        preset = { ...ALARM_PRESETS.HOVER_SCAN,
          timeS: t + Math.max(0, altitudeM - 100) / Math.max(COARSE_DESCENT_WATCH_SPEED_MPS, descentSpeed) }
      } else if (phase === 'SLOW_DESCENT') {
        preset = { ...ALARM_PRESETS.GAMMA_CUTOFF, timeS: t + Math.max(0, altitudeM - LUNAR_LIMITS.gammaCutoffM) / Math.max(8, descentSpeed) }
      }

      const current = clock.alarms[0]
      if (preset && (current?.label !== preset.label || !current.triggered && preset.timeS < current.timeS - 1)) {
        clock.presetAlarms([preset])
      }
      const triggered = preset && clock.checkAlarmTrigger(t, t, 1, warp.leadInSeconds, true)
      if (triggered) warp.onAlarmTriggered(triggered, t)
      return warp.tick({ timeS: t, wallDt, alarms: clock.alarms,
        momentaryHold: !preset || preset.timeS - t <= warp.leadInSeconds })
    },
  }
}
