import { LUNAR_COARSE_CAMERA, LUNAR_FULL_DESCENT, LUNAR_LIDAR, LUNAR_LIMITS, LUNAR_MAIN_ENGINE, LUNAR_RCS } from '@/core/lunar/lunarConstants'
import { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import { moonRadialUp, moonSphericalAltitudeM } from '@/core/lunar/moonGeometry'
import type {
  CoarseHazardMap, LidarScanObservation, LunarCommand, LunarDecision, LunarNavigation, LunarOutcome, LunarPhase, LunarRenderFrame,
  LunarSimConfig, LunarState, LunarTelemetrySample, OpticalCoarseObservation,
} from '@/core/lunar/types'
import { V } from '@/core/math'
import { selectCoarseTarget } from '@/guidance/lunar/coarseAvoidance'
import { createFullDescentPlan, guideFullDescent, type CoarseDivert } from '@/guidance/lunar/fullDescentGuidance'
import { createLunarGuidanceState, updateLunarGuidance } from '@/guidance/lunar/hdaGuidance'
import { createInitialFullDescentState, createInitialLunarState, fullDescentAltitudeM, integrateLunarDynamics, lunarTiltRad } from '@/physics/lunar/lunarDynamics'
import { lunarNadirRange, readLunarNavigation, simulateLidarScan, simulateOpticalCoarseCamera } from '@/physics/lunar/sensorSimulation'
import { CHANGE4 } from '@/vehicle/change4'
import { lunarTerminalOutcome, nextLunarPhase } from '@/vehicle/lunarStateMachine'
import type { Vec3 } from '@/types'

export const LUNAR_PHYSICS_DT = 1 / 200
const GUIDANCE_INTERVAL = 20
const SCAN_TICKS = Math.round(LUNAR_LIDAR.durationS / LUNAR_PHYSICS_DT)
const OPTICAL_EXPOSURE_S = 0.25
export const LUNAR_PHASE_LABELS: Record<LunarPhase, LunarDecision['reason']> = {
  MAIN_BRAKING: ['主减速', 'Main braking'],
  PITCH_UP: ['快速调整', 'Pitch-up'],
  COARSE_AVOIDANCE: ['光学粗避障', 'Optical coarse avoidance'],
  APPROACH_DESCENT: ['接近减速', 'Approach braking'],
  HOVER_SCAN: ['100 m 悬停扫描', '100 m hover scan'],
  AVOIDANCE_TRANSLATE: ['自主避障平移', 'Autonomous divert'],
  SLOW_DESCENT: ['垂直缓降', 'Final descent'],
  FREE_FALL_TOUCHDOWN: ['自由落体与四腿缓冲', 'Free fall and four-leg impact absorption'],
  TOUCHDOWN: ['着陆完成', 'Landing complete'],
  FAILED: ['着陆失败', 'Landing failed'],
}
export const LUNAR_OUTCOME_LABELS: Record<LunarOutcome, LunarDecision['reason']> = {
  SAFE_TOUCHDOWN: ['安全着陆', 'Safe touchdown'],
  HARD_LANDING: ['硬着陆', 'Hard landing'],
  NOZZLE_STRIKE: ['主喷管撞击', 'Main nozzle strike'],
  TIP_OVER: ['倾翻', 'Tip-over'],
  PROPELLANT_EXHAUSTED: ['推进剂耗尽', 'Propellant exhausted'],
}

interface PendingScan {
  readonly nav: LunarNavigation
  readonly state: LunarState
  readonly type: 'SCAN_100' | 'SCAN_45'
  readonly readyTick: number
}
interface OpticalScan {
  readonly nav: LunarNavigation
  readonly observation?: OpticalCoarseObservation
  readonly map?: CoarseHazardMap
  readonly divert?: CoarseDivert
}
interface FlightSnapshot {
  readonly tick: number
  readonly state: LunarState
  readonly phaseEnteredAt: number
  readonly guidance: ReturnType<typeof createLunarGuidanceState>
  readonly command: LunarCommand
  readonly pendingScan?: PendingScan
  readonly scan?: LidarScanObservation
  readonly scanStartedAt?: number
  readonly gammaCutoff?: LunarRenderFrame['gammaCutoff']
  readonly optical?: OpticalScan
}

export function createLunarSimulation(input: LunarSimConfig) {
  const config: LunarSimConfig = { ...input, customObstacles: input.customObstacles.map(obstacle => ({ ...obstacle })) }
  const terrain = new LunarTerrainField(config)
  const fullDescent = config.profile === 'CE4_FULL_DESCENT' ? createFullDescentPlan(config.initialPropellantKg) : undefined
  const initial = fullDescent ? createInitialFullDescentState(config.initialPropellantKg, fullDescent.entry)
    : createInitialLunarState(terrain, config.initialPropellantKg, CHANGE4.initialAltitudeM)
  const range = (position: Vec3) => fullDescent ? fullDescentAltitudeM(position, terrain) : lunarNadirRange(position, terrain)
  let flight: FlightSnapshot = {
    tick: 0, state: initial, phaseEnteredAt: 0, guidance: createLunarGuidanceState(),
    command: { thrustN: initial.thrustN, attitude: initial.attitude, cutoff: false },
  }
  let paused = true
  let timeScale = fullDescent ? Math.min(config.timeScale, 32) : config.timeScale
  let stepCredit = 0
  const telemetry: LunarTelemetrySample[] = []
  const events: LunarDecision[] = [{ t: 0, code: 'PHASE', reason: LUNAR_PHASE_LABELS[initial.phase], position: initial.position }]
  const checkpoints: { flight: FlightSnapshot; telemetryLength: number; eventsLength: number }[] = []

  function sample() {
    const state = flight.state
    const up = fullDescent ? moonRadialUp(state.position) : undefined
    const verticalSpeed = up ? V.dot(state.velocity, up) : state.velocity.z
    telemetry.push({
      t: state.t, phase: state.phase, position: state.position,
      altitudeM: range(state.position), verticalSpeed,
      horizontalSpeed: up ? V.length(V.sub(state.velocity, V.scale(up, verticalSpeed))) : Math.hypot(state.velocity.x, state.velocity.y),
      tiltRad: lunarTiltRad(state, up), propellantKg: state.propellantKg, thrustN: state.thrustN,
      rcsTorqueNm: state.rcsTorqueNm, nozzleClearanceM: state.nozzleClearanceM,
      legCompression: state.legs.map(leg => leg.compressionM),
    })
  }

  function checkpoint() {
    checkpoints.push({ flight, telemetryLength: telemetry.length, eventsLength: events.length })
  }

  function physicsStep(): void {
    let { tick, state, phaseEnteredAt, guidance, command, pendingScan, scan, scanStartedAt, gammaCutoff, optical } = flight
    if (state.outcome) return
    const startingPhase = state.phase
    if (tick % GUIDANCE_INTERVAL === 0 && !state.gammaLatched) {
      let nav = readLunarNavigation(state, terrain)
      let phase: LunarPhase
      const highPhase = state.phase === 'MAIN_BRAKING' || state.phase === 'PITCH_UP' || state.phase === 'COARSE_AVOIDANCE'
      if (fullDescent && highPhase) {
        const altitudeM = range(state.position)
        nav = { ...nav, altitudeM, gammaCutoff: altitudeM <= LUNAR_LIMITS.gammaCutoffM }
        if (state.phase === 'COARSE_AVOIDANCE' && !optical && nav.altitudeM <= LUNAR_COARSE_CAMERA.altitudeM) {
          optical = { nav }
          events.push({ t: nav.t, code: 'COARSE_SCAN', position: nav.position,
            reason: ['约 2 km，启动月面光学成像。', 'At 2 km, starting optical surface imaging.'] })
        }
        if (optical && !optical.observation && nav.t - optical.nav.t >= OPTICAL_EXPOSURE_S) {
          const observation = simulateOpticalCoarseCamera(terrain, optical.nav, { seed: config.seed })
          const { map, target } = selectCoarseTarget(observation)
          optical = { ...optical, observation, map, divert: target ? { t: nav.t, from: nav.position, to: target } : undefined }
          events.push(target ? {
            t: nav.t, code: 'COARSE_TARGET_SELECTED', position: { ...target, z: 0 },
            reason: ['光学阴影与纹理判为安全，执行粗避障平移。', 'Optical shadow and texture analysis verified the coarse divert site.'],
          } : {
            t: nav.t, code: 'NO_TARGET', position: nav.position,
            reason: ['光学图内未确认可达安全区，保持当前进近点。', 'No reachable coarse site was verified. Holding the approach aimpoint.'],
          })
        }
        const aim = optical?.divert?.to ?? LUNAR_FULL_DESCENT.coarseAim
        const readyForHandover = Boolean(optical?.observation) && Math.hypot(nav.position.x - aim.x, nav.position.y - aim.y) < 2
          && Math.hypot(nav.velocity.x, nav.velocity.y) < 0.65
        phase = nextLunarPhase(state.phase, nav, false, false, {
          pitchUpAtS: fullDescent.pitchUpAtS, phaseSince: state.t - phaseEnteredAt,
          readyForHandover,
        })
        const guidedPhase = phase === 'APPROACH_DESCENT' ? 'COARSE_AVOIDANCE' : phase
        command = guideFullDescent(fullDescent, nav, guidedPhase, optical?.divert, readyForHandover)
      } else {
        let observation: LidarScanObservation | undefined
        if (pendingScan && tick >= pendingScan.readyTick) {
          const second = pendingScan.type === 'SCAN_45'
          observation = simulateLidarScan(terrain, pendingScan.nav, {
            seed: config.seed ^ (second ? 0x45f19 : 0x100f19),
            noiseSigmaM: config.lidarNoiseSigmaM, spacingM: second ? 0.25 : 0.55,
          }, pendingScan.state)
          scan = observation
          pendingScan = undefined
        }
        const update = updateLunarGuidance(guidance, {
          nav, phase: state.phase, phaseSince: state.t - phaseEnteredAt, strategy: config.strategy, scan: observation,
          approachTarget: optical ? optical.divert?.to ?? LUNAR_FULL_DESCENT.coarseAim : undefined,
        })
        ;({ memory: guidance, command } = update)
        events.push(...update.events)
        if (update.requestScan) {
          pendingScan = { type: update.requestScan, nav, state, readyTick: tick + SCAN_TICKS }
          scanStartedAt = state.t
        }
        phase = nextLunarPhase(state.phase, nav, update.readyToTranslate, update.readyToDescend)
      }
      if (phase !== state.phase) {
        state = { ...state, phase }
        phaseEnteredAt = state.t
        events.push({ t: state.t, code: 'PHASE', reason: LUNAR_PHASE_LABELS[phase], position: state.position })
      }
    }

    const before = state
    state = integrateLunarDynamics(state, command, terrain, ++tick * LUNAR_PHYSICS_DT, LUNAR_PHYSICS_DT, Boolean(fullDescent))
    if (!before.gammaLatched && (state.gammaLatched || range(state.position) <= LUNAR_LIMITS.gammaCutoffM)) {
      gammaCutoff = { t: state.t, position: state.position, throttle: before.thrustN / LUNAR_MAIN_ENGINE.maxN }
      state = { ...state, phase: 'FREE_FALL_TOUCHDOWN', gammaLatched: true, thrustN: 0 }
      phaseEnteredAt = state.t
      events.push({
        t: state.t, code: 'GAMMA_CUTOFF', reason: ['γ 敏感器触发，主发动机硬关机', 'Gamma sensor triggered hard main-engine cutoff'],
        position: state.position,
      })
    }
    if (!before.touchdown && state.touchdown) events.push({
      t: state.touchdown.t, code: 'FIRST_CONTACT', reason: ['首条着陆腿触地', 'First landing leg contact'], position: state.position,
    })
    const outcome = lunarTerminalOutcome(state, Boolean(fullDescent))
    if (outcome) {
      state = { ...state, outcome, phase: outcome === 'SAFE_TOUCHDOWN' ? 'TOUCHDOWN' : 'FAILED' }
      events.push({ t: state.t, code: 'OUTCOME', reason: LUNAR_OUTCOME_LABELS[outcome], position: state.position })
    }
    flight = { tick, state, phaseEnteredAt, guidance, command, pendingScan, scan, scanStartedAt, gammaCutoff, optical }
    const braking = fullDescent && state.phase === 'MAIN_BRAKING'
    if (tick % (braking ? 200 : GUIDANCE_INTERVAL) === 0 || outcome || fullDescent && state.phase !== startingPhase) sample()
    if (tick % (braking ? 1000 : 200) === 0) checkpoint()
  }

  function runSteps(steps: number) {
    for (let i = 0; i < steps && !flight.state.outcome; i++) physicsStep()
  }

  function stepBy(seconds = LUNAR_PHYSICS_DT) {
    runSteps(Math.floor(seconds / LUNAR_PHYSICS_DT + 1e-9))
  }

  function advance(wallSeconds: number) {
    if (paused || flight.state.outcome || wallSeconds <= 0) return
    stepCredit += Math.min(wallSeconds, 0.25) * timeScale / LUNAR_PHYSICS_DT
    const steps = Math.floor(stepCredit)
    stepCredit -= steps
    runSteps(steps)
  }

  function rewindTo(seconds: number): number {
    const target = Math.max(0, Math.min(flight.tick, Math.floor(seconds / LUNAR_PHYSICS_DT + 1e-9)))
    let index = checkpoints.length - 1
    while (checkpoints[index].flight.tick > target) index--
    const point = checkpoints[index]
    flight = point.flight
    events.length = point.eventsLength
    telemetry.length = point.telemetryLength
    checkpoints.length = index + 1
    stepCredit = 0
    paused = true
    runSteps(target - flight.tick)
    return flight.state.t
  }

  sample()
  checkpoint()
  return {
    config, terrain, stepBy, advance, rewindTo,
    get state() { return flight.state },
    get outcome() { return flight.state.outcome },
    get telemetry(): readonly LunarTelemetrySample[] { return telemetry },
    get events(): readonly LunarDecision[] { return events },
    get paused() { return paused },
    setPaused(next: boolean) { paused = next },
    get timeScale() { return timeScale },
    setTimeScale(next: number) { if (Number.isFinite(next) && next > 0) timeScale = fullDescent ? Math.min(next, 32) : next },
    get pitchUpAtS() { return fullDescent?.pitchUpAtS },
    get selection() { return flight.guidance.selection },
    get frame(): LunarRenderFrame {
      const { state, guidance, scan, scanStartedAt, optical } = flight
      return {
        t: state.t, phase: state.phase, position: state.position, attitude: state.attitude,
        altitudeM: range(state.position),
        ...(fullDescent ? { profile: config.profile, sphericalAltitudeM: moonSphericalAltitudeM(state.position),
          opticalScanStartedAt: optical?.nav.t, opticalScan: optical?.observation,
          coarseHazardMap: optical?.map, coarseTarget: optical?.divert?.to } : {}),
        gammaCutoff: flight.gammaCutoff, mainThrottle: state.thrustN / LUNAR_MAIN_ENGINE.maxN,
        rcsThrottle: V.scale(state.rcsTorqueNm, 1 / LUNAR_RCS.maxTorqueNm),
        legCompression: state.legs.map(leg => leg.compressionM),
        scan, scanStartedAt, hazardMap: guidance.map, target: guidance.target, plannedPath: guidance.plannedPath,
        plannedPathBreaks: guidance.plannedPathBreaks,
      }
    },
  }
}

export type LunarSimulation = ReturnType<typeof createLunarSimulation>
