import type { Quat, Vec3 } from '@/types'

export const LUNAR_PROFILES = ['CE4_ORBITAL_DESCENT', 'CE4_ELLIPTICAL_APPROACH', 'CE4_FULL_DESCENT', 'CE4_HOVER_HDA'] as const
export type LunarProfileId = typeof LUNAR_PROFILES[number]
export function isOrbitalLunarProfile(profile?: LunarProfileId): boolean {
  return profile !== undefined && profile !== 'CE4_HOVER_HDA'
}
export const LUNAR_TERRAIN_PRESETS = [
  'VON_KARMAN_NOMINAL', 'MARE_IMBRIUM_BOULDERS', 'CRATER_LABYRINTH', 'STEEP_SLOPE_TRAP', 'EXTREME_SURVIVAL',
] as const
export type LunarTerrainPreset = typeof LUNAR_TERRAIN_PRESETS[number]
export const LUNAR_HDA_STRATEGIES = ['BASELINE_COST', 'FUEL_REACHABLE', 'DUAL_SCAN_DIVERT', 'FOOTPAD_AWARE'] as const
export type LunarHdaStrategy = typeof LUNAR_HDA_STRATEGIES[number]
export type CustomObstacleKind = 'BOULDER' | 'CRATER' | 'SLOPE_PATCH'
export interface LunarCustomObstacle {
  readonly id: string
  readonly kind: CustomObstacleKind
  readonly x: number
  readonly y: number
  readonly radiusM: number
  readonly heightM: number
  readonly azimuthRad: number
}

export interface LunarSimConfig {
  readonly profile: LunarProfileId
  readonly terrainPreset: LunarTerrainPreset
  readonly seed: number
  readonly strategy: LunarHdaStrategy
  readonly initialPropellantKg: number
  readonly lidarNoiseSigmaM: number
  readonly customObstacles: readonly LunarCustomObstacle[]
  readonly timeScale: number
}

export type LunarPhase = 'ORBIT_COAST' | 'DEORBIT_BURN' | 'TRANSFER_COAST'
  | 'MAIN_BRAKING' | 'PITCH_UP' | 'COARSE_AVOIDANCE'
  | 'APPROACH_DESCENT' | 'HOVER_SCAN' | 'AVOIDANCE_TRANSLATE' | 'SLOW_DESCENT'
  | 'FREE_FALL_TOUCHDOWN' | 'TOUCHDOWN' | 'FAILED'
export type LunarOutcome = 'SAFE_TOUCHDOWN' | 'HARD_LANDING' | 'NOZZLE_STRIKE' | 'TIP_OVER' | 'PROPELLANT_EXHAUSTED'

export type LidarFlag = 'VALID' | 'OCCLUDED' | 'OUT_OF_RANGE'
export interface LidarReturn {
  readonly flag: LidarFlag
  /** De-skewed ENU echo, when returned. */
  readonly point?: Vec3
  /** ENU position of an unobserved bin, inferred by projecting onto the rangefinder reference plane. */
  readonly projected?: { readonly x: number; readonly y: number }
}
export interface LunarNavigation {
  readonly t: number
  readonly position: Vec3
  readonly velocity: Vec3
  readonly attitude: Quat
  readonly angularVelocity: Vec3
  readonly propellantKg: number
  /** Nadir radar range from the navigation origin to the surface. */
  readonly altitudeM: number
  /** Independent gamma cutoff observation. */
  readonly gammaCutoff: boolean
}
export interface LidarScanObservation {
  readonly t: number
  readonly position: Vec3
  readonly attitude: Quat
  readonly altitudeM: number
  readonly resolution: number
  readonly spacingM: number
  readonly durationS: number
  readonly returns: readonly LidarReturn[]
}

/** Rectified nadir image in ENU, row-major from the south-west pixel center. */
export interface OpticalCoarseObservation {
  readonly t: number
  readonly position: Vec3
  readonly altitudeM: number
  readonly resolution: number
  readonly originX: number
  readonly originY: number
  readonly spacingM: number
  readonly grayscale: Float32Array
}

export interface CoarseHazardMap {
  readonly width: number
  readonly height: number
  readonly originX: number
  readonly originY: number
  readonly spacingM: number
  readonly risk: Float32Array
  readonly safe: Uint8Array
  readonly marginM: Float64Array
}

export interface HazardMapGrid {
  readonly width: number
  readonly height: number
  readonly originX: number
  readonly originY: number
  readonly spacingM: number
  readonly elevation: Float64Array
  readonly slopeRad: Float64Array
  readonly roughnessM: Float64Array
  readonly occlusion: Float64Array
  readonly marginM: Float64Array
  readonly safe: Uint8Array
}

export interface LunarCandidate {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yawRad: number
  readonly cost: number
  readonly slopeRad: number
  readonly roughnessM: number
  readonly marginM: number
  readonly fuelKg: number
  readonly safe: boolean
  readonly padResidualM?: number
  readonly nozzleObstacleM?: number
}

export interface LunarDecision {
  readonly t: number
  readonly code: 'DEORBIT_IGNITION' | 'DEORBIT_CUTOFF' | 'PDI_IGNITION'
    | 'PHASE' | 'SCAN_100' | 'SCAN_45' | 'TARGET_SELECTED' | 'RETARGET_DIVERT' | 'TARGET_CONFIRMED'
    | 'NO_TARGET' | 'GAMMA_CUTOFF' | 'FIRST_CONTACT' | 'OUTCOME' | 'COARSE_SCAN' | 'COARSE_TARGET_SELECTED'
  readonly reason: readonly [zh: string, en: string]
  readonly position?: Vec3
  readonly candidates?: readonly LunarCandidate[]
}
export interface LunarTargetSelection {
  readonly target?: LunarCandidate
  readonly candidates: readonly LunarCandidate[]
  readonly reachableRadiusM?: number
  readonly reachableCenter?: { readonly x: number; readonly y: number }
  readonly costGrid?: Float64Array
  readonly reason: LunarDecision['reason']
}

/** Body +z is thrust/up, local ENU +z is up; angular velocity and RCS torque are body-frame. */
export interface LunarCommand {
  readonly thrustN: number
  readonly attitude: Quat
  readonly cutoff: boolean
}
export interface LunarLegState {
  readonly engaged: boolean
  readonly compressionM: number
  readonly plasticM: number
  readonly maxCompressionM: number
}
export interface LunarTouchdown {
  readonly t: number
  readonly verticalSpeed: number
  readonly horizontalSpeed: number
}
export interface LunarState {
  readonly t: number
  readonly phase: LunarPhase
  readonly position: Vec3
  readonly velocity: Vec3
  readonly attitude: Quat
  readonly angularVelocity: Vec3
  readonly propellantKg: number
  readonly thrustN: number
  readonly rcsTorqueNm: Vec3
  readonly legs: readonly LunarLegState[]
  readonly touchdown?: LunarTouchdown
  readonly nozzleClearanceM: number
  readonly minNozzleClearanceM: number
  readonly stableForS: number
  readonly gammaLatched: boolean
  readonly outcome?: LunarOutcome
}

export interface LunarTelemetrySample {
  readonly t: number
  readonly phase: LunarPhase
  readonly position: Vec3
  readonly altitudeM: number
  readonly verticalSpeed: number
  readonly horizontalSpeed: number
  readonly tiltRad: number
  readonly propellantKg: number
  readonly thrustN: number
  readonly rcsTorqueNm: Vec3
  readonly nozzleClearanceM: number
  readonly legCompression: readonly number[]
}

export interface LunarReferenceOrbits {
  readonly circular: readonly Vec3[]
  readonly transfer: readonly Vec3[]
}

export interface LunarRenderFrame {
  readonly referenceOrbits?: LunarReferenceOrbits
  readonly profile?: LunarProfileId
  readonly t: number
  readonly phase: LunarPhase
  readonly position: Vec3
  readonly attitude: Quat
  readonly altitudeM: number
  readonly sphericalAltitudeM?: number
  readonly opticalScanStartedAt?: number
  readonly opticalScan?: OpticalCoarseObservation
  readonly coarseHazardMap?: CoarseHazardMap
  readonly coarseTarget?: Readonly<Pick<Vec3, 'x' | 'y'>>
  readonly legCompression: readonly number[]
  /** Latched emission state for deterministic dust dispersal after engine cutoff. */
  readonly gammaCutoff?: { readonly t: number; readonly position: Vec3; readonly throttle: number }
  readonly mainThrottle: number
  /** Signed, normalized body-axis RCS commands in [-1, 1]. */
  readonly rcsThrottle: Vec3
  readonly scan?: LidarScanObservation
  readonly scanStartedAt?: number
  readonly hazardMap?: HazardMapGrid
  readonly target?: LunarCandidate
  readonly plannedPath: readonly Vec3[]
  /** Indices at which a new independently planned divert segment starts. */
  readonly plannedPathBreaks?: readonly number[]
}
