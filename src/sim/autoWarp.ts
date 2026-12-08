import { TIMING } from '@/core/constants'
import { NEW_SHEPARD_CAPSULE_CHUTES } from '@/physics/parachute'
import type { CompanionSnapshot, Phase } from '@/types'
import type { TimelineAlarm } from './alarmClock'

export interface AutoWarpConfig {
  enabled: boolean
  maxRate: number | null
  watchRate: number
  holdSeconds: number
}

export type AutoWarpPhase = 'OFF' | 'ACCELERATING' | 'CRUISING' | 'DECELERATING' | 'OBSERVING' | 'HOLD_FINAL' | 'IDLE'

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
  companion?: CompanionSnapshot | null
  boosterPhase?: Phase
}

function isSuborbitalObservation(companion: CompanionSnapshot, boosterPhase: Phase | undefined, leadS: number): boolean {
  if (boosterPhase === 'LANDING_BURN' || boosterPhase === 'LEG_DEPLOY' || companion.phase === 'RETRO_CUSHION') return true
  const { phase, chuteState, altitudeAglM, verticalSpeedMs } = companion
  if (phase === 'ATTACHED' || phase === 'TOUCHDOWN' || verticalSpeedMs >= 0) return false
  const [drogue, main] = NEW_SHEPARD_CAPSULE_CHUTES.stages
  const trigger = phase === 'COASTING' ? drogue.deployAltitudeAgl
    : phase === 'DROGUE_DESCENT' ? main.deployAltitudeAgl : NEW_SHEPARD_CAPSULE_CHUTES.retroCushion.triggerAltitudeAgl
  const inflating = phase === 'DROGUE_DESCENT' ? chuteState[0]!.inflation < 1
    : phase === 'MAIN_CHUTE_DESCENT' && chuteState[1]!.inflation < 1
  return inflating || altitudeAglM - trigger <= -verticalSpeedMs * leadS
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
  private phase: AutoWarpPhase = 'OFF'
  private rate = 1
  private holdRemainingS = 0
  private observedAlarm: Readonly<TimelineAlarm> | null = null
  private skippedFinalHold = false
  private rampStepElapsedS = 0
  private fastStart = false
  private brakingAlarmId: string | null = null
  private timeS = 0
  private alarms: readonly Readonly<TimelineAlarm>[] = []
  private observingSuborbital = false
  readonly leadInSeconds: number
  private readonly rampStepWallSeconds: number
  private readonly brakeStepWallSeconds: number
  private readonly minCruiseGapSeconds: number

  constructor(
    private availableSpeeds: readonly number[],
    config: Partial<AutoWarpConfig> = {},
    {
      leadInSeconds = 2,
      rampStepWallSeconds = 0.45,
      brakeStepWallSeconds = 0.8,
      minCruiseGapSeconds = 15,
    } = {},
  ) {
    this.settings = { enabled: false, maxRate: null, watchRate: 1, holdSeconds: 15, ...config }
    this.leadInSeconds = leadInSeconds
    this.rampStepWallSeconds = rampStepWallSeconds
    this.brakeStepWallSeconds = brakeStepWallSeconds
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

  private speedBand(watchRate: number, maxRate: number): number[] {
    const band = this.availableSpeeds.filter(speed => speed >= watchRate && speed <= maxRate)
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

  /** 按当前节点距离计算大跨度利落刹车的允许上限倍速。 */
  private brakeCeiling(steps: readonly number[], remainingToLead: number): number {
    if (steps.length <= 1 || remainingToLead <= 0) return steps[0]!
    let threshold = 0
    let allowed = steps[0]!
    for (let i = 1; i < steps.length; i++) {
      const lower = steps[i - 1]!
      const stepSpan = i === 1 ? 0.5 * lower : this.brakeStepWallSeconds * lower
      threshold += stepSpan
      if (remainingToLead < threshold) break
      allowed = steps[i]!
    }
    return allowed
  }

  reset(availableSpeeds = this.availableSpeeds): void {
    this.availableSpeeds = availableSpeeds
    this.sanitizeRates()
    this.timeS = 0
    this.alarms = []
    this.observingSuborbital = false
    this.skippedFinalHold = false
    this.fastStart = false
    this.clearObservation()
  }

  updateConfig(patch: Partial<AutoWarpConfig>): void {
    const previous = this.settings
    this.settings = { ...previous, ...patch }
    this.sanitizeRates()
    if (previous.enabled !== this.enabled) {
      this.skippedFinalHold = false
      this.fastStart = false
      this.clearObservation()
    }
    if (this.rate === previous.watchRate) this.rate = this.settings.watchRate
  }

  setEnabled(enabled: boolean): void { this.updateConfig({ enabled }) }
  disable(): void { this.setEnabled(false) }

  skipObservation(): void {
    if (this.phase === 'HOLD_FINAL') this.skippedFinalHold = true
    if (this.phase === 'OBSERVING' || this.phase === 'HOLD_FINAL') {
      this.fastStart = true
      this.clearObservation()
    }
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
    this.rate = this.observingSuborbital ? 1 : this.settings.watchRate
    return this.rate
  }

  /** 返回本帧接管的倍速。暂停、倒计时和手动播放时返回 null。 */
  tick({ timeS, wallDt, alarms, paused, countingDown, finished, terminalPhase, companion, boosterPhase }: AutoWarpFrame): number | null {
    this.timeS = timeS
    this.alarms = alarms
    if (!this.enabled) return null
    if (finished) {
      this.fastStart = false
      this.clearObservation()
      return null
    }
    if (countingDown) return null
    const { watchRate } = this.settings
    const maxRate = this.settings.maxRate ?? this.availableSpeeds.at(-1) ?? watchRate
    this.observingSuborbital = companion != null && isSuborbitalObservation(companion, boosterPhase,
      this.leadInSeconds + TIMING.maxFrameTime * maxRate)
    if (this.phase !== 'HOLD_FINAL' && !this.skippedFinalHold) {
      const terminal = alarms.find(alarm => alarm.enabled && alarm.terminalHold &&
        alarm.timeS - this.leadInSeconds <= timeS + 1e-9)
      if (terminal || terminalPhase) {
        this.phase = 'HOLD_FINAL'
        this.rate = watchRate
        this.holdRemainingS = 0
        this.rampStepElapsedS = 0
        this.brakingAlarmId = null
        this.observedAlarm = terminal ?? null
      }
    }
    if (paused) return null
    if (this.observingSuborbital) {
      this.phase = 'OBSERVING'
      this.rate = 1
      this.holdRemainingS = Math.max(0, this.holdRemainingS - Math.min(wallDt, TIMING.maxFrameTime))
      return this.rate
    }
    if (this.phase === 'HOLD_FINAL') return watchRate
    const dt = Math.max(0, Math.min(wallDt, 0.1))
    if (this.phase === 'OBSERVING') {
      this.holdRemainingS = Math.max(0, this.holdRemainingS - dt)
      if (this.holdRemainingS > 1e-9) return watchRate
      this.clearObservation()
    }
    const next = this.nextAlarm()
    if (!next) {
      this.phase = 'IDLE'
      this.rate = watchRate
      this.rampStepElapsedS = 0
      this.brakingAlarmId = null
      this.fastStart = false
      return watchRate
    }
    const remainingToLead = next.timeS - this.leadInSeconds - timeS
    const band = this.speedBand(watchRate, maxRate)
    const rampSteps = this.rampUpSteps(band)
    const brakeSteps = this.brakeSteps(band)
    const brakeLimit = this.brakeCeiling(brakeSteps, remainingToLead)
    // 短间隔内仅允许维持当前档位或继续减速，防止刚观察完或调高上限时逆向急加速。
    const shortGapCap = remainingToLead < this.minCruiseGapSeconds ? this.rate : maxRate
    const ceiling = Math.min(maxRate, shortGapCap, brakeLimit)

    // 已经针对该节点进入刹车段后，只允许维持或继续向下收束。
    const alreadyBraking = this.brakingAlarmId === next.id
    let rate: number
    if (alreadyBraking || ceiling < this.rate) {
      this.brakingAlarmId = next.id
      this.rampStepElapsedS = 0
      this.fastStart = false
      rate = brakeSteps[0]!
      for (const speed of brakeSteps) {
        if (speed > ceiling) break
        rate = speed
      }
      if (rate > this.rate) rate = this.rate
      this.phase = 'DECELERATING'
    } else if (this.rate >= ceiling) {
      this.rampStepElapsedS = 0
      this.fastStart = false
      rate = ceiling
      this.phase = rate === maxRate && rate > watchRate ? 'CRUISING' : 'DECELERATING'
    } else {
      // 渐进启动：按墙钟节拍逐步抬升倍速，点击「立即加速」时起步更利落。
      const stepDuration = this.fastStart ? this.rampStepWallSeconds * 0.55 : this.rampStepWallSeconds
      if (this.rate <= watchRate) {
        // 刚起跑即抬升至第一加速档（若主动跳过且有多档则起步更干脆），避免停在 1× 显得没响应。
        const initialIndex = this.fastStart && rampSteps.length > 2 ? 2 : 1
        const candidate = rampSteps[Math.min(initialIndex, rampSteps.length - 1)]!
        rate = Math.min(candidate, ceiling)
        // 把候选档位向下对齐到合法档位
        let snapped = band[0]!
        for (const speed of band) {
          if (speed > rate) break
          snapped = speed
        }
        rate = snapped
        this.rampStepElapsedS = 0
      } else {
        this.rampStepElapsedS += dt
        if (this.rampStepElapsedS + 1e-9 >= stepDuration) {
          this.rampStepElapsedS = 0
          const nextStep = rampSteps.find(speed => speed > this.rate) ?? ceiling
          let snapped = band[0]!
          for (const speed of band) {
            if (speed > Math.min(nextStep, ceiling)) break
            snapped = speed
          }
          rate = snapped
        } else {
          rate = this.rate
        }
      }
      if (rate >= maxRate && rate > watchRate) {
        this.phase = 'CRUISING'
        this.fastStart = false
      } else if (rate >= ceiling && brakeLimit < maxRate) {
        this.brakingAlarmId = next.id
        this.phase = 'DECELERATING'
        this.fastStart = false
      } else if (rate > watchRate) {
        this.phase = 'ACCELERATING'
      } else {
        this.phase = 'DECELERATING'
      }
    }
    this.rate = rate
    return rate
  }
}
