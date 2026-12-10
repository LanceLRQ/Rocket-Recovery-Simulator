import { describe, expect, it } from 'vitest'
import type { MissionId } from '@/types'
import { TIMING } from '@/core/constants'
import { MISSION_MILESTONE_TIMES, NS_COMPANION_MILESTONE_TIMES, NS_DRAG_BRAKES_TIME_S } from '@/core/missionMilestones'
import { missionConfig } from '@/vehicle/missions'
import { advanceToAlarm, AlarmClock } from './alarmClock'
import { createSimulation } from './simulation'

describe('AlarmClock', () => {
  it('回退重新武装边界和未来的闹钟，保留过去与禁用状态', () => {
    const clock = new AlarmClock()
    const past = clock.addAlarm(5, 'past')
    const boundary = clock.addAlarm(10, 'boundary')
    const future = clock.addAlarm(15, 'future')
    for (const alarm of [past, boundary, future]) {
      expect(clock.checkAlarmTrigger(alarm.timeS - 1, alarm.timeS, 4)).toBe(alarm)
    }
    const disabled = clock.addAlarm(12, 'disabled')
    clock.toggleAlarm(disabled.id)
    const rewindTime = 10 + 5e-10
    clock.resetTriggeredAfter(rewindTime)
    expect(past.triggered).toBe(true)
    expect(disabled.enabled).toBe(false)
    expect(clock.checkAlarmTrigger(rewindTime, 10.01, 4)).toBe(boundary)
    expect(clock.checkAlarmTrigger(10.01, 14, 4)).toBe(future)
  })

  it('零秒节点在第一次快进时触发；负数时间无法添加', () => {
    const clock = new AlarmClock()
    expect(() => clock.addAlarm(-1, '无效')).toThrow(RangeError)
    const alarm = clock.addAlarm(0, '起飞')
    expect(clock.checkAlarmTrigger(0, 0.5, 16)?.id).toBe(alarm.id)
  })

  it('在默认提前窗口内仅于倍速播放时触发一次', () => {
    const clock = new AlarmClock()
    const alarm = clock.addAlarm(10, '着陆点火')

    expect(clock.checkAlarmTrigger(7, 7.99, 16)).toBeNull()
    expect(clock.checkAlarmTrigger(7.99, 8, 1)).toBeNull()
    expect(clock.checkAlarmTrigger(7.99, 8, 16)).toMatchObject({ ...alarm, triggered: true })
    expect(clock.checkAlarmTrigger(8, 9, 16)).toBeNull()
  })

  it('处理跨过节点的一帧，且不会追补已经错过的节点', () => {
    const clock = new AlarmClock()
    const alarm = clock.addAlarm(10, '分离')
    expect(clock.checkAlarmTrigger(10, 11, 16)).toBeNull()
    expect(clock.checkAlarmTrigger(8.99, 9, 8, 0.5)).toBeNull()
    expect(clock.checkAlarmTrigger(9, 11, 16, 0.5)?.id).toBe(alarm.id)
  })

  it('只返回当前最早的待触发节点，并保持相同时间的添加顺序', () => {
    const clock = new AlarmClock()
    const later = clock.addAlarm(11, '着陆')
    const first = clock.addAlarm(10, '着陆点火')
    const second = clock.addAlarm(10, '发动机状态')

    expect(clock.checkAlarmTrigger(8, 9, 8)?.id).toBe(first.id)
    expect(later.triggered).toBe(false)
    expect(clock.checkAlarmTrigger(9, 9.1, 8)?.id).toBe(second.id)
    expect(clock.checkAlarmTrigger(9.1, 9.2, 8)?.id).toBe(later.id)
  })

  it('可以移除、停用和重新启用闹钟，重跑只重置触发状态', () => {
    const clock = new AlarmClock()
    const removed = clock.addAlarm(8, '删除')
    const disabled = clock.addAlarm(9, '停用')
    const kept = clock.addAlarm(10, '保留')
    clock.removeAlarm(removed.id)
    clock.toggleAlarm(disabled.id)
    expect(clock.checkAlarmTrigger(7, 8, 8)?.id).toBe(kept.id)

    clock.resetTriggered()
    expect(clock.alarms.map(alarm => [alarm.id, alarm.enabled, alarm.triggered]))
      .toEqual([[disabled.id, false, false], [kept.id, true, false]])
    clock.toggleAlarm(disabled.id)
    expect(clock.checkAlarmTrigger(7, 8, 8)?.id).toBe(disabled.id)
  })

  it.each([
    ['F9_RTLS', 150.31, '返场点火'],
    ['F9_ASDS', 432.55, '再入点火'],
    ['SH_CATCH', 132.57, '热分离'],
    ['SHIP_CATCH', 1051.61, '着陆翻转'],
  ] as const)('%s 装入对应任务的标称节点', (mission: MissionId, timeS, label) => {
    const clock = new AlarmClock()
    const previous = clock.addAlarm(1, '上一个任务')
    const presets = clock.presetAlarmsForMission(mission)

    expect(presets.map(alarm => alarm.id)).not.toContain(previous.id)
    expect(presets).toContainEqual(expect.objectContaining({ timeS, label, enabled: true, triggered: false }))
    expect(clock.checkAlarmTrigger(timeS - 2.1, timeS - 2, 8)?.label).toBe(label)
  })

  it('支持自定义任务预设、高倍速预截断时刻与跳转边界不重触发', () => {
    const clock = new AlarmClock()
    clock.presetAlarms([
      { timeS: 40, label: '下降至 100 m', labelEn: 'Descend to 100 m' },
      { timeS: 3656, label: '300→100 m 下降', labelEn: 'Descent 0.10 m/s' },
    ])
    expect(clock.nextTriggerStopTime(0, 35, 64)).toBeNull()
    expect(clock.nextTriggerStopTime(35, 60, 256)).toBe(38)
    expect(clock.nextTriggerStopTime(38.5, 50, 64)).toBe(38.5)
    expect(clock.nextTriggerStopTime(35, 60, 1)).toBeNull()

    clock.seekTo(3656)
    expect(clock.nextTriggerStopTime(3656, 3700, 64)).toBeNull()
    expect(clock.checkAlarmTrigger(3656, 3660, 64)).toBeNull()
  })

  it.each(['FH_TRIPLE', 'FH_EXPENDABLE_CORE', 'FH_TRIPLE_ASDS', 'FH_DUAL_ASDS_EXPENDABLE'] as const)(
    '%s 预设用本剖面的 BECO 时刻标出侧箭关机分离', mission => {
      const presets = new AlarmClock().presetAlarmsForMission(mission)
      const { BECO, MECO } = MISSION_MILESTONE_TIMES[mission]
      expect(presets.slice(0, 2)).toEqual([
        expect.objectContaining({ timeS: BECO, label: '侧箭关机分离', labelEn: 'Booster Engine Cutoff' }),
        expect.objectContaining({ timeS: MECO, labelEn: 'Main Engine Cutoff' }),
      ])
    },
  )

  it('新谢泼德八个双语预设按时序排列，减速板缩短观察，载人舱触地锁定终段', () => {
    const presets = new AlarmClock().presetAlarmsForMission('NS_SUBORBITAL')
    const booster = MISSION_MILESTONE_TIMES.NS_SUBORBITAL
    const capsule = NS_COMPANION_MILESTONE_TIMES
    expect(presets.map(({ timeS, label, labelEn }) => [timeS, label, labelEn])).toEqual([
      [booster.MECO, '主机关机', 'Main Engine Cutoff'],
      [booster.SEPARATION, '载人舱分离', 'Capsule Separation'],
      [NS_DRAG_BRAKES_TIME_S, '减速板展开', 'Drag Brake Deployment'],
      [booster.LANDING_BURN, '着陆点火', 'Landing Burn'],
      [capsule.DROGUE_DESCENT, '载人舱减速伞展开', 'Drogue Chutes Deploy'],
      [booster.TOUCHDOWN, '推进模块触地', 'Booster Touchdown'],
      [capsule.MAIN_CHUTE_DESCENT, '载人舱主伞展开', 'Main Chutes Deploy'],
      [capsule.TOUCHDOWN, '载人舱反推着陆', 'Capsule Touchdown'],
    ])
    expect(presets[2]?.holdScale).toBe(0.6)
    expect(presets.filter(node => node.terminalHold)).toEqual([presets.at(-1)])
  })

  it('显式跳转覆盖先前触发历史，并包含目标时刻的浮点边界', () => {
    const clock = new AlarmClock()
    const past = clock.addAlarm(10, '过去')
    const boundary = clock.addAlarm(20 + 5e-10, '目标')
    const future = clock.addAlarm(20 + 2e-9, '下一节点')
    for (const alarm of [past, boundary, future]) {
      expect(clock.checkAlarmTrigger(alarm.timeS - 1, alarm.timeS, 4, 0)).toBe(alarm)
    }
    clock.resetTriggeredAfter(20)
    clock.seekTo(20)
    expect(clock.alarms.map(alarm => alarm.triggered)).toEqual([true, true, false])
    expect(clock.checkAlarmTrigger(20, 21, 4, 0, true)).toBe(future)
  })

  it('1 ms 不足以推进 5 ms，余量达到整步才推进并在节点截停', () => {
    const clock = new AlarmClock()
    const sim = createSimulation({ ...missionConfig('F9_RTLS'), timeScale: 1 })
    const alarm = clock.addAlarm(TIMING.physicsDt, '节点')
    const advance = (wallDt: number) => advanceToAlarm(clock, sim, {
      timeS: sim.state.t, wallDt, physicsDt: TIMING.physicsDt, allowRealTime: true, leadSeconds: 0,
    })
    expect(advance(0.001)).toBeNull()
    expect(sim.state.t).toBe(0)
    expect(alarm.triggered).toBe(false)
    expect(advance(0.004)).toBe(alarm)
    expect(sim.state.t).toBe(TIMING.physicsDt)
    expect(advance(0.004)).toBeNull()
    expect(sim.state.t).toBe(TIMING.physicsDt)
  })

  it('跨越非整步的节点时只推进到节点之前，包含上一帧余量', () => {
    const clock = new AlarmClock()
    const sim = createSimulation({ ...missionConfig('F9_RTLS'), timeScale: 1 })
    const alarm = clock.addAlarm(0.009, '非整步节点')
    sim.advance(0.004)
    expect(advanceToAlarm(clock, sim, {
      timeS: sim.state.t, wallDt: 0.006, physicsDt: TIMING.physicsDt, allowRealTime: true, leadSeconds: 0,
    })).toBe(alarm)
    expect(sim.state.t).toBe(TIMING.physicsDt)
  })
})
