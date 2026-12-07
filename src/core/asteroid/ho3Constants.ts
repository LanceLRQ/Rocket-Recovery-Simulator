/**
 * Asteroid 2016 HO3 (469219 Kamoʻoalewa) tumbling benchmark & Tianwen-2 rehearsal landmarks.
 *
 * Numerical parameters derived from https://github.com/exoplanet5/tianwen-2 (v2, 2026-12-06)
 * Copyright (c) 2026 Zhuoxiao — MIT License. No CNSA imagery is included.
 *
 * Coordinate convention (Asteroid-Centered Inertial, ACI):
 *   +Z aligns with the conserved rotational angular momentum vector L.
 *   Body-fixed principal axes (x = longest 29.8 m, y = intermediate 19.6 m, z = shortest 13.5 m).
 *   Quaternion q transforms body-fixed vectors into inertial ACI: v_I = Q.rotate(q, v_B).
 */

import type { Quat, Vec3 } from '@/types'

export interface AsteroidTumbleInitialState {
  readonly tRefS: number
  /** Body -> Inertial (ACI) unit quaternion */
  readonly asteroidQ: Quat
  /** Asteroid angular velocity in body-fixed principal axes (rad/s) */
  readonly asteroidOmegaBody: Vec3
  /** Probe starting position in ACI (m) */
  readonly probePosInertial: Vec3
}

export const HO3_PHYSICAL = {
  extentsM: [29.763, 19.612, 13.451] as readonly [number, number, number],
  boundsMinM: [-14.34, -10.64, -7.29] as readonly [number, number, number],
  boundsMaxM: [15.39, 8.95, 6.13] as readonly [number, number, number],
  volumeM3: 2564,
  surfaceAreaM2: 1299,
  densityKgM3: 2720,
  /** Uniform-density mass M = volume * density (kg) */
  massKg: 2564 * 2720,
  /** Gravitational parameter mu = G * M (m^3 / s^2) */
  mu: 6.6743e-11 * 2564 * 2720,
  /** Equivalent-volume sphere radius R_eq = (3V / 4pi)^(1/3) (m) */
  refRadiusM: 8.491,
  /** Normalized principal inertia ratios I1 : I2 : I3 from tumbling fit (0.3% match to uniform mesh) */
  inertiaRatios: [0.401, 0.827, 1.0] as readonly [number, number, number],
  /** Approximate dimensionless oblateness / ellipticity harmonics derived from homogeneous triaxial inertia */
  c20: -0.173,
  c22: 0.095,
  precessionPeriodMin: 27.826925360982038,
  spinPeriodMin: 49.669729903924726,
  nutationRangeDeg: [58.587903027050345, 67.20244337430915] as readonly [number, number],
  /** Unit Sun direction in ACI frame */
  sunDirectionInertial: { x: 0.7425114761829053, y: 0, z: 0.6698333432553825 } as Vec3,
  /** Self-calibrated narrow-FOV optical navigation camera full FOV (rad, ~6.46 deg) */
  navCameraFovRad: 0.11270798667509054,
} as const

/**
 * Verified high-latitude sampling site on 2016 HO3 (body lat +67.5 deg, lon -69.5 deg).
 * Position lies exactly on the simplified MIT polyhedron surface; normal is the
 * 1.5 m neighborhood area-weighted outward normal.
 */
export const HO3_SAMPLING_SITE = {
  positionBody: {
    x: 0.605134565688263,
    y: -1.6175712428974722,
    z: 4.16445628310192,
  } as Vec3,
  normalBody: {
    x: 0.20640598149783215,
    y: 0.01655820996181335,
    z: 0.9783263241295193,
  } as Vec3,
  latitudeDeg: 67.48,
  longitudeDeg: -69.49,
  rehearsalMinAltitudeM: 3.63,
} as const

export const HO3_INITIAL_STATES: Readonly<{
  sampling34m: AsteroidTumbleInitialState
  rehearsal300m: AsteroidTumbleInitialState
}> = {
  sampling34m: {
  "tRefS": 13260,
  "asteroidQ": {
    "w": -0.3928714394569397,
    "x": -0.11266133189201355,
    "y": 0.3689485192298889,
    "z": -0.8347672820091248
  },
  "asteroidOmegaBody": {
    "x": 0.004027547499561793,
    "y": -0.0021550580343062896,
    "z": 0.0023742457468638157
  },
  "probePosInertial": {
    "x": 3.669,
    "y": -11.401,
    "z": 29.847
  }
},
  rehearsal300m: {
  "tRefS": 10,
  "asteroidQ": {
    "w": -0.24070537090301514,
    "x": 0.19408652186393738,
    "y": 0.9367184638977051,
    "z": 0.16416405141353607
  },
  "asteroidOmegaBody": {
    "x": 0.004318680221793189,
    "y": 0.0008758945252044829,
    "z": -0.0027934335217375907
  },
  "probePosInertial": {
    "x": 142.255,
    "y": -138.638,
    "z": 221.403
  }
},
}
