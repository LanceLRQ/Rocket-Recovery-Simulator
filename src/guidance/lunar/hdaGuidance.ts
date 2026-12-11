import {
  LUNAR_GRAVITY, LUNAR_LANDER, LUNAR_LIMITS, LUNAR_MAIN_ENGINE,
} from '@/core/lunar/lunarConstants'
import type {
  HazardMapGrid, LidarScanObservation, LunarCandidate, LunarCommand, LunarDecision, LunarHdaStrategy,
  LunarNavigation, LunarPhase, LunarTargetSelection,
} from '@/core/lunar/types'
import { clamp, DEG, Q, V } from '@/core/math'
import type { Vec3 } from '@/types'
import { buildHazardMap } from './hazardMap'
import {
  ALTITUDE_BRAKING_MPS2, evaluateFootpadLanding, hazardCellAt, selectLunarSite,
  TRANSLATION_DESCENT_MPS, translationDurationS,
} from './siteSelector'

interface TranslationPlan {
  readonly t: number
  readonly from: Vec3
  readonly initialVelocity: Vec3
  readonly to: Vec3
  readonly durationS: number
}

export interface LunarGuidanceState {
  readonly scansRequested: 0 | 1 | 2
  readonly firstScanApplied: boolean
  readonly rescanApplied: boolean
  readonly scanRequestedAt?: number
  readonly map?: HazardMapGrid
  readonly selection?: LunarTargetSelection
  readonly target?: LunarCandidate
  readonly translation?: TranslationPlan
  readonly plannedPath: readonly Vec3[]
  readonly plannedPathBreaks?: readonly number[]
}

export interface LunarGuidanceInput {
  readonly nav: LunarNavigation
  readonly phase: LunarPhase
  /** Seconds elapsed since the current phase started. */
  readonly phaseSince: number
  readonly strategy: LunarHdaStrategy
  readonly scan?: LidarScanObservation
  readonly approachTarget?: Readonly<Pick<Vec3, 'x' | 'y'>>
}

const UP = V.create(0, 0, 1)
const SCAN_ALTITUDE = 100
const RESCAN_ALTITUDE = 45
const HANDOVER_ALTITUDE = 30

export function createLunarGuidanceState(): LunarGuidanceState {
  return { scansRequested: 0, firstScanApplied: false, rescanApplied: false, plannedPath: [] }
}

function motionAt(plan: TranslationPlan, s: number) {
  const d = V.sub(plan.to, plan.from)
  const term = (1 - s) * (1 - s)
  const position = V.add(V.add(plan.from, V.scale(d, s * s * (3 - 2 * s))), V.scale(plan.initialVelocity, s * term * plan.durationS))
  const velocity = V.add(V.scale(d, (6 * s * (1 - s)) / plan.durationS), V.scale(plan.initialVelocity, 1 - 4 * s + 3 * s * s))
  const acceleration = V.add(V.scale(d, (6 - 12 * s) / plan.durationS ** 2), V.scale(plan.initialVelocity, (-4 + 6 * s) / plan.durationS))
  return { position, velocity, acceleration }
}

function translationTo(nav: LunarNavigation, target: LunarCandidate | undefined, altitudeM: number): TranslationPlan {
  const from = nav.position
  const to = { x: target?.x ?? from.x, y: target?.y ?? from.y, z: (target?.z ?? from.z - nav.altitudeM) + altitudeM }
  const distance = Math.hypot(to.x - from.x, to.y - from.y)
  const durationS = Math.max(4, translationDurationS(distance), Math.hypot(nav.velocity.x, nav.velocity.y) * 7.5)
  return { t: nav.t, from, to, initialVelocity: V.create(nav.velocity.x, nav.velocity.y, 0), durationS }
}

/** Vertical reference with feed-forward braking and position hold near the altitude gate. */
function altitudeReference(altitude: number, target: number, speed: number, verticalVelocity: number) {
  const height = altitude - target
  if (height <= 0) return { velocity: Math.min(1.5, -0.85 * height), acceleration: 0 }
  const braking = Math.sqrt(2 * ALTITUDE_BRAKING_MPS2 * height)
  const linear = 0.85 * height
  const velocity = Math.min(braking, linear, speed)
  const derivative = velocity === braking ? -ALTITUDE_BRAKING_MPS2 / braking : velocity === linear ? -0.85 : 0
  return { velocity: -velocity, acceleration: clamp(derivative * verticalVelocity, -1, ALTITUDE_BRAKING_MPS2) }
}

export function updateLunarGuidance(previous: LunarGuidanceState, input: LunarGuidanceInput) {
  let memory = previous
  const { nav, phase, phaseSince, strategy, scan } = input
  const events: LunarDecision[] = []
  let requestScan: 'SCAN_100' | 'SCAN_45' | undefined
  const rescanStrategy = strategy === 'DUAL_SCAN_DIVERT' || strategy === 'FOOTPAD_AWARE'
  const enteredTranslation = phase === 'AVOIDANCE_TRANSLATE'
  const targetBeforeScan = memory.target
  const settledForScan = Math.abs(nav.velocity.z) <= 0.85 && Math.hypot(nav.velocity.x, nav.velocity.y) <= 0.65
  if (phase === 'HOVER_SCAN' && memory.scansRequested === 0 && phaseSince >= 1 && settledForScan) {
    requestScan = 'SCAN_100'
    memory = { ...memory, scansRequested: 1, scanRequestedAt: nav.t }
    events.push({
      t: nav.t, code: requestScan, position: nav.position,
      reason: ['100 m 稳姿悬停，开始激光三维首扫。', 'Stable hover at 100 m. Starting the first LiDAR sweep.'],
    })
  }
  if (enteredTranslation && rescanStrategy && memory.scansRequested === 1 && nav.altitudeM <= 45.55 &&
      settledForScan && (!targetBeforeScan || Math.hypot(targetBeforeScan.x - nav.position.x, targetBeforeScan.y - nav.position.y) < 1.2)) {
    requestScan = 'SCAN_45'
    memory = { ...memory, scansRequested: 2, scanRequestedAt: nav.t }
    events.push({
      t: nav.t, code: requestScan, position: nav.position,
      reason: ['45 m 高分辨率复扫，验证已锁定落点。', 'Starting the high-resolution sweep at 45 m to verify the locked site.'],
    })
  }
  const requestedObservation = scan && scan.t === memory.scanRequestedAt
  const applyingFirst = requestedObservation && phase === 'HOVER_SCAN' && memory.scansRequested === 1 && !memory.firstScanApplied
  const applyingRescan = requestedObservation && enteredTranslation && memory.scansRequested === 2 && !memory.rescanApplied
  let replan = false
  if (scan && (applyingFirst || applyingRescan)) {
    const map = buildHazardMap(scan)
    const selection = selectLunarSite(map, strategy, nav)
    let target = selection.target
    let code: LunarDecision['code'] = target ? 'TARGET_SELECTED' : 'NO_TARGET'
    let reason = selection.reason
    if (applyingRescan) {
      const old = memory.target
      const cell = old ? hazardCellAt(map, old.x, old.y) : -1
      const pads = old && strategy === 'FOOTPAD_AWARE' ? evaluateFootpadLanding(map, old.x, old.y, old.yawRad) : undefined
      const passes = cell >= 0 && map.occlusion[cell] <= 0.15 &&
        (strategy === 'FOOTPAD_AWARE' ? pads?.feasible : map.safe[cell] && map.marginM[cell] >= 1)
      if (old && passes) {
        target = {
          ...old, z: pads?.centerZ ?? map.elevation[cell], marginM: map.marginM[cell], roughnessM: map.roughnessM[cell],
          slopeRad: pads?.slopeRad ?? map.slopeRad[cell], padResidualM: pads?.residualM, nozzleObstacleM: pads?.nozzleObstacleM,
        }
        code = 'TARGET_CONFIRMED'
        reason = ['复扫验证现有落点，保持原航向和目标。', 'Rescan verified the locked site. Holding its position and heading.']
      } else if (target?.safe) {
        code = 'RETARGET_DIVERT'
        reason = [`复扫判定原落点风险超限，执行二次侧移。 ${reason[0]}`,
          `Rescan rejected the locked site. Starting the second divert. ${reason[1]}`]
        replan = true
      } else {
        target = old
        code = 'NO_TARGET'
        reason = ['复扫无法确认安全替代点，保留当前目标并降级。', 'No safe alternative could be verified. Proceeding with the existing site in degraded mode.']
      }
    }
    events.push({
      t: nav.t, code, reason, position: target ? V.create(target.x, target.y, target.z) : nav.position,
      candidates: selection.candidates,
    })
    memory = {
      ...memory, map, selection: { ...selection, target }, target,
      firstScanApplied: memory.firstScanApplied || Boolean(applyingFirst), rescanApplied: memory.rescanApplied || Boolean(applyingRescan),
    }
  }

  const waitingForRescan = enteredTranslation && rescanStrategy && !memory.rescanApplied
  const targetAltitude = waitingForRescan ? RESCAN_ALTITUDE : HANDOVER_ALTITUDE
  if (enteredTranslation && (!memory.translation || replan)) {
    const translation = translationTo(nav, memory.target, targetAltitude)
    const path = Array.from({ length: 17 }, (_, i) => motionAt(translation, i / 16).position)
    memory = {
      ...memory, translation, plannedPath: [...memory.plannedPath, ...path],
      plannedPathBreaks: memory.plannedPath.length ? [...memory.plannedPathBreaks ?? [], memory.plannedPath.length] : undefined,
    }
  }

  let refPosition = V.create(input.approachTarget?.x ?? 0, input.approachTarget?.y ?? 0, nav.position.z)
  let refVelocity = V.zero(), refAcceleration = V.zero()
  let vertical = altitudeReference(nav.altitudeM, SCAN_ALTITUDE, 14.5, nav.velocity.z)
  if (enteredTranslation && memory.translation) {
    const plan = memory.translation
    const s = clamp((nav.t - plan.t) / plan.durationS, 0, 1)
    const ref = motionAt(plan, s)
    refPosition = ref.position
    if (s < 1) {
      refVelocity = ref.velocity
      refAcceleration = ref.acceleration
    }
    vertical = altitudeReference(nav.altitudeM, targetAltitude, TRANSLATION_DESCENT_MPS, nav.velocity.z)
  } else if (phase === 'SLOW_DESCENT') {
    refPosition = memory.translation?.to ?? nav.position
    const brakingSpeed = Math.sqrt(0.9 ** 2 + 2 * 0.65 * Math.max(0, nav.altitudeM - LUNAR_LIMITS.gammaCutoffM))
    vertical = {
      velocity: -Math.min(2, brakingSpeed),
      acceleration: brakingSpeed < 2 ? clamp(-0.65 * nav.velocity.z / brakingSpeed, 0, 1) : 0,
    }
  }

  const readyToDescend = enteredTranslation && !waitingForRescan && nav.altitudeM <= 30.5 &&
    Math.hypot((memory.translation?.to.x ?? nav.position.x) - nav.position.x,
      (memory.translation?.to.y ?? nav.position.y) - nav.position.y) < 0.4 &&
    Math.hypot(nav.velocity.x, nav.velocity.y) < 0.35
  const readyToTranslate = phase === 'HOVER_SCAN' && phaseSince >= 5 && memory.firstScanApplied
  const yaw = memory.target?.yawRad ?? 0
  const cutoff = nav.gammaCutoff || phase === 'FREE_FALL_TOUCHDOWN' || phase === 'TOUCHDOWN' || phase === 'FAILED'
  let command: LunarCommand
  if (cutoff) {
    command = { thrustN: 0, attitude: Q.fromAxisAngle(UP, yaw), cutoff }
  } else {
    const vz = Math.max(0.45, LUNAR_GRAVITY + vertical.acceleration + 1.65 * (vertical.velocity - nav.velocity.z))
    const positionError = V.sub(refPosition, nav.position)
    const velocityError = V.sub(refVelocity, nav.velocity)
    // Near touchdown the horizontal hold has a lower bandwidth than the RCS tracking
    // loop. This damps the remaining divert transients before gamma cutoff.
    const finalHold = phase === 'SLOW_DESCENT'
    const kp = finalHold ? 0.18 : 0.36, kd = finalHold ? 0.70 : 0.85
    const lateral = V.clampMagnitude(
      V.create(refAcceleration.x + kp * positionError.x + kd * velocityError.x,
        refAcceleration.y + kp * positionError.y + kd * velocityError.y, 0),
      vz * Math.tan(LUNAR_LIMITS.tiltRad - 0.5 * DEG),
    )
    const force = V.create(lateral.x, lateral.y, vz)
    const mass = LUNAR_LANDER.dryMassKg + nav.propellantKg
    command = {
      thrustN: clamp(mass * V.length(force), LUNAR_MAIN_ENGINE.minN, LUNAR_MAIN_ENGINE.maxN),
      attitude: Q.multiply(Q.fromVectors(UP, force), Q.fromAxisAngle(UP, yaw)),
      cutoff,
    }
  }
  return { memory, command, events, requestScan, readyToTranslate, readyToDescend }
}
