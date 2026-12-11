import { describe, expect, it, vi } from 'vitest'
import { HOME_VEHICLE_DEFAULT_MISSIONS, pickRandomHomeMission, readViewLocation, viewHash } from './viewState'

describe('首页与仿真路由', () => {
  it.each(['/', '', '#home', '#home/INVALID', '#unknown/F9_RTLS'])('%s 进入随机首页', hash => {
    expect(readViewLocation(hash)).toEqual({ view: 'HOME', explicitMission: false })
  })

  it.each([
    ['#home/F9_RTLS', 'HOME', 'F9_RTLS'],
    ['#sim/F9_RTLS', 'SIMULATION', 'F9_RTLS'],
    ['#sim/NG_ASDS', 'SIMULATION', 'NG_ASDS'],
    ['#sim/NS_SUBORBITAL', 'SIMULATION', 'NS_SUBORBITAL'],
    ['#sim/INVALID', 'SIMULATION', 'CZ10B_NET_CATCH'],
  ])('%s 解析为指定视图和任务', (hash, view, mission) => {
    expect(readViewLocation(hash)).toEqual({ view, mission, explicitMission: true })
  })

  it.each(['TW2_SAMPLING', 'TW2_REHEARSAL_300M', 'TW2_REHEARSAL_REPLAY', 'CE4_HOVER_HDA'] as const)('两个深空视图保留 %s 剖面', mission => {
    for (const [view, segment] of [['HOME', 'home'], ['SIMULATION', 'mission']] as const) {
      const hash = `#/${segment}/${mission}`
      expect(viewHash(view, mission)).toBe(hash)
      expect(readViewLocation(hash)).toEqual({ view, mission, explicitMission: true })
    }
    expect(readViewLocation(`#/mission/${mission}/extra`).explicitMission).toBe(false)
  })

  it('15 km 月球剖面保留类型扩展，当前路由只开放 HDA', () => {
    expect(readViewLocation('#/mission/CE4_FULL_DESCENT').explicitMission).toBe(false)
  })

  it('首页地址统一为 #home，仿真地址保留任务', () => {
    expect(viewHash('HOME', 'F9_RTLS')).toBe('#home')
    expect(viewHash('SIMULATION', 'F9_RTLS')).toBe('#sim/F9_RTLS')
  })
})

describe('首屏随机火箭', () => {
  it('相同随机值连续刷新也会避开上一次选中的火箭', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    expect(pickRandomHomeMission(storage, () => 0)).toBe('CZ10B_NET_CATCH')
    expect(pickRandomHomeMission(storage, () => 0)).toBe('ZQ3_DOWNRANGE')
    expect(values.get('rrs:lastHomeMission')).toBe('ZQ3_DOWNRANGE')
    expect(pickRandomHomeMission(storage, () => 0)).toBe('CZ10B_NET_CATCH')
  })

  it('均匀的随机区间覆盖八种默认任务', () => {
    expect(HOME_VEHICLE_DEFAULT_MISSIONS).toEqual(['CZ10B_NET_CATCH', 'ZQ3_DOWNRANGE', 'F9_RTLS', 'FH_TRIPLE', 'SH_CATCH', 'SHIP_CATCH', 'NG_ASDS', 'NS_SUBORBITAL'])
    expect(Array.from({ length: 8 }, (_, i) => pickRandomHomeMission(null, () => (i + 0.5) / 8)))
      .toEqual(HOME_VEHICLE_DEFAULT_MISSIONS)
  })

  it('存储读写异常时仍能返回任务', () => {
    const fail = vi.fn(() => { throw new Error('Storage unavailable') })
    expect(pickRandomHomeMission({ getItem: fail, setItem: fail }, () => 0.9)).toBe('NS_SUBORBITAL')
    expect(fail).toHaveBeenCalledTimes(2)
  })
})
