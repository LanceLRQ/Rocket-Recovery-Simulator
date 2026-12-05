/** 飞船 V3：docs/13 §3.3、§8.1、§8.9（2026-10）。未公开几何与作动参数均为近似。 */
import type { SimConfig } from '@/types'
import type { VehicleSpec } from './spec'
import { SHIP_CATCH_PIN_HEIGHT } from '@/core/constants'
import { DEG } from '@/core/math'
import { SUPER_HEAVY_SPEC, superHeavyCatchConfig } from './superHeavy'

const SHIP_NOZZLES = [0, 1, 2, 3, 4, 5]

export const STARSHIP_SPEC: VehicleSpec = {
  id: 'STARSHIP',
  propellant: 'METHANE',
  totalLength: 52,
  length: 52,
  diameter: 9,
  refArea: 63.6,
  propellantMass: 20_000,
  dryMass: 120_000,
  tank: { bottomOffset: 38, lengthRatio: 0.15 },
  // 仅三台海平面 Raptor 参与动力学；RVac 只用于外观和示意图。
  engine: { ...SUPER_HEAVY_SPEC.engine, count: 3, gimballedCount: 3 },
  engineCounts: [3, 1],
  engineUsage: { ascent: 3, flip: 3, boostback: 3, entry: 3, landingLow: 1, landingHigh: 3 },
  // 飞行工况只用内环，热分离时的上面级尾焰使用全部六个挂点。
  firingNozzles: count => SHIP_NOZZLES.slice(0, Math.max(0, count)),
  engineDisplay: {
    name: ['猛禽 · 海平面 / 真空', 'Raptor · Sea Level / Vacuum'],
    tvc: ['内环 TVC', 'Inner Ring TVC'],
    activeGroup: ['海平面机', 'sea-level engines'],
  },
  engineLayout: [
    { radius: 1.3 / 3.1, count: 3, angleOffset: Math.PI, label: ['海平面', 'Sea Level'] },
    { radius: 1, count: 3, angleOffset: 2 * Math.PI / 3, label: ['真空', 'Vacuum'] },
  ],
  gridFin: { ...SUPER_HEAVY_SPEC.gridFin, count: 0, area: 0, azimuths: [] },
  flaps: { rate: 20 * DEG, frontArea: 18, aftArea: 35 },
  // RCS 储量沿用超重的 2,000 kg [近似]，不计入现有质量模型。
  rcs: { ...SUPER_HEAVY_SPEC.rcs, thrustPerCluster: 3_000, propellantMass: 2_000, armFromCoM: 20 },
  landingLegs: { ...SUPER_HEAVY_SPEC.landingLegs },
  upperStage: { thrustVacuum: 0, ispVacuum: 0, propellantMass: 0, dryMass: 0 },
  payloadMass: 0,
  // 压心取 0.52L [近似、无实测]：头部 20 t 推进剂下保留腹部朝下的襟翼配平裕度。
  aero: { cdMach: [0, 30], cdValue: [0, 0], xcpMach: [0, 30], xcpRatio: [0.52, 0.52] },
  catchPinHeight: SHIP_CATCH_PIN_HEIGHT,
}

export function starshipCatchConfig(): SimConfig {
  // 真实开环 6DoF 预解：目标为 Mach3/30km 交接点地面投影，非最终捕获点。
  return {
    ...superHeavyCatchConfig(),
    vehicle: 'STARSHIP',
    dryMass: STARSHIP_SPEC.dryMass,
    payloadMass: 0,
    landingEngineCount: 1,
    entryInterface: {
      latitude: 38.46292536549301,
      longitude: -146.2938363268238,
      altitude: 120_000,
      speed: 7_800,
      flightPathAngle: -1 * DEG,
      heading: 90 * DEG,
      angleOfAttack: 70 * DEG,
    },
  }
}
