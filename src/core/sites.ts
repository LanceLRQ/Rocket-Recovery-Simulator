/**
 * 按任务取发射工位与回收目标站点。仿真、物理与渲染三处共用这一份，免得布景画的
 * 位置与仿真实际用的对不上。
 */

import type { GeodeticSite, MissionId, RecoveryMode, SimConfig, Site, VehicleId } from '@/types'
import { SITES, STARBASE_SITES } from './constants'

export const JIUQUAN_LC96B: Site = {
  name: 'LC-96B', latitude: 40.96, longitude: 100.29, elevation: 1000,
  biome: 'gobi_desert',
}

export const MINQIN_LP = {
  name: '民勤着陆坪', latitude: 38.62, longitude: 103.08, elevation: 1250,
  biome: 'gobi_desert', padShape: 'square', padHalfSize: 30,
} as const satisfies Site

export const JIUQUAN_RTLS_PAD = {
  name: '酒泉返场坪', latitude: 40.95, longitude: 100.32, elevation: 1000,
  biome: 'gobi_desert', padShape: 'square', padHalfSize: 30,
} as const satisfies Site

export const HAINAN_LC2: Site = {
  name: '海南商发 LC-2', latitude: 19.60081, longitude: 110.93575,
  elevation: 10, surfaceElevation: 10, biome: 'coastal',
}

export const LINGHANGZHE_SEED: Site = {
  name: '领航者', latitude: 16.6908, longitude: 113.6854,
  elevation: 0, surfaceElevation: 0, biome: 'coastal', padShape: 'ship', padHalfSize: 25,
}

/** 两机再入剖面复算后，标称无风在种子船位完成软捕获，残差 0.320 m。 */
export const LINGHANGZHE_SOLVED: Site = LINGHANGZHE_SEED

export const CAPE_LC36: Site = {
  name: 'LC-36', latitude: 28.47056, longitude: -80.54000,
  elevation: 5, surfaceElevation: 5, biome: 'coastal',
}

export const JACKLYN_DECK = { length: 115.9, width: 45.72 } as const

export const JACKLYN_SEED: Site = {
  name: 'Jacklyn', latitude: 27.8, longitude: -74.3972,
  elevation: 0, surfaceElevation: 0, biome: 'coastal', padShape: 'ship', padHalfSize: JACKLYN_DECK.width / 2,
}

/** 无风 NG_ASDS 从 JACKLYN_SEED 闭环布放，首轮触地残差 0.196 m。 */
export const JACKLYN_SOLVED: Site = {
  ...JACKLYN_SEED,
}

export const CORN_RANCH_LP: Site = {
  name: 'Corn Ranch LP', latitude: 31.4229, longitude: -104.7571,
  elevation: 1120, surfaceElevation: 1120, biome: 'west_texas_desert',
}

export const CORN_RANCH_LZ: Site = {
  name: 'Corn Ranch LZ', latitude: 31.4518, longitude: -104.7571,
  elevation: 1120, surfaceElevation: 1120, biome: 'west_texas_desert', padShape: 'circle', padHalfSize: 22,
}

export const MISSION_PROFILES: Readonly<Record<MissionId, Pick<SimConfig, 'vehicle' | 'recoveryMode' | 'launchSite' | 'targetSite'>>> = {
  F9_RTLS: { vehicle: 'FALCON9', recoveryMode: 'RTLS' },
  F9_ASDS: { vehicle: 'FALCON9', recoveryMode: 'ASDS' },
  FH_TRIPLE: { vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS' },
  FH_EXPENDABLE_CORE: { vehicle: 'FALCON_HEAVY', recoveryMode: 'RTLS' },
  FH_DUAL_ASDS_EXPENDABLE: { vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS' },
  FH_TRIPLE_ASDS: { vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS' },
  SH_CATCH: { vehicle: 'SUPER_HEAVY', recoveryMode: 'TOWER_CATCH' },
  SHIP_CATCH: { vehicle: 'STARSHIP', recoveryMode: 'TOWER_CATCH' },
  ZQ3_DOWNRANGE: { vehicle: 'zhuque3', recoveryMode: 'ASDS', launchSite: JIUQUAN_LC96B, targetSite: MINQIN_LP },
  ZQ3_RTLS: { vehicle: 'zhuque3', recoveryMode: 'RTLS', launchSite: JIUQUAN_LC96B, targetSite: JIUQUAN_RTLS_PAD },
  CZ10B_NET_CATCH: { vehicle: 'CZ10B', recoveryMode: 'NET_CATCH', launchSite: HAINAN_LC2, targetSite: LINGHANGZHE_SOLVED },
  NG_ASDS: { vehicle: 'NEW_GLENN', recoveryMode: 'ASDS', launchSite: CAPE_LC36 },
  NS_SUBORBITAL: { vehicle: 'NEW_SHEPARD', recoveryMode: 'RTLS', launchSite: CORN_RANCH_LP, targetSite: CORN_RANCH_LZ },
}

const VEHICLE_SITES: Record<VehicleId, { launch: Site; targets: Partial<Record<RecoveryMode, Site>> }> = {
  FALCON9: { launch: SITES.launchPad, targets: { RTLS: SITES.landingZone, ASDS: SITES.droneShip } },
  FALCON_HEAVY: { launch: SITES.launchPad, targets: { RTLS: SITES.landingZone, ASDS: SITES.fhDroneShipSolved } },
  SUPER_HEAVY: { launch: STARBASE_SITES.mount, targets: { TOWER_CATCH: STARBASE_SITES.catch } },
  STARSHIP: { launch: STARBASE_SITES.mount, targets: { TOWER_CATCH: STARBASE_SITES.catch } },
  zhuque3: { launch: JIUQUAN_LC96B, targets: { RTLS: JIUQUAN_RTLS_PAD, ASDS: MINQIN_LP } },
  CZ10B: { launch: HAINAN_LC2, targets: { NET_CATCH: LINGHANGZHE_SOLVED } },
  NEW_GLENN: { launch: CAPE_LC36, targets: { ASDS: JACKLYN_SOLVED } },
  NEW_SHEPARD: { launch: CORN_RANCH_LP, targets: { RTLS: CORN_RANCH_LZ } },
}

/** 发射工位为起飞时箭底所在位置。 */
export function launchSiteFor(config: Pick<SimConfig, 'vehicle' | 'launchSite'> | VehicleId, mission?: MissionId): Site {
  const profile = typeof config === 'string' ? (mission ? MISSION_PROFILES[mission] : { vehicle: config }) : config
  return profile.launchSite ?? VEHICLE_SITES[profile.vehicle].launch
}

type HeavyShipConfig = Pick<SimConfig, 'heavyCoreMode' | 'sideDroneShipLeftSite' | 'sideDroneShipRightSite'>

export function heavySideShipSites(config: HeavyShipConfig) {
  const expendable = config.heavyCoreMode === 'EXPENDABLE'
  return {
    sideLeftSite: config.sideDroneShipLeftSite ?? (expendable ? SITES.fhDualAsdsSideShipLeftSolved : SITES.fhSideShipLeftSolved),
    sideRightSite: config.sideDroneShipRightSite ?? (expendable ? SITES.fhDualAsdsSideShipRightSolved : SITES.fhSideShipRightSolved),
  }
}

/** 回收目标为 ENU 原点。任务可覆盖固定站点，ASDS 也可按当次弹道布放。 */
export function targetSiteFor(config: Pick<SimConfig, 'vehicle' | 'recoveryMode' | 'targetSite' | 'droneShipSite' | 'heavySideMode'> & HeavyShipConfig): GeodeticSite & Partial<Pick<Site, 'biome' | 'padShape' | 'padHalfSize'>> {
  if (config.vehicle === 'CZ10B' && config.recoveryMode === 'NET_CATCH' && config.droneShipSite) {
    const ship = config.droneShipSite
    return {
      ...LINGHANGZHE_SOLVED, name: ship.name, latitude: ship.latitude, longitude: ship.longitude,
      elevation: ship.elevation, surfaceElevation: ship.elevation,
    }
  }
  const dualAsds = config.vehicle === 'FALCON_HEAVY' && config.heavySideMode === 'ASDS' && config.heavyCoreMode === 'EXPENDABLE'
  if (!dualAsds && config.targetSite) return config.targetSite
  if (config.vehicle === 'NEW_GLENN' && config.recoveryMode === 'ASDS' && config.droneShipSite) {
    const ship = config.droneShipSite
    return { ...JACKLYN_SOLVED, ...ship, surfaceElevation: surfaceElevationOf(ship) }
  }
  const falconAsds = (config.vehicle === 'FALCON9' || config.vehicle === 'FALCON_HEAVY') && config.recoveryMode === 'ASDS'
  const ship: GeodeticSite | null = dualAsds ? heavySideShipSites(config).sideLeftSite : falconAsds ? config.droneShipSite : null
  if (ship) {
    // 布放接口原先只移动驳船 ENU 原点，甲板按海平面标定。显式接触面或目标站点可以覆盖。
    return ship.elevation === 0 || ship.surfaceElevation !== undefined
      ? ship : { ...ship, surfaceElevation: 0, legacyPredictionDatum: true }
  }
  const target = VEHICLE_SITES[config.vehicle].targets[config.recoveryMode]
  if (!target) throw new Error(`${config.vehicle} ${config.recoveryMode} 缺少回收站点`)
  return target
}

export function surfaceElevationOf(site: GeodeticSite): number {
  return site.surfaceElevation ?? site.elevation
}

/** 比较坐标和所用的高程基准，供仿真与布景判断是否需要重新定位。 */
export function siteDatumEquals(a: GeodeticSite | null | undefined, b: GeodeticSite | null | undefined): boolean {
  return a === b || (a != null && b != null
    && a.latitude === b.latitude && a.longitude === b.longitude && a.elevation === b.elevation
    && surfaceElevationOf(a) === surfaceElevationOf(b) && a.legacyPredictionDatum === b.legacyPredictionDatum
  )
}
