import {
  HO3_INITIAL_STATES, type AsteroidActuatorState, type AsteroidFlightEvent, type AsteroidOutcome,
  type AsteroidSimConfig, type AsteroidTelemetrySample, type AsteroidTouchdown, type ProbeState,
} from '@/core/asteroid'
import { clamp, Q, RAD, V } from '@/core/math'
import { computeAsteroidActuators, createThrusterMemory } from '@/control/thrusterAllocation'
import { computeSamplingGuidance, createGuidanceLeg } from '@/guidance/asteroid/samplingGuidance'
import { deriveProbeState, stepSpacecraft } from '@/physics/asteroid/spacecraftDynamics'
import { advanceAsteroidPhase, asteroidAbortReason, evaluateAsteroidOutcome } from '@/vehicle/asteroidStateMachine'
import { defaultAsteroidSimConfig, TIANWEN2_SPEC } from '@/vehicle/tianwen2'

export const ASTEROID_PHYSICS_DT = 0.02
const GUIDANCE_TICKS = 10
const KEYFRAME_TICKS = 500
const MAX_SAMPLES = 8192
const MAX_PERIODIC_KEYFRAMES = 1024

export function idleActuators(): AsteroidActuatorState {
  return {
    thrusterDuty: Array<number>(16).fill(0), thrustBodyN: V.zero(), torqueBodyNm: V.zero(),
    firing: false, massFlowKgS: 0, saturated: false,
  }
}

function checkedConfig(config: AsteroidSimConfig): AsteroidSimConfig {
  const limit = config.profile === 'TW2_SAMPLING' ? 16 : 256
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new RangeError(key)
  }
  if (config.dryMassKg <= 0 || config.initialPropellantKg < 0 || config.targetSampleMassG <= 0 ||
      Math.min(config.thrustScale, config.srpScale, config.surfaceFriction, config.boomStiffnessNm, config.boomDampingNsM) < 0) {
    throw new RangeError('探测器质量、接触参数或推力比例超出物理范围')
  }
  return { ...config, timeScale: clamp(config.timeScale, 0.25, limit) }
}

function initialFlight(config: AsteroidSimConfig) {
  const sampling = config.profile === 'TW2_SAMPLING'
  const initial = sampling ? HO3_INITIAL_STATES.sampling34m : HO3_INITIAL_STATES.rehearsal300m
  // 资产提供位置与小行星自转历元，任务钟从零计；探测器初始惯性悬停，天线朝外。
  const state: ProbeState = {
    t: 0, r: V.clone(initial.probePosInertial), v: V.zero(), w: V.zero(),
    q: Q.fromVectors(V.create(0, 0, 1), initial.probePosInertial),
    phase: sampling ? 'HOVER_ALIGN' : 'HOVER_300M', mProp: config.initialPropellantKg,
    asteroidQ: Q.normalize(initial.asteroidQ), asteroidOmegaBody: V.clone(initial.asteroidOmegaBody),
    sampleMassG: 0,
  }
  const derived = deriveProbeState(state, config, TIANWEN2_SPEC)
  const leg = createGuidanceLeg(state, derived)
  return {
    tick: 0, config, state, derived, leg, memory: createThrusterMemory(), actuator: idleActuators(),
    command: computeSamplingGuidance(state, derived, config, leg),
    touchdown: null as AsteroidTouchdown | null, contactTicks: 0, maxCompression: 0,
    minClearance: derived.solarArrayMinClearanceM, minAltitude: derived.surfaceAltitudeM,
  }
}

export function createAsteroidSimulation(config = defaultAsteroidSimConfig()) {
  let flight = initialFlight(checkedConfig(config))
  let outcome: AsteroidOutcome | null = null
  let paused = false
  let accumulator = 0
  const samples: AsteroidTelemetrySample[] = []
  const events: AsteroidFlightEvent[] = []
  let sampleStride = GUIDANCE_TICKS
  const keyframes: {
    flight: typeof flight; samples: number; events: number; stride: number; configChanged: boolean
  }[] = []

  function recordSample() {
    const { state, derived, actuator, command } = flight
    if (samples.length >= MAX_SAMPLES) {
      sampleStride *= 2
      const retained = samples.filter(s => Math.round(s.t / ASTEROID_PHYSICS_DT) % sampleStride === 0)
      samples.splice(0, samples.length, ...retained)
    }
    if (flight.tick % sampleStride === 0 || outcome) {
      samples.push({ t: state.t, state, derived, actuator, command })
    }
  }

  function recordEvent() {
    const { state, command } = flight
    events.push({ t: state.t, phase: state.phase, label: command.debug.reason, labelEn: command.debug.reasonEn })
  }

  function saveKeyframe(configChanged = false) {
    if (keyframes.at(-1)?.flight.tick === flight.tick) configChanged = keyframes.pop()!.configChanged || configChanged
    keyframes.push({
      flight: structuredClone(flight), samples: samples.length, events: events.length, stride: sampleStride, configChanged,
    })
    if (keyframes.length > MAX_PERIODIC_KEYFRAMES) {
      const oldest = keyframes.findIndex((frame, i) => i > 0 && !frame.configChanged)
      if (oldest > 0) keyframes.splice(oldest, 1)
    }
  }

  function startHistory() {
    samples.length = events.length = keyframes.length = 0
    sampleStride = GUIDANCE_TICKS
    recordEvent()
    recordSample()
    saveKeyframe()
  }
  startHistory()

  function step() {
    if (outcome) return
    const f = flight
    const previousPhase = f.state.phase
    f.actuator = computeAsteroidActuators(f.state, f.command, f.config, TIANWEN2_SPEC, f.memory, ASTEROID_PHYSICS_DT)
    const state = stepSpacecraft(f.state, f.actuator, f.config, TIANWEN2_SPEC, ASTEROID_PHYSICS_DT)
    state.t = ++f.tick * ASTEROID_PHYSICS_DT
    const d = deriveProbeState(state, f.config, TIANWEN2_SPEC)
    f.state = state
    f.derived = d
    f.minAltitude = Math.min(f.minAltitude, d.surfaceAltitudeM)
    f.minClearance = Math.min(f.minClearance, d.solarArrayMinClearanceM)
    f.maxCompression = Math.max(f.maxCompression, d.boomCompressionM)
    if (previousPhase === 'SAMPLING_CONTACT') f.contactTicks++
    if (!f.touchdown && d.boomCompressionM > 0) {
      const tip = V.add(state.r, Q.rotate(state.q, V.create(0, 0, -TIANWEN2_SPEC.boomLengthM)))
      f.touchdown = {
        t: state.t, normalSpeedMs: Math.abs(d.tipNormalSpeedMs), lateralSlipMs: d.tipSlipMs,
        tiltAngleDeg: d.tiltAngleRad * RAD,
        siteErrorM: V.length(V.rejectFrom(V.sub(tip, d.sitePosInertial), d.siteNormalInertial)),
      }
    }
    const verdict = evaluateAsteroidOutcome(state, d, f.config, f.leg)
    if (verdict) {
      outcome = {
        verdict, durationS: state.t, contactDurationS: f.contactTicks * ASTEROID_PHYSICS_DT,
        touchdown: f.touchdown, maxBoomCompressionM: f.maxCompression, minSolarArrayClearanceM: f.minClearance,
        minSurfaceAltitudeM: f.minAltitude, finalSurfaceAltitudeM: d.surfaceAltitudeM, sampleMassG: state.sampleMassG,
        propellantUsedKg: f.config.initialPropellantKg - state.mProp,
      }
      state.phase = ['SAMPLING_SUCCESS', 'REHEARSAL_COMPLETE', 'ABORTED_SAFE', 'PARTIAL_SAMPLE'].includes(verdict)
        ? 'COMPLETE' : 'FAILED'
      f.actuator = idleActuators()
    } else {
      state.phase = advanceAsteroidPhase(state, d, f.config, f.leg)
    }

    const changed = state.phase !== previousPhase
    if (changed) f.leg = createGuidanceLeg(state, d, state.phase === 'ABORT_ASCENT' ? asteroidAbortReason(state, d) : null)
    if (changed || f.tick % GUIDANCE_TICKS === 0) f.command = computeSamplingGuidance(state, d, f.config, f.leg)
    if (f.actuator.saturated !== f.command.debug.saturated.includes('thrusters')) {
      f.command = { ...f.command, debug: { ...f.command.debug, saturated: f.actuator.saturated ? ['thrusters'] : [] } }
    }
    if (changed) recordEvent()
    if (f.tick % GUIDANCE_TICKS === 0 || outcome) recordSample()
    if (!outcome && f.tick % KEYFRAME_TICKS === 0) saveKeyframe()
  }

  function stepBy(seconds: number) {
    const ticks = Math.floor(seconds / ASTEROID_PHYSICS_DT + 1e-9)
    let count = 0
    while (count < ticks && !outcome) {
      step()
      count++
    }
    return count
  }

  function reset(nextConfig = flight.config) {
    flight = initialFlight(checkedConfig(nextConfig))
    paused = false
    outcome = null
    accumulator = 0
    startHistory()
  }

  return {
    get config() { return flight.config },
    get state() { return flight.state },
    get derived() { return flight.derived },
    get command() { return flight.command },
    get actuator() { return flight.actuator },
    get outcome() { return outcome },
    get stopReason() { return outcome?.verdict ?? null },
    get paused() { return paused },
    get accumulatedTimeS() { return accumulator },
    telemetry: {
      samples: (): readonly AsteroidTelemetrySample[] => samples,
      events: (): readonly AsteroidFlightEvent[] => events,
      latest: () => samples.at(-1)!,
    },
    setPaused(value: boolean) { paused = value },
    step, stepBy, reset,
    advance(wallDt: number) {
      if (paused || outcome || !(wallDt > 0)) return 0
      accumulator += Math.min(0.1, wallDt) * flight.config.timeScale
      const count = stepBy(accumulator)
      accumulator -= count * ASTEROID_PHYSICS_DT
      return count
    },
    rewindTo(targetTimeS: number) {
      const tick = Math.round(clamp(targetTimeS, 0, flight.state.t) / ASTEROID_PHYSICS_DT)
      if (!(tick < flight.tick)) return { rewound: false, t: flight.state.t }
      while (keyframes.at(-1)!.flight.tick > tick) keyframes.pop()
      const frame = keyframes.at(-1)!
      const timeScale = flight.config.timeScale
      outcome = null
      accumulator = 0
      if (frame.stride === sampleStride) {
        flight = structuredClone(frame.flight)
        samples.length = frame.samples
        events.length = frame.events
      } else {
        // 回到抽稀之前时，旧的高频样本已被丢弃。由初始帧和历史调参帧重建精确前缀。
        const edits = keyframes.filter(k => k.configChanged && k.flight.tick > 0)
        flight = structuredClone(keyframes[0]!.flight)
        startHistory()
        for (const edit of edits) {
          while (flight.tick < edit.flight.tick) step()
          flight = structuredClone(edit.flight)
          saveKeyframe(true)
        }
      }
      while (flight.tick < tick && !outcome) step()
      flight.config = { ...flight.config, timeScale }
      paused = true
      return { rewound: true, t: flight.state.t }
    },
    updateConfig(patch: Partial<AsteroidSimConfig>) {
      const next = checkedConfig({ ...flight.config, ...patch })
      if (next.profile !== flight.config.profile || next.initialPropellantKg !== flight.config.initialPropellantKg) {
        reset(next)
        return
      }
      flight.config = next
      if (!outcome && Object.keys(patch).some(key => key !== 'timeScale')) {
        flight.derived = deriveProbeState(flight.state, next, TIANWEN2_SPEC)
        flight.command = computeSamplingGuidance(flight.state, flight.derived, next, flight.leg)
        if (flight.tick === 0) {
          samples.length = events.length = 0
          recordEvent()
          recordSample()
        }
        saveKeyframe(true)
      }
    },
  }
}

export type AsteroidFlightSession = ReturnType<typeof createAsteroidSimulation>
