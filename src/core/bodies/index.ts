import type { CelestialBodyId, Vec3 } from '@/types'
import { EARTH, G0 } from '../constants'

/** 轴对称天体。长度用 m，自转角速度用 rad/s，引力参数用 m³/s²。 */
export interface SpheroidBodySpec {
  readonly id: CelestialBodyId
  readonly kind: 'SPHEROID'
  readonly name: readonly [string, string]
  readonly mu: number
  readonly equatorialRadius: number
  readonly polarRadius: number
  readonly rotationRate: number
  readonly j2: number
  readonly hasAtmosphere: boolean
  readonly surfaceGravityApprox: number
}

/** 非主轴自转天体。惯量按最大主惯量归一化。 */
export interface TumblingBodySpec {
  readonly id: CelestialBodyId
  readonly kind: 'TUMBLING'
  readonly name: readonly [string, string]
  readonly mu: number
  readonly volumeM3: number
  readonly surfaceAreaM2: number
  readonly densityKgM3: number
  readonly extentsM: readonly [number, number, number]
  readonly inertiaRatios: readonly [number, number, number]
  readonly precessionPeriodMin: number
  readonly spinPeriodMin: number
  readonly nutationRangeDeg: readonly [number, number]
  readonly sunDirectionInertial: Vec3
}

export type CelestialBodySpec = SpheroidBodySpec | TumblingBodySpec

export const EARTH_BODY = {
  ...EARTH, id: 'EARTH', kind: 'SPHEROID', name: ['地球', 'Earth'],
  hasAtmosphere: true, surfaceGravityApprox: G0,
} as const satisfies SpheroidBodySpec

export const MOON_BODY = {
  id: 'MOON', kind: 'SPHEROID', name: ['月球', 'Moon'],
  mu: 4.9048695e12, equatorialRadius: 1_737_400, polarRadius: 1_737_400,
  rotationRate: 2.6617e-6, j2: 2.0326e-4, hasAtmosphere: false, surfaceGravityApprox: 1.62,
} as const satisfies SpheroidBodySpec

export const MARS_BODY = {
  id: 'MARS', kind: 'SPHEROID', name: ['火星', 'Mars'],
  mu: 4.282837e13, equatorialRadius: 3_396_190, polarRadius: 3_376_200,
  rotationRate: 7.088218e-5, j2: 1.96045e-3, hasAtmosphere: true, surfaceGravityApprox: 3.71,
} as const satisfies SpheroidBodySpec

// 形状、惯量、姿态周期与日照方向取自 exoplanet5/tianwen-2 v2（MIT）。
export const ASTEROID_2016HO3_BODY = {
  id: 'ASTEROID_2016HO3', kind: 'TUMBLING', name: ['小行星 2016 HO3', '2016 HO3'],
  volumeM3: 2564, surfaceAreaM2: 1299, densityKgM3: 2720, mu: 6.6743e-11 * 2564 * 2720,
  extentsM: [29.763, 19.612, 13.451], inertiaRatios: [0.401, 0.827, 1.0],
  precessionPeriodMin: 27.826925, spinPeriodMin: 49.66973, nutationRangeDeg: [58.5879, 67.2024],
  sunDirectionInertial: { x: 0.7425114761829053, y: 0, z: 0.6698333432553825 },
} as const satisfies TumblingBodySpec

export const CELESTIAL_BODIES = {
  EARTH: EARTH_BODY, MOON: MOON_BODY, MARS: MARS_BODY, ASTEROID_2016HO3: ASTEROID_2016HO3_BODY,
} as const satisfies Record<CelestialBodyId, CelestialBodySpec>

export function celestialBody<Id extends CelestialBodyId>(id: Id): (typeof CELESTIAL_BODIES)[Id] {
  return CELESTIAL_BODIES[id]
}
