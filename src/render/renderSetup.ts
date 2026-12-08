/**
 * 渲染配置：画哪种箭体、在哪个场站（docs/13 §6）。
 *
 * 猎鹰 9 号在卡纳维拉尔角起飞，超重与飞船使用星舰基地，朱雀三号从酒泉起飞，长征十号乙使用海南商发二号工位。
 * 同一场站的回收点由任务配置决定。
 */

import type { SimConfig, VehicleId } from '@/types'

export type RenderVehicle = VehicleId
export type RenderSite = 'CAPE' | 'STARBASE' | 'JIUQUAN' | 'WENCHANG' | 'CAPE_LC36' | 'CORN_RANCH'

export interface RenderSetup {
  vehicle: RenderVehicle
  site: RenderSite
}

export function renderSetupFor(config: SimConfig): RenderSetup {
  switch (config.vehicle) {
    case 'FALCON9':
      return { vehicle: 'FALCON9', site: 'CAPE' }
    case 'FALCON_HEAVY':
      return { vehicle: 'FALCON_HEAVY', site: 'CAPE' }
    case 'zhuque3':
      return { vehicle: 'zhuque3', site: 'JIUQUAN' }
    case 'CZ10B':
      return { vehicle: 'CZ10B', site: 'WENCHANG' }
    case 'NEW_GLENN':
      return { vehicle: 'NEW_GLENN', site: 'CAPE_LC36' }
    case 'NEW_SHEPARD':
      return { vehicle: 'NEW_SHEPARD', site: 'CORN_RANCH' }
    case 'STARSHIP':
      return { vehicle: 'STARSHIP', site: 'STARBASE' }
    case 'SUPER_HEAVY':
      return { vehicle: 'SUPER_HEAVY', site: 'STARBASE' }
  }
}

export function renderSetupEquals(a: RenderSetup, b: RenderSetup): boolean {
  return a.vehicle === b.vehicle && a.site === b.site
}
