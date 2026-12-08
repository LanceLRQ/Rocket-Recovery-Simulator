import { DEG } from '@/core/math'
import { CORN_RANCH_LP, CORN_RANCH_LZ } from '@/core/sites'
import type { SimConfig } from '@/types'
import { defaultSimConfig } from './falcon9'
import type { VehicleSpec } from './spec'

const NOZZLES = [0] as const
export const NEW_SHEPARD_DRAG_BRAKE_ALTITUDE = 22_000

/** 亚轨道推进模块及附着载人舱，见 docs/17 §2。 */
export const NEW_SHEPARD_SPEC: VehicleSpec = {
  id: 'NEW_SHEPARD',
  propellant: 'HYDROGEN',
  totalLength: 18.5,
  length: 14.5,
  diameter: 3.7,
  fairingDiameter: 3.8,
  refArea: Math.PI * 1.85 ** 2,
  propellantMass: 23_500,
  dryMass: 9500,
  tank: { bottomOffset: 2, lengthRatio: 0.68 },
  engine: {
    count: 1, gimballedCount: 1, gimballedNozzles: NOZZLES,
    thrustSeaLevel: 490_000, thrustVacuum: 580_000, ispSeaLevel: 315, ispVacuum: 385,
    throttleMin: 0.18, throttleMax: 1,
    gimbalMax: 6 * DEG, gimbalRate: 14 * DEG, gimbalTau: 0.05,
    throttleTau: 0.1, throttleRate: 1.5, ignitionDelay: 0.45, shutdownDelay: 0.25,
  },
  engineCounts: [1],
  engineUsage: { ascent: 1, flip: 1, boostback: 1, entry: 1, landingLow: 1, landingHigh: 1 },
  engineNozzles: [{ code: 'C', model: 'BE-3PM', gimballed: true, restartable: true, role: ['中心', 'Center'] }],
  firingNozzles: count => count === 1 ? NOZZLES : [],
  engineLayout: [{ radius: 0, count: 1 }],
  engineDisplay: { name: ['BE-3PM', 'BE-3PM'], tvc: ['单台可摆动、可复燃', 'One gimballed, restartable engine'] },
  gridFin: {
    count: 4, area: 1.35, maxDeflect: 20 * DEG, rate: 35 * DEG, armFromCoM: 5.2,
    deployDuration: 0.1, liftSlope: 2.8, dragCoefficient: 0.15,
  },
  dragBrakes: { count: 8, extraDragCoefficient: 1.45, deployDuration: 2.5 },
  landingLegs: { count: 4, span: 7.8, deployDuration: 3.5, extraDragCoefficient: 0.12 },
  rcs: { thrustPerCluster: 450, propellantMass: 120, isp: 75, deadband: 0.5 * DEG, armFromCoM: 6.5 },
  upperStage: { thrustVacuum: 0, ispVacuum: 0, propellantMass: 0, dryMass: 4500 },
  payloadMass: 0,
  aero: {
    cdMach: [0, 0.6, 0.8, 1, 1.5, 2, 3.5, 5],
    cdValue: [0.95, 0.98, 1.18, 1.48, 1.32, 1.12, 0.95, 0.88],
    cnScale: [1.3, 1.32, 1.36, 1.34, 1.38, 1.36, 1.3, 1.25],
    xcpMach: [0, 0.8, 1, 1.2, 2, 5],
    xcpRatio: [0.65, 0.65, 0.68, 0.67, 0.65, 0.63],
  },
}

export function newShepardConfig(): SimConfig {
  const spec = NEW_SHEPARD_SPEC
  const base = defaultSimConfig()
  return {
    ...base,
    vehicle: spec.id,
    launchSite: CORN_RANCH_LP,
    targetSite: CORN_RANCH_LZ,
    dryMass: spec.dryMass,
    payloadMass: spec.payloadMass,
    launchAzimuth: 0,
    pitchKickAngle: 2.4 * DEG,
    gravityTurnTrigger: 0.9 * DEG,
    ascentPropellantReserve: 2400,
    landingEngineCount: 1,
    throttleMin: spec.engine.throttleMin,
    gains: {
      ...base.gains,
      aeroKp: 12,
      attitudeKd: { ...base.gains.attitudeKd, LANDING_BURN: 2.6, LEG_DEPLOY: 2.6 },
    },
  }
}
