import { MOON_BODY } from '@/core/bodies'
import { DEG } from '@/core/math'

export const VON_KARMAN_SITE = { latitudeDeg: -45.444, longitudeDeg: 177.599 } as const
export const LUNAR_GRAVITY = MOON_BODY.mu / MOON_BODY.equatorialRadius ** 2
export const LUNAR_TERRAIN_HALF_EXTENT_M = 160
export const LUNAR_COARSE_TERRAIN_HALF_EXTENT_M = 400
export const LUNAR_COARSE_CAMERA = {
  altitudeM: 2000, resolution: 96, fovRad: 20 * DEG,
  sunDirection: { x: -0.82, y: 0.50, z: 0.24 },
} as const
export const LUNAR_ORBIT = {
  altitudeM: 100_000, deorbitAtS: 45, approachDurationS: 240, alignBeforeS: 45,
  initialPropellantKg: 1390, approachPropellantKg: 1372,
} as const
export const LUNAR_HOVER = { initialAltitudeM: 200, initialPropellantKg: 120 } as const
export const LUNAR_FULL_DESCENT = {
  initialAltitudeM: 15_000, initialSpeedMps: 1692.5, initialPropellantKg: 1370,
  brakingEndAltitudeM: 5800, pitchDurationS: 20, coarseAim: { x: 86, y: 42 },
  handoverAltitudeM: 200, fineTerrainRadiusM: 1500, fineTerrainAltitudeM: 3000,
} as const
export const LUNAR_LANDER = {
  dryMassKg: 1340,
  bodySizeM: { x: 2.2, y: 2.2, z: 1.6 },
  inertiaDry: { x: 1150, y: 1150, z: 1450 },
  footpadRadiusM: 2.05,
  footpadZ: -1.15,
  nozzleClearanceM: 0.58,
  nozzleRadiusM: 0.24,
  legStrokeM: 0.25,
} as const
export const LUNAR_FOOT_ANGLES = [45 * DEG, 135 * DEG, 225 * DEG, 315 * DEG] as const
export const LUNAR_MAIN_ENGINE = { minN: 1500, maxN: 7500, ispS: 310, lagS: 0.08 } as const
export const LUNAR_RCS = { maxTorqueNm: 650, ispS: 290, lagS: 0.04 } as const
export const LUNAR_LIDAR = { fovRad: 30 * DEG, durationS: 0.25, resolution: 96, noiseSigmaM: 0.05 } as const
export const LUNAR_LIMITS = {
  slopeRad: 8 * DEG, roughnessM: 0.20, tiltRad: 16 * DEG, staticTiltRad: 12 * DEG,
  touchdownVerticalMps: 3.8, touchdownHorizontalMps: 1, gammaCutoffM: 4, settlingS: 3,
} as const
