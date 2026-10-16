/**
 * 按任务取发射工位与回收目标站点。仿真、物理与渲染三处共用这一份，免得布景画的
 * 位置与仿真实际用的对不上。
 */

import type { GeodeticSite, SimConfig } from '@/types'
import { SITES, STARBASE_SITES } from './constants'

/**
 * 发射工位：箭体起飞时箭底所在的点。猎鹰 9 号是 LC-39A 地面；超重坐在星舰基地
 * 20 m 高的发射台台面上，高程折进站点（见 `STARBASE_SITES`）。
 */
export function launchSiteFor(config: Pick<SimConfig, 'vehicle'>): GeodeticSite {
  return config.vehicle === 'FALCON9' ? SITES.launchPad : STARBASE_SITES.mount
}

/**
 * 回收目标站点，即制导 ENU 系的原点：RTLS 用陆上着陆区，ASDS 用海上驳船，塔臂捕获
 * 用捕获面。
 *
 * LZ-1 是真实存在的固定设施，写死是对的；驳船不是——它按每次任务的弹道布放，
 * 所以走 `config.droneShipSite`，为空时才退回 `SITES.droneShip` 那个典型值
 * （见 `SimConfig.droneShipSite` 的注释）。
 */
export function targetSiteFor(config: Pick<SimConfig, 'recoveryMode' | 'droneShipSite'>): GeodeticSite {
  if (config.recoveryMode === 'RTLS') return SITES.landingZone
  if (config.recoveryMode === 'TOWER_CATCH') return STARBASE_SITES.catch
  return config.droneShipSite ?? SITES.droneShip
}
