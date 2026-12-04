import type { SimConfig } from '@/types'
import { DEG } from '@/core/math'
import { defaultSimConfig } from './falcon9'
import type { VehicleSpec } from './spec'

const MAIDEN_VARIANT = 'cz10b-maiden-63.6m'
const NOZZLES: Readonly<Partial<Record<number, readonly number[]>>> = {
  7: [0, 1, 2, 3, 4, 5, 6],
  3: [0, 1, 4],
  2: [1, 4],
  1: [0],
}

export const CZ10B_SPEC: VehicleSpec = {
  id: 'CZ10B',
  defaultVariant: MAIDEN_VARIANT,
  variants: [{
    id: MAIDEN_VARIANT, label: ['首飞构型 (63.6 m)', 'Maiden Config (63.6 m)'],
    totalLength: 63.6, fairingLength: 12.5,
  }],
  totalLength: 63.6,
  length: 39.0,
  diameter: 5.0,
  fairingDiameter: 5.0,
  refArea: Math.PI * 2.5 * 2.5,
  propellantMass: 555_000,
  dryMass: 45_000,
  tank: { bottomOffset: 3.5, lengthRatio: 0.80 },
  engine: {
    count: 7,
    gimballedCount: 3,
    gimballedNozzles: [0, 1, 4],
    thrustSeaLevel: 1_250_000,
    thrustVacuum: 1_375_000,
    ispSeaLevel: 301.8,
    ispVacuum: 335,
    throttleMin: 0.40,
    throttleMax: 1.0,
    gimbalMax: 6 * DEG,
    gimbalRate: 10 * DEG,
    throttleTau: 0.14,
    throttleRate: 1.2,
    gimbalTau: 0.05,
    ignitionDelay: 0.5,
    shutdownDelay: 0.25,
  },
  engineCounts: [7, 3, 2, 1],
  engineUsage: { ascent: 7, flip: 1, boostback: 2, entry: 3, landingLow: 1, landingHigh: 3 },
  firingNozzles: count => NOZZLES[count] ?? [],
  engineLayout: [{ radius: 0, count: 1 }, { radius: 1, count: 6 }],
  engineDisplay: { name: ['YF-100K / YF-100N', 'YF-100K / YF-100N'], tvc: ['3 台可摆动（中心 + 2 外环）', '3 gimballed (center + 2 outer)'] },
  gridFin: {
    // 仿真有效面积，给气动下降段预留横风配平力矩。
    count: 4, area: 5.5, maxDeflect: 24 * DEG, rate: 30 * DEG,
    armFromCoM: 18.5, deployDuration: 2.2, liftSlope: 2.8,
  },
  hooks: { count: 4, span: 15.0, height: 29.2, deployDuration: 2.8 },
  landingLegs: { count: 0, span: 0, deployDuration: 0, extraDragCoefficient: 0 },
  catchPinHeight: 29.2,
  rcs: { thrustPerCluster: 2200, propellantMass: 700, isp: 65, deadband: 0.5 * DEG, armFromCoM: 17.5 },
  upperStage: { thrustVacuum: 1_470_000, ispVacuum: 365, propellantMass: 130_000, dryMass: 12_000 },
  payloadMass: 16_000,
  // 跨声速阻力峰与尾朝前下降时的压心按细长芯级近似。
  aero: {
    cdMach: [0, 0.6, 0.8, 1, 1.5, 2, 4, 6],
    cdValue: [0.8, 0.81, 1.02, 1.34, 1.18, 0.99, 0.8, 0.72],
    cnScale: [1.15, 1.18, 1.20, 1.18, 1.20, 1.22, 1.18, 1.15],
    xcpMach: [0, 0.8, 1, 1.2, 2, 6],
    xcpRatio: [0.54, 0.54, 0.58, 0.57, 0.56, 0.54],
  },
}

export function cz10bConfig(recoveryMode: SimConfig['recoveryMode']): SimConfig {
  const base = defaultSimConfig()
  return {
    ...base,
    vehicle: 'CZ10B',
    variantId: MAIDEN_VARIANT,
    recoveryMode,
    dryMass: CZ10B_SPEC.dryMass,
    payloadMass: CZ10B_SPEC.payloadMass,
    launchAzimuth: 138 * DEG,
    pitchKickAngle: 4.5 * DEG,
    ascentPropellantReserve: 72_000,
    entryBurnAltitude: 68_000,
    entryTargetSpeed: 500,
    landingEngineCount: 3,
    throttleMin: CZ10B_SPEC.engine.throttleMin,
    catchSwitchSpeed: 42,
    gains: { ...base.gains, aeroKd: 0 },
    droneShipSite: null,
  }
}
