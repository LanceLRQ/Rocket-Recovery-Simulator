import { describe, expect, it } from 'vitest'
import { Q, V } from '@/core/math'
import { decodeHo3RehearsalFrames, findClosestRehearsalFrame, formatRehearsalClock,
  getHo3RehearsalFrames, sampleRehearsalAt } from './index'

describe('11·20 实拍反演数据', () => {
  it('解码 548 个小端记录并保留原始帧号、配准标记和四元数顺序', () => {
    const frames = decodeHo3RehearsalFrames()
    expect(frames).toHaveLength(548)
    expect(frames[0]).toMatchObject({ t: 0, seq: 1, rangeM: 297, gear: 3, registered: true })
    expect(frames[0]!.exposureMs).toBeCloseTo(1.499, 5)
    expect(frames[0]!.probeBody.x).toBeCloseTo(-43.36, 4)
    expect(frames[0]!.probeInertial.z).toBeCloseTo(221.403, 4)
    expect(frames[0]!.asteroidQ.w).toBeCloseTo(-0.234418, 6)
    expect(frames[0]!.cameraQBody.z).toBeCloseTo(0.996724, 6)
    expect(frames.filter(frame => !frame.registered)).toHaveLength(21)
    expect(frames.at(-1)).toMatchObject({ t: 14650, seq: 549 })
    expect(getHo3RehearsalFrames()).toBe(getHo3RehearsalFrames())
  })

  it('夹紧两端并在实测边界切换阶段，保留影像钟面', () => {
    expect(sampleRehearsalAt(-10)).toMatchObject({ t: 0, frameIndex: 0, clock: '2026-11-20 08:57:02' })
    expect(sampleRehearsalAt(20000)).toMatchObject({ t: 14650, frameIndex: 547, clock: '2026-11-20 13:01:12' })
    expect(formatRehearsalClock(13310)).toBe('2026-11-20 12:38:52')
    expect(sampleRehearsalAt(13309.9).phaseSpan.phase).toBe('HOVER_ALIGN')
    expect(sampleRehearsalAt(13310)).toMatchObject({ phaseSpan: { phase: 'CO_ROTATING_DESCENT' }, frame: { seq: 472 } })
  })

  it('按不等间距加权切线插值并在节点保持位置和速度连续', () => {
    const [a, b, c] = getHo3RehearsalFrames()
    const leftDt = b.t - a.t, rightDt = c.t - b.t
    const expectedX = ((b.probeInertial.x - a.probeInertial.x) / leftDt * rightDt +
      (c.probeInertial.x - b.probeInertial.x) / rightDt * leftDt) / (leftDt + rightDt)
    const eps = 0.001
    const before = sampleRehearsalAt(b.t - eps), exact = sampleRehearsalAt(b.t), after = sampleRehearsalAt(b.t + eps)
    expect(exact.probeInertial).toEqual(b.probeInertial)
    expect(exact.velocityInertial.x).toBeCloseTo(expectedX, 9)
    expect(V.length(V.sub(before.velocityInertial, after.velocityInertial))).toBeLessThan(1e-6)
    expect((after.probeInertial.x - before.probeInertial.x) / (2 * eps)).toBeCloseTo(expectedX, 7)
    const mid = sampleRehearsalAt((a.t + b.t) / 2)
    expect(mid.frame).toBe(a)
    expect(mid.altitudeM).toBeCloseTo((a.altitudeM + b.altitudeM) / 2, 8)
    expect(Q.angle(Q.error(mid.asteroidQ, a.asteroidQ))).toBeCloseTo(Q.angle(Q.error(b.asteroidQ, a.asteroidQ)) / 2, 7)
  })

  it('即使距离更接近其他阶段，也优先匹配同语义实拍帧', () => {
    expect(findClosestRehearsalFrame('CO_ROTATING_DESCENT', 33, 27.78)).toMatchObject({
      frame: { seq: 472 }, rangeDeltaM: 0, altDeltaM: expect.closeTo(0, 4),
    })
    expect(findClosestRehearsalFrame('ABORT_ASCENT', 297, 292).frame.t).toBeGreaterThanOrEqual(13587)
    expect(findClosestRehearsalFrame('SAMPLING_CONTACT', 8, 3.6).frame.t).toBeLessThan(13587)
  })
})
