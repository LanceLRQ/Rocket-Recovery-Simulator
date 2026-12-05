import type { SimConfig } from '@/types'
import { DEG } from '@/core/math'
import { defaultSimConfig } from './falcon9'
import type { VehicleSpec } from './spec'

const TQ12A_NOZZLES = [0, 1, 2, 3, 4, 5, 6, 7, 8]
const TQ12A_GIMBALLED_NOZZLES = [0, 1, 3, 5, 7]
const TQ12A_RECOVERY_NOZZLES = [0, 1, 5] // 中心机与一对对称的可摆动外圈机

export const ZHUQUE3_SPEC: VehicleSpec = {
  id: 'zhuque3',
  propellant: 'METHANE',
  defaultVariant: 'zq3-baseline-66.1m',
  variants: [{ id: 'zq3-baseline-66.1m', label: ['基础构型 (66.1 m)', 'Baseline Config (66.1 m)'], totalLength: 66.1 }],
  totalLength: 66.1,
  length: 45.5,
  diameter: 4.5,
  fairingDiameter: 5.2,
  refArea: Math.PI * (4.5 / 2) ** 2,
  propellantMass: 400_000,
  dryMass: 40_000,
  tank: { bottomOffset: 4, lengthRatio: 0.82 },

  engine: {
    count: 9,
    gimballedCount: TQ12A_GIMBALLED_NOZZLES.length,
    gimballedNozzles: TQ12A_GIMBALLED_NOZZLES,
    thrustSeaLevel: 846_000,
    thrustVacuum: 960_000,
    ispSeaLevel: 293,
    ispVacuum: 335,
    throttleMin: 0.4,
    throttleMax: 1,
    // 未公开的作动器参数取工程近似。
    gimbalMax: 6 * DEG,
    gimbalRate: 8 * DEG,
    throttleTau: 0.15,
    throttleRate: 1,
    gimbalTau: 0.05,
    ignitionDelay: 0.5,
    shutdownDelay: 0.3,
  },
  engineCounts: [9, 3, 1],
  engineUsage: { ascent: 9, flip: 1, boostback: 3, entry: 3, landingLow: 1, landingHigh: 3 },
  firingNozzles: count => count === 3 ? TQ12A_RECOVERY_NOZZLES : TQ12A_NOZZLES.slice(0, count),
  engineDisplay: { name: ['天鹊-12A（TQ-12A）', 'Tianque-12A (TQ-12A)'], tvc: ['5 台可摆动', '5 gimballed engines'] },
  engineLayout: [{ radius: 0, count: 1 }, { radius: 1, count: 8 }],

  // P 型后掠栅格舵与冷气 RCS 的几何和作动参数取工程近似。
  gridFin: {
    count: 4,
    area: 2.4,
    maxDeflect: 22 * DEG,
    rate: 30 * DEG,
    armFromCoM: 20,
    deployDuration: 2,
    liftSlope: 2.7,
  },
  rcs: { thrustPerCluster: 1500, propellantMass: 550, isp: 65, deadband: 0.5 * DEG, armFromCoM: 19 },
  landingLegs: { count: 4, span: 15.5, deployDuration: 5, extraDragCoefficient: 0.12 },

  // 二级、整流罩与载荷取约 130 t，分离后整体从一级质量模型移除。
  upperStage: { thrustVacuum: 960_000, ispVacuum: 350, propellantMass: 117_000, dryMass: 8000 },
  payloadMass: 5000,

  // 边条翼的升力增益和栅格舵展开后的稳定性折入马赫数表。
  aero: {
    cdMach: [0, 0.6, 0.8, 1, 1.5, 2, 4, 6],
    cdValue: [0.78, 0.79, 0.99, 1.30, 1.15, 0.94, 0.76, 0.69],
    cnScale: [1.12, 1.14, 1.15, 1.12, 1.16, 1.18, 1.14, 1.10],
    xcpMach: [0, 0.8, 1, 1.2, 2, 6],
    xcpRatio: [0.57, 0.57, 0.63, 0.62, 0.59, 0.57],
  },
}

export function zhuque3Config(recoveryMode: SimConfig['recoveryMode']): SimConfig {
  const base = defaultSimConfig()
  const downrange = recoveryMode === 'ASDS'
  return {
    ...base,
    vehicle: 'zhuque3',
    recoveryMode,
    landingEngineCount: 3,
    throttleMin: ZHUQUE3_SPEC.engine.throttleMin,
    dryMass: ZHUQUE3_SPEC.dryMass,
    payloadMass: ZHUQUE3_SPEC.payloadMass,
    launchAzimuth: (downrange ? 137 : 136.6) * DEG,
    pitchKickAngle: (downrange ? 7.6 : 8.75) * DEG,
    ascentPropellantReserve: downrange ? 57_000 : 67_000,
    ...(downrange ? {
      entryBurnAltitude: 114_000,
      entryTargetSpeed: 1050,
      gains: { ...base.gains, aeroKd: 0.15 },
    } : {}),
    droneShipSite: null,
  }
}
