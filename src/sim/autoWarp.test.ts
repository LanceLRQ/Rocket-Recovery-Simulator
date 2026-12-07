import { describe, expect, it } from 'vitest'
import { AlarmClock, type TimelineAlarm } from './alarmClock'
import { AutoWarp } from './autoWarp'

const speeds = [0.5, 1, 2, 4, 8, 16, 32, 64]

function alarm(timeS: number, patch: Partial<TimelineAlarm> = {}): TimelineAlarm {
  return { id: String(timeS), timeS, label: String(timeS), enabled: true, triggered: false, ...patch }
}

describe('自动加速', () => {
  it('默认关闭，不接管手动倍速；启用后只瞄准最早可触发节点', () => {
    const warp = new AutoWarp(speeds)
    const next = alarm(202)
    const alarms = [alarm(400), next, alarm(10, { enabled: false }), alarm(11, { triggered: true }), alarm(1)]
    expect(warp.snapshot).toMatchObject({
      phase: 'OFF', config: { enabled: false, maxRate: null, watchRate: 1, holdSeconds: 15 },
    })
    expect(warp.tick({ timeS: 2, wallDt: 0.1, alarms })).toBeNull()
    warp.setEnabled(true)
    expect(warp.tick({ timeS: 2, wallDt: 0.1, alarms })).toBe(64)
    expect(warp.snapshot).toMatchObject({ phase: 'CRUISING', nextAlarm: next })
  })

  it('按上限巡航并逐档减速，临近节点时降到观察倍速', () => {
    const warp = new AutoWarp(speeds, { enabled: true, maxRate: 32 })
    const alarms = [alarm(202)]
    for (const [timeS, rate, phase] of [
      [0, 32, 'CRUISING'], [130, 16, 'DECELERATING'], [165, 8, 'DECELERATING'],
      [184, 4, 'DECELERATING'], [192, 2, 'DECELERATING'], [197, 1, 'DECELERATING'],
      [200, 1, 'DECELERATING'],
    ] as const) {
      expect(warp.tick({ timeS, wallDt: 0.016, alarms })).toBe(rate)
      expect(warp.snapshot.phase).toBe(phase)
    }
  })

  it('短间隔内调整上限也不会逆向加速，使用指定的提前量和减速裕量', () => {
    const warp = new AutoWarp(speeds, { enabled: true, maxRate: 2 }, { leadInSeconds: 3, wallMarginSeconds: 2 })
    const alarms = [alarm(24)]
    expect(warp.tick({ timeS: 0, wallDt: 0.1, alarms })).toBe(2)
    warp.updateConfig({ maxRate: 8 })
    expect(warp.tick({ timeS: 7, wallDt: 0.1, alarms })).toBe(2)
    expect(warp.tick({ timeS: 18, wallDt: 0.1, alarms })).toBe(1)
  })

  it('地球预设保留翻转观察时间和终段保持元数据', () => {
    const clock = new AlarmClock()
    expect(clock.presetAlarmsForMission('SHIP_CATCH')).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelEn: 'Landing Flip', holdS: 20 }),
      expect.objectContaining({ labelEn: 'Landing Burn', terminalHold: true }),
      expect.objectContaining({ labelEn: 'Tower Catch', terminalHold: true }),
    ]))
    expect(clock.presetAlarmsForMission('F9_RTLS')).toContainEqual(expect.objectContaining({
      labelEn: 'Touchdown', terminalHold: true,
    }))
  })

  it('已降到 1× 时仍在提前量边界触发，关闭时保留原规则', () => {
    const clock = new AlarmClock()
    const node = clock.addAlarm(10, '节点')
    expect(clock.nextTriggerStopTime(7.9, 8, 1)).toBeNull()
    expect(clock.checkAlarmTrigger(7.9, 8, 1)).toBeNull()
    expect(clock.nextTriggerStopTime(7.9, 8, 1, 2, true)).toBe(8)
    expect(clock.checkAlarmTrigger(7.9, 8, 1, 2, true)).toBe(node)
    const warp = new AutoWarp(speeds, { enabled: true })
    warp.onAlarmTriggered(node, 8)
    expect(warp.snapshot).toMatchObject({ phase: 'OBSERVING', rate: 1, holdRemainingS: 15, observedAlarm: node })
  })

  it('使用配置或节点停留的较长值，按墙钟计时，暂停与倒计时冻结', () => {
    const warp = new AutoWarp(speeds, { enabled: true, watchRate: 2, holdSeconds: 5 })
    const node = alarm(80, { triggered: true, holdS: 25 })
    warp.onAlarmTriggered(node, 78)
    const frame = { timeS: 78, wallDt: 4, alarms: [node, alarm(500)] }
    expect(warp.tick({ ...frame, paused: true })).toBeNull()
    expect(warp.tick({ ...frame, countingDown: true })).toBeNull()
    expect(warp.snapshot.holdRemainingS).toBe(25)
    expect(warp.tick(frame)).toBe(2)
    expect(warp.snapshot.holdRemainingS).toBeCloseTo(24.9)
    warp.updateConfig({ holdSeconds: 30, watchRate: 0.5 })
    warp.onAlarmTriggered(node, 78)
    expect(warp.snapshot).toMatchObject({ phase: 'OBSERVING', rate: 0.5, holdRemainingS: 30 })
  })

  it('观察结束后合并短间隔，够长的间隔重新巡航，节点用完后保持观察倍速', () => {
    const warp = new AutoWarp(speeds, { enabled: true, holdSeconds: 0.2 })
    const node = alarm(80, { triggered: true })
    const close = alarm(95)
    const far = alarm(500)
    const frame = { timeS: 78, wallDt: 0.1, alarms: [node, close, far] }
    warp.onAlarmTriggered(node, frame.timeS)
    warp.tick(frame)
    expect(warp.snapshot.phase).toBe('OBSERVING')
    expect(warp.tick({ ...frame, timeS: 79 })).toBe(1)
    expect(warp.snapshot.phase).toBe('DECELERATING')
    close.enabled = false
    expect(warp.tick(frame)).toBe(64)
    far.triggered = true
    expect(warp.tick(frame)).toBe(1)
    expect(warp.snapshot).toMatchObject({ phase: 'IDLE', nextAlarm: null })
  })

  it('可以跳过有限观察，终段保持直到跳过或飞行结束', () => {
    const warp = new AutoWarp(speeds, { enabled: true })
    const next = alarm(400)
    const frame = { timeS: 48, wallDt: 0.1, alarms: [next] }
    warp.onAlarmTriggered(alarm(50), 48)
    warp.skipObservation()
    expect(warp.tick(frame)).toBe(64)
    warp.onAlarmTriggered(alarm(50, { terminalHold: true }), 48)
    warp.onAlarmTriggered(alarm(51), 49)
    expect(warp.tick({ ...frame, timeS: 100 })).toBe(1)
    expect(warp.snapshot).toMatchObject({ phase: 'HOLD_FINAL', holdRemainingS: 0 })
    warp.skipObservation()
    expect(warp.tick(frame)).toBe(64)
    warp.onAlarmTriggered(alarm(50, { terminalHold: true }), 48)
    expect(warp.tick({ ...frame, finished: true })).toBeNull()
    expect(warp.snapshot.phase).toBe('IDLE')
  })

  it('重置只清理播放状态，切换档位时修正无效偏好，手动关闭可重新启用', () => {
    const warp = new AutoWarp(speeds, { enabled: true, maxRate: 64, watchRate: 0.5, holdSeconds: 30 })
    warp.onAlarmTriggered(alarm(10, { terminalHold: true }), 8)
    warp.reset()
    expect(warp.snapshot).toMatchObject({
      phase: 'IDLE', holdRemainingS: 0, observedAlarm: null,
      config: { enabled: true, maxRate: 64, watchRate: 0.5, holdSeconds: 30 },
    })
    warp.reset([1, 2, 4, 8, 16])
    expect(warp.snapshot.config).toEqual({ enabled: true, maxRate: null, watchRate: 1, holdSeconds: 30 })
    warp.updateConfig({ maxRate: 2, watchRate: 2 })
    expect(warp.snapshot.config.maxRate).toBeNull()
    warp.disable()
    warp.onAlarmTriggered(alarm(10), 8)
    expect(warp.snapshot.phase).toBe('OFF')
    warp.setEnabled(true)
    expect(warp.snapshot).toMatchObject({ phase: 'IDLE', rate: 2, config: { holdSeconds: 30 } })
  })

  it('回退或重新启用后，仍在终段闹钟的提前窗口内时恢复观察倍速', () => {
    const warp = new AutoWarp(speeds, { enabled: true, watchRate: 2 })
    const terminal = alarm(50, { terminalHold: true, triggered: true })
    const alarms = [terminal, alarm(400)]
    warp.onAlarmTriggered(terminal, 48)
    warp.reset()
    expect(warp.tick({ timeS: 49, wallDt: 0, alarms, paused: true })).toBeNull()
    expect(warp.snapshot).toMatchObject({ phase: 'HOLD_FINAL', rate: 2, observedAlarm: terminal })
    warp.disable()
    expect(warp.tick({ timeS: 49, wallDt: 0.1, alarms })).toBeNull()
    warp.setEnabled(true)
    expect(warp.tick({ timeS: 49, wallDt: 0.1, alarms })).toBe(2)
    expect(warp.snapshot.phase).toBe('HOLD_FINAL')
    warp.reset()
    expect(warp.tick({ timeS: 10, wallDt: 0.1, alarms })).toBeGreaterThan(2)
    expect(warp.snapshot.phase).toBe('CRUISING')
  })

  it('飞行已经进入终段时，即使关闭了终段闹钟也保持观察倍速', () => {
    const warp = new AutoWarp(speeds)
    const frame = { timeS: 100, wallDt: 0.1, terminalPhase: true,
      alarms: [alarm(120, { terminalHold: true, enabled: false }), alarm(500)] }
    warp.setEnabled(true)
    expect(warp.tick(frame)).toBe(1)
    expect(warp.snapshot).toMatchObject({ phase: 'HOLD_FINAL', observedAlarm: null })
    expect(warp.tick({ ...frame, finished: true })).toBeNull()
    expect(warp.snapshot.phase).toBe('IDLE')
  })
})
