import { clamp, lerp } from '@/core/math'
import type { ActuatorState, VehicleId } from '@/types'
import { vehicleSpec } from '@/vehicle/spec'

const IGNITION_REMAINING_S = 3
const LIFTOFF_BLEND_S = 0.8
const TIME_EPSILON_S = 1e-9

type CountdownStatus = 'idle' | 'running' | 'complete' | 'skipped'

/** 发射台上按墙钟计时的建压工况。输出只供展示，由装配层在归零后启动仿真。 */
export class LaunchCountdown {
  private readonly durationS: number
  private readonly fullEngineCount: number
  private timeRemainingS: number
  private currentStatus: CountdownStatus = 'idle'

  constructor(private readonly vehicle: VehicleId) {
    this.durationS = vehicle === 'STARSHIP' ? 3 : 5
    this.timeRemainingS = this.durationS
    this.fullEngineCount = vehicleSpec(vehicle).engineUsage.ascent
  }

  get remainingS(): number { return this.timeRemainingS }
  get status(): CountdownStatus { return this.currentStatus }

  start(): void {
    if (this.currentStatus === 'idle') this.currentStatus = 'running'
  }

  update(wallDt: number): void {
    if (this.currentStatus !== 'running' || !(wallDt > 0)) return
    this.timeRemainingS = Math.max(0, this.timeRemainingS - wallDt)
    if (this.timeRemainingS <= TIME_EPSILON_S) {
      this.timeRemainingS = 0
      this.currentStatus = 'complete'
    }
  }

  skip(): void {
    this.timeRemainingS = 0
    this.currentStatus = 'skipped'
  }

  cancel(): void {
    if (this.currentStatus === 'running') this.reset()
  }

  reset(): void {
    this.timeRemainingS = this.durationS
    this.currentStatus = 'idle'
  }

  applyToActuator(baseActuator: ActuatorState, flightTimeS = 0): ActuatorState {
    if (this.vehicle === 'STARSHIP' || this.currentStatus === 'idle' || this.currentStatus === 'skipped') {
      return baseActuator
    }

    if (this.currentStatus === 'complete') {
      // 起飞首帧延续满建压画面，随后接回仿真作动器。物理步仍使用自己的初始油门。
      if (flightTimeS >= LIFTOFF_BLEND_S) return baseActuator
      const t = flightTimeS / LIFTOFF_BLEND_S
      return {
        ...baseActuator,
        throttleActual: lerp(1, baseActuator.throttleActual, t * t * (3 - 2 * t)),
        enginesFiring: baseActuator.enginesFiring || this.fullEngineCount,
      }
    }

    const ignitionElapsedS = IGNITION_REMAINING_S - this.timeRemainingS
    if (ignitionElapsedS < -TIME_EPSILON_S) return { ...baseActuator, throttleActual: 0, enginesFiring: 0 }

    const rampS = this.vehicle === 'FALCON9' ? 0.8 : 2.4
    let enginesFiring = this.fullEngineCount
    if (this.vehicle === 'SUPER_HEAVY') {
      // 中心 3 台、中环 10 台、外环 20 台依次加入，环序与喷口挂点一致。
      if (ignitionElapsedS < 0.6 - TIME_EPSILON_S) enginesFiring = 3
      else if (ignitionElapsedS < 1.2 - TIME_EPSILON_S) enginesFiring = 13
    }
    const throttleActual = ignitionElapsedS >= rampS - TIME_EPSILON_S ? 1 : clamp(ignitionElapsedS / rampS, 0, 1)
    return { ...baseActuator, throttleActual, enginesFiring }
  }
}
