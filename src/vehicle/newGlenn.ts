import type { SimConfig } from '@/types'
import { DEG } from '@/core/math'
import { JACKLYN_SOLVED } from '@/core/sites'
import { defaultSimConfig } from './falcon9'
import type { VehicleSpec } from './spec'

const RECOVERY_NOZZLES = [0, 1, 4]
const ASCENT_NOZZLES = [0, 1, 2, 3, 4, 5, 6]

/** NG-2/NG-3 基线。各规格的来源与可信度见 docs/16 §2。 */
export const NEW_GLENN_SPEC: VehicleSpec = {
  id: 'NEW_GLENN',
  propellant: 'METHANE',
  totalLength: 98,
  length: 57.5,
  diameter: 7,
  fairingDiameter: 7,
  refArea: Math.PI * 3.5 ** 2,
  propellantMass: 1_060_000,
  dryMass: 118_000,
  tank: { bottomOffset: 5.5, lengthRatio: 0.78 },
  engine: {
    count: 7,
    gimballedCount: RECOVERY_NOZZLES.length,
    gimballedNozzles: RECOVERY_NOZZLES,
    thrustSeaLevel: 2_446_500,
    thrustVacuum: 2_683_300,
    ispSeaLevel: 310,
    ispVacuum: 340,
    throttleMin: 0.40,
    throttleMax: 1,
    gimbalMax: 5 * DEG,
    gimbalRate: 10 * DEG,
    gimbalTau: 0.06,
    throttleTau: 0.16,
    throttleRate: 1,
    ignitionDelay: 0.6,
    shutdownDelay: 0.3,
  },
  engineCounts: [7, 3, 1],
  engineUsage: { ascent: 7, flip: 1, boostback: 3, entry: 3, landingLow: 1, landingHigh: 3 },
  engineNozzles: ASCENT_NOZZLES.map(index => {
    const restartable = RECOVERY_NOZZLES.includes(index)
    return { code: index === 0 ? 'C' : String(index), model: 'BE-4', gimballed: restartable, restartable,
      role: index === 0 ? ['中心', 'Center'] : ['外圈', 'Outer'] }
  }),
  firingNozzles: count => count === 3 ? RECOVERY_NOZZLES : ASCENT_NOZZLES.slice(0, count),
  engineLayout: [{ radius: 0, count: 1 }, { radius: 1, count: 6 }],
  engineDisplay: {
    name: ['BE-4', 'BE-4'],
    tvc: ['3 台可摆动、可复燃', '3 gimballed, restartable engines'],
    sequence: '7 → 3 → 1',
  },
  gridFin: {
    count: 4, area: 7.5, maxDeflect: 24 * DEG, rate: 30 * DEG, armFromCoM: 25.5,
    deployDuration: 0.1, liftSlope: 3.1, dragCoefficient: 0.22,
    azimuths: [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2],
  },
  landingLegs: { count: 6, span: 19.5, deployDuration: 5.5, extraDragCoefficient: 0.14 },
  rcs: { thrustPerCluster: 4500, propellantMass: 1200, isp: 75, deadband: 0.5 * DEG, armFromCoM: 24.5 },
  upperStage: { thrustVacuum: 1_530_000, ispVacuum: 445, propellantMass: 205_000, dryMass: 25_000 },
  payloadMass: 22_000,
  // 双边条翼的贡献折入法向力倍率与压心位置。
  aero: {
    cdMach: [0, 0.6, 0.8, 1, 1.5, 2, 4, 6],
    cdValue: [0.82, 0.84, 1.06, 1.38, 1.22, 1.02, 0.82, 0.74],
    cnScale: [1.38, 1.42, 1.48, 1.45, 1.50, 1.52, 1.44, 1.38],
    xcpMach: [0, 0.8, 1, 1.2, 2, 6],
    xcpRatio: [0.56, 0.56, 0.61, 0.60, 0.58, 0.55],
  },
}

export function newGlennConfig(): SimConfig {
  const spec = NEW_GLENN_SPEC
  const base = defaultSimConfig()
  return {
    ...base,
    vehicle: spec.id,
    recoveryMode: 'ASDS',
    dryMass: spec.dryMass,
    payloadMass: spec.payloadMass,
    launchAzimuth: 95 * DEG,
    pitchKickAngle: 4.8 * DEG,
    ascentPropellantReserve: 103_000,
    entryBurnAltitude: 60_000,
    entryTargetSpeed: 1_300,
    landingEngineCount: 3,
    throttleMin: spec.engine.throttleMin,
    catchSwitchSpeed: 55,
    droneShipSite: JACKLYN_SOLVED,
    gains: {
      ...base.gains,
      aeroKp: 2,
      // 单台 BE-4 的摆角执行器限速为 10°/s。减小速率环增益，避免反复打满摆角。
      attitudeKd: { ...base.gains.attitudeKd, LANDING_BURN: 2.6, LEG_DEPLOY: 2.6 },
    },
  }
}
