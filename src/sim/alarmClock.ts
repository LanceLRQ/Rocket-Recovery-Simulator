import { MISSION_MILESTONE_TIMES, NS_COMPANION_MILESTONE_TIMES, NS_DRAG_BRAKES_TIME_S } from '@/core/missionMilestones'
import { NET_CATCH_LABEL, NET_RECOVERY_BURN_LABEL, type BilingualText } from '@/i18n'
import { PHASES, type MissionId, type Phase } from '@/types'

export interface AlarmPreset {
  readonly timeS: number
  readonly label: string
  readonly labelEn?: string
  readonly holdS?: number
  /** 相对用户基准停留时长的动态倍率（过渡段 0.6，常规机动 1.0，高光动作 >1.0）。 */
  readonly holdScale?: number
  readonly terminalHold?: boolean
}

export interface TimelineAlarm extends AlarmPreset {
  readonly id: string
  enabled: boolean
  triggered: boolean
}

const PRESET_LABELS: Partial<Record<Phase, BilingualText>> = {
  BECO: ['侧箭关机分离', 'Booster Engine Cutoff'],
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

const PRESET_HOLDS: Partial<Record<Phase, Pick<AlarmPreset, 'holdS' | 'holdScale' | 'terminalHold'>>> = {
  BELLY_FLOP: { holdScale: 0.6 },
  LANDING_FLIP: { holdScale: 1.3 },
  LANDING_BURN: { terminalHold: true },
  TOUCHDOWN: { terminalHold: true },
  CATCH: { terminalHold: true },
}

export class AlarmClock {
  private readonly entries: TimelineAlarm[] = []
  private nextId = 1
  private rewindBoundaryS: number | undefined

  get alarms(): readonly TimelineAlarm[] { return this.entries }

  addAlarm(timeS: number, label: string, labelEn?: string): TimelineAlarm {
    return this.insertAlarm({ timeS, label, labelEn })
  }

  private insertAlarm(preset: AlarmPreset): TimelineAlarm {
    if (!Number.isFinite(preset.timeS) || preset.timeS < 0) throw new RangeError('闹钟时间必须是非负有限数值')
    const alarm = { ...preset, id: String(this.nextId++), enabled: true, triggered: false }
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

  resetTriggeredAfter(timeS: number): void {
    this.rewindBoundaryS = timeS
    for (const alarm of this.entries) {
      if (alarm.timeS >= timeS - 1e-9) alarm.triggered = false
    }
  }

  /** 显式跳转将目标节点视为已经经过，和此前的播放历史无关。 */
  seekTo(timeS: number): void {
    this.rewindBoundaryS = undefined
    for (const alarm of this.entries) alarm.triggered = alarm.timeS <= timeS + 1e-9
  }

  /** 用一组任务预设节点替换当前闹钟。 */
  presetAlarms(presets: readonly AlarmPreset[]): readonly TimelineAlarm[] {
    this.entries.length = 0
    this.rewindBoundaryS = undefined
    for (const preset of presets) this.insertAlarm({ labelEn: undefined, ...preset })
    return this.alarms
  }

  /** 切换任务时，用新任务的标称节点替换当前闹钟。 */
  presetAlarmsForMission(mission: MissionId): readonly TimelineAlarm[] {
    const times: Partial<Record<Phase, number>> = MISSION_MILESTONE_TIMES[mission]
    const presets: AlarmPreset[] = []
    const suborbital = mission === 'NS_SUBORBITAL'
    // 重型猎鹰从最后一批回收箭体的实际相位判定终段。
    const usePhaseHolds = !suborbital && !mission.startsWith('FH_')
    for (const phase of PHASES) {
      const timeS = times[phase]
      const label = mission === 'CZ10B_NET_CATCH' && phase === 'CATCH' ? NET_CATCH_LABEL
        : mission === 'CZ10B_NET_CATCH' && phase === 'LANDING_BURN' ? NET_RECOVERY_BURN_LABEL
        : mission === 'NG_ASDS' && phase === 'LEG_DEPLOY' ? ['六腿展开', 'Landing Legs Deploy'] as const
        : suborbital && phase === 'SEPARATION' ? ['载人舱分离', 'Capsule Separation'] as const
        : suborbital && phase === 'TOUCHDOWN' ? ['推进模块触地', 'Booster Touchdown'] as const
        : PRESET_LABELS[phase]
      if (timeS !== undefined && label !== undefined) {
        presets.push({ timeS, label: label[0], labelEn: label[1], ...(usePhaseHolds && PRESET_HOLDS[phase]) })
      }
    }
    if (suborbital) {
      presets.push(
        { timeS: NS_DRAG_BRAKES_TIME_S, label: '减速板展开', labelEn: 'Drag Brake Deployment', holdScale: 0.6 },
        { timeS: NS_COMPANION_MILESTONE_TIMES.DROGUE_DESCENT, label: '载人舱减速伞展开', labelEn: 'Drogue Chutes Deploy' },
        { timeS: NS_COMPANION_MILESTONE_TIMES.MAIN_CHUTE_DESCENT, label: '载人舱主伞展开', labelEn: 'Main Chutes Deploy' },
        { timeS: NS_COMPANION_MILESTONE_TIMES.TOUCHDOWN, label: '载人舱反推着陆', labelEn: 'Capsule Touchdown', terminalHold: true },
      )
    }
    return this.presetAlarms(presets)
  }

  /** 查询本帧内首个触发时刻，防止单帧跨过目标节点。 */
  nextTriggerStopTime(prevTimeS: number, maxTimeS: number, timeScale: number, leadSeconds = 2, allowRealTime = false): number | null {
    if ((!allowRealTime && !(timeScale > 1)) || !(maxTimeS > prevTimeS)) return null
    for (const alarm of this.entries) {
      const stopAt = Math.max(prevTimeS, alarm.timeS - leadSeconds)
      if (stopAt > maxTimeS) break
      if (this.canTrigger(alarm, prevTimeS, allowRealTime)) return stopAt
    }
    return null
  }

  checkAlarmTrigger(prevTimeS: number, currentTimeS: number, timeScale: number, leadSeconds = 2, allowRealTime = false): TimelineAlarm | null {
    if (!allowRealTime && !(timeScale > 1)) return null
    for (const alarm of this.entries) {
      if (!(currentTimeS >= alarm.timeS - leadSeconds)) break
      if (this.canTrigger(alarm, prevTimeS, allowRealTime)) {
        alarm.triggered = true
        return alarm
      }
    }
    return null
  }

  private canTrigger(alarm: TimelineAlarm, prevTimeS: number, allowRealTime: boolean): boolean {
    if (!alarm.enabled || alarm.triggered) return false
    if (allowRealTime) return alarm.timeS > prevTimeS - 1e-9
    return prevTimeS < alarm.timeS
      || (prevTimeS === 0 && alarm.timeS === 0)
      || (prevTimeS === this.rewindBoundaryS && Math.abs(prevTimeS - alarm.timeS) <= 1e-9)
  }
}

interface AlarmPlayback {
  readonly config: { readonly timeScale: number }
  readonly accumulatedTimeS?: number
  advance(wallDt: number): number
  seekTo?(timeS: number): number
}

/** 推进运行中的播放。物理仿真在提前量之前的最后一个整步截停，回放可精确截停。 */
export function advanceToAlarm(clock: AlarmClock, playback: AlarmPlayback, {
  timeS, wallDt, physicsDt, allowRealTime, leadSeconds,
}: { timeS: number; wallDt: number; physicsDt: number; allowRealTime: boolean; leadSeconds: number }): TimelineAlarm | null {
  if (!(wallDt > 0)) return null
  const { timeScale } = playback.config
  const accumulated = playback.accumulatedTimeS ?? 0
  const maxTimeS = timeS + (wallDt * timeScale + accumulated)
  const stopAt = clock.nextTriggerStopTime(timeS, maxTimeS, timeScale, leadSeconds, allowRealTime)
  if (stopAt === null) {
    playback.advance(wallDt)
    return null
  }
  if (playback.seekTo) {
    if (playback.seekTo(stopAt) < stopAt) return null
  } else {
    const steps = Math.floor((stopAt - timeS + 1e-9) / physicsDt)
    // 只消费到最后一个完整物理步，并让 advance 同时消费上一帧余量。
    if (steps > 0 && playback.advance(Math.min(wallDt, (steps * physicsDt - accumulated) / timeScale)) < steps) return null
  }
  return clock.checkAlarmTrigger(timeS, stopAt, timeScale, leadSeconds, allowRealTime)
}
