import { describe, expect, it } from 'vitest'
import { MISSIONS, missionConfig } from '@/vehicle/missions'
import { MISSION_MODULES, missionLobbyModel } from './missionModules'

describe('任务模块', () => {
  it('四种载具各自登记轮廓、标称规格、场站和可执行任务', () => {
    const modules = Object.values(MISSION_MODULES)
    expect(modules.map(module => module.vehicle)).toEqual(['FALCON9', 'SUPER_HEAVY', 'STARSHIP', 'zhuque3'])
    expect(modules.flatMap(module => module.profiles.map(profile => profile.id))).toEqual(MISSIONS)
    expect(modules.map(module => module.defaultCamera)).toEqual(['PAD', 'CHASE', 'ENTRY', 'PAD'])
    expect(modules.map(module => module.site.name)).toEqual(['LC-39A', 'Starbase', 'Starbase', 'LC-96B'])
    expect(new Set(modules.map(module => module.silhouette)).size).toBe(3)
    expect(MISSION_MODULES.zhuque3.silhouette).toBe(MISSION_MODULES.FALCON9.silhouette)
    for (const module of modules) {
      expect(module.specs).toHaveLength(4)
      expect(module.specs.every(spec => spec.label && spec.value)).toBe(true)
    }
  })

  it('只在对应的剖面提供地面起飞、海上布放、捕获或再入参数', () => {
    const keys = (mission: typeof MISSIONS[number]) => missionLobbyModel(missionConfig(mission))
      .groups.flatMap(group => group.fields.map(field => field.id))
    expect(keys('F9_RTLS')).toContain('landingEngineCount')
    expect(keys('F9_RTLS')).not.toContain('solveDroneShipSite')
    expect(keys('F9_ASDS')).toContain('solveDroneShipSite')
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
