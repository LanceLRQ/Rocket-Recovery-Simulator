import { describe, expect, it } from 'vitest'
import { AlarmClock, type TimelineAlarm } from './alarmClock'
import { AutoWarp } from './autoWarp'

const speeds = [0.5, 1, 2, 4, 8, 16, 32, 64]
const deepSpaceSpeeds = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]
const earthSpeeds = [0.5, 1, 2, 4, 8, 16]

function alarm(timeS: number, patch: Partial<TimelineAlarm> = {}): TimelineAlarm {
  return { id: String(timeS), timeS, label: String(timeS), enabled: true, triggered: false, ...patch }
}

function advanceRamp(warp: AutoWarp, alarms: readonly TimelineAlarm[], steps: number, startTimeS = 0, wallDt = 0.1): number[] {
  const rates: number[] = []
  let timeS = startTimeS
  for (let i = 0; i < steps; i++) {
    const rate = warp.tick({ timeS, wallDt, alarms })!
    rates.push(rate)
    timeS += rate * wallDt
  }
  return rates
}

describe('自动加速', () => {
  it('默认关闭，不接管手动倍速；启用后只瞄准最早可触发节点并渐进升速', () => {
    const warp = new AutoWarp(speeds)
    const next = alarm(402)
    const alarms = [alarm(900), next, alarm(10, { enabled: false }), alarm(11, { triggered: true }), alarm(1)]
    expect(warp.snapshot).toMatchObject({
      phase: 'OFF', config: { enabled: false, maxRate: null, watchRate: 1, holdSeconds: 15 },
    })
    expect(warp.tick({ timeS: 2, wallDt: 0.1, alarms })).toBeNull()
    warp.setEnabled(true)
    expect(warp.tick({ timeS: 2, wallDt: 0.1, alarms })).toBe(4)
    expect(warp.snapshot).toMatchObject({ phase: 'ACCELERATING', nextAlarm: next })
    const seen = new Set([4, ...advanceRamp(warp, alarms, 18, 2.4)])
    expect([...seen]).toEqual([4, 16, 64])
    expect(warp.snapshot).toMatchObject({ phase: 'CRUISING', rate: 64, nextAlarm: next })
  })

  it('深空任务采用 4× 渐进启程与大跨度利落刹车（如 256→16→1、512→64→8→1）', () => {
    const rehearsal300 = new AutoWarp([0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256], { enabled: true })
    const alarms300 = [alarm(4000)]
    const ramp300 = [...new Set(advanceRamp(rehearsal300, alarms300, 26, 0))]
    expect(ramp300).toEqual([4, 16, 64, 256])
    expect(rehearsal300.snapshot.phase).toBe('CRUISING')
    expect(rehearsal300.tick({ timeS: 3980, wallDt: 0.05, alarms: alarms300 })).toBe(256)
    expect(rehearsal300.tick({ timeS: 3990, wallDt: 0.05, alarms: alarms300 })).toBe(16)
    expect(rehearsal300.snapshot.phase).toBe('DECELERATING')
    expect(rehearsal300.tick({ timeS: 3997.8, wallDt: 0.05, alarms: alarms300 })).toBe(1)

    const replay = new AutoWarp(deepSpaceSpeeds, { enabled: true })
    const alarmsReplay = [alarm(6000)]
    const rampReplay = [...new Set(advanceRamp(replay, alarmsReplay, 30, 0))]
    expect(rampReplay).toEqual([4, 16, 64, 256, 512])
    expect(replay.tick({ timeS: 5950, wallDt: 0.05, alarms: alarmsReplay })).toBe(64)
    expect(replay.tick({ timeS: 5995, wallDt: 0.05, alarms: alarmsReplay })).toBe(8)
    expect(replay.tick({ timeS: 5997.8, wallDt: 0.05, alarms: alarmsReplay })).toBe(1)
  })

  it('地球任务逐档启动、两步利落刹车（16→4→1）', () => {
    const earth = new AutoWarp(earthSpeeds, { enabled: true })
    const alarms = [alarm(300)]
    const ramp = [...new Set(advanceRamp(earth, alarms, 25, 0))]
    expect(ramp).toEqual([2, 4, 8, 16])
    expect(earth.tick({ timeS: 295, wallDt: 0.05, alarms })).toBe(4)
    expect(earth.snapshot.phase).toBe('DECELERATING')
    expect(earth.tick({ timeS: 297.8, wallDt: 0.05, alarms })).toBe(1)
  })

  it('短间隔内调整上限也不会逆向加速，使用指定的提前量', () => {
    const warp = new AutoWarp(speeds, { enabled: true, maxRate: 2 }, { leadInSeconds: 3, brakeStepWallSeconds: 0.8 })
    const alarms = [alarm(24)]
    expect(warp.tick({ timeS: 0, wallDt: 0.1, alarms })).toBe(2)
    warp.updateConfig({ maxRate: 8 })
    expect(warp.tick({ timeS: 7, wallDt: 0.1, alarms })).toBe(2)
    expect(warp.tick({ timeS: 21, wallDt: 0.1, alarms })).toBe(1)
  })

  it('地球预设保留动态观察倍率与终段保持元数据', () => {
    const clock = new AlarmClock()
    expect(clock.presetAlarmsForMission('SHIP_CATCH')).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelEn: 'Belly Flop', holdScale: 0.6 }),
      expect.objectContaining({ labelEn: 'Landing Flip', holdScale: 1.3 }),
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

  it('按节点动态倍率计算停留时长（如 0.6×：15s→9s、30s→18s），暂停与倒计时冻结', () => {
    const warp = new AutoWarp(speeds, { enabled: true, watchRate: 2, holdSeconds: 15 })
    const transition = alarm(80, { triggered: true, holdScale: 0.6 })
    warp.onAlarmTriggered(transition, 78)
    const frame = { timeS: 78, wallDt: 4, alarms: [transition, alarm(500)] }
    expect(warp.tick({ ...frame, paused: true })).toBeNull()
    expect(warp.tick({ ...frame, countingDown: true })).toBeNull()
    expect(warp.snapshot.holdRemainingS).toBe(9)
    expect(warp.tick(frame)).toBe(2)
    expect(warp.snapshot.holdRemainingS).toBeCloseTo(8.9)
    warp.updateConfig({ holdSeconds: 30, watchRate: 0.5 })
    warp.onAlarmTriggered(transition, 78)
    expect(warp.snapshot).toMatchObject({ phase: 'OBSERVING', rate: 0.5, holdRemainingS: 18 })
    warp.onAlarmTriggered(alarm(90, { holdScale: 1.3 }), 88)
    expect(warp.snapshot.holdRemainingS).toBe(39)
    // 兼容显式固定 holdS
    warp.updateConfig({ holdSeconds: 5 })
    warp.onAlarmTriggered(alarm(100, { holdS: 25 }), 98)
    expect(warp.snapshot.holdRemainingS).toBe(25)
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
    const rate = warp.tick(frame)
    expect(rate).toBeGreaterThan(1)
    expect(warp.snapshot.phase).toBe('ACCELERATING')
    far.triggered = true
    expect(warp.tick(frame)).toBe(1)
    expect(warp.snapshot).toMatchObject({ phase: 'IDLE', nextAlarm: null })
  })

  it('跳过观察时起步更利落，终段保持直到跳过或飞行结束', () => {
    const warp = new AutoWarp(speeds, { enabled: true })
    const next = alarm(800)
    const frame = { timeS: 48, wallDt: 0.1, alarms: [next] }
    warp.onAlarmTriggered(alarm(50), 48)
    warp.skipObservation()
    // 主动跳过观察时直接跨过首档，快速进入加速
    expect(warp.tick(frame)).toBe(16)
    advanceRamp(warp, [next], 6, 49.6)
    expect(warp.snapshot.rate).toBe(64)
    warp.onAlarmTriggered(alarm(50, { terminalHold: true }), 48)
    warp.onAlarmTriggered(alarm(51), 49)
    expect(warp.tick({ ...frame, timeS: 100 })).toBe(1)
    expect(warp.snapshot).toMatchObject({ phase: 'HOLD_FINAL', holdRemainingS: 0 })
    warp.skipObservation()
    expect(warp.tick(frame)).toBe(16)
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
    expect(warp.snapshot.phase).toBe('ACCELERATING')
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
