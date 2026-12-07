import { HO3_PHYSICAL, HO3_REHEARSAL_DURATION_S, HO3_REHEARSAL_PHASES,
  getHo3RehearsalFrames, sampleRehearsalAt, type AsteroidFlightEvent, type AsteroidOutcome,
  type AsteroidSimConfig, type AsteroidTelemetrySample, type ProbeState } from '@/core/asteroid'
import { clamp, DEG, Q, V } from '@/core/math'
import { deriveProbeState } from '@/physics/asteroid/spacecraftDynamics'
import { defaultAsteroidSimConfig, TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { ASTEROID_PHYSICS_DT, idleActuators, type AsteroidFlightSession } from './asteroidSimulation'

const bodyX = V.create(1, 0, 0), bodyZ = V.create(0, 0, 1)
const sun = HO3_PHYSICAL.sunDirectionInertial
const inertia = V.fromArray(HO3_PHYSICAL.inertiaRatios)
const defaults = () => defaultAsteroidSimConfig('TW2_REHEARSAL_REPLAY')

export function createAsteroidReplay(initialConfig = defaults()) {
  let config = defaults()
  let paused = false
  const actuator = idleActuators()
  const frames = getHo3RehearsalFrames()
  const events: readonly AsteroidFlightEvent[] = HO3_REHEARSAL_PHASES.map(({ t0, phase, labelZh, labelEn }) =>
    ({ t: t0, phase, label: labelZh, labelEn }))

  function snapshot(rehearsal: ReturnType<typeof sampleRehearsalAt>): AsteroidTelemetrySample {
    const { t, probeInertial: r, velocityInertial: v, asteroidQ, phaseSpan } = rehearsal
    const z = V.normalize(r)
    const projected = V.rejectFrom(sun, z)
    const projectionLength = V.length(projected)
    const x = projectionLength > 1e-8 ? V.scale(projected, 1 / projectionLength) : V.anyPerpendicular(z)
    const align = Q.fromVectors(bodyZ, z)
    const initialX = Q.rotate(align, bodyX)
    const twist = Math.atan2(V.dot(V.cross(initialX, x), z), V.dot(initialX, x))
    const q = Q.multiply(Q.fromAxisAngle(z, twist), align)
    const transverse = V.scale(V.cross(z, v), 1 / V.length(r))
    const rollRate = projectionLength > 1e-8 ? V.dot(sun, z) * V.dot(transverse, x) / projectionLength : 0
    const omegaCmdInertial = V.add(transverse, V.scale(z, rollRate))

    // +Z ACI 为守恒角动量方向。主惯量反演角速度方向，模长取实拍重建值。
    const omega = V.divComponents(Q.rotateInverse(asteroidQ, bodyZ), inertia)
    const asteroidOmegaBody = V.scale(V.normalize(omega), rehearsal.spinRateDegMin * DEG / 60)
    const state: ProbeState = { t, r, v, q, w: Q.rotateInverse(q, omegaCmdInertial), mProp: config.initialPropellantKg,
      phase: phaseSpan.phase, asteroidQ, asteroidOmegaBody, sampleMassG: 0 }
    const derived = deriveProbeState(state, config, TIANWEN2_SPEC)
    derived.surfaceAltitudeM = rehearsal.altitudeM
    derived.radialSpeedMs = rehearsal.radialSpeedMs
    derived.inertialSpeedMs = rehearsal.inertialSpeedMs
    derived.lateralSlipMs = Math.sqrt(Math.max(0, rehearsal.surfaceSpeedMs ** 2 - rehearsal.radialSpeedMs ** 2))
    return { t, state, derived, actuator, command: {
      aCmdInertial: V.zero(), qCmd: q, omegaCmdInertial, alphaCmdInertial: V.zero(), holdDownForceN: 0, abortTriggered: false,
      debug: { tGo: phaseSpan.t1 - t, posErrorM: 0, velErrorMs: 0, attitudeErrorDeg: 0, ffCentripetalMs2: 0,
        ffCoriolisMs2: 0, ffEulerMs2: 0, ffGravitySrpMs2: 0, solarClearanceM: derived.solarArrayMinClearanceM,
        saturated: [], reason: phaseSpan.labelZh, reasonEn: phaseSpan.labelEn },
    } }
  }

  // 建立只读遥测一次。拖动进度和暂停后的逐帧绘制都不会重建历史。
  const samples: readonly AsteroidTelemetrySample[] = frames.map(frame => snapshot(sampleRehearsalAt(frame.t)))
  const completion: AsteroidOutcome = {
    verdict: 'REHEARSAL_COMPLETE', durationS: HO3_REHEARSAL_DURATION_S, touchdown: null,
    minSurfaceAltitudeM: Math.min(...samples.map(sample => sample.derived.surfaceAltitudeM)),
    minSolarArrayClearanceM: Math.min(...samples.map(sample => sample.derived.solarArrayMinClearanceM)),
    finalSurfaceAltitudeM: samples.at(-1)!.derived.surfaceAltitudeM,
    contactDurationS: 0, maxBoomCompressionM: 0, sampleMassG: 0, propellantUsedKg: 0,
  }
  let rehearsal = sampleRehearsalAt(0)
  let current = samples[0]!
  const finished = () => current.t >= HO3_REHEARSAL_DURATION_S
  const speed = (value: number) => Number.isFinite(value) ? clamp(value, 1, 512) : config.timeScale

  function seekTo(targetTimeS: number) {
    if (targetTimeS !== current.t) {
      rehearsal = sampleRehearsalAt(targetTimeS)
      current = rehearsal.t === rehearsal.frame.t ? samples[rehearsal.frameIndex]! : snapshot(rehearsal)
    }
    return current.t
  }

  function stepBy(seconds: number) {
    if (!(seconds > 0) || finished()) return 0
    const before = current.t
    return Math.floor((seekTo(before + seconds) - before) / ASTEROID_PHYSICS_DT + 1e-9)
  }

  function reset(nextConfig = config) {
    config = { ...config, timeScale: speed(nextConfig.timeScale) }
    paused = false
    seekTo(0)
  }
  reset(initialConfig)

  return {
    get config() { return config },
    get state() { return current.state },
    get derived() { return current.derived },
    get command() { return current.command },
    get outcome() { return finished() ? completion : null },
    get stopReason() { return finished() ? completion.verdict : null },
    get paused() { return paused },
    accumulatedTimeS: 0,
    get rehearsal() { return rehearsal },
    actuator,
    telemetry: { samples: () => samples, events: () => events, latest: () => current },
    setPaused(value: boolean) { paused = value },
    step: () => { stepBy(ASTEROID_PHYSICS_DT) },
    stepBy, reset, seekTo,
    advance(wallDt: number) { return paused ? 0 : stepBy(Math.min(0.1, wallDt) * config.timeScale) },
    rewindTo(targetTimeS: number) {
      const t = clamp(targetTimeS, 0, current.t)
      if (!(t < current.t)) return { rewound: false, t: current.t }
      paused = true
      return { rewound: true, t: seekTo(t) }
    },
    updateConfig(patch: Partial<AsteroidSimConfig>) {
      if (patch.timeScale !== undefined) config = { ...config, timeScale: speed(patch.timeScale) }
    },
  } satisfies AsteroidFlightSession & { seekTo: typeof seekTo; rehearsal: typeof rehearsal }
}
