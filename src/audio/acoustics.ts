import { clamp, DEG, lerp, smoothstep } from '@/core/math'
import type { AudioListenerPose, BoosterId, DerivedState } from '@/types'

export type { AudioListenerPose } from '@/types'

export interface AcousticFrameInput {
  listener: AudioListenerPose
  ambientPressurePa: number
  enginesFiring: number
  totalEngines: number
  throttle: number
  timeScale: number
  dynamicPressurePa: number
  mach: number
  rcsFiring: boolean
}

export interface AcousticParams {
  atmGain: number
  atmLpfHz: number
  distanceGain: number
  distanceLpfHz: number
  angleGain: number
  angleCrackleBoost: number
  angleLpfScale: number
  engineGain: number
  engineLpfHz: number
  crackleGain: number
  padReflectionGain: number
  hullRumbleGain: number
  hullLpfHz: number
  aeroGain: number
  aeroLpfHz: number
  rcsGain: number
  thrustFactor: number
  pan: number
  dopplerRate: number
  playbackRate: number
}

export function computeAcousticParams(input: AcousticFrameInput): AcousticParams {
  const { cameraMode, cameraPosition, cameraRight, cameraVelocity, nozzlePosition,
    exhaustDirection, rocketVelocity, groundClearanceM } = input.listener
  const onboard = cameraMode === 'ONBOARD'
  const pressureRatio = clamp(input.ambientPressurePa / 101_325, 0, 1)
  const atmGain = pressureRatio ** 0.42
  const atmLpfHz = lerp(360, 11_000, smoothstep(-5, 0, Math.log10(pressureRatio)))

  const dx = cameraPosition.x - nozzlePosition.x
  const dy = cameraPosition.y - nozzlePosition.y
  const dz = cameraPosition.z - nozzlePosition.z
  const distanceM = Math.hypot(dx, dy, dz)
  const inverseDistance = distanceM > 0 ? 1 / distanceM : 0
  const toCameraX = dx * inverseDistance
  const toCameraY = dy * inverseDistance
  const toCameraZ = dz * inverseDistance
  const distanceGain = 1 / (1 + (distanceM / 90) ** 1.15)
  const absorption = smoothstep(0, Math.log(2500 / 30), Math.log(distanceM / 30))
  const distanceLpfHz = 12_000 * (420 / 12_000) ** absorption

  const exhaustLength = Math.hypot(exhaustDirection.x, exhaustDirection.y, exhaustDirection.z) || 1
  const cosTheta = (toCameraX * exhaustDirection.x + toCameraY * exhaustDirection.y + toCameraZ * exhaustDirection.z) / exhaustLength
  const theta = Math.acos(clamp(cosTheta, -1, 1))
  const cone = Math.exp(-(((theta - 45 * DEG) / (26 * DEG)) ** 2))
  const shadow = smoothstep(100 * DEG, Math.PI, theta)
  const angleGain = 1.02 - 0.42 * (theta / Math.PI) ** 2 + 0.25625 * cone
  const angleCrackleBoost = lerp(0.92, 0.35, shadow) + 0.53 * cone
  const angleLpfScale = lerp(1, 0.48, shadow)
  const pan = onboard ? 0 : clamp(
    -(cameraRight.x * toCameraX + cameraRight.y * toCameraY + cameraRight.z * toCameraZ), -0.85, 0.85,
  )

  const vRadial = (rocketVelocity.x - cameraVelocity.x) * toCameraX
    + (rocketVelocity.y - cameraVelocity.y) * toCameraY
    + (rocketVelocity.z - cameraVelocity.z) * toCameraZ
  const dopplerRate = onboard ? 1 : clamp(1 / (1 - clamp(vRadial / 340, -0.35, 0.28)), 0.72, 1.38)
  const thrustFactor = input.enginesFiring > 0
    ? (input.enginesFiring / input.totalEngines) ** 0.58 * (0.35 + 0.65 * clamp(input.throttle, 0, 1))
    : 0

  const fast = clamp(Math.log2(input.timeScale) / 3, 0, 1)
  const slowRate = clamp(input.timeScale ** 0.18, 0.78, 1)
  const timeGain = lerp(1, 0.72, fast)
  const timeLpfScale = lerp(1, 0.72, fast)
  const airMix = thrustFactor * distanceGain * timeGain
  const engineGain = airMix * atmGain * angleGain
  const padReflectionGain = airMix * atmGain * clamp(1 - groundClearanceM / 180, 0, 1) ** 2
  const hullRumbleGain = thrustFactor * timeGain * (onboard
    ? lerp(0.32, 0.08, pressureRatio)
    : 0.05 * (1 - pressureRatio) ** 2 * distanceGain)

  const q = Math.max(0, input.dynamicPressurePa)
  const mach = Math.max(0, input.mach)
  const reentry = smoothstep(2, 12, mach)
  const aeroGain = 0.62 * (q / (q + 6500)) * (mach / (mach + 0.45))
    * (onboard ? 0.55 : distanceGain * pressureRatio ** 0.12) * timeGain
  const aeroLpfHz = clamp(Math.min(lerp(1900, 6700, reentry), distanceLpfHz, onboard ? 2600 : atmLpfHz) * timeLpfScale, 120, 6700)
  const rcsGain = input.rcsFiring ? 0.23 * timeGain * (onboard ? 1 : distanceGain * atmGain) : 0

  return {
    atmGain, atmLpfHz, distanceGain, distanceLpfHz, angleGain, angleCrackleBoost, angleLpfScale,
    engineGain,
    engineLpfHz: clamp(Math.min(atmLpfHz, distanceLpfHz) * angleLpfScale * timeLpfScale, 120, 12_000),
    crackleGain: airMix * pressureRatio ** 0.75 * angleCrackleBoost,
    padReflectionGain, hullRumbleGain, hullLpfHz: onboard ? 220 : 150,
    aeroGain, aeroLpfHz, rcsGain, thrustFactor, pan, dopplerRate,
    playbackRate: dopplerRate * slowRate,
  }
}

/** 三枚同型号发动机组共用音色。非相干声源的功率相加，再还原为振幅。 */
export function mixBoosterAcoustics(frames: readonly AcousticFrameInput[]) {
  let engine = 0, crackle = 0, pad = 0, hull = 0, aero = 0, rcs = 0
  let thrustPan = 0, glidePan = 0, rate = 0, engineLpf = 0, hullLpf = 0, aeroLpf = 0
  for (const frame of frames) {
    const p = computeAcousticParams(frame)
    const thrustPower = p.engineGain ** 2 + p.hullRumbleGain ** 2
    const glidePower = p.aeroGain ** 2 + p.rcsGain ** 2
    engine += p.engineGain ** 2
    crackle += p.crackleGain ** 2
    pad += p.padReflectionGain ** 2
    hull += p.hullRumbleGain ** 2
    aero += p.aeroGain ** 2
    rcs += p.rcsGain ** 2
    thrustPan += p.pan * thrustPower
    glidePan += p.pan * glidePower
    rate += p.playbackRate * (thrustPower + glidePower)
    engineLpf += p.engineLpfHz * p.engineGain ** 2
    hullLpf += p.hullLpfHz * p.hullRumbleGain ** 2
    aeroLpf += p.aeroLpfHz * p.aeroGain ** 2
  }
  const thrustPower = engine + hull
  const glidePower = aero + rcs
  const weight = thrustPower + glidePower
  const amplitude = (power: number) => Math.min(1, Math.sqrt(power))
  return {
    engineGain: amplitude(engine), crackleGain: amplitude(crackle), padReflectionGain: amplitude(pad),
    hullRumbleGain: amplitude(hull), aeroGain: amplitude(aero), rcsGain: amplitude(rcs),
    engineLpfHz: engine ? engineLpf / engine : 360, hullLpfHz: hull ? hullLpf / hull : 150,
    aeroLpfHz: aero ? aeroLpf / aero : 120, playbackRate: weight ? rate / weight : 1,
    pan: thrustPower ? thrustPan / thrustPower : glidePower ? glidePan / glidePower : 0,
  }
}

/** 每枚助推器按自身仿真时钟检测下降穿障；回退只撤销目的时刻之后的音爆。 */
export class BoosterSonicBoomTracker {
  private readonly history = new Map<BoosterId, { t: number; mach: number; boomTime: number | null }>()

  reset(): void { this.history.clear() }

  sample(id: BoosterId, t: number, { mach, verticalSpeed }: Pick<DerivedState, 'mach' | 'verticalSpeed'>): boolean {
    const prev = this.history.get(id)
    let boomTime = prev?.boomTime ?? null
    if (boomTime !== null && t < boomTime) boomTime = null
    const crossed = !!prev && t > prev.t && boomTime === null && verticalSpeed < 0 && prev.mach >= 1 && mach < 1
    this.history.set(id, { t, mach, boomTime: crossed ? t : boomTime })
    return crossed
  }
}
