import { describe, expect, it } from 'vitest'
import { SITES } from '@/core/constants'
import { targetSiteFor } from '@/core/sites'
import { MISSIONS, missionConfig } from '@/vehicle/missions'
import { MISSION_MODULES, missionModulesByDomain, missionLobbyModel } from './missionModules'

describe('任务模块', () => {
  it('各载具登记缩略图、标称规格、场站和可执行任务', () => {
    const modules = Object.values(MISSION_MODULES)
    expect(modules.map(module => module.vehicle)).toEqual(['CZ10B', 'zhuque3', 'FALCON9', 'FALCON_HEAVY', 'SUPER_HEAVY', 'STARSHIP', 'NEW_GLENN', 'NEW_SHEPARD'])
    expect(modules.flatMap(module => module.profiles.map(profile => profile.id)).sort()).toEqual([...MISSIONS].sort())
    expect(modules.map(module => module.defaultCamera)).toEqual(['CHASE', 'CHASE', 'CHASE', 'DIRECTOR', 'CHASE', 'CHASE', 'CHASE', 'DIRECTOR'])
    expect(modules.map(module => module.site.name)).toEqual(['海南商业航天发射场 LC-2', '酒泉 LC-96B', '卡纳维拉尔角 LC-39A', '卡纳维拉尔角 LC-39A', '博卡奇卡 Starbase', '博卡奇卡 Starbase', '卡纳维拉尔角 LC-36', '西德州 Corn Ranch'])
    expect(new Set(modules.map(module => module.thumbnail)).size).toBe(8)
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
    expect(keys('FH_TRIPLE')).toContain('solveDroneShipSite')
    expect(keys('FH_TRIPLE')).not.toContain('landingEngineCount')
    expect(keys('CZ10B_NET_CATCH')).toContain('solveDroneShipSite')
    expect(keys('NG_ASDS')).toEqual(expect.arrayContaining(['solveDroneShipSite', 'catchSwitchSpeed']))
    expect(keys('NG_ASDS')).not.toContain('landingEngineCount')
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

  it.each([
    ['FH_TRIPLE', SITES.fhDroneShipSolved, SITES.fhTripleAsdsCoreShipSolved],
    ['FH_TRIPLE_ASDS', SITES.fhTripleAsdsCoreShipSolved, SITES.fhDroneShipSolved],
  ] as const)('%s 只标记本任务的芯级驳船预置解', (mission, preset, other) => {
    const config = missionConfig(mission)
    const status = (site: typeof config.droneShipSite) => missionLobbyModel({ ...config, droneShipSite: site })
      .groups[0].fields.find(field => field.id === 'solveDroneShipSite')!.display
    expect(status(preset)).toContain(' · 预置解')
    expect(status(other)).not.toContain('预置解')
  })

  it('双船任务用 ASOG 作为回收原点，整备页只标记本构型的 ASOG 预置解', () => {
    const cfg = missionConfig('FH_DUAL_ASDS_EXPENDABLE')
    const preset = SITES.fhDualAsdsSideShipLeftSolved
    for (const site of [null, preset, { ...preset, latitude: 29.2, elevation: 5 }]) {
      const config = { ...cfg, sideDroneShipLeftSite: site }
      const target = targetSiteFor(config)
      expect(target).toMatchObject(site ?? preset)
      if (site?.elevation) expect(target.surfaceElevation).toBe(0)
      const field = missionLobbyModel(config).groups[0].fields.find(field => field.id === 'solveDroneShipSite')!
      expect(field.display).toContain(target.latitude.toFixed(3))
      expect(field.display.includes('预置解')).toBe(target.latitude === preset.latitude)
    }
  })

  it('长征十号乙的大厅解算以领航者号为目标，并按任务、环境和高级制导分组', () => {
    const { groups, recoveryHelp } = missionLobbyModel(missionConfig('CZ10B_NET_CATCH'))
    expect(groups.map(group => group.title)).toEqual(['任务与载具', '环境与扰动', '高级制导整定'])
    expect(groups[0]?.fields).toContainEqual(expect.objectContaining({
      id: 'solveDroneShipSite', label: '“领航者”号位置解算', display: expect.stringContaining('预置解'),
    }))
    expect(recoveryHelp.summary).toContain('挂钩')
  })
})

it('六款现役载具归入地球火箭域，预留域可单独查询', () => {
  const modules = missionModulesByDomain('EARTH_ROCKET')
  expect(modules).toEqual(Object.values(MISSION_MODULES))
  for (const module of modules) expect(module).toMatchObject({ domain: 'EARTH_ROCKET', bodyId: 'EARTH', hudPreset: 'EARTH_ROCKET' })
  for (const domain of ['ASTEROID_SAMPLING', 'LUNAR_LANDING', 'MARS_EDL'] as const) {
    expect(missionModulesByDomain(domain)).toEqual([])
  }
})
