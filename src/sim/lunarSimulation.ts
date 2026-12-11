import { LUNAR_LIDAR, LUNAR_LIMITS, LUNAR_MAIN_ENGINE, LUNAR_RCS } from '@/core/lunar/lunarConstants'
import { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import type {
  LidarScanObservation, LunarCommand, LunarDecision, LunarNavigation, LunarOutcome, LunarPhase, LunarRenderFrame,
  LunarSimConfig, LunarState, LunarTelemetrySample,
} from '@/core/lunar/types'
import { V } from '@/core/math'
import { createLunarGuidanceState, updateLunarGuidance } from '@/guidance/lunar/hdaGuidance'
import { createInitialLunarState, integrateLunarDynamics, lunarTiltRad } from '@/physics/lunar/lunarDynamics'
import { lunarNadirRange, readLunarNavigation, simulateLidarScan } from '@/physics/lunar/sensorSimulation'
import { CHANGE4 } from '@/vehicle/change4'
import { lunarTerminalOutcome, nextLunarPhase } from '@/vehicle/lunarStateMachine'

export const LUNAR_PHYSICS_DT = 1 / 200
const GUIDANCE_INTERVAL = 20
const SCAN_TICKS = Math.round(LUNAR_LIDAR.durationS / LUNAR_PHYSICS_DT)
export const LUNAR_PHASE_LABELS: Record<LunarPhase, LunarDecision['reason']> = {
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
}

export function createLunarSimulation(input: LunarSimConfig) {
  const config: LunarSimConfig = { ...input, customObstacles: input.customObstacles.map(obstacle => ({ ...obstacle })) }
  const terrain = new LunarTerrainField(config)
  const initial = createInitialLunarState(terrain, config.initialPropellantKg, CHANGE4.initialAltitudeM)
  let flight: FlightSnapshot = {
    tick: 0, state: initial, phaseEnteredAt: 0, guidance: createLunarGuidanceState(),
    command: { thrustN: initial.thrustN, attitude: initial.attitude, cutoff: false },
  }
  let paused = true
  let timeScale = config.timeScale
  let stepCredit = 0
  const telemetry: LunarTelemetrySample[] = []
  const events: LunarDecision[] = [{ t: 0, code: 'PHASE', reason: LUNAR_PHASE_LABELS.APPROACH_DESCENT, position: initial.position }]
  const checkpoints: { flight: FlightSnapshot; telemetryLength: number; eventsLength: number }[] = []

  function sample() {
    const state = flight.state
    telemetry.push({
      t: state.t, phase: state.phase, position: state.position,
      altitudeM: state.position.z - terrain.heightAt(state.position.x, state.position.y),
      verticalSpeed: state.velocity.z, horizontalSpeed: Math.hypot(state.velocity.x, state.velocity.y),
      tiltRad: lunarTiltRad(state), propellantKg: state.propellantKg, thrustN: state.thrustN,
      rcsTorqueNm: state.rcsTorqueNm, nozzleClearanceM: state.nozzleClearanceM,
      legCompression: state.legs.map(leg => leg.compressionM),
    })
  }

  function checkpoint() {
    checkpoints.push({ flight, telemetryLength: telemetry.length, eventsLength: events.length })
  }

  function physicsStep(): void {
    let { tick, state, phaseEnteredAt, guidance, command, pendingScan, scan, scanStartedAt, gammaCutoff } = flight
    if (state.outcome) return
    if (tick % GUIDANCE_INTERVAL === 0 && !state.gammaLatched) {
      const nav = readLunarNavigation(state, terrain)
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
      })
      ;({ memory: guidance, command } = update)
      events.push(...update.events)
      if (update.requestScan) {
        pendingScan = { type: update.requestScan, nav, state, readyTick: tick + SCAN_TICKS }
        scanStartedAt = state.t
      }
      const phase = nextLunarPhase(state.phase, nav, update.readyToTranslate, update.readyToDescend)
      if (phase !== state.phase) {
        state = { ...state, phase }
        phaseEnteredAt = state.t
        events.push({ t: state.t, code: 'PHASE', reason: LUNAR_PHASE_LABELS[phase], position: state.position })
      }
    }

    const before = state
    state = integrateLunarDynamics(state, command, terrain, ++tick * LUNAR_PHYSICS_DT, LUNAR_PHYSICS_DT)
    if (!before.gammaLatched && (state.gammaLatched || lunarNadirRange(state.position, terrain) <= LUNAR_LIMITS.gammaCutoffM)) {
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
    const outcome = lunarTerminalOutcome(state)
    if (outcome) {
      state = { ...state, outcome, phase: outcome === 'SAFE_TOUCHDOWN' ? 'TOUCHDOWN' : 'FAILED' }
      events.push({ t: state.t, code: 'OUTCOME', reason: LUNAR_OUTCOME_LABELS[outcome], position: state.position })
    }
    flight = { tick, state, phaseEnteredAt, guidance, command, pendingScan, scan, scanStartedAt, gammaCutoff }
    if (tick % GUIDANCE_INTERVAL === 0 || outcome) sample()
    if (tick % 200 === 0) checkpoint()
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
    setTimeScale(next: number) { if (Number.isFinite(next) && next > 0) timeScale = next },
    get selection() { return flight.guidance.selection },
    get frame(): LunarRenderFrame {
      const { state, guidance, scan, scanStartedAt } = flight
      return {
        t: state.t, phase: state.phase, position: state.position, attitude: state.attitude,
        altitudeM: state.position.z - terrain.heightAt(state.position.x, state.position.y),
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
