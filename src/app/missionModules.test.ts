import { describe, expect, it } from 'vitest'
import { targetSiteFor } from '@/core/sites'
import { MISSIONS, missionConfig } from '@/vehicle/missions'
import { MISSION_MODULES, missionLobbyModel } from './missionModules'

describe('任务模块', () => {
  it('各载具登记缩略图、标称规格、场站和可执行任务', () => {
    const modules = Object.values(MISSION_MODULES)
    expect(modules.map(module => module.vehicle)).toEqual(['FALCON9', 'SUPER_HEAVY', 'STARSHIP', 'zhuque3', 'CZ10B'])
    expect(modules.flatMap(module => module.profiles.map(profile => profile.id))).toEqual(MISSIONS)
    expect(modules.map(module => module.defaultCamera)).toEqual(['CHASE', 'CHASE', 'CHASE', 'CHASE', 'CHASE'])
    expect(modules.map(module => module.site.name)).toEqual(['卡纳维拉尔角 LC-39A', '博卡奇卡 Starbase', '博卡奇卡 Starbase', '酒泉 LC-96B', '海南商发 LC-2'])
    expect(new Set(modules.filter(module => module.vehicle !== 'CZ10B').map(module => module.thumbnail)).size).toBe(4)
    for (const module of modules) {
      expect(module.specs).toHaveLength(4)
      expect(module.specs.every(spec => spec.label && spec.value)).toBe(true)
    }
  })

  it.each([
    ['ZQ3_DOWNRANGE', '民勤陆地回收', '民勤'],
    ['ZQ3_RTLS', '酒泉返场回收', '酒泉'],
  ] as const)('%s 从酒泉飞往固定 60 m 方形场坪', (mission, label, target) => {
    const profile = MISSION_MODULES.zhuque3.profiles.find(profile => profile.id === mission)!
    expect(profile.label).toBe(label)
    expect(profile.target).toContain(`${target} 60 m × 60 m`)
    const config = missionConfig(mission)
    expect(config.launchSite).toMatchObject({ name: 'LC-96B', biome: 'gobi_desert' })
    expect(targetSiteFor(config)).toMatchObject({ name: expect.stringContaining(target), padShape: 'square', padHalfSize: 30 })
    expect(config.droneShipSite).toBeNull()
  })

  it('只在对应的剖面提供地面起飞、海上布放、捕获或再入参数', () => {
    const keys = (mission: typeof MISSIONS[number]) => missionLobbyModel(missionConfig(mission))
      .groups.flatMap(group => group.fields.map(field => field.id))
    expect(keys('F9_RTLS')).toContain('landingEngineCount')
    expect(keys('F9_RTLS')).not.toContain('solveDroneShipSite')
    expect(keys('F9_ASDS')).toContain('solveDroneShipSite')
    expect(keys('CZ10B_NET_CATCH')).toContain('solveDroneShipSite')
    expect(keys('ZQ3_DOWNRANGE')).not.toContain('solveDroneShipSite')
    expect(keys('ZQ3_RTLS')).not.toContain('solveDroneShipSite')
    expect(keys('SH_CATCH')).toEqual(expect.arrayContaining(['launchAzimuth', 'catchSwitchSpeed', 'catchDivertOffset']))
    expect(keys('SH_CATCH')).not.toContain('landingEngineCount')
    expect(keys('SHIP_CATCH')).toEqual(expect.arrayContaining(['entryAltitude', 'initialPropellantMass', 'solveEntryInterface']))
    expect(keys('SHIP_CATCH')).not.toContain('launchAzimuth')
  })

  it('驳船解算状态区分固定回退位置与预置解', () => {
    const config = missionConfig('F9_ASDS')
    const status = (site: typeof config.droneShipSite) => missionLobbyModel({ ...config, droneShipSite: site })
      .groups[0]?.fields.find(field => field.id === 'solveDroneShipSite')?.display
    expect(status(null)).toBe('固定默认位置')
    expect(status(config.droneShipSite)).toContain('预置解')
  })
})
