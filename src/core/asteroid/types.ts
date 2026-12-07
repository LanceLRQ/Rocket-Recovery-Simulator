import type { Quat, Vec3 } from '@/types'

export type AsteroidProfileId = 'TW2_SAMPLING' | 'TW2_REHEARSAL_300M' | 'TW2_REHEARSAL_REPLAY'

export type AsteroidPhase =
  | 'HOVER_300M' | 'DESCENT_100M' | 'HOVER_100M' | 'APPROACH_34M' | 'HOVER_ALIGN'
  | 'CO_ROTATING_DESCENT' | 'SAMPLING_CONTACT' | 'ASCENT_RECOVERY' | 'ABORT_ASCENT'
  | 'COMPLETE' | 'FAILED'

export type AsteroidVerdict =
  | 'SAMPLING_SUCCESS' | 'REHEARSAL_COMPLETE' | 'PARTIAL_SAMPLE' | 'ABORTED_SAFE'
  | 'HARD_CONTACT' | 'SOLAR_ARRAY_STRIKE' | 'OUT_OF_PROPELLANT' | 'NUMERICAL'

export interface AsteroidBodyState {
  q: Quat
  omegaBody: Vec3
}

export interface AsteroidBodyKinematics extends AsteroidBodyState {
  omegaInertial: Vec3
  alphaInertial: Vec3
  spinRateDegMin: number
  nutationAngleDeg: number
  kineticEnergy: number
  angularMomentumNorm: number
}

export interface ProbeState {
  t: number
  r: Vec3
  v: Vec3
  /** 探测器 BODY → ACI。w 在探测器 BODY 系内。 */
  q: Quat
  w: Vec3
  mProp: number
  phase: AsteroidPhase
  asteroidQ: Quat
  asteroidOmegaBody: Vec3
  sampleMassG: number
}

export interface ProbePhysicalSpec {
  inertia: Vec3
  solarAreaM2: number
  cr: number
  boomLengthM: number
  boomStrokeM: number
}

export interface ProbeDerivedState {
  rangeToComM: number
  surfaceAltitudeM: number
  samplerClearanceM: number
  solarArrayMinClearanceM: number
  busMinClearanceM: number
  inertialSpeedMs: number
  surfaceRelVelocityInertial: Vec3
  radialSpeedMs: number
  lateralSlipMs: number
  /** 自然臂端相对接触三角面的速度。法向朝外为正。 */
  tipNormalSpeedMs: number
  tipSlipMs: number
  sitePosInertial: Vec3
  siteNormalInertial: Vec3
  tiltAngleRad: number
  solarPhaseDeg: number
  solarArrayGimbalRad: number
  massKg: number
  contactForceN: number
  boomCompressionM: number
  sampleMassG: number
  gravityAccelInertial: Vec3
  srpAccelInertial: Vec3
  gravityAccelMs2: number
  srpAccelMs2: number
  asteroid: AsteroidBodyKinematics
}

export interface AsteroidActuatorState {
  thrusterDuty: readonly number[]
  thrustBodyN: Vec3
  torqueBodyNm: Vec3
  firing: boolean
  massFlowKgS: number
  saturated: boolean
}

export interface AsteroidGuidanceDebug {
  tGo: number
  posErrorM: number
  velErrorMs: number
  attitudeErrorDeg: number
  ffCentripetalMs2: number
  ffCoriolisMs2: number
  ffEulerMs2: number
  ffGravitySrpMs2: number
  solarClearanceM: number
  saturated: string[]
  reason: string
  reasonEn: string
}

export interface AsteroidGuidanceCommand {
  aCmdInertial: Vec3
  qCmd: Quat
  omegaCmdInertial: Vec3
  alphaCmdInertial: Vec3
  holdDownForceN: number
  abortTriggered: boolean
  debug: AsteroidGuidanceDebug
}

export interface AsteroidSimConfig {
  profile: AsteroidProfileId
  dryMassKg: number
  initialPropellantKg: number
  thrustScale: number
  srpEnabled: boolean
  srpScale: number
  tumbleEstimateErrorPct: number
  siteLateralOffsetM: number
  surfaceFriction: number
  boomStiffnessNm: number
  boomDampingNsM: number
  targetSampleMassG: number
  abortEnabled: boolean
  pwpfEnabled: boolean
  timeScale: number
}

export interface AsteroidTouchdown {
  t: number
  normalSpeedMs: number
  lateralSlipMs: number
  tiltAngleDeg: number
  siteErrorM: number
}

export interface AsteroidOutcome {
  verdict: AsteroidVerdict
  durationS: number
  contactDurationS: number
  touchdown: AsteroidTouchdown | null
  maxBoomCompressionM: number
  minSolarArrayClearanceM: number
  minSurfaceAltitudeM: number
  finalSurfaceAltitudeM: number
  sampleMassG: number
  propellantUsedKg: number
}

export interface AsteroidTelemetrySample {
  t: number
  state: ProbeState
  derived: ProbeDerivedState
  actuator: AsteroidActuatorState
  command: AsteroidGuidanceCommand
}

export interface AsteroidFlightEvent {
  t: number
  phase: AsteroidPhase
  label: string
  labelEn: string
}
