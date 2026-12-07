import type { TimelineAlarm } from './alarmClock'

export interface AutoWarpConfig {
  enabled: boolean
  maxRate: number | null
  watchRate: number
  holdSeconds: number
}

export type AutoWarpPhase = 'OFF' | 'CRUISING' | 'DECELERATING' | 'OBSERVING' | 'HOLD_FINAL' | 'IDLE'

export interface AutoWarpSnapshot {
  readonly config: Readonly<AutoWarpConfig>
  readonly availableSpeeds: readonly number[]
  readonly phase: AutoWarpPhase
  readonly rate: number
  readonly holdRemainingS: number
  readonly observedAlarm: Readonly<TimelineAlarm> | null
  readonly nextAlarm: Readonly<TimelineAlarm> | null
}

interface AutoWarpFrame {
  timeS: number
  wallDt: number
  alarms: readonly Readonly<TimelineAlarm>[]
  paused?: boolean
  countingDown?: boolean
  finished?: boolean
  terminalPhase?: boolean
}

export class AutoWarp {
  private settings: AutoWarpConfig
  private phase: AutoWarpPhase = 'OFF'
  private rate = 1
  private holdRemainingS = 0
  private observedAlarm: Readonly<TimelineAlarm> | null = null
  private skippedFinalHold = false
  private timeS = 0
  private alarms: readonly Readonly<TimelineAlarm>[] = []
  readonly leadInSeconds: number
  private readonly wallMarginSeconds: number
  private readonly minCruiseGapSeconds: number

  constructor(
    private availableSpeeds: readonly number[],
    config: Partial<AutoWarpConfig> = {},
    { leadInSeconds = 2, wallMarginSeconds = 2.5, minCruiseGapSeconds = 15 } = {},
  ) {
    this.settings = { enabled: false, maxRate: null, watchRate: 1, holdSeconds: 15, ...config }
    this.leadInSeconds = leadInSeconds
    this.wallMarginSeconds = wallMarginSeconds
    this.minCruiseGapSeconds = minCruiseGapSeconds
    this.reset()
  }

  get enabled(): boolean { return this.settings.enabled }

  get snapshot(): AutoWarpSnapshot {
    return {
      config: this.settings, availableSpeeds: this.availableSpeeds, phase: this.phase, rate: this.rate,
      holdRemainingS: this.holdRemainingS, observedAlarm: this.observedAlarm, nextAlarm: this.enabled ? this.nextAlarm() : null,
    }
  }

  private nextAlarm(): Readonly<TimelineAlarm> | null {
    let next: Readonly<TimelineAlarm> | null = null
    for (const alarm of this.alarms) {
      if (alarm.enabled && !alarm.triggered && alarm.timeS > this.timeS - 1e-9
        && (!next || alarm.timeS < next.timeS)) next = alarm
    }
    return next
  }

  private sanitizeRates(): void {
    const { maxRate, watchRate } = this.settings
    const speeds = this.availableSpeeds
    const watch = speeds.includes(watchRate) ? watchRate : speeds.includes(1) ? 1 : speeds[0] ?? 1
    const max = maxRate !== null && maxRate > watch && speeds.includes(maxRate) ? maxRate : null
    if (watch !== watchRate || max !== maxRate) this.settings = { ...this.settings, watchRate: watch, maxRate: max }
  }

  private clearObservation(): void {
    this.phase = this.enabled ? 'IDLE' : 'OFF'
    this.holdRemainingS = 0
    this.observedAlarm = null
    this.rate = this.settings.watchRate
  }

  reset(availableSpeeds = this.availableSpeeds): void {
    this.availableSpeeds = availableSpeeds
    this.sanitizeRates()
    this.timeS = 0
    this.alarms = []
    this.skippedFinalHold = false
    this.clearObservation()
  }

  updateConfig(patch: Partial<AutoWarpConfig>): void {
    const previous = this.settings
    this.settings = { ...previous, ...patch }
    this.sanitizeRates()
    if (previous.enabled !== this.enabled) {
      this.skippedFinalHold = false
      this.clearObservation()
    }
    if (this.rate === previous.watchRate) this.rate = this.settings.watchRate
  }

  setEnabled(enabled: boolean): void { this.updateConfig({ enabled }) }
  disable(): void { this.setEnabled(false) }

  skipObservation(): void {
    if (this.phase === 'HOLD_FINAL') this.skippedFinalHold = true
    if (this.phase === 'OBSERVING' || this.phase === 'HOLD_FINAL') this.clearObservation()
  }

  onAlarmTriggered(alarm: Readonly<TimelineAlarm>, timeS: number): number {
    if (!this.enabled) return this.rate
    this.timeS = timeS
    if (this.phase !== 'HOLD_FINAL') {
      this.observedAlarm = alarm
      this.phase = alarm.terminalHold ? 'HOLD_FINAL' : 'OBSERVING'
      this.holdRemainingS = alarm.terminalHold ? 0 : Math.max(this.settings.holdSeconds, alarm.holdS ?? 0)
    }
    this.rate = this.settings.watchRate
    return this.rate
  }

  /** 返回本帧接管的倍速。暂停、倒计时和手动播放时返回 null。 */
  tick({ timeS, wallDt, alarms, paused, countingDown, finished, terminalPhase }: AutoWarpFrame): number | null {
    this.timeS = timeS
    this.alarms = alarms
    if (!this.enabled) return null
    if (finished) {
      this.clearObservation()
      return null
    }
    if (countingDown) return null
    const { watchRate } = this.settings
    if (this.phase !== 'HOLD_FINAL' && !this.skippedFinalHold) {
      const terminal = alarms.find(alarm => alarm.enabled && alarm.terminalHold &&
        alarm.timeS - this.leadInSeconds <= timeS + 1e-9)
      if (terminal || terminalPhase) {
        this.phase = 'HOLD_FINAL'
        this.rate = watchRate
        this.holdRemainingS = 0
        this.observedAlarm = terminal ?? null
      }
    }
    if (paused) return null
    if (this.phase === 'HOLD_FINAL') return watchRate
    if (this.phase === 'OBSERVING') {
      this.holdRemainingS = Math.max(0, this.holdRemainingS - Math.max(0, Math.min(wallDt, 0.1)))
      if (this.holdRemainingS > 1e-9) return watchRate
      this.clearObservation()
    }
    const next = this.nextAlarm()
    if (!next) {
      this.phase = 'IDLE'
      this.rate = watchRate
      return watchRate
    }
    const maxRate = this.settings.maxRate ?? this.availableSpeeds.at(-1) ?? watchRate
    const remainingToLead = next.timeS - this.leadInSeconds - timeS
    // 短间隔内只允许维持当前档位或继续减速。
    const cruiseLimit = remainingToLead < this.minCruiseGapSeconds ? this.rate : maxRate
    const limit = Math.min(maxRate, cruiseLimit, remainingToLead / this.wallMarginSeconds)
    let rate = watchRate
    for (const speed of this.availableSpeeds) {
      if (speed > limit) break
      if (speed >= watchRate) rate = speed
    }
    this.phase = rate === maxRate && rate > watchRate ? 'CRUISING' : 'DECELERATING'
    this.rate = rate
    return rate
  }
}
