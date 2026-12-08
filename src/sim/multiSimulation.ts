/**
 * 重型猎鹰（Falcon Heavy）多助推器仿真编排器（docs/15 §2–§3）。
 *
 * 物理与调度策略：
 * 1. 捆绑上升段（T+0 ~ BECO+4s）：单一 6-DOF 复合刚体（平行轴定理三筒惯量、27 台梅林 1D 推力），
 *    独立积分三箱推进剂并执行中心芯级主动降节流（coreBucketThrottle）。
 * 2. BECO 分离：侧助推器按 RTLS 预算关机，4 s 后经气动推杆横向推离（±4.27 m 偏移、±3 m/s 横速、
 *    外偏角速率），派生为 3 枚独立 6-DOF 闭环助推器（左 LZ-1、右 LZ-2、芯级远海驳船）。
 * 3. 相位交错调度：三箭 10 Hz 制导周期分别错开在 tick % 20 === 0 / 7 / 14，消除单帧毛刺叠加。
 * 4. 统一渲染世界坐标：每箭制导使用自身目标点 ENU；对外同步提供相对 FH_WORLD_ORIGIN（LZ-1/LZ-2 中点）
 *    的世界位置、速度与姿态基向量。
 */

import type {
  ActuatorCommand,
  ActuatorState,
  BoosterId,
  BoosterWorldPose,
  CoupledAscentSnapshot,
  DerivedState,
  FlightEvent,
  FlightOutcome,
  FocusTarget,
  GeodeticSite,
  GuidanceCommand,
  MassProperties,
  MultiFlightOutcome,
  Phase,
  RenderInterpolation,
  SimConfig,
  Site,
  Vec3,
  VehicleState,
} from '@/types'
import { EARTH, FH_WORLD_ORIGIN, G0, SITES, TIMING } from '@/core/constants'
import { clamp, DEG, lerp, Q, V } from '@/core/math'
import { isStateFinite, rk4Step } from '@/core/integrator'
import { heavySideShipSites, launchSiteFor, siteDatumEquals, surfaceElevationOf, targetSiteFor } from '@/core/sites'
import {
  aerodynamics,
  airRelativeVelocity,
  altitudeOf,
  atmosphereAt,
  createEnvironmentModel,
  createGuidanceFrames,
  createInitialState,
  deriveState,
  eciToEnu,
  eciVectorToEnu,
  gravityAcceleration,
  groundRange,
  localUp,
  makeDerivativeFn,
  siteEciPosition,
  siteEciVelocity,
  windAt,
} from '@/physics'
import { createGuidance, type Guidance, type GuidanceContext } from '@/guidance'
import { computeMecoPropellantBudget } from '@/guidance/ascent'
import { shouldTriggerEntryBurn as triggerEntryBurn } from '@/guidance/entry'
import { ballisticReferenceElevation } from '@/guidance/predictor'
import { createController, type Controller } from '@/control'
import { createActuatorState, updateActuator } from '@/vehicle/actuators'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import { FALCON_HEAVY_LAYOUT, FALCON_HEAVY_SPEC } from '@/vehicle/falconHeavy'
import { engineIsp, engineThrust, massFlowRate, vehicleSpec } from '@/vehicle/spec'
import { createStateMachine, evaluateTouchdown, type StateMachine } from '@/vehicle/stateMachine'
import { boosterWorldPose } from './boosterWorldPose'
import { createSimulation, type Simulation, type StopReason } from './simulation'
import { createTelemetryStore, formatDecision, type TelemetryView } from './telemetry'
import { createTouchdownSettle } from './touchdownSettle'

export interface BoosterSnapshot extends BoosterWorldPose {
  readonly id: BoosterId
  readonly state: VehicleState
  readonly derived: DerivedState
  readonly actuator: ActuatorState
  readonly command: GuidanceCommand
  readonly telemetry: TelemetryView
  readonly outcome: FlightOutcome | null
  readonly touchdownPosition: Vec3 | null
  readonly stopReason: StopReason
  readonly failureNote: string | null
  readonly targetSite: GeodeticSite
  readonly renderInterpolation: RenderInterpolation | null
}

export interface MultiVehicleSimulation extends Simulation {
  readonly isMultiVehicle: true
  readonly boosters: Readonly<Record<BoosterId, BoosterSnapshot>>
  readonly coupled: boolean
  readonly coupledState: CoupledAscentSnapshot | null
  readonly worldOriginSite: GeodeticSite
  readonly multiOutcome: MultiFlightOutcome | null
  readonly missionTimeS: number
  /** twin 时单箭兼容属性指向 sideLeft。 */
  readonly focusTarget: FocusTarget
  setFocusTarget(target: FocusTarget): void
  /** 省略 id 时返回当前焦点箭相对其目标站点的 ENU 预测轨迹。 */
  predictedPathEnu(id?: BoosterId): readonly Vec3[]
}

export type FlightSession = Simulation | MultiVehicleSimulation

export function isMultiVehicleSimulation(sim: FlightSession): sim is MultiVehicleSimulation {
  return 'isMultiVehicle' in sim && sim.isMultiVehicle === true
}

/** 按箭型创建单箭仿真或重型猎鹰多体仿真。 */
export function createFlightSession(config: SimConfig, options: { openEntry?: boolean } = {}): FlightSession {
  return config.vehicle === 'FALCON_HEAVY'
    ? createMultiVehicleSimulation(config)
    : createSimulation(config, options)
}

// ============================================================
// 分频与物理常量
// ============================================================

const GUIDANCE_STEP_INTERVAL = Math.round(1 / (TIMING.guidanceHz * TIMING.physicsDt))
const CONTROL_STEP_INTERVAL = Math.round(1 / (TIMING.controlHz * TIMING.physicsDt))
const TELEMETRY_STEP_INTERVAL = Math.round(1 / (TIMING.telemetryHz * TIMING.physicsDt))
const MAX_STEPS_PER_ADVANCE = Math.ceil(TIMING.maxFrameTime * TIMING.maxTimeScale / TIMING.physicsDt)
const ACCUMULATOR_EPSILON = 1e-9
const KEYFRAME_INTERVAL_TICKS = 200
const MAX_KEYFRAMES = 2500
const TERMINAL_GUIDANCE_ALTITUDE = 20
const IGNITION_ALTITUDE_RESERVE = 95
const DOWNSTREAM_RESERVE_DELTA_V = 650 + 425
const PREDICT_HORIZON_SEC = 30
const PREDICT_POINTS = 100
const PREDICT_INTERVAL_TICKS = Math.ceil(0.2 / TIMING.physicsDt)
const EMPTY_PREDICTED_PATH: readonly Vec3[] = []
const PREDICT_INAPPLICABLE_PHASES = new Set<Phase>(['PRELAUNCH', 'TOUCHDOWN', 'CATCH', 'FAILED'])
const PREDICT_NEAR_TARGET_M = 30_000

const BOOSTER_IDS: readonly BoosterId[] = ['sideLeft', 'core', 'sideRight']
const GUIDANCE_PHASE_OFFSET: Record<BoosterId, number> = {
  sideLeft: 0,
  core: 7,
  sideRight: 14,
}

/** 捆绑期芯级主动降节流时间窗 (s) 与分离延时/推杆脉冲（docs/15 §2）。 */
const CORE_THROTTLE_DOWN_START_S = 25
const CORE_THROTTLE_DOWN_END_S = 40
const BECO_SEPARATION_DELAY_S = 4.0
const PUSHER_LATERAL_SPEED_MS = 3.0
const PUSHER_OUTWARD_OMEGA_RAD_S = 3.5 * DEG
/** 右侧助推器分离后极小翻转错峰延时 (s)，用于自然产生 ~0.8-1.3 s 错峰着陆。 */
const SIDE_RIGHT_STAGGER_DELAY_S = 0.85
/**
 * 侧助推器 BECO 推进剂预留倍率：27 机捆绑起飞推重比高达 1.64，若沿用单箭 F9 的最小 RTLS 预算，
 * 侧助推器会烧到 ~2,500 m/s 才关机（远超 Arabsat-6A 真实 BECO ~1,610 m/s），进而把芯级甩到
 * 3,300+ m/s 超高速弹道。适当提前 BECO（与真实任务为芯级接棒预留能量剖面一致）可同时让双侧
 * 与芯级都落入真实 Arabsat-6A 的高度/速度/下程包络。
 */
const SIDE_BECO_BUDGET_FACTOR = 1.0

const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 }

function clampTimeScale(timeScale: number): number {
  return clamp(Number.isNaN(timeScale) ? 1 : timeScale, TIMING.minTimeScale, TIMING.maxTimeScale)
}

function tiltAngleOf(state: VehicleState): number {
  const xAxisEci = Q.rotate(state.q, X_AXIS)
  const up = V.normalize(state.r)
  return V.angleBetween(xAxisEci, up)
}

function localEnuBasis(rEci: Vec3): { east: Vec3; north: Vec3; up: Vec3 } {
  const up = localUp(rEci)
  const east = V.normalize(V.cross({ x: 0, y: 0, z: 1 }, up))
  const north = V.cross(up, east)
  return { east, north, up }
}

function windEciAt(rEci: Vec3, altitude: number, config: SimConfig): Vec3 {
  const wind = windAt(altitude, config)
  if (wind.x === 0 && wind.y === 0 && wind.z === 0) return V.zero()
  const { east, north, up } = localEnuBasis(rEci)
  return V.add(V.add(V.scale(east, wind.x), V.scale(north, wind.y)), V.scale(up, wind.z))
}

function tvcThrustDirection(gimbalPitch: number, gimbalYaw: number): Vec3 {
  const pitchQ = Q.fromAxisAngle({ x: 0, y: 1, z: 0 }, gimbalPitch)
  const yawQ = Q.fromAxisAngle({ x: 0, y: 0, z: 1 }, gimbalYaw)
  return Q.rotate(Q.multiply(yawQ, pitchQ), X_AXIS)
}

// ============================================================
// 捆绑上升段三筒并联质量特性（平行轴定理，docs/15 §2.2）
// ============================================================

export function coupledMassProperties(
  coreProp: number,
  sideLeftProp: number,
  sideRightProp: number,
  config: SimConfig,
): MassProperties {
  const spec = FALCON9_SPEC
  const length = spec.length
  const radius = spec.diameter / 2
  const tankLength = length * spec.tank.lengthRatio
  const upperSpan = spec.totalLength - length
  const upperCom = length + upperSpan / 2
  const dryCom = length / 2
  const d = FALCON_HEAVY_LAYOUT.centerSpacing

  const coreDry = config.dryMass
  const sideDry = FALCON_HEAVY_LAYOUT.sideDryMass
  const fullProp = FALCON_HEAVY_LAYOUT.propellantPerBooster
  const upperMass = spec.upperStage.dryMass + spec.upperStage.propellantMass + config.payloadMass

  const part = (dry: number, propRaw: number) => {
    const prop = clamp(propRaw, 0, fullProp)
    const propHeight = (prop / fullProp) * tankLength
    const propCom = spec.tank.bottomOffset + propHeight / 2
    const mass = dry + prop
    const com = mass > 0 ? (dry * dryCom + prop * propCom) / mass : dryCom
    const ix = dry * radius * radius + 0.5 * prop * radius * radius
    const itDry = dry * (radius * radius / 2 + (length * length) / 12) + dry * (dryCom - com) ** 2
    const itProp = prop > 0
      ? (prop * (3 * radius * radius + propHeight * propHeight)) / 12 + prop * (propCom - com) ** 2
      : 0
    return { mass, com, ix, it: itDry + itProp }
  }

  const core = part(coreDry, coreProp)
  const left = part(sideDry, sideLeftProp)
  const right = part(sideDry, sideRightProp)

  const totalMass = core.mass + upperMass + left.mass + right.mass
  const comOffset = totalMass > 0
    ? (core.mass * core.com + upperMass * upperCom + left.mass * left.com + right.mass * right.com) / totalMass
    : dryCom

  const upperIx = 0.5 * upperMass * radius * radius
  const upperIt = (upperMass * (3 * radius * radius + upperSpan * upperSpan)) / 12 + upperMass * (upperCom - comOffset) ** 2

  const shiftX = (p: { mass: number; com: number }) => p.mass * (p.com - comOffset) ** 2
  const sideOffsetSq = d * d

  // 侧助推器沿 BODY ±Z 排列：绕 X（滚转）和绕 Y（三芯平面内偏航）产生 m·d² 平行轴项，绕 Z（俯仰）仅含纵向偏移项。
  const ix = core.ix + upperIx + left.ix + right.ix + (left.mass + right.mass) * sideOffsetSq
  const iy = core.it + shiftX(core) + upperIt
    + left.it + shiftX(left) + left.mass * sideOffsetSq
    + right.it + shiftX(right) + right.mass * sideOffsetSq
  const iz = core.it + shiftX(core) + upperIt
    + left.it + shiftX(left)
    + right.it + shiftX(right)

  return { mass: totalMass, comOffset, inertia: { x: ix, y: iy, z: iz } }
}

/** 中心芯级捆绑期主动降节流倍率。 */
export function coreThrottleFactorAt(t: number, phase: Phase, config: SimConfig): number {
  if (phase === 'BECO' || phase === 'MECO') return 1.0
  const bucket = clamp(config.coreBucketThrottle ?? FALCON_HEAVY_LAYOUT.coreBucketThrottle, config.throttleMin, 1.0)
  if (t <= CORE_THROTTLE_DOWN_START_S) return 1.0
  if (t >= CORE_THROTTLE_DOWN_END_S) return bucket
  return lerp(1.0, bucket, (t - CORE_THROTTLE_DOWN_START_S) / (CORE_THROTTLE_DOWN_END_S - CORE_THROTTLE_DOWN_START_S))
}

function buildBoosterConfigs(cfg: SimConfig): Record<BoosterId, SimConfig> {
  const coreTarget = targetSiteFor(cfg)
  const coreSite: Site = {
    name: coreTarget.name,
    latitude: coreTarget.latitude,
    longitude: coreTarget.longitude,
    elevation: coreTarget.elevation,
    surfaceElevation: coreTarget.surfaceElevation,
    legacyPredictionDatum: coreTarget.legacyPredictionDatum,
    biome: coreTarget.biome ?? 'coastal',
    padShape: coreTarget.padShape ?? 'ship',
    padHalfSize: coreTarget.padHalfSize ?? SITES.fhDroneShipSolved.padHalfSize,
  }
  const base: SimConfig = {
    ...cfg,
    vehicle: 'FALCON9',
    launchSite: launchSiteFor(cfg),
  }
  const offshoreSides = (cfg.heavySideMode ?? 'RTLS') === 'ASDS'
  const expendable = (cfg.heavyCoreMode ?? 'ASDS') === 'EXPENDABLE'
  const { sideLeftSite, sideRightSite } = heavySideShipSites(cfg)
  const side: SimConfig = {
    ...base,
    recoveryMode: offshoreSides ? 'ASDS' : 'RTLS',
    dryMass: FALCON_HEAVY_LAYOUT.sideDryMass,
    landingEngineCount: 1,
    ascentPropellantReserve: offshoreSides ? cfg.sideAscentPropellantReserve : undefined,
    entryBurnAltitude: offshoreSides ? cfg.sideEntryBurnAltitude : undefined,
    entryTargetSpeed: offshoreSides ? cfg.sideEntryTargetSpeed : undefined,
    entryMaxBurnDuration: offshoreSides ? cfg.sideEntryMaxBurnDuration : cfg.entryMaxBurnDuration,
  }
  return {
    sideLeft: {
      ...side,
      targetSite: offshoreSides ? undefined : SITES.landingZone,
      droneShipSite: offshoreSides ? sideLeftSite : null,
    },
    sideRight: {
      ...side,
      targetSite: offshoreSides ? undefined : SITES.landingZone2,
      droneShipSite: offshoreSides ? sideRightSite : null,
    },
    core: {
      ...base,
      recoveryMode: expendable ? 'RTLS' : 'ASDS',
      dryMass: cfg.dryMass,
      ascentPropellantReserve: expendable ? 0 : cfg.ascentPropellantReserve ?? 60_000,
      entryBurnAltitude: cfg.entryBurnAltitude ?? 109_500,
      entryTargetSpeed: cfg.entryTargetSpeed ?? 390,
      entryMaxBurnDuration: cfg.entryMaxBurnDuration ?? 65,
      targetSite: undefined,
      droneShipSite: expendable ? null : coreSite,
    },
  }
}

// ============================================================
// 独立单箭运行时（分离后三箭各自复用现有 F9 制导/控制/物理内核）
// ============================================================

interface BoosterRuntimeSnapshot {
  tick: number
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  command: GuidanceCommand
  actuatorCmd: ActuatorCommand
  stopReason: StopReason
  failureNote: string | null
  outcome: FlightOutcome | null
  pendingTouchdownOutcome: FlightOutcome | null
  ignitionLatched: boolean
  flipDelayRemainingS: number
  stateMachine: ReturnType<StateMachine['exportSnapshot']>
  guidance: ReturnType<Guidance['exportSnapshot']>
  controller: ReturnType<Controller['exportSnapshot']>
  telemetryCounts: { totalRecorded: number; totalDecisionsRecorded: number }
}

interface BoosterRuntime {
  readonly id: BoosterId
  readonly targetSite: GeodeticSite
  readonly telemetry: TelemetryView
  readonly snapshot: BoosterSnapshot
  updateConfig(nextConfig: SimConfig): void
  beginRenderStep(): void
  endRenderStep(alpha: number): void
  step(globalTick: number): void
  predictedPathEnu(): readonly Vec3[]
  exportSnapshot(): BoosterRuntimeSnapshot
  restoreSnapshot(snap: BoosterRuntimeSnapshot): void
  resetInterpolation(): void
  finalizeAsExpended(): void
}

function computePredictedPath(
  state: VehicleState,
  derived: DerivedState,
  ctx: GuidanceContext,
  env: ReturnType<typeof createEnvironmentModel>,
): readonly Vec3[] {
  if (PREDICT_INAPPLICABLE_PHASES.has(state.phase)) return EMPTY_PREDICTED_PATH
  const dt = PREDICT_HORIZON_SEC / PREDICT_POINTS
  const radius = EARTH.equatorialRadius
  const centerDepth = radius + ballisticReferenceElevation(ctx.targetSite)
  const targetSurface = ctx.targetSite.legacyPredictionDatum ? 0 : surfaceElevationOf(ctx.targetSite)
  const latitude = ctx.targetSite.latitude * DEG
  const omega = V.create(0, EARTH.rotationRate * Math.cos(latitude), EARTH.rotationRate * Math.sin(latitude))
  const radialDistance = (p: Vec3) => Math.hypot(p.x, p.y, centerDepth + p.z)
  const nearTarget = (p: Vec3) => Math.hypot(p.x, p.y) < PREDICT_NEAR_TARGET_M
  const stopAltitudeMsl = (p: Vec3) => nearTarget(p) ? targetSurface : 0
  const legacyLiftoff = state.phase === 'LIFTOFF' && ctx.targetSite.legacyPredictionDatum
  const altitudeOffset = derived.altitude - (radialDistance(derived.enuPosition) - radius)
  const referenceRadius = (p: Vec3) => legacyLiftoff || !nearTarget(p) ? radius - altitudeOffset : radius
  const clearanceAt = (p: Vec3) => radialDistance(p) - referenceRadius(p) - stopAltitudeMsl(p)
  const acceleration = (p: Vec3, v: Vec3): Vec3 => {
    const distance = radialDistance(p)
    const altitude = Math.max(0, distance - referenceRadius(p))
    const gravity = V.scale(V.create(-p.x, -p.y, -(centerDepth + p.z)), env.gravityMagnitude(altitude) / distance)
    const airVelocity = V.sub(v, env.wind(altitude))
    const airSpeed = V.length(airVelocity)
    const drag = airSpeed > 1e-9
      ? V.scale(airVelocity, -env.dragAcceleration(altitude, airSpeed, derived.mass) / airSpeed)
      : V.zero()
    const coriolis = V.scale(V.cross(omega, v), -2)
    return V.add(V.add(gravity, drag), coriolis)
  }

  let position = V.clone(derived.enuPosition)
  let velocity = derived.enuVelocity
  let clearance = clearanceAt(position)
  const points: Vec3[] = [position]
  for (let i = 0; i < PREDICT_POINTS && clearance > 0; i++) {
    const midpoint = V.add(position, V.scale(velocity, dt / 2))
    const midpointVelocity = V.add(velocity, V.scale(acceleration(position, velocity), dt / 2))
    const next = V.add(position, V.scale(midpointVelocity, dt))
    const nextClearance = clearanceAt(next)
    if (nextClearance <= 0) {
      const contact = V.lerp(position, next, clearance / (clearance - nextClearance))
      const surfaceRadius = referenceRadius(contact) + stopAltitudeMsl(contact)
      contact.z = Math.sign(centerDepth + contact.z) * Math.sqrt(surfaceRadius ** 2 - contact.x ** 2 - contact.y ** 2) - centerDepth
      points.push(contact)
      break
    }
    velocity = V.add(velocity, V.scale(acceleration(midpoint, midpointVelocity), dt))
    position = next
    clearance = nextClearance
    points.push(position)
  }
  return points
}

function createBoosterRuntime(params: {
  id: BoosterId
  config: SimConfig
  initialState: VehicleState
  initialActuator: ActuatorState
  telemetry: ReturnType<typeof createTelemetryStore>
  phaseOffset: number
  flipDelayS?: number
  expendable?: boolean
}): BoosterRuntime {
  const { id, telemetry, phaseOffset, expendable } = params
  let cfg = params.config
  const launchSite = launchSiteFor(cfg)
  const targetSite = targetSiteFor(cfg)
  let env = createEnvironmentModel(cfg)
  let ctx: GuidanceContext = { env, config: cfg, targetSite, frames: createGuidanceFrames() }
  let guidance: Guidance = createGuidance(ctx)
  let controller: Controller = createController(cfg)

  let state: VehicleState = structuredClone(params.initialState)
  let actuator: ActuatorState = structuredClone(params.initialActuator)
  let derived: DerivedState = deriveState(state, actuator, cfg, targetSite)
  let command: GuidanceCommand
  let actuatorCmd: ActuatorCommand
  let tick = 0
  let stopReason: StopReason = null
  let failureNote: string | null = null
  let outcome: FlightOutcome | null = null
  let pendingTouchdownOutcome: FlightOutcome | null = null
  let touchdownSettle: ReturnType<typeof createTouchdownSettle> | null = null
  let ignitionLatched = false
  let flipDelayRemainingS = params.flipDelayS ?? 0
  let prediction: { tick: number; phase: Phase; points: readonly Vec3[] } | undefined
  let canInterpolate = false
  let worldPose = boosterWorldPose(state, id, false)

  const renderFrom = { state, derived, alpha: 0 }

  function shouldIgniteLanding(): boolean {
    return !expendable && ignitionLatched
  }
  function mecoPropellantBudget(): number {
    return expendable ? 0 : computeMecoPropellantBudget(derived, ctx).budget
  }
  function shouldTriggerEntryBurn(): boolean {
    return !expendable && triggerEntryBurn(derived, ctx)
  }
  function boostbackConverged(): boolean {
    if (command.phase === 'BOOSTBACK' && command.throttle === 0) return true
    const spec = vehicleSpec(cfg.vehicle)
    const exhaustVelocity = spec.engine.ispVacuum * G0
    const reserve = spec.dryMass * (Math.exp(DOWNSTREAM_RESERVE_DELTA_V / exhaustVelocity) - 1)
    return state.mProp <= reserve
  }
  function entryBurnComplete(): boolean {
    if (command.phase !== 'ENTRY_BURN') return false
    // 双船弃芯剖面的侧箭在 40 km 参考面上方就可能耗尽下降速度。
    // 继续逆推会转为爬升，达到这一边界时改由气动下降接管。
    const descentArrested = id !== 'core' && cfg.heavySideMode === 'ASDS' && cfg.heavyCoreMode === 'EXPENDABLE'
      && derived.verticalSpeed >= 0
    return command.throttle === 0 || descentArrested
  }

  const stateMachine = createStateMachine(cfg, {
    shouldIgniteLanding,
    mecoPropellantBudget,
    shouldTriggerEntryBurn,
    boostbackConverged,
    entryBurnComplete,
  })

  function rebuildAlgorithms(): void {
    env = createEnvironmentModel(cfg)
    ctx = { env, config: cfg, targetSite, frames: createGuidanceFrames() }
    guidance = createGuidance(ctx)
    controller = createController(cfg)
    prediction = undefined
  }

  function buildOutcome(): FlightOutcome {
    const touchdown = expendable ? 'EXPENDED' : evaluateTouchdown(vehicleSpec(cfg.vehicle), state, derived, targetSite)
    return {
      verdict: touchdown,
      verticalSpeed: derived.verticalSpeed,
      horizontalSpeed: Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y),
      targetMiss: Math.hypot(derived.enuPosition.x, derived.enuPosition.y),
      tiltAngle: tiltAngleOf(state),
      propellantRemaining: state.mProp,
    }
  }

  function finalizeAsExpended(): void {
    outcome = buildOutcome()
    stopReason = 'TOUCHDOWN'
  }

  function enginesOff(): boolean {
    return actuator.enginesFiring === 0 && actuator.throttleActual <= 1e-4
  }

  command = guidance.compute(state, derived)
  actuatorCmd = controller.compute(state, derived, command, actuator)

  function step(globalTick: number): void {
    canInterpolate = false
    if (stopReason !== null) return
    tick = globalTick

    if (touchdownSettle !== null) {
      const dt = TIMING.physicsDt
      actuator = updateActuator(actuator, actuatorCmd, dt, cfg, state.mRcs)
      if (actuator.enginesFiring > 0) {
        const { dmProp } = makeDerivativeFn(actuator, cfg)(state)
        state = { ...state, mProp: Math.max(0, state.mProp + dmProp * dt) }
      }
      const settled = touchdownSettle.step(state, dt, enginesOff())
      state = settled.state
      derived = deriveState(state, actuator, cfg, targetSite)
      derived.altitude = settled.altitude
      derived.groundContact = settled.contact
      worldPose = boosterWorldPose(state, id, false)
      if (tick % TELEMETRY_STEP_INTERVAL === 0 || settled.complete) {
        telemetry.record({ t: state.t, state, derived, actuator, debug: command.debug })
      }
      if (settled.complete) {
        outcome = pendingTouchdownOutcome
        stopReason = state.phase === 'FAILED' ? 'FAILED' : 'TOUCHDOWN'
      }
      return
    }

    const terminalApproach =
      (state.phase === 'LANDING_BURN' || state.phase === 'LEG_DEPLOY') && derived.terminalHeight < TERMINAL_GUIDANCE_ALTITUDE
    const passiveCoast = expendable && state.phase === 'COAST'
    if (!passiveCoast && ((tick + phaseOffset) % GUIDANCE_STEP_INTERVAL === 0 || terminalApproach)) {
      command = guidance.compute(state, derived)
      telemetry.pushDecision(
        formatDecision(state.t, state.phase, command.debug, command.throttle, command.engineCount, cfg.vehicle),
      )
    }

    const ignitionAltitude = command.debug.ignitionAltitude
    if (
      !ignitionLatched &&
      Number.isFinite(ignitionAltitude) &&
      derived.terminalHeight <= ignitionAltitude + IGNITION_ALTITUDE_RESERVE
    ) {
      ignitionLatched = true
    }

    if (!passiveCoast && tick % CONTROL_STEP_INTERVAL === 0) {
      actuatorCmd = controller.compute(state, derived, command, actuator)
      if (expendable) actuatorCmd.deployGridfins = false
    }

    actuator = updateActuator(actuator, actuatorCmd, TIMING.physicsDt, cfg, state.mRcs)
    const nextState = rk4Step(state, TIMING.physicsDt, makeDerivativeFn(actuator, cfg))

    if (!isStateFinite(nextState)) {
      failureNote = `${id} 数值发散于 ${state.phase} 阶段，T+${state.t.toFixed(3)}s`
      state = nextState
      stopReason = 'NUMERICAL'
      return
    }

    state = nextState
    derived = deriveState(state, actuator, cfg, targetSite)

    // 右侧助推器极小错峰：在 SEPARATION 阶段自由滑行 flipDelayRemainingS 再转入 FLIP。
    let nextPhase = state.phase
    let events: FlightEvent[] = []
    if (state.phase === 'SEPARATION' && flipDelayRemainingS > 0) {
      flipDelayRemainingS = Math.max(0, flipDelayRemainingS - TIMING.physicsDt)
    } else {
      const result = stateMachine.update(state, derived)
      nextPhase = result.phase
      events = result.events
      if (expendable && nextPhase === 'FLIP') {
        nextPhase = 'COAST'
        events = events.map(event => ({ ...event, phase: 'COAST', label: 'Passive Coast' }))
        command = {
          phase: 'COAST', qCmd: state.q, aCmd: V.zero(), throttle: 0, engineCount: 0,
          debug: { ...command.debug, reason: '芯级按计划无动力滑行', reasonEn: 'Expendable core coasting' },
        }
        actuatorCmd = {
          throttle: 0, engineCount: 0, gimbalPitch: 0, gimbalYaw: 0, gridfin: [0, 0, 0, 0],
          deployGridfins: false, deployLegs: false, rcsTorque: V.zero(),
        }
      } else if (expendable && nextPhase === 'TOUCHDOWN') {
        events = events.map(event => ({ ...event, label: 'Touchdown - EXPENDED' }))
      }
    }

    if (nextPhase === 'TOUCHDOWN') {
      const surfaceElevation = surfaceElevationOf(state.phase === 'LIFTOFF' ? launchSite : targetSite)
      const penetration = surfaceElevation - derived.altitude
      if (surfaceElevation !== 0 && penetration > 0) {
        state = { ...state, r: V.add(state.r, V.scale(localUp(state.r), penetration)) }
        derived = deriveState(state, actuator, cfg, targetSite)
      }
    }
    if (nextPhase !== state.phase) {
      state = { ...state, phase: nextPhase }
    }
    for (const event of events) telemetry.pushEvent(event)
    worldPose = boosterWorldPose(state, id, false)

    if (tick % TELEMETRY_STEP_INTERVAL === 0) {
      telemetry.record({ t: state.t, state, derived, actuator, debug: command.debug })
    }

    if (state.phase === 'TOUCHDOWN') {
      if (expendable) {
        finalizeAsExpended()
        return
      }
      pendingTouchdownOutcome = buildOutcome()
      const spec = vehicleSpec(cfg.vehicle)
      const surface = surfaceElevationOf(targetSite)
      touchdownSettle = createTouchdownSettle(state, derived, pendingTouchdownOutcome.verdict, spec, targetSite, surface)
      derived = { ...derived, groundContact: touchdownSettle.contact }
      command = guidance.compute(state, derived)
      actuatorCmd = { ...controller.compute(state, derived, command, actuator), rcsTorque: V.zero() }
    } else if (state.phase === 'FAILED') {
      failureNote = failureNote ?? `${id} 于 T+${state.t.toFixed(3)}s 判定飞行失败`
      stopReason = 'FAILED'
    }
  }

  const snapshot: BoosterSnapshot = {
    id,
    targetSite,
    telemetry,
    get state() { return state },
    get derived() { return derived },
    get actuator() { return actuator },
    get command() { return command },
    get outcome() { return outcome },
    get touchdownPosition() { return touchdownSettle?.contactPosition ?? null },
    get stopReason() { return stopReason },
    get failureNote() { return failureNote },
    get worldEnuPosition() { return worldPose.worldEnuPosition },
    get worldEnuVelocity() { return worldPose.worldEnuVelocity },
    get worldEnuFrame() { return worldPose.worldEnuFrame },
    get renderInterpolation() { return canInterpolate ? renderFrom : null },
  }

  return {
    id,
    targetSite,
    telemetry,
    snapshot,
    finalizeAsExpended,
    updateConfig(nextConfig: SimConfig) {
      cfg = nextConfig
      rebuildAlgorithms()
    },
    beginRenderStep() {
      renderFrom.state = state
      renderFrom.derived = derived
    },
    endRenderStep(alpha: number) {
      canInterpolate = renderFrom.state.phase === state.phase && stopReason === null
      renderFrom.alpha = alpha
    },
    resetInterpolation() {
      canInterpolate = false
    },
    step,
    predictedPathEnu() {
      if (PREDICT_INAPPLICABLE_PHASES.has(state.phase)) {
        prediction = undefined
        return EMPTY_PREDICTED_PATH
      }
      if (prediction?.phase === state.phase && tick - prediction.tick < PREDICT_INTERVAL_TICKS) {
        return prediction.points
      }
      const points = computePredictedPath(state, derived, ctx, env)
      prediction = { tick, phase: state.phase, points }
      return points
    },
    exportSnapshot(): BoosterRuntimeSnapshot {
      return {
        tick,
        state: structuredClone(state),
        derived: structuredClone(derived),
        actuator: structuredClone(actuator),
        command: structuredClone(command),
        actuatorCmd: structuredClone(actuatorCmd),
        stopReason,
        failureNote,
        outcome: structuredClone(outcome),
        pendingTouchdownOutcome: structuredClone(pendingTouchdownOutcome),
        ignitionLatched,
        flipDelayRemainingS,
        stateMachine: stateMachine.exportSnapshot(),
        guidance: guidance.exportSnapshot(),
        controller: controller.exportSnapshot(),
        telemetryCounts: {
          totalRecorded: telemetry.totalRecorded(),
          totalDecisionsRecorded: telemetry.totalDecisionsRecorded(),
        },
      }
    },
    restoreSnapshot(snap: BoosterRuntimeSnapshot) {
      tick = snap.tick
      state = structuredClone(snap.state)
      derived = structuredClone(snap.derived)
      actuator = structuredClone(snap.actuator)
      command = structuredClone(snap.command)
      actuatorCmd = structuredClone(snap.actuatorCmd)
      stopReason = snap.stopReason
      failureNote = snap.failureNote
      outcome = structuredClone(snap.outcome)
      pendingTouchdownOutcome = structuredClone(snap.pendingTouchdownOutcome)
      touchdownSettle = null
      ignitionLatched = snap.ignitionLatched
      flipDelayRemainingS = snap.flipDelayRemainingS
      stateMachine.restoreSnapshot(snap.stateMachine)
      guidance.restoreSnapshot(snap.guidance)
      controller.restoreSnapshot(snap.controller)
      worldPose = boosterWorldPose(state, id, false)
      prediction = undefined
      canInterpolate = false
      telemetry.truncateAfter(state.t, snap.telemetryCounts)
    },
  }
}

// ============================================================
// 主编排器：捆绑上升段 + 分离派生 + 三箭并发步进 + 联合回退
// ============================================================

export function createMultiVehicleSimulation(config: SimConfig): MultiVehicleSimulation {
  let cfg: SimConfig = config
  let launchSite = launchSiteFor(cfg)
  let coreTargetSite = targetSiteFor(cfg)
  let boosterConfigs = buildBoosterConfigs(cfg)

  let env = createEnvironmentModel(cfg)
  let ascentCtx: GuidanceContext = { env, config: cfg, targetSite: launchSite, frames: createGuidanceFrames() }
  let ascentGuidance: Guidance = createGuidance(ascentCtx)
  let ascentController: Controller = createController(cfg)

  let sideBudgetEnv = createEnvironmentModel(boosterConfigs.sideLeft)
  let sideBudgetCtx: GuidanceContext = {
    env: sideBudgetEnv,
    config: boosterConfigs.sideLeft,
    targetSite: targetSiteFor(boosterConfigs.sideLeft),
    frames: createGuidanceFrames(),
  }

  // 捆绑期状态
  let coupled = true
  let coupledState!: VehicleState
  let coupledDerived!: DerivedState
  let coupledMassProps!: MassProperties
  let coreProp: number = FALCON_HEAVY_LAYOUT.propellantPerBooster
  let sideLeftProp: number = FALCON_HEAVY_LAYOUT.propellantPerBooster
  let sideRightProp: number = FALCON_HEAVY_LAYOUT.propellantPerBooster
  let coupledActuators!: Record<BoosterId, ActuatorState>
  let coupledCommand!: GuidanceCommand
  let coupledActuatorCmd!: ActuatorCommand
  let coupledPadHoldReleased = false
  let phaseEnteredAt = 0
  let becoEnteredAt: number | null = null
  let coupledPrediction: { tick: number; phase: Phase; points: readonly Vec3[] } | undefined

  const telemetries: Record<BoosterId, ReturnType<typeof createTelemetryStore>> = {
    sideLeft: createTelemetryStore(),
    core: createTelemetryStore(),
    sideRight: createTelemetryStore(),
  }

  let runtimes: Record<BoosterId, BoosterRuntime> | null = null
  let focusTarget: FocusTarget = 'core'

  let tick = 0
  let accumulator = 0
  let paused = false
  let stopReason: StopReason = null
  let failureNote: string | null = null
  let multiOutcome: MultiFlightOutcome | null = null
  let canInterpolateCoupled = false
  let coupledWorldPoses!: Record<BoosterId, BoosterWorldPose>
  let coupledRenderFrom!: { state: VehicleState; derived: DerivedState; alpha: number }

  interface MultiKeyframe {
    t: number
    tick: number
    coupled: boolean
    cfg: SimConfig
    coupledData?: {
      state: VehicleState
      derived: DerivedState
      massProps: MassProperties
      coreProp: number
      sideLeftProp: number
      sideRightProp: number
      actuators: Record<BoosterId, ActuatorState>
      command: GuidanceCommand
      actuatorCmd: ActuatorCommand
      padHoldReleased: boolean
      phaseEnteredAt: number
      becoEnteredAt: number | null
      guidance: ReturnType<Guidance['exportSnapshot']>
      controller: ReturnType<Controller['exportSnapshot']>
      telemetryCounts: Record<BoosterId, { totalRecorded: number; totalDecisionsRecorded: number }>
    }
    boostersData?: Record<BoosterId, BoosterRuntimeSnapshot>
  }

  const keyframes: MultiKeyframe[] = []

  function focusedBoosterId(): BoosterId {
    return focusTarget === 'twin' ? 'sideLeft' : focusTarget
  }

  /** 构造捆绑态下等效的单套总执行机构快照（用于 UI 展示与上升制导/控制输入）。 */
  function combinedActuatorOf(acts: Record<BoosterId, ActuatorState>): ActuatorState {
    const firing = acts.core.enginesFiring + acts.sideLeft.enginesFiring + acts.sideRight.enginesFiring
    const weightedThrottle = firing > 0
      ? (acts.core.enginesFiring * acts.core.throttleActual
        + acts.sideLeft.enginesFiring * acts.sideLeft.throttleActual
        + acts.sideRight.enginesFiring * acts.sideRight.throttleActual) / firing
      : 0
    return {
      ...acts.core,
      enginesFiring: firing,
      throttleActual: weightedThrottle,
    }
  }

  function coupledDynamics(
    s: VehicleState,
    acts: Record<BoosterId, ActuatorState>,
    cProp: number,
    lProp: number,
    rProp: number,
  ) {
    const altitude = altitudeOf(s.r)
    const atmosphere = atmosphereAt(altitude, cfg.atmosphereDensityScale ?? 1)
    const massProps = coupledMassProperties(cProp, lProp, rProp, cfg)
    const gravityForce = V.scale(gravityAcceleration(s.r, cfg.j2Enabled), massProps.mass)

    const perEngine = engineThrust(FALCON9_SPEC, atmosphere.pressure, cfg.thrustScale)
    const isp = engineIsp(FALCON9_SPEC, atmosphere.pressure)
    const thrustOf = (act: ActuatorState, prop: number) => {
      if (prop <= 0 || act.enginesFiring <= 0 || act.throttleActual <= 0) {
        return { forceBody: V.zero(), magnitude: 0, dmProp: 0 }
      }
      const magnitude = perEngine * act.enginesFiring * act.throttleActual
      const dir = tvcThrustDirection(act.gimbalPitch, act.gimbalYaw)
      return {
        forceBody: V.scale(dir, magnitude),
        magnitude,
        dmProp: -massFlowRate(magnitude, isp),
      }
    }

    const coreT = thrustOf(acts.core, cProp)
    const leftT = thrustOf(acts.sideLeft, lProp)
    const rightT = thrustOf(acts.sideRight, rProp)

    const totalThrustBody = V.add(V.add(coreT.forceBody, leftT.forceBody), rightT.forceBody)
    const thrustForceEci = Q.rotate(s.q, totalThrustBody)
    const tvcMoment: Vec3 = {
      x: 0,
      y: massProps.comOffset * totalThrustBody.z,
      z: -massProps.comOffset * totalThrustBody.y,
    }

    const windEci = windEciAt(s.r, altitude, cfg)
    const vAir = airRelativeVelocity(s.r, s.v, windEci)
    const aero = aerodynamics({
      spec: FALCON_HEAVY_SPEC,
      rEci: s.r,
      vAir,
      q: s.q,
      atmosphere,
      gridfinDeflections: acts.core.gridfinActual,
      gridfinDeployRatio: 0,
      legDeployRatio: 0,
      massProps,
    })

    const nonGravityForce = V.add(thrustForceEci, aero.force)
    const force = V.add(gravityForce, nonGravityForce)
    const moment = V.add(V.add(tvcMoment, acts.core.rcsTorque), aero.moment)

    return {
      force,
      moment,
      nonGravityForce,
      massProps,
      altitude,
      atmosphere,
      aero,
      dmCore: coreT.dmProp,
      dmLeft: leftT.dmProp,
      dmRight: rightT.dmProp,
    }
  }

  function deriveCoupledState(
    s: VehicleState,
    acts: Record<BoosterId, ActuatorState>,
    cProp: number,
    lProp: number,
    rProp: number,
  ): DerivedState {
    const dyn = coupledDynamics(s, acts, cProp, lProp, rProp)
    const groundVelocityEci = airRelativeVelocity(s.r, s.v, V.zero())
    const up = localUp(s.r)
    const xAxisEci = Q.rotate(s.q, X_AXIS)
    const downrange = groundRange(s.r, siteEciPosition(launchSite, s.t))
    const speed = V.length(s.v)
    const groundSpeed = V.length(groundVelocityEci)
    const verticalSpeed = V.dot(groundVelocityEci, up)
    const axialAccel = V.dot(dyn.nonGravityForce, xAxisEci) / dyn.massProps.mass / G0
    const { east, north } = localEnuBasis(s.r)
    const pitch = Math.asin(clamp(V.dot(xAxisEci, up), -1, 1))
    const horizontal = V.rejectFrom(xAxisEci, up)
    const yaw = Math.atan2(V.dot(horizontal, east), V.dot(horizontal, north))
    const bodyZEci = Q.rotate(s.q, { x: 0, y: 0, z: 1 })
    const axisNearlyVertical = Math.abs(V.dot(up, xAxisEci)) > 0.999
    const rollReference = V.normalize(V.rejectFrom(axisNearlyVertical ? north : up, xAxisEci))
    const bodyZProjected = V.normalize(V.rejectFrom(bodyZEci, xAxisEci))
    const roll = Math.atan2(
      V.dot(xAxisEci, V.cross(rollReference, bodyZProjected)),
      V.dot(rollReference, bodyZProjected),
    )

    return {
      altitude: dyn.altitude,
      terminalHeight: dyn.altitude - surfaceElevationOf(coreTargetSite),
      downrange,
      speed,
      groundSpeed,
      verticalSpeed,
      mach: dyn.aero.mach,
      dynamicPressure: dyn.aero.dynamicPressure,
      axialAccel,
      aoa: dyn.aero.aoa,
      mass: dyn.massProps.mass,
      airDensity: dyn.atmosphere.density,
      pitch,
      yaw,
      roll,
      enuPosition: eciToEnu(s.r, coreTargetSite, s.t),
      enuVelocity: eciVectorToEnu(groundVelocityEci, coreTargetSite, s.t),
      localEnuFrame: {
        nose: { x: V.dot(xAxisEci, east), y: V.dot(xAxisEci, north), z: V.dot(xAxisEci, up) },
        belly: { x: V.dot(bodyZEci, east), y: V.dot(bodyZEci, north), z: V.dot(bodyZEci, up) },
        up: { x: 0, y: 0, z: 1 },
      },
      targetEnuFrame: {
        nose: eciVectorToEnu(xAxisEci, coreTargetSite, s.t),
        belly: eciVectorToEnu(bodyZEci, coreTargetSite, s.t),
        up: eciVectorToEnu(up, coreTargetSite, s.t),
      },
      comOffset: dyn.massProps.comOffset,
      inertia: dyn.massProps.inertia,
    }
  }

  function updateCoupledWorldPoses(): void {
    coupledWorldPoses = {
      sideLeft: boosterWorldPose(coupledState, 'sideLeft', true),
      core: boosterWorldPose(coupledState, 'core', true),
      sideRight: boosterWorldPose(coupledState, 'sideRight', true),
    }
  }

  /** 用单侧助推器质量与左侧回收目标口径在线评估 BECO 回收推进剂预算。 */
  function sideBoosterBecoBudget(): number {
    const groundVelocityEci = airRelativeVelocity(coupledState.r, coupledState.v, V.zero())
    const sideDerived: DerivedState = {
      ...coupledDerived,
      mass: FALCON_HEAVY_LAYOUT.sideDryMass + sideLeftProp,
      enuPosition: eciToEnu(coupledState.r, sideBudgetCtx.targetSite, coupledState.t),
      enuVelocity: eciVectorToEnu(groundVelocityEci, sideBudgetCtx.targetSite, coupledState.t),
    }
    return computeMecoPropellantBudget(sideDerived, sideBudgetCtx).budget * SIDE_BECO_BUDGET_FACTOR
  }

  function missionTimeS(): number {
    if (coupled) return coupledState.t
    const { core, sideLeft, sideRight } = runtimes!
    return Math.max(core.snapshot.state.t, sideLeft.snapshot.state.t, sideRight.snapshot.state.t)
  }

  function captureKeyframe(): MultiKeyframe {
    if (coupled) {
      return {
        t: coupledState.t,
        tick,
        coupled: true,
        cfg: structuredClone(cfg),
        coupledData: {
          state: structuredClone(coupledState),
          derived: structuredClone(coupledDerived),
          massProps: structuredClone(coupledMassProps),
          coreProp,
          sideLeftProp,
          sideRightProp,
          actuators: structuredClone(coupledActuators),
          command: structuredClone(coupledCommand),
          actuatorCmd: structuredClone(coupledActuatorCmd),
          padHoldReleased: coupledPadHoldReleased,
          phaseEnteredAt,
          becoEnteredAt,
          guidance: ascentGuidance.exportSnapshot(),
          controller: ascentController.exportSnapshot(),
          telemetryCounts: {
            sideLeft: { totalRecorded: telemetries.sideLeft.totalRecorded(), totalDecisionsRecorded: telemetries.sideLeft.totalDecisionsRecorded() },
            core: { totalRecorded: telemetries.core.totalRecorded(), totalDecisionsRecorded: telemetries.core.totalDecisionsRecorded() },
            sideRight: { totalRecorded: telemetries.sideRight.totalRecorded(), totalDecisionsRecorded: telemetries.sideRight.totalDecisionsRecorded() },
          },
        },
      }
    }
    return {
      t: missionTimeS(),
      tick,
      coupled: false,
      cfg: structuredClone(cfg),
      boostersData: {
        sideLeft: runtimes!.sideLeft.exportSnapshot(),
        core: runtimes!.core.exportSnapshot(),
        sideRight: runtimes!.sideRight.exportSnapshot(),
      },
    }
  }

  function recordKeyframe(): void {
    // 双船收尾时接地缓冲器仍在积分，从首次接触前的关键帧重演可保留原始触地速度和判决。
    if (cfg.heavySideMode === 'ASDS' && cfg.heavyCoreMode === 'EXPENDABLE' && !coupled
      && (runtimes!.sideLeft.snapshot.state.phase === 'TOUCHDOWN' || runtimes!.sideRight.snapshot.state.phase === 'TOUCHDOWN')) return
    if (keyframes.at(-1)?.tick === tick) keyframes.pop()
    keyframes.push(captureKeyframe())
    if (keyframes.length > MAX_KEYFRAMES) keyframes.splice(1, 1)
  }

  function rebuildAscentAlgorithms(): void {
    boosterConfigs = buildBoosterConfigs(cfg)
    env = createEnvironmentModel(cfg)
    ascentCtx = { env, config: cfg, targetSite: launchSite, frames: createGuidanceFrames() }
    ascentGuidance = createGuidance(ascentCtx)
    ascentController = createController(cfg)
    sideBudgetEnv = createEnvironmentModel(boosterConfigs.sideLeft)
    sideBudgetCtx = {
      env: sideBudgetEnv,
      config: boosterConfigs.sideLeft,
      targetSite: targetSiteFor(boosterConfigs.sideLeft),
      frames: createGuidanceFrames(),
    }
    coupledPrediction = undefined
  }

  function executeBoosterSeparation(): void {
    const q = coupledState.q
    const w = coupledState.w
    const spacing = FALCON_HEAVY_LAYOUT.centerSpacing

    const makeSideState = (sign: -1 | 1, prop: number): VehicleState => {
      const offsetBody = V.create(0, 0, sign * spacing)
      const sepVelBody = V.create(0, 0, sign * PUSHER_LATERAL_SPEED_MS)
      const r = V.add(coupledState.r, Q.rotate(q, offsetBody))
      const vRot = Q.rotate(q, V.cross(w, offsetBody))
      const vSep = Q.rotate(q, sepVelBody)
      const v = V.add(V.add(coupledState.v, vRot), vSep)
      // 推杆赋予微小外偏角速率（绕 BODY Y 轴），使两枚助推器箭顶自然向外撇开。
      const wSep = V.add(w, V.create(0, -sign * PUSHER_OUTWARD_OMEGA_RAD_S, 0))
      return {
        t: coupledState.t,
        r,
        v,
        q: { ...q },
        w: wSep,
        mProp: prop,
        mRcs: FALCON9_SPEC.rcs.propellantMass,
        phase: 'SEPARATION',
      }
    }

    const coreState: VehicleState = {
      ...structuredClone(coupledState),
      mProp: coreProp,
      phase: 'GRAVITY_TURN',
    }
    const leftState = makeSideState(-1, sideLeftProp)
    const rightState = makeSideState(1, sideRightProp)

    const sepEvent = (label: string, phase: Phase): FlightEvent => ({
      t: coupledState.t,
      phase,
      label,
      snapshot: {
        altitude: coupledDerived.altitude,
        speed: coupledDerived.speed,
        mach: coupledDerived.mach,
        dynamicPressure: coupledDerived.dynamicPressure,
        mass: coupledDerived.mass,
      },
    })
    telemetries.sideLeft.pushEvent(sepEvent('Booster Separation', 'SEPARATION'))
    telemetries.sideRight.pushEvent(sepEvent('Booster Separation', 'SEPARATION'))
    telemetries.core.pushEvent(sepEvent('Booster Separation (Core Full Thrust)', 'GRAVITY_TURN'))

    runtimes = {
      sideLeft: createBoosterRuntime({
        id: 'sideLeft',
        config: boosterConfigs.sideLeft,
        initialState: leftState,
        initialActuator: { ...coupledActuators.sideLeft, enginesFiring: 0, throttleActual: 0 },
        telemetry: telemetries.sideLeft,
        phaseOffset: GUIDANCE_PHASE_OFFSET.sideLeft,
      }),
      core: createBoosterRuntime({
        id: 'core',
        config: boosterConfigs.core,
        expendable: cfg.heavyCoreMode === 'EXPENDABLE',
        initialState: coreState,
        initialActuator: { ...coupledActuators.core },
        telemetry: telemetries.core,
        phaseOffset: GUIDANCE_PHASE_OFFSET.core,
      }),
      sideRight: createBoosterRuntime({
        id: 'sideRight',
        config: boosterConfigs.sideRight,
        initialState: rightState,
        initialActuator: { ...coupledActuators.sideRight, enginesFiring: 0, throttleActual: 0 },
        telemetry: telemetries.sideRight,
        phaseOffset: GUIDANCE_PHASE_OFFSET.sideRight,
        flipDelayS: SIDE_RIGHT_STAGGER_DELAY_S,
      }),
    }

    coupled = false
    canInterpolateCoupled = false
    recordKeyframe()
  }

  function stepCoupled(): void {
    const dt = TIMING.physicsDt
    const phaseBefore = coupledState.phase

    // 1. 制导（10 Hz）：BECO 期间仍按 GRAVITY_TURN 方向保持中心芯级稳定爬升。
    if (tick % GUIDANCE_STEP_INTERVAL === 0) {
      const guidanceInputState = coupledState.phase === 'BECO'
        ? { ...coupledState, phase: 'GRAVITY_TURN' as Phase }
        : coupledState
      coupledCommand = ascentGuidance.compute(guidanceInputState, coupledDerived)
      if (coupledState.phase === 'BECO') {
        coupledCommand = {
          ...coupledCommand,
          phase: 'BECO',
          engineCount: 9,
          throttle: 1.0,
          debug: {
            ...coupledCommand.debug,
            reason: '双侧助推器已关机，中心芯级全推力爬升，准备侧助推器分离',
            reasonEn: 'Side boosters cut off, center core throttling up for separation',
          },
        }
      }
      const decision = formatDecision(
        coupledState.t,
        coupledState.phase,
        coupledCommand.debug,
        coupledCommand.throttle,
        coupledCommand.engineCount,
        cfg.vehicle,
      )
      for (const id of BOOSTER_IDS) telemetries[id].pushDecision(decision)
    }

    // 2. 控制（100 Hz）
    if (tick % CONTROL_STEP_INTERVAL === 0) {
      const combinedAct = combinedActuatorOf(coupledActuators)
      coupledActuatorCmd = ascentController.compute(coupledState, coupledDerived, coupledCommand, combinedAct)
    }

    // 3. 三组执行机构分别更新（芯级按主动降节流曲线，双侧 BECO 关机）
    const inBeco = coupledState.phase === 'BECO'
    const coreFactor = coreThrottleFactorAt(coupledState.t, coupledState.phase, cfg)
    const coreCmd: ActuatorCommand = {
      ...coupledActuatorCmd,
      engineCount: coupledActuatorCmd.engineCount > 0 ? 9 : 0,
      throttle: coupledActuatorCmd.engineCount > 0
        ? clamp(coupledActuatorCmd.throttle * coreFactor, cfg.throttleMin, 1.0)
        : 0,
    }
    const sideCmd: ActuatorCommand = {
      ...coupledActuatorCmd,
      engineCount: !inBeco && coupledActuatorCmd.engineCount > 0 ? 9 : 0,
      throttle: !inBeco && coupledActuatorCmd.engineCount > 0 ? coupledActuatorCmd.throttle : 0,
    }
    const coreCfg = boosterConfigs.core
    const sideCfg = boosterConfigs.sideLeft
    coupledActuators = {
      core: updateActuator(coupledActuators.core, coreCmd, dt, coreCfg, coupledState.mRcs),
      sideLeft: updateActuator(coupledActuators.sideLeft, sideCmd, dt, sideCfg, coupledState.mRcs),
      sideRight: updateActuator(coupledActuators.sideRight, sideCmd, dt, sideCfg, coupledState.mRcs),
    }

    // 4. 复合 6-DOF 积分（RK4，推进剂按三箱各自消耗率步进）
    const snapCoreProp = coreProp
    const snapLeftProp = sideLeftProp
    const snapRightProp = sideRightProp
    const dyn0 = coupledDynamics(coupledState, coupledActuators, snapCoreProp, snapLeftProp, snapRightProp)

    const deriv = (s: VehicleState) => {
      const elapsed = s.t - coupledState.t
      const cP = Math.max(0, snapCoreProp + dyn0.dmCore * elapsed)
      const lP = Math.max(0, snapLeftProp + dyn0.dmLeft * elapsed)
      const rP = Math.max(0, snapRightProp + dyn0.dmRight * elapsed)
      const d = coupledDynamics(s, coupledActuators, cP, lP, rP)
      const iOmega = V.mulComponents(d.massProps.inertia, s.w)
      const gyro = V.cross(s.w, iOmega)
      return {
        dr: s.v,
        dv: V.scale(d.force, 1 / d.massProps.mass),
        dq: Q.derivative(s.q, s.w),
        dw: V.divComponents(V.sub(d.moment, gyro), d.massProps.inertia),
        dmProp: d.dmCore,
        dmRcs: 0,
      }
    }

    let nextState = rk4Step(coupledState, dt, deriv)
    if (!isStateFinite(nextState)) {
      failureNote = `捆绑上升段数值发散于 ${coupledState.phase}，T+${coupledState.t.toFixed(3)}s`
      coupledState = nextState
      stopReason = 'NUMERICAL'
      return
    }

    coreProp = Math.max(0, snapCoreProp + dyn0.dmCore * dt)
    sideLeftProp = Math.max(0, snapLeftProp + dyn0.dmLeft * dt)
    sideRightProp = Math.max(0, snapRightProp + dyn0.dmRight * dt)
    nextState = { ...nextState, mProp: coreProp }

    if (!coupledPadHoldReleased) {
      if (altitudeOf(nextState.r) < launchSite.elevation) {
        nextState = {
          ...nextState,
          r: siteEciPosition(launchSite, nextState.t),
          v: siteEciVelocity(launchSite, nextState.t),
        }
      } else {
        coupledPadHoldReleased = true
      }
    }

    coupledState = nextState
    coupledMassProps = coupledMassProperties(coreProp, sideLeftProp, sideRightProp, cfg)
    coupledDerived = deriveCoupledState(coupledState, coupledActuators, coreProp, sideLeftProp, sideRightProp)

    // 5. 捆绑阶段转换
    const launchElevation = launchSite.elevation
    const pitchKickHeight = 500 - launchElevation
    let nextPhase = coupledState.phase
    let eventLabel: string | null = null

    if (coupledState.phase === 'PRELAUNCH') {
      nextPhase = 'LIFTOFF'
      eventLabel = 'Liftoff (27 Engines)'
    } else if (coupledState.phase === 'LIFTOFF') {
      if (coupledDerived.altitude - launchElevation > pitchKickHeight) {
        nextPhase = 'PITCH_KICK'
        eventLabel = 'Pitch Kick'
      }
    } else if (coupledState.phase === 'PITCH_KICK') {
      const hSpeed = Math.sqrt(Math.max(0, coupledDerived.groundSpeed ** 2 - coupledDerived.verticalSpeed ** 2))
      const dev = Math.atan2(hSpeed, coupledDerived.verticalSpeed)
      if (dev > cfg.gravityTurnTrigger || coupledState.t - phaseEnteredAt > 120) {
        nextPhase = 'GRAVITY_TURN'
        eventLabel = 'Gravity Turn'
      }
    } else if (coupledState.phase === 'GRAVITY_TURN') {
      if (tick % GUIDANCE_STEP_INTERVAL === 0) {
        const budget = sideBoosterBecoBudget()
        if (sideLeftProp <= budget || sideRightProp <= budget) {
          nextPhase = 'BECO'
          becoEnteredAt = coupledState.t
          eventLabel = 'BECO'
        }
      }
    } else if (coupledState.phase === 'BECO') {
      if (becoEnteredAt !== null && coupledState.t - becoEnteredAt >= BECO_SEPARATION_DELAY_S) {
        updateCoupledWorldPoses()
        executeBoosterSeparation()
        return
      }
    }

    if (nextPhase !== coupledState.phase) {
      coupledState = { ...coupledState, phase: nextPhase }
      phaseEnteredAt = coupledState.t
      if (eventLabel) {
        const ev: FlightEvent = {
          t: coupledState.t,
          phase: nextPhase,
          label: eventLabel,
          snapshot: {
            altitude: coupledDerived.altitude,
            speed: coupledDerived.speed,
            mach: coupledDerived.mach,
            dynamicPressure: coupledDerived.dynamicPressure,
            mass: coupledDerived.mass,
          },
        }
        for (const id of BOOSTER_IDS) telemetries[id].pushEvent(ev)
      }
    }

    updateCoupledWorldPoses()

    if (tick % TELEMETRY_STEP_INTERVAL === 0) {
      const recordBooster = (id: BoosterId, prop: number) => {
        const st: VehicleState = { ...coupledState, mProp: prop }
        telemetries[id].record({
          t: st.t,
          state: st,
          derived: coupledDerived,
          actuator: id === 'core' ? coupledActuators.core : coupledActuators[id],
          debug: coupledCommand.debug,
        })
      }
      recordBooster('sideLeft', sideLeftProp)
      recordBooster('core', coreProp)
      recordBooster('sideRight', sideRightProp)
    }

    if (stopReason === null && (tick % KEYFRAME_INTERVAL_TICKS === 0 || coupledState.phase !== phaseBefore)) {
      recordKeyframe()
    }
  }

  function initFlight(nextConfig: SimConfig): void {
    const timeScale = clampTimeScale(nextConfig.timeScale)
    cfg = timeScale === nextConfig.timeScale ? nextConfig : { ...nextConfig, timeScale }
    launchSite = launchSiteFor(cfg)
    coreTargetSite = targetSiteFor(cfg)
    rebuildAscentAlgorithms()

    coupled = true
    runtimes = null
    coreProp = FALCON_HEAVY_LAYOUT.propellantPerBooster
    sideLeftProp = FALCON_HEAVY_LAYOUT.propellantPerBooster
    sideRightProp = FALCON_HEAVY_LAYOUT.propellantPerBooster

    coupledState = createInitialState(boosterConfigs.core)
    coupledState = { ...coupledState, mProp: coreProp }
    coupledActuators = {
      sideLeft: createActuatorState(FALCON9_SPEC),
      core: createActuatorState(FALCON9_SPEC),
      sideRight: createActuatorState(FALCON9_SPEC),
    }
    coupledMassProps = coupledMassProperties(coreProp, sideLeftProp, sideRightProp, cfg)
    coupledDerived = deriveCoupledState(coupledState, coupledActuators, coreProp, sideLeftProp, sideRightProp)
    coupledPadHoldReleased = false
    phaseEnteredAt = 0
    becoEnteredAt = null
    coupledPrediction = undefined

    tick = 0
    accumulator = 0
    stopReason = null
    failureNote = null
    multiOutcome = null
    canInterpolateCoupled = false

    for (const id of BOOSTER_IDS) telemetries[id].reset()

    coupledCommand = ascentGuidance.compute(coupledState, coupledDerived)
    coupledActuatorCmd = ascentController.compute(
      coupledState,
      coupledDerived,
      coupledCommand,
      combinedActuatorOf(coupledActuators),
    )
    updateCoupledWorldPoses()
    coupledRenderFrom = { state: coupledState, derived: coupledDerived, alpha: 0 }

    keyframes.length = 0
    recordKeyframe()
  }

  initFlight(config)

  function step(): void {
    canInterpolateCoupled = false
    if (stopReason !== null) return
    tick++

    if (coupled) {
      stepCoupled()
      return
    }

    const r = runtimes!
    const phasesBefore: Record<BoosterId, Phase> = {
      sideLeft: r.sideLeft.snapshot.state.phase,
      core: r.core.snapshot.state.phase,
      sideRight: r.sideRight.snapshot.state.phase,
    }
    r.sideLeft.step(tick)
    r.core.step(tick)
    r.sideRight.step(tick)

    if (cfg.heavyCoreMode === 'EXPENDABLE' && r.core.snapshot.stopReason === null
      && r.core.snapshot.state.phase === 'COAST'
      && r.sideLeft.snapshot.stopReason !== null && r.sideRight.snapshot.stopReason !== null) {
      r.core.finalizeAsExpended()
    }

    const allStopped = BOOSTER_IDS.every(id => r[id].snapshot.stopReason !== null)
    if (allStopped) {
      const outcomes: Partial<Record<BoosterId, FlightOutcome>> = {}
      let anyFailed = false
      let anyNumerical = false
      for (const id of BOOSTER_IDS) {
        const snap = r[id].snapshot
        if (snap.stopReason === 'NUMERICAL') anyNumerical = true
        if (snap.stopReason === 'FAILED') anyFailed = true
        if (snap.outcome) {
          outcomes[id] = snap.outcome
          if (cfg.heavyCoreMode === 'EXPENDABLE' && id !== 'core'
            && snap.outcome.verdict !== 'SUCCESS' && snap.outcome.verdict !== 'HARD_LANDING') anyFailed = true
        } else {
          outcomes[id] = {
            verdict: 'CRASH',
            verticalSpeed: snap.derived.verticalSpeed,
            horizontalSpeed: Math.hypot(snap.derived.enuVelocity.x, snap.derived.enuVelocity.y),
            targetMiss: Math.hypot(snap.derived.enuPosition.x, snap.derived.enuPosition.y),
            tiltAngle: tiltAngleOf(snap.state),
            propellantRemaining: snap.state.mProp,
          }
        }
      }
      multiOutcome = outcomes as MultiFlightOutcome
      stopReason = anyNumerical ? 'NUMERICAL' : anyFailed ? 'FAILED' : 'TOUCHDOWN'
      failureNote = BOOSTER_IDS.map(id => r[id].snapshot.failureNote).filter(Boolean).join('；') || null
      return
    }

    const anyPhaseChanged = BOOSTER_IDS.some(id => r[id].snapshot.state.phase !== phasesBefore[id])
    if (tick % KEYFRAME_INTERVAL_TICKS === 0 || anyPhaseChanged) {
      recordKeyframe()
    }
  }

  function rewindTo(targetTimeS: number): { rewound: boolean; t: number } {
    const currentT = missionTimeS()
    const target = clamp(targetTimeS, 0, currentT)
    const halfStep = TIMING.physicsDt * 0.5
    if (!(target < currentT - halfStep)) return { rewound: false, t: currentT }

    while (keyframes.length > 1 && keyframes.at(-1)!.t > target + 1e-9) keyframes.pop()
    const kf = keyframes.at(-1)!
    const timeScale = cfg.timeScale
    cfg = structuredClone(kf.cfg)
    cfg.timeScale = timeScale
    rebuildAscentAlgorithms()
    tick = kf.tick
    stopReason = null
    failureNote = null
    multiOutcome = null
    accumulator = 0
    canInterpolateCoupled = false

    if (kf.coupled && kf.coupledData) {
      const cd = kf.coupledData
      coupled = true
      runtimes = null
      coupledState = structuredClone(cd.state)
      coupledDerived = structuredClone(cd.derived)
      coupledMassProps = structuredClone(cd.massProps)
      coreProp = cd.coreProp
      sideLeftProp = cd.sideLeftProp
      sideRightProp = cd.sideRightProp
      coupledActuators = structuredClone(cd.actuators)
      coupledCommand = structuredClone(cd.command)
      coupledActuatorCmd = structuredClone(cd.actuatorCmd)
      coupledPadHoldReleased = cd.padHoldReleased
      phaseEnteredAt = cd.phaseEnteredAt
      becoEnteredAt = cd.becoEnteredAt
      ascentGuidance.restoreSnapshot(cd.guidance)
      ascentController.restoreSnapshot(cd.controller)
      for (const id of BOOSTER_IDS) {
        telemetries[id].truncateAfter(kf.t, cd.telemetryCounts[id])
      }
      updateCoupledWorldPoses()
    } else if (!kf.coupled && kf.boostersData) {
      coupled = false
      if (!runtimes) {
        runtimes = {
          sideLeft: createBoosterRuntime({
            id: 'sideLeft',
            config: boosterConfigs.sideLeft,
            initialState: kf.boostersData.sideLeft.state,
            initialActuator: kf.boostersData.sideLeft.actuator,
            telemetry: telemetries.sideLeft,
            phaseOffset: GUIDANCE_PHASE_OFFSET.sideLeft,
          }),
          core: createBoosterRuntime({
            id: 'core',
            config: boosterConfigs.core,
            expendable: cfg.heavyCoreMode === 'EXPENDABLE',
            initialState: kf.boostersData.core.state,
            initialActuator: kf.boostersData.core.actuator,
            telemetry: telemetries.core,
            phaseOffset: GUIDANCE_PHASE_OFFSET.core,
          }),
          sideRight: createBoosterRuntime({
            id: 'sideRight',
            config: boosterConfigs.sideRight,
            initialState: kf.boostersData.sideRight.state,
            initialActuator: kf.boostersData.sideRight.actuator,
            telemetry: telemetries.sideRight,
            phaseOffset: GUIDANCE_PHASE_OFFSET.sideRight,
          }),
        }
      }
      for (const id of BOOSTER_IDS) {
        runtimes[id].restoreSnapshot(kf.boostersData[id])
      }
    }

    while (missionTimeS() < target - halfStep && stopReason === null) step()
    paused = true
    return { rewound: true, t: missionTimeS() }
  }

  function advance(wallDtSeconds: number): number {
    if (paused || stopReason !== null || !(wallDtSeconds > 0)) return 0
    const clamped = Math.min(wallDtSeconds, TIMING.maxFrameTime)
    accumulator += clamped * cfg.timeScale
    let steps = 0
    while (steps < MAX_STEPS_PER_ADVANCE && accumulator >= TIMING.physicsDt - ACCUMULATOR_EPSILON && stopReason === null) {
      if (coupled) {
        coupledRenderFrom.state = coupledState
        coupledRenderFrom.derived = coupledDerived
      } else if (runtimes) {
        for (const id of BOOSTER_IDS) runtimes[id].beginRenderStep()
      }
      step()
      accumulator -= TIMING.physicsDt
      steps++
    }
    if (steps === MAX_STEPS_PER_ADVANCE && accumulator >= TIMING.physicsDt) {
      accumulator %= TIMING.physicsDt
    }
    const alpha = clamp(accumulator / TIMING.physicsDt, 0, 1)
    if (coupled) {
      if (steps > 0) canInterpolateCoupled = coupledRenderFrom.state.phase === coupledState.phase && stopReason === null
      coupledRenderFrom.alpha = alpha
    } else if (runtimes && steps > 0) {
      for (const id of BOOSTER_IDS) runtimes[id].endRenderStep(alpha)
    }
    return steps
  }

  function stepBy(seconds: number): number {
    let remaining = seconds
    let steps = 0
    while (remaining >= TIMING.physicsDt - ACCUMULATOR_EPSILON && stopReason === null) {
      step()
      remaining -= TIMING.physicsDt
      steps++
    }
    return steps
  }

  function makeCoupledBoosterSnapshot(id: BoosterId): BoosterSnapshot {
    return {
      id,
      get targetSite() { return id === 'core' ? coreTargetSite : targetSiteFor(boosterConfigs[id]) },
      telemetry: telemetries[id],
      get state() {
        const mProp = id === 'core' ? coreProp : id === 'sideLeft' ? sideLeftProp : sideRightProp
        return { ...coupledState, mProp }
      },
      get derived() { return coupledDerived },
      get actuator() { return coupledActuators[id] },
      get command() { return coupledCommand },
      get outcome() { return null },
      get touchdownPosition() { return null },
      get stopReason() { return stopReason },
      get failureNote() { return failureNote },
      get worldEnuPosition() { return coupledWorldPoses[id].worldEnuPosition },
      get worldEnuVelocity() { return coupledWorldPoses[id].worldEnuVelocity },
      get worldEnuFrame() { return coupledWorldPoses[id].worldEnuFrame },
      get renderInterpolation() { return canInterpolateCoupled ? coupledRenderFrom : null },
    }
  }

  const coupledSnapshots: Record<BoosterId, BoosterSnapshot> = {
    sideLeft: makeCoupledBoosterSnapshot('sideLeft'),
    core: makeCoupledBoosterSnapshot('core'),
    sideRight: makeCoupledBoosterSnapshot('sideRight'),
  }

  const boostersProxy: Readonly<Record<BoosterId, BoosterSnapshot>> = {
    get sideLeft() { return coupled ? coupledSnapshots.sideLeft : runtimes!.sideLeft.snapshot },
    get core() { return coupled ? coupledSnapshots.core : runtimes!.core.snapshot },
    get sideRight() { return coupled ? coupledSnapshots.sideRight : runtimes!.sideRight.snapshot },
  }

  const focusedSnapshot = () => boostersProxy[focusedBoosterId()]

  return {
    isMultiVehicle: true,
    companion: null,
    cameraFocus: 'booster',
    boosterTouchdownTimeS: null,
    setCameraFocus() {},
    worldOriginSite: FH_WORLD_ORIGIN,
    boosters: boostersProxy,
    get coupled() { return coupled },
    get coupledState(): CoupledAscentSnapshot | null {
      if (!coupled) return null
      return {
        state: coupledState,
        massProperties: coupledMassProps,
        coreProp,
        sideLeftProp,
        sideRightProp,
        actuators: coupledActuators,
      }
    },
    get multiOutcome() { return multiOutcome },
    get missionTimeS() { return missionTimeS() },
    get focusTarget() { return focusTarget },
    setFocusTarget(target: FocusTarget) {
      focusTarget = target
    },

    // ---- Simulation 单箭兼容接口（捆绑期展示总成，分离后代理焦点箭）----
    get renderInterpolation() {
      return coupled ? (canInterpolateCoupled ? coupledRenderFrom : null) : focusedSnapshot().renderInterpolation
    },
    get state() {
      return coupled ? coupledState : focusedSnapshot().state
    },
    get derived() {
      return coupled ? coupledDerived : focusedSnapshot().derived
    },
    get actuator() {
      return coupled ? combinedActuatorOf(coupledActuators) : focusedSnapshot().actuator
    },
    get command() {
      return coupled ? coupledCommand : focusedSnapshot().command
    },
    get telemetry() {
      return focusedSnapshot().telemetry
    },
    get outcome() {
      if (coupled) return null
      return focusedSnapshot().outcome ?? multiOutcome?.core ?? null
    },
    get touchdownPosition() {
      return coupled ? null : focusedSnapshot().touchdownPosition
    },
    get stopReason() { return stopReason },
    get failureNote() { return failureNote },
    get catchMechanism() { return null },
    get netCatchMechanism() { return null },

    step,
    advance,
    stepBy,
    rewindTo,
    setPaused(p: boolean) {
      if (p) {
        canInterpolateCoupled = false
        if (runtimes) for (const id of BOOSTER_IDS) runtimes[id].resetInterpolation()
      }
      paused = p
    },
    get paused() { return paused },
    get accumulatedTimeS() { return accumulator },

    updateConfig(patch: Partial<SimConfig>) {
      const merged: SimConfig = { ...cfg, ...patch }
      if (merged.vehicle !== cfg.vehicle || merged.recoveryMode !== cfg.recoveryMode
        || (merged.heavyCoreMode ?? 'ASDS') !== (cfg.heavyCoreMode ?? 'ASDS')
        || (merged.heavySideMode ?? 'RTLS') !== (cfg.heavySideMode ?? 'RTLS')
        || !siteDatumEquals(merged.sideDroneShipLeftSite, cfg.sideDroneShipLeftSite)
        || !siteDatumEquals(merged.sideDroneShipRightSite, cfg.sideDroneShipRightSite)
        || !siteDatumEquals(launchSite, launchSiteFor(merged))
        || !siteDatumEquals(coreTargetSite, targetSiteFor(merged))) {
        initFlight(merged)
      } else {
        merged.timeScale = clampTimeScale(merged.timeScale)
        cfg = merged
        if (Object.keys(patch).some(key => key !== 'timeScale' && key !== 'initialPropellantMass')) {
          rebuildAscentAlgorithms()
          if (runtimes) {
            for (const id of BOOSTER_IDS) runtimes[id].updateConfig(boosterConfigs[id])
          }
        }
        if (stopReason === null && Object.keys(patch).some(key => key !== 'timeScale')) {
          recordKeyframe()
        }
      }
    },
    get config() { return cfg },

    reset(nextConfig?: SimConfig) {
      initFlight(nextConfig ?? cfg)
    },

    predictedPathEnu(id?: BoosterId): readonly Vec3[] {
      if (!coupled && runtimes) {
        return runtimes[id ?? focusedBoosterId()].predictedPathEnu()
      }
      if (PREDICT_INAPPLICABLE_PHASES.has(coupledState.phase)) {
        coupledPrediction = undefined
        return EMPTY_PREDICTED_PATH
      }
      if (coupledPrediction?.phase === coupledState.phase && tick - coupledPrediction.tick < PREDICT_INTERVAL_TICKS) {
        return coupledPrediction.points
      }
      const points = computePredictedPath(coupledState, coupledDerived, ascentCtx, env)
      coupledPrediction = { tick, phase: coupledState.phase, points }
      return points
    },
  }
}
