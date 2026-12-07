import { MISSION_MILESTONE_TIMES } from '@/core/missionMilestones'
import { NET_CATCH_LABEL, NET_RECOVERY_BURN_LABEL, type BilingualText } from '@/i18n'
import { PHASES, type MissionId, type Phase } from '@/types'

export interface TimelineAlarm {
  readonly id: string
  readonly timeS: number
  readonly label: string
  readonly labelEn?: string
  enabled: boolean
  triggered: boolean
}

export interface AlarmPreset {
  readonly timeS: number
  readonly label: string
  readonly labelEn?: string
}

const PRESET_LABELS: Partial<Record<Phase, BilingualText>> = {
  MECO: ['主机关机', 'Main Engine Cutoff'],
  HOT_STAGING: ['热分离', 'Hot Staging'],
  BOOSTBACK: ['返场点火', 'Boostback Burn'],
  ENTRY_BURN: ['再入点火', 'Entry Burn'],
  BELLY_FLOP: ['腹部下落', 'Belly Flop'],
  LANDING_FLIP: ['着陆翻转', 'Landing Flip'],
  LANDING_BURN: ['着陆点火', 'Landing Burn'],
  TOUCHDOWN: ['着陆', 'Touchdown'],
  CATCH: ['塔臂捕获', 'Tower Catch'],
}

export class AlarmClock {
  private readonly entries: TimelineAlarm[] = []
  private nextId = 1
  private rewindBoundaryS: number | undefined

  get alarms(): readonly TimelineAlarm[] { return this.entries }

  addAlarm(timeS: number, label: string, labelEn?: string): TimelineAlarm {
    if (!Number.isFinite(timeS) || timeS < 0) throw new RangeError('闹钟时间必须是非负有限数值')
    const alarm = { id: String(this.nextId++), timeS, label, labelEn, enabled: true, triggered: false }
    this.entries.push(alarm)
    this.entries.sort((a, b) => a.timeS - b.timeS)
    return alarm
  }

  removeAlarm(id: string): void {
    const index = this.entries.findIndex(alarm => alarm.id === id)
    if (index !== -1) this.entries.splice(index, 1)
  }

  toggleAlarm(id: string): void {
    const alarm = this.entries.find(alarm => alarm.id === id)
    if (alarm) alarm.enabled = !alarm.enabled
  }

  resetTriggered(): void {
    this.rewindBoundaryS = undefined
    for (const alarm of this.entries) alarm.triggered = false
  }

  resetTriggeredAfter(timeS: number, includeBoundary = true): void {
    this.rewindBoundaryS = includeBoundary ? timeS : undefined
    const threshold = includeBoundary ? timeS - 1e-9 : timeS + 1e-9
    for (const alarm of this.entries) {
      if (alarm.timeS >= threshold) alarm.triggered = false
    }
  }

  /** 用一组任务预设节点替换当前闹钟。 */
  presetAlarms(presets: readonly AlarmPreset[]): readonly TimelineAlarm[] {
    this.entries.length = 0
    this.rewindBoundaryS = undefined
    for (const preset of presets) this.addAlarm(preset.timeS, preset.label, preset.labelEn)
    return this.alarms
  }

  /** 切换任务时，用新任务的标称节点替换当前闹钟。 */
  presetAlarmsForMission(mission: MissionId): readonly TimelineAlarm[] {
    const times: Partial<Record<Phase, number>> = MISSION_MILESTONE_TIMES[mission]
    const presets: AlarmPreset[] = []
    for (const phase of PHASES) {
      const timeS = times[phase]
      const label = mission === 'CZ10B_NET_CATCH' && phase === 'CATCH' ? NET_CATCH_LABEL
        : mission === 'CZ10B_NET_CATCH' && phase === 'LANDING_BURN' ? NET_RECOVERY_BURN_LABEL : PRESET_LABELS[phase]
      if (timeS !== undefined && label !== undefined) presets.push({ timeS, label: label[0], labelEn: label[1] })
    }
    return this.presetAlarms(presets)
  }

  /** 高倍速快进前查询本帧内首个应降速的触发时刻，防止单帧跨过目标节点。 */
  nextTriggerStopTime(prevTimeS: number, maxTimeS: number, timeScale: number, leadSeconds = 2): number | null {
    if (!(timeScale > 1) || !(maxTimeS > prevTimeS)) return null
    for (const alarm of this.entries) {
      const stopAt = Math.max(prevTimeS, alarm.timeS - leadSeconds)
      if (stopAt > maxTimeS) break
      const upcoming = prevTimeS < alarm.timeS
        || (prevTimeS === 0 && alarm.timeS === 0)
        || (prevTimeS === this.rewindBoundaryS && Math.abs(prevTimeS - alarm.timeS) <= 1e-9)
      if (alarm.enabled && !alarm.triggered && upcoming) return stopAt
    }
    return null
  }

  checkAlarmTrigger(prevTimeS: number, currentTimeS: number, timeScale: number, leadSeconds = 2): TimelineAlarm | null {
    if (!(timeScale > 1)) return null
    for (const alarm of this.entries) {
      if (!(currentTimeS >= alarm.timeS - leadSeconds)) break
      const upcoming = prevTimeS < alarm.timeS
        || (prevTimeS === 0 && alarm.timeS === 0)
        || (prevTimeS === this.rewindBoundaryS && Math.abs(prevTimeS - alarm.timeS) <= 1e-9)
      if (alarm.enabled && !alarm.triggered && upcoming) {
        alarm.triggered = true
        return alarm
      }
    }
    return null
  }
}
