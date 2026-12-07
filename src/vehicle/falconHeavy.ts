/**
 * 重型猎鹰（Falcon Heavy Block 5）三芯捆绑构型与默认任务配置。
 * 参数来源见 docs/15-falcon-heavy-multi-booster.md §2 与本地调研文档。
 */

import type { SimConfig } from '@/types'
import type { VehicleSpec } from './spec'
import { SITES } from '@/core/constants'
import { DEG } from '@/core/math'
import { defaultGains, defaultSimConfig, FALCON9_SPEC } from './falcon9'

/** 三芯并联的静态尺寸与质量，单位为 m 和 kg，见 docs/15 §2。 */
export const FALCON_HEAVY_LAYOUT = {
  totalLength: 70,
  totalWidth: 12.2,
  boosterLength: 42.6,
  noseConeLength: 3.8,
  diameter: 3.66,
  centerSpacing: 4.27,
  coreDryMass: 27_800,
  coreExpendableDryMass: 25_500,
  sideDryMass: 25_600,
  propellantPerBooster: 411_000,
  enginesPerBooster: 9,
  upperStageMass: 111_500,
  payloadMass: 34_000,
  expendableCorePayloadMass: 46_000,
  dualAsdsExpendablePayloadMass: 54_000,
  tripleAsdsPayloadMass: 42_000,
  refArea: 31.56,
  coreBucketThrottle: 0.80,
} as const

const ALL_27_NOZZLES = Array.from({ length: 27 }, (_, i) => i)

/**
 * 重型猎鹰规格：27 台海平面 Merlin 1D（三芯 × 9），分离后各单芯复归 FALCON9_SPEC。
 * 捆绑段质量特性由 multiSimulation.ts 按三箱推进剂与平行轴定理独立计算。
 */
export const FALCON_HEAVY_SPEC: VehicleSpec = {
  ...FALCON9_SPEC,
  id: 'FALCON_HEAVY',
  refArea: FALCON_HEAVY_LAYOUT.refArea,
  dryMass: FALCON_HEAVY_LAYOUT.coreDryMass,
  propellantMass: FALCON_HEAVY_LAYOUT.propellantPerBooster,
  payloadMass: FALCON_HEAVY_LAYOUT.payloadMass,
  engine: {
    ...FALCON9_SPEC.engine,
    count: 27,
    gimballedCount: 27,
  },
  engineLayout: [
    { radius: 0, count: 3, label: ['三芯中心机', 'Triple-core center'] },
    { radius: 1, count: 24, label: ['三芯外圈', 'Triple-core outer'] },
  ],
  engineCounts: [27, 9, 3, 1],
  engineUsage: { ascent: 27, flip: 1, boostback: 3, entry: 3, landingLow: 1, landingHigh: 3 },
  firingNozzles: count => count === 27 ? ALL_27_NOZZLES : FALCON9_SPEC.firingNozzles(count),
  engineDisplay: { name: ['27 × 梅林 1D', '27 × Merlin 1D'], tvc: ['三芯全矢量 TVC', 'Triple-Core TVC'] },
}

/** 重型猎鹰经典三箭全回收（双侧 RTLS LZ-1/LZ-2 + 中心芯级海上 ASDS）默认配置。 */
export function falconHeavyTripleConfig(): SimConfig {
  return {
    ...defaultSimConfig(),
    vehicle: 'FALCON_HEAVY',
    recoveryMode: 'ASDS',
    heavySideMode: 'RTLS',
    heavyCoreMode: 'ASDS',
    dryMass: FALCON_HEAVY_LAYOUT.coreDryMass,
    payloadMass: FALCON_HEAVY_LAYOUT.payloadMass,
    coreBucketThrottle: FALCON_HEAVY_LAYOUT.coreBucketThrottle,
    pitchKickAngle: 15.0 * DEG,
    gravityTurnTrigger: 10 * DEG,
    ascentPropellantReserve: 60_000,
    entryBurnAltitude: 109_500,
    entryTargetSpeed: 390,
    entryMaxBurnDuration: 65,
    droneShipSite: SITES.fhDroneShipSolved,
    gains: defaultGains(),
  }
}

export function falconHeavyExpendableCoreConfig(): SimConfig {
  return {
    ...falconHeavyTripleConfig(),
    heavyCoreMode: 'EXPENDABLE',
    recoveryMode: 'RTLS',
    dryMass: FALCON_HEAVY_LAYOUT.coreExpendableDryMass,
    payloadMass: FALCON_HEAVY_LAYOUT.expendableCorePayloadMass,
    coreBucketThrottle: 0.72,
    ascentPropellantReserve: 0,
    droneShipSite: null,
  }
}

export function falconHeavyTripleAsdsConfig(): SimConfig {
  return {
    ...falconHeavyTripleConfig(),
    heavySideMode: 'ASDS',
    payloadMass: FALCON_HEAVY_LAYOUT.tripleAsdsPayloadMass,
    ascentPropellantReserve: 66_500,
    entryBurnAltitude: 114_500,
    entryTargetSpeed: 335,
    entryMaxBurnDuration: 74,
    droneShipSite: SITES.fhTripleAsdsCoreShipSolved,
    sideDroneShipLeftSite: SITES.fhSideShipLeftSolved,
    sideDroneShipRightSite: SITES.fhSideShipRightSolved,
    sideAscentPropellantReserve: 50_000,
    sideEntryBurnAltitude: 92_000,
    sideEntryTargetSpeed: 400,
    sideEntryMaxBurnDuration: 50,
  }
}

export function falconHeavyDualAsdsExpendableConfig(): SimConfig {
  return {
    ...falconHeavyTripleConfig(),
    heavySideMode: 'ASDS',
    heavyCoreMode: 'EXPENDABLE',
    recoveryMode: 'ASDS',
    dryMass: FALCON_HEAVY_LAYOUT.coreExpendableDryMass,
    payloadMass: FALCON_HEAVY_LAYOUT.dualAsdsExpendablePayloadMass,
    coreBucketThrottle: 0.72,
    ascentPropellantReserve: 0,
    droneShipSite: null,
    sideDroneShipLeftSite: SITES.fhDualAsdsSideShipLeftSolved,
    sideDroneShipRightSite: SITES.fhDualAsdsSideShipRightSolved,
    sideAscentPropellantReserve: 50_000,
    sideEntryBurnAltitude: 92_000,
    sideEntryTargetSpeed: 400,
    sideEntryMaxBurnDuration: 50,
  }
}
