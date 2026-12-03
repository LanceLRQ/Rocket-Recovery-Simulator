/**
 * 渲染配置：画哪种箭体、在哪个场站（docs/13 §6）。
 *
 * 渲染层不依赖 vehicle/（docs/04 §8），箭型与场站在这里由 `SimConfig` 映射成渲染
 * 层自己的枚举。猎鹰 9 号两个剖面都在卡纳维拉尔角一带（RTLS 着陆区 / ASDS 驳船
 * 由 `recoveryMode` 再区分）；超重与飞船的塔臂捕获都在星舰基地。
 */

import type { SimConfig } from '@/types'

export type RenderVehicle = 'FALCON9' | 'SUPER_HEAVY' | 'STARSHIP'
export type RenderSite = 'CAPE' | 'STARBASE'

export interface RenderSetup {
  vehicle: RenderVehicle
  site: RenderSite
}

export function renderSetupFor(config: SimConfig): RenderSetup {
  switch (config.vehicle) {
    case 'FALCON9':
    case 'zhuque3':
      return { vehicle: 'FALCON9', site: 'CAPE' }
    case 'STARSHIP':
      return { vehicle: 'STARSHIP', site: 'STARBASE' }
    case 'SUPER_HEAVY':
      return { vehicle: 'SUPER_HEAVY', site: 'STARBASE' }
  }
}

export function renderSetupEquals(a: RenderSetup, b: RenderSetup): boolean {
  return a.vehicle === b.vehicle && a.site === b.site
}
