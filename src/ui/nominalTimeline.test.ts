import { describe, expect, it } from 'vitest'
import { ARC_PHASES, mergeTimeline } from './nominalTimeline'
import type { FlightEvent } from '@/types'

function snapshot() {
  return { altitude: 0, speed: 0, mach: 0, dynamicPressure: 0, mass: 0 }
}

describe('mergeTimeline', () => {
  it('给出固定的 8 节点，全部未发生时都标为标称值', () => {
    const nodes = mergeTimeline([], 'RTLS')
    expect(nodes.map((n) => n.phase)).toEqual(ARC_PHASES)
    for (const node of nodes) {
      expect(node.actual).toBe(false)
      expect(Number.isFinite(node.t)).toBe(true)
    }
  })

  it('真实事件覆盖同阶段的标称值，且标记为 actual', () => {
    const events: FlightEvent[] = [
      { t: 12.3, phase: 'LIFTOFF', label: 'Liftoff', snapshot: snapshot() },
      { t: 203.4, phase: 'MECO', label: 'MECO', snapshot: snapshot() },
    ]
    const nodes = mergeTimeline(events, 'RTLS')
    const liftoff = nodes.find((n) => n.phase === 'LIFTOFF')!
    const meco = nodes.find((n) => n.phase === 'MECO')!
    const sep = nodes.find((n) => n.phase === 'SEPARATION')!

    expect(liftoff.actual).toBe(true)
    expect(liftoff.t).toBe(12.3)
    expect(meco.actual).toBe(true)
    expect(meco.t).toBe(203.4)
    // 未出现在 events 里的阶段绝不能被真实事件"带偏"，仍是标称值
    expect(sep.actual).toBe(false)
  })

  it('同一阶段出现多条事件时，取第一次出现的时刻（进入该阶段的时刻）', () => {
    const events: FlightEvent[] = [
      { t: 150, phase: 'MECO', label: 'MECO', snapshot: snapshot() },
      { t: 151, phase: 'MECO', label: 'MECO 复核', snapshot: snapshot() },
    ]
    const meco = mergeTimeline(events, 'RTLS').find((n) => n.phase === 'MECO')!
    expect(meco.t).toBe(150)
  })

  it('RTLS 与 ASDS 的标称值不同（尤其 BOOSTBACK：ASDS 剖面跳过/极短）', () => {
    const rtls = mergeTimeline([], 'RTLS')
    const asds = mergeTimeline([], 'ASDS')

    const rtlsBoostback = rtls.find((n) => n.phase === 'BOOSTBACK')!.t
    const asdsBoostback = asds.find((n) => n.phase === 'BOOSTBACK')!.t
    expect(asdsBoostback).not.toBe(rtlsBoostback)
    // ASDS 的 boostback 占位值应贴近分离时刻，而不是像 RTLS 一样有完整的
    // 返场反推窗口（RTLS 中点 T+192.5s 左右）
    const asdsSep = asds.find((n) => n.phase === 'SEPARATION')!.t
    expect(asdsBoostback - asdsSep).toBeLessThan(30)

    // 全程更长：ASDS 触地标称时刻应晚于 RTLS
    const rtlsTouchdown = rtls.find((n) => n.phase === 'TOUCHDOWN')!.t
    const asdsTouchdown = asds.find((n) => n.phase === 'TOUCHDOWN')!.t
    expect(asdsTouchdown).toBeGreaterThan(rtlsTouchdown)
  })

  it('节点按 ARC_PHASES 固定顺序返回，不随 recoveryMode 变化', () => {
    const rtls = mergeTimeline([], 'RTLS').map((n) => n.phase)
    const asds = mergeTimeline([], 'ASDS').map((n) => n.phase)
    expect(rtls).toEqual(ARC_PHASES)
    expect(asds).toEqual(ARC_PHASES)
  })
})
