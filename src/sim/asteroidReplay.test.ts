import { describe, expect, it } from 'vitest'
import { HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import { HO3_REHEARSAL_DURATION_S } from '@/core/asteroid/ho3RehearsalData'
import { Q, V } from '@/core/math'
import { createAsteroidReplay } from './asteroidReplay'

describe('11·20 深空复盘会话', () => {
  it('按倍速播放，暂停单步，并从终点重新跳至任意时刻', () => {
    const replay = createAsteroidReplay()
    expect(replay.config.timeScale).toBe(64)
    replay.advance(1 / 16)
    expect(replay.state.t).toBe(4)
    replay.setPaused(true)
    replay.advance(1)
    expect(replay.state.t).toBe(4)
    replay.stepBy(0.5)
    expect(replay.state.t).toBe(4.5)
    replay.seekTo(13310)
    expect(replay.state.phase).toBe('CO_ROTATING_DESCENT')
    expect(replay.rehearsal.frame.seq).toBe(472)
    replay.seekTo(Infinity)
    expect(replay.outcome).toMatchObject({ verdict: 'REHEARSAL_COMPLETE', durationS: HO3_REHEARSAL_DURATION_S })
    replay.seekTo(3656.25)
    expect(replay.state).toMatchObject({ t: 3656.25, phase: 'DESCENT_100M' })
    expect(replay.outcome).toBeNull()
    replay.updateConfig({ timeScale: 512 })
    replay.setPaused(false)
    replay.advance(0.125)
    expect(replay.state.t).toBeCloseTo(3707.45, 9)
    replay.reset()
    expect(replay.state.t).toBe(0)
  })

  it('后台停留 300 秒后只消费 0.1 秒墙钟', () => {
    const replay = createAsteroidReplay()
    replay.updateConfig({ timeScale: 512 })
    replay.advance(300)
    expect(replay.state.t).toBeCloseTo(51.2, 9)
    expect(replay.outcome).toBeNull()
  })

  it('以 -Z 对准质心并让 Y 轴垂直太阳，在近表面仍给出有限净空和翻滚遥测', () => {
    const replay = createAsteroidReplay()
    for (const t of [0, 5630, 11609, 13310, 13585, 14650]) {
      replay.seekTo(t)
      expect(V.dot(Q.rotate(replay.state.q, V.create(0, 0, -1)), V.normalize(replay.state.r))).toBeCloseTo(-1, 10)
      expect(V.dot(Q.rotate(replay.state.q, V.create(0, 1, 0)), HO3_PHYSICAL.sunDirectionInertial)).toBeCloseTo(0, 10)
      expect(Number.isFinite(replay.derived.solarArrayMinClearanceM)).toBe(true)
      expect(replay.derived.asteroid.spinRateDegMin).toBeCloseTo(replay.rehearsal.spinRateDegMin, 6)
      expect(replay.derived.asteroid.nutationAngleDeg).toBeGreaterThan(58)
      expect(replay.derived.asteroid.nutationAngleDeg).toBeLessThan(68)
    }
  })

  it('为图表和导出保留完整 548 帧及 8 个双语阶段事件', () => {
    const replay = createAsteroidReplay()
    const samples = replay.telemetry.samples()
    const events = replay.telemetry.events()
    expect(samples).toHaveLength(548)
    expect(samples[0]!.derived.surfaceAltitudeM).toBeCloseTo(291.55, 3)
    expect(samples.at(-1)!.t).toBe(14650)
    expect(events.map(event => event.t)).toEqual([0, 3656, 5630, 10327, 11609, 13310, 13587, 14499])
    expect(events[5]).toMatchObject({ label: expect.stringContaining('终末'), labelEn: expect.stringContaining('Final descent') })
    replay.seekTo(14500)
    expect(replay.telemetry.samples()).toBe(samples)
  })
})
