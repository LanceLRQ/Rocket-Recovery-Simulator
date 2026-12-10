import { TIMING } from '@/core/constants'
import type { TimelineAlarm } from './alarmClock'

const MIN_SKIP_GAP_SECONDS = 12
const MIN_SAVED_WALL_SECONDS = 8
const FINAL_BRAKE_WALL_SECONDS = 1.25

export interface AutoWarpConfig {
  enabled: boolean
  maxRate: number | null
  watchRate: number
  holdSeconds: number
}

export type AutoWarpPhase = 'OFF' | 'ACCELERATING' | 'CRUISING' | 'DECELERATING' | 'OBSERVING' | 'HOLD_GAP' | 'HOLD_FINAL' | 'IDLE'

export interface AutoWarpSnapshot {
  readonly config: Readonly<AutoWarpConfig>
  readonly availableSpeeds: readonly number[]
  readonly phase: AutoWarpPhase
  readonly rate: number
  readonly holdRemainingS: number
  readonly canSkipObservation: boolean
  readonly observedAlarm: Readonly<TimelineAlarm> | null
  readonly nextAlarm: Readonly<TimelineAlarm> | null
}

export interface AutoWarpFrame {
  timeS: number
  wallDt: number
  alarms: readonly Readonly<TimelineAlarm>[]
  paused?: boolean
  countingDown?: boolean
  finished?: boolean
  terminalPhase?: boolean
  liftoffGraceSeconds?: number
  momentaryHold?: boolean
}

function buildSteppedBand(band: readonly number[], stride: number): number[] {
  if (band.length <= 2) return [...band]
  const steps: number[] = [band[0]!]
  for (let i = stride; i < band.length - 1; i += stride) steps.push(band[i]!)
  const top = band.at(-1)!
  if (steps.at(-1) !== top) steps.push(top)
  return steps
}

export class AutoWarp {
  private settings: AutoWarpConfig
  private defaultMaxRate: number | null
  private preferredMaxRate?: number | null
  private phase: AutoWarpPhase = 'OFF'
  private rate = 1
  private holdRemainingS = 0
  private observedAlarm: Readonly<TimelineAlarm> | null = null
  private skippedFinalHold = false
  private skippedLiftoffGrace = false
  private liftoffGraceRemainingS = 0
  private rampStepElapsedS = 0
  private fastStart = false
  private brakingAlarmId: string | null = null
  private timeS = 0
  private alarms: readonly Readonly<TimelineAlarm>[] = []
  private momentaryHold = false
  readonly leadInSeconds: number
  private readonly rampStepWallSeconds: number
  private readonly brakeStepWallSeconds: number
  private readonly minCruiseGapSeconds: number
  private readonly minCruiseWallSeconds: number

  constructor(
    private availableSpeeds: readonly number[],
    config: Partial<AutoWarpConfig> = {},
    {
      leadInSeconds = 3,
      rampStepWallSeconds = 0.45,
      brakeStepWallSeconds = 0.8,
      minCruiseGapSeconds = 25,
      minCruiseWallSeconds = 3.5,
    } = {},
  ) {
    this.settings = { enabled: false, maxRate: null, watchRate: 1, holdSeconds: 15, ...config }
    this.defaultMaxRate = config.maxRate ?? null
    this.leadInSeconds = leadInSeconds
    this.rampStepWallSeconds = rampStepWallSeconds
    this.brakeStepWallSeconds = brakeStepWallSeconds
    this.minCruiseGapSeconds = minCruiseGapSeconds
    this.minCruiseWallSeconds = minCruiseWallSeconds
    this.reset()
  }

  get enabled(): boolean { return this.settings.enabled }

  get snapshot(): AutoWarpSnapshot {
    const nextAlarm = this.enabled ? this.nextAlarm() : null
    const holdRemainingS = Math.max(this.holdRemainingS, this.liftoffGraceRemainingS / this.settings.watchRate)
    const remainingToLead = nextAlarm ? nextAlarm.timeS - this.leadInSeconds - this.timeS : 0
    let canSkipObservation = false
    if (this.phase === 'OBSERVING' && !this.momentaryHold && holdRemainingS > 0 && remainingToLead >= MIN_SKIP_GAP_SECONDS) {
      const band = this.speedBand()
      const cap = this.comfortCeiling(band, this.rampUpSteps(band), this.brakeSteps(band), remainingToLead, true)
      canSkipObservation = this.worthCruising(remainingToLead, cap, true)
    }
    return {
      config: this.settings, availableSpeeds: this.availableSpeeds, phase: this.phase, rate: this.rate,
      holdRemainingS, canSkipObservation, observedAlarm: this.observedAlarm, nextAlarm,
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
    const compatible = (rate: number) => rate > watch && speeds.includes(rate)
    if (typeof this.preferredMaxRate === 'number' && !compatible(this.preferredMaxRate)) this.preferredMaxRate = undefined
    const candidate = this.preferredMaxRate === undefined ? this.defaultMaxRate : this.preferredMaxRate
    const max = candidate !== null && compatible(candidate) ? candidate : null
    if (watch !== watchRate || max !== maxRate) this.settings = { ...this.settings, watchRate: watch, maxRate: max }
  }

  private clearObservation(): void {
    this.phase = this.enabled ? 'IDLE' : 'OFF'
    this.holdRemainingS = 0
    this.observedAlarm = null
    this.rate = this.settings.watchRate
    this.rampStepElapsedS = 0
    this.brakingAlarmId = null
  }

  private resolveHoldSeconds(alarm: Readonly<TimelineAlarm>): number {
    if (alarm.terminalHold) return 0
    const base = this.settings.holdSeconds
    if (base <= 0) return 0
    if (alarm.holdScale !== undefined) return Math.max(2, Math.round(base * alarm.holdScale))
    return Math.max(base, alarm.holdS ?? 0)
  }

  private speedBand(): number[] {
    const { watchRate, maxRate } = this.settings
    const band = this.availableSpeeds.filter(speed => speed >= watchRate && (maxRate === null || speed <= maxRate))
    return band.length ? band : [watchRate]
  }

  /** 启动升速档位：多档任务按 4× 跳升（如 1→4→16→64→256→512），低档任务逐档平稳升速。 */
  private rampUpSteps(band: readonly number[]): number[] {
    return buildSteppedBand(band, band.length > 5 ? 2 : 1)
  }

  /** 刹车降速档位：等比大跨度收束（如 512→64→8→1、256→16→1、16→4→1），比启动更利落。 */
  private brakeSteps(band: readonly number[]): number[] {
    if (band.length <= 3) return [...band]
    const stride = band.length <= 5 ? 2 : band.length <= 9 ? 4 : 3
    return buildSteppedBand(band, stride)
  }

  private initialRate(steps: readonly number[], fastStart: boolean): number {
    return steps[Math.min(fastStart ? 2 : 1, steps.length - 1)]!
  }

  private rampDuration(fastStart: boolean): number {
    return this.rampStepWallSeconds * (fastStart ? 0.55 : 1)
  }

  private brakeDistance(steps: readonly number[], rate: number): number {
    // 高倍速的一帧也可能跨过刹车点，先为该帧和回到观察档后的缓冲留出距离。
    let distance = TIMING.maxFrameTime * rate + FINAL_BRAKE_WALL_SECONDS * steps[0]!
    for (let i = 1; i < steps.length && steps[i]! < rate; i++) {
      distance += this.brakeStepWallSeconds * steps[i]!
    }
    return distance
  }

  private brakeCeiling(steps: readonly number[], remainingToLead: number, rate: number): number {
    if (rate <= steps[0]! || remainingToLead >= this.brakeDistance(steps, rate)) return rate
    let allowed = steps[0]!
    for (let i = 1; i < steps.length; i++) {
      const lower = steps[i]!
      if (lower >= rate || remainingToLead < this.brakeDistance(steps, lower)) break
      allowed = lower
    }
    return allowed
  }

  private comfortCeiling(
    band: readonly number[], rampSteps: readonly number[], brakeSteps: readonly number[],
    remainingToLead: number, fastStart: boolean,
  ): number {
    const watchRate = band[0]!
    const stepDuration = this.rampDuration(fastStart)
    const initialRate = this.initialRate(rampSteps, fastStart)
    // 首档适合温和过渡，更高档为近邻节点预留观察距离，扣除巡航已覆盖的观察档距离。
    const extraGap = Math.max(0, this.minCruiseGapSeconds - this.minCruiseWallSeconds * watchRate)
    let rampDistance = this.rate > watchRate ? Math.max(0, stepDuration - this.rampStepElapsedS) * this.rate : 0
    let allowed = watchRate
    for (let i = 1; i < band.length; i++) {
      const rate = band[i]!
      const cruiseDistance = this.minCruiseWallSeconds * rate + (i === 1 ? 0 : extraGap)
      if (rampDistance + cruiseDistance + this.brakeDistance(brakeSteps, rate) > remainingToLead) break
      allowed = rate
      if (rate >= initialRate && rate > this.rate && rampSteps.includes(rate)) rampDistance += stepDuration * rate
    }
    return allowed
  }

  private worthCruising(remainingToLead: number, cap: number, fastStart: boolean): boolean {
    const { watchRate } = this.settings
    const minGap = fastStart ? Math.min(MIN_SKIP_GAP_SECONDS, this.minCruiseGapSeconds) : this.minCruiseGapSeconds
    return remainingToLead >= minGap && remainingToLead / watchRate - remainingToLead / cap >= MIN_SAVED_WALL_SECONDS
  }

  reset(availableSpeeds = this.availableSpeeds, defaultMaxRate = this.defaultMaxRate): void {
    this.availableSpeeds = availableSpeeds
    this.defaultMaxRate = defaultMaxRate
    this.sanitizeRates()
    this.timeS = 0
    this.alarms = []
    this.momentaryHold = false
    this.skippedFinalHold = false
    this.skippedLiftoffGrace = false
    this.liftoffGraceRemainingS = 0
    this.fastStart = false
    this.clearObservation()
  }

  updateConfig(patch: Partial<AutoWarpConfig>): void {
    const previous = this.settings
    this.settings = { ...previous, ...patch }
    if (patch.maxRate !== undefined) this.preferredMaxRate = patch.maxRate
    this.sanitizeRates()
    if (previous.enabled !== this.enabled) {
      this.skippedFinalHold = false
      this.fastStart = false
      this.liftoffGraceRemainingS = 0
      this.clearObservation()
    }
    if (this.rate === previous.watchRate) this.rate = this.settings.watchRate
  }

  setEnabled(enabled: boolean): void { this.updateConfig({ enabled }) }
  disable(): void { this.setEnabled(false) }

  skipObservation(): void {
    if (this.phase === 'HOLD_FINAL') this.skippedFinalHold = true
    else if (this.phase !== 'OBSERVING' || this.momentaryHold) return
    if (this.liftoffGraceRemainingS > 0) this.skippedLiftoffGrace = true
    this.liftoffGraceRemainingS = 0
    this.fastStart = true
    this.clearObservation()
  }

  onAlarmTriggered(alarm: Readonly<TimelineAlarm>, timeS: number): number {
    if (!this.enabled) return this.rate
    this.timeS = timeS
    this.fastStart = false
    this.rampStepElapsedS = 0
    this.brakingAlarmId = null
    if (this.phase !== 'HOLD_FINAL') {
      this.observedAlarm = alarm
      this.phase = alarm.terminalHold ? 'HOLD_FINAL' : 'OBSERVING'
      this.holdRemainingS = this.resolveHoldSeconds(alarm)
    }
    this.rate = this.settings.watchRate
    return this.rate
  }

  /** 返回本帧接管的倍速。暂停、倒计时和手动播放时返回 null。 */
  tick({
    timeS, wallDt, alarms, paused, countingDown, finished, terminalPhase, liftoffGraceSeconds = 0, momentaryHold = false,
  }: AutoWarpFrame): number | null {
    this.timeS = timeS
    this.alarms = alarms
    if (!this.enabled) return null
    if (finished) {
      this.fastStart = false
      this.liftoffGraceRemainingS = 0
      this.clearObservation()
      return null
    }
    if (countingDown) return null
    const { watchRate } = this.settings
    this.momentaryHold = momentaryHold
    this.liftoffGraceRemainingS = this.skippedLiftoffGrace || timeS + 1e-9 >= liftoffGraceSeconds
      ? 0 : liftoffGraceSeconds - timeS
    if (this.phase !== 'HOLD_FINAL' && !this.skippedFinalHold) {
      const terminal = alarms.find(alarm => alarm.enabled && alarm.terminalHold &&
        alarm.timeS - this.leadInSeconds <= timeS + 1e-9)
      if (terminal || terminalPhase) {
        this.clearObservation()
        this.phase = 'HOLD_FINAL'
        this.observedAlarm = terminal ?? null
      }
    }
    if (paused) return null
    if (this.phase === 'HOLD_FINAL') return watchRate
    const dt = Math.max(0, Math.min(wallDt, TIMING.maxFrameTime))
    this.holdRemainingS = Math.max(0, this.holdRemainingS - dt)
    if (momentaryHold || this.liftoffGraceRemainingS > 0 || this.holdRemainingS > 1e-9) {
      this.phase = 'OBSERVING'
      this.rate = watchRate
      this.rampStepElapsedS = 0
      return watchRate
    }
    if (this.phase === 'OBSERVING') this.clearObservation()
    const next = this.nextAlarm()
    if (!next) {
      this.fastStart = false
      this.clearObservation()
      return watchRate
    }
    const remainingToLead = next.timeS - this.leadInSeconds - timeS
    const band = this.speedBand()
    const brakeSteps = this.brakeSteps(band)
    const brakeLimit = this.brakeCeiling(brakeSteps, remainingToLead, Math.min(this.rate, band.at(-1)!))

    // 已经针对该节点进入刹车段后，只允许维持或继续向下收束。
    if (this.brakingAlarmId === next.id || brakeLimit < this.rate) {
      this.brakingAlarmId = next.id
      this.rampStepElapsedS = 0
      this.fastStart = false
      this.rate = Math.max(watchRate, brakeLimit)
      this.phase = this.rate > watchRate ? 'DECELERATING' : 'HOLD_GAP'
      return this.rate
    }

    const rampSteps = this.rampUpSteps(band)
    const starting = this.rate <= watchRate
    if (!starting) this.rampStepElapsedS += dt
    const comfortCap = this.comfortCeiling(band, rampSteps, brakeSteps, remainingToLead, this.fastStart)
    if (starting && !this.worthCruising(remainingToLead, comfortCap, this.fastStart)) {
      this.phase = 'HOLD_GAP'
      this.rate = watchRate
      this.rampStepElapsedS = 0
      this.fastStart = false
      return watchRate
    }
    if (starting) {
      this.rate = Math.min(this.initialRate(rampSteps, this.fastStart), comfortCap)
      this.rampStepElapsedS = 0
    } else if (this.rate < comfortCap && this.rampStepElapsedS + 1e-9 >= this.rampDuration(this.fastStart)) {
      const nextStep = rampSteps.find(speed => speed > this.rate) ?? comfortCap
      this.rate = Math.min(nextStep, comfortCap)
      this.rampStepElapsedS = 0
    }
    // 舒适上限只约束继续升档；保持当前巡航档，直到接近实际刹车点。
    this.phase = this.rate < comfortCap ? 'ACCELERATING' : 'CRUISING'
    if (this.phase === 'CRUISING') {
      this.rampStepElapsedS = 0
      this.fastStart = false
    }
    return this.rate
  }
}
