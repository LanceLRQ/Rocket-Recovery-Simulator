import { describe, expect, it } from 'vitest'
import { NET_GANTRY, netBoxSizeFor, netContactSurfaceHeight, strikesNetGantry } from '@/core/netGeometry'
import { DEG } from '@/core/math'
import { CZ10B_SPEC } from '@/vehicle/cz10b'
import { createNetCatchState, takePendingNetVerdict, updateNetCatch, type NetCatchSample } from './netCatch'

const sample: NetCatchSample = {
  height: 100, position: { x: 0, y: 0 }, velocity: { x: 0.2, y: -0.1, z: -1.4 },
  axis: { x: 0, y: 0, z: 1 }, belly: { x: 0, y: 1, z: 0 },
  hookDeployRatio: 1, propellantRemaining: 15_000,
}

function approach() {
  const state = createNetCatchState()
  updateNetCatch(state, sample, CZ10B_SPEC, 0.01)
  for (let i = 0; i < 240; i++) {
    updateNetCatch(state, { ...sample, height: 23 - i / 12 }, CZ10B_SPEC, 0.01)
  }
  return state
}

describe('领航者网捕', () => {
  it('敞开、限幅跟踪并按时间收紧', () => {
    expect(NET_GANTRY).toMatchObject({
      hullWidth: 38, deckWidth: 50, deckLength: 144, gantryHeight: 70, innerSpan: 46, pillarSize: 5.4,
      openBoxSize: 44.6, netPlaneHeight: 56, cinchTimeS: 2.4, maxTrackingOffset: 4.5,
    })
    const state = createNetCatchState()
    expect(state.mechanism.stage).toBe('STANDBY')
    expect(netBoxSizeFor(state.mechanism.cinchRatio)).toBe(44.6)
    updateNetCatch(state, { ...sample, height: 300 }, CZ10B_SPEC, 0.01)
    expect(state.mechanism.stage).toBe('STANDBY')
    const tracking = { ...sample, position: { x: 8, y: -5 } }
    updateNetCatch(state, { ...tracking, height: 20 }, CZ10B_SPEC, 1)
    expect(state.mechanism).toMatchObject({ stage: 'TRACKING', cinchRatio: 0 })
    expect(state.mechanism.netCenterOffset.x).toBeGreaterThan(0)
    expect(state.mechanism.netCenterOffset.y).toBeLessThan(0)
    expect(Math.hypot(state.mechanism.netCenterOffset.x, state.mechanism.netCenterOffset.y)).toBeLessThanOrEqual(4.5)
    expect(netBoxSizeFor(state.mechanism.cinchRatio)).toBe(44.6)
    updateNetCatch(state, { ...sample, height: 20 }, CZ10B_SPEC, 1.2)
    expect(state.mechanism.stage).toBe('CINCHING')
    expect(state.mechanism.cinchRatio).toBeCloseTo(0.5)
    updateNetCatch(state, { ...sample, height: 5 }, CZ10B_SPEC, 1.2)
    expect(state.mechanism.stage).toBe('TENSIONED')
    expect(netBoxSizeFor(state.mechanism.cinchRatio)).toBeCloseTo(10.6)
  })

  it.each([
    ['横速过高', { velocity: { x: 5.1, y: 0, z: -1.4 } }],
    ['倾角过大', { axis: { x: Math.sin(13 * DEG), y: 0, z: Math.cos(13 * DEG) } }],
    ['尚未进入近网高度', { height: 40 }],
  ] as const)('%s 时保持空网', (_label, patch) => {
    const state = createNetCatchState()
    updateNetCatch(state, { ...sample, height: 20, ...patch }, CZ10B_SPEC, 1)
    expect(state.mechanism).toMatchObject({ stage: 'TRACKING', cinchRatio: 0 })
  })

  it('锁扣后连续下沉、自然回弹并静止在 14 m 甲板净空', () => {
    const state = approach()
    updateNetCatch(state, { ...sample, height: 0 }, CZ10B_SPEC, 0.005)
    expect(takePendingNetVerdict(state)).toBe('CAUGHT')
    expect(takePendingNetVerdict(state)).toBeNull()
    expect(state.mechanism).toMatchObject({ stage: 'DAMPING', hookEngaged: true, hookDrop: 0, netHeight: 56 })
    let peakDrop = 0
    let peakTension = 0
    for (let i = 0; i < Math.round(NET_GANTRY.settleDurationS / 0.005); i++) {
      const before = state.mechanism.hookDrop
      updateNetCatch(state, sample, CZ10B_SPEC, 0.005)
      const net = state.mechanism
      expect(Math.abs(net.hookDrop - before)).toBeLessThan(0.03)
      expect(net.carriageDrop).toBeCloseTo(0.55 * net.hookDrop, 8)
      expect(NET_GANTRY.netPlaneHeight - net.carriageDrop - 0.85).toBeGreaterThan(45.6)
      expect(net.netHeight).toBeCloseTo(56 - net.hookDrop, 8)
      peakDrop = Math.max(peakDrop, net.hookDrop)
      peakTension = Math.max(peakTension, net.tensionRatio)
    }
    const net = state.mechanism
    expect(peakDrop).toBeGreaterThan(13)
    expect(peakDrop).toBeLessThan(13.6)
    expect(net.hookDrop).toBeLessThan(peakDrop)
    expect(net.hookDrop).toBe(12.8)
    expect(net.netHeight - CZ10B_SPEC.hooks!.height).toBeCloseTo(14, 10)
    expect([state.dropSpeed, state.pitchSpeed, state.rollSpeed]).toEqual([0, 0, 0])
    expect(peakTension).toBeGreaterThan(1)
    expect(net.tensionRatio).toBeCloseTo(1, 1)
    expect(Math.hypot(net.pendulumPitch, net.pendulumRoll)).toBeLessThan(0.1 * DEG)
    expect(net.stage).toBe('SUSPENDED')
    expect(net.settleElapsed).toBe(NET_GANTRY.settleDurationS)
  })

  it.each([
    ['收紧不足', false, {}],
    ['偏出钢索', true, { position: { x: 0.35, y: 0 } }],
    ['钩头方位没有对准交点', true, { belly: { x: 0.5, y: Math.sqrt(0.75), z: 0 } }],
    ['挂钩尚未完全放平', true, { hookDeployRatio: 0.95 }],
    ['耗尽推进剂', true, { propellantRemaining: 0 }],
  ] as const)('%s 时脱网且判决只发布一次', (_label, cinched, patch) => {
    const state = cinched ? approach() : createNetCatchState()
    if (!cinched) updateNetCatch(state, sample, CZ10B_SPEC, 0.005)
    updateNetCatch(state, { ...sample, ...patch, height: 0 }, CZ10B_SPEC, 0.005)
    expect(takePendingNetVerdict(state)).toBe('MISSED_ARMS')
    expect(state.mechanism).toMatchObject({ stage: 'FAILED', hookEngaged: false })
    updateNetCatch(state, { ...sample, height: -1 }, CZ10B_SPEC, 0.005)
    expect(takePendingNetVerdict(state)).toBeNull()
  })

  it('绳索交点尚未移到钩头时不会提前下拉', () => {
    const state = createNetCatchState()
    updateNetCatch(state, { ...sample, height: 2 }, CZ10B_SPEC, 2.1)
    updateNetCatch(state, { ...sample, height: 0 }, CZ10B_SPEC, 0.005)
    expect(takePendingNetVerdict(state)).toBe('MISSED_ARMS')
    expect(state.mechanism.cinchRatio).toBeCloseTo(2.105 / 2.4)
    expect(state.mechanism).toMatchObject({ hookEngaged: false, hookDrop: 0 })
  })

  it('允许硬捕获窗口内的接触', () => {
    const state = approach()
    updateNetCatch(state, { ...sample, height: 0, velocity: { x: 1.8, y: 0, z: -4 } }, CZ10B_SPEC, 0.005)
    expect(takePendingNetVerdict(state)).toBe('HARD_CATCH')
    expect(state.mechanism.hookEngaged).toBe(true)
  })

  it('区分立柱、顶梁、架内通道与甲板外海面', () => {
    const state = createNetCatchState()
    updateNetCatch(state, { ...sample, height: 40, position: { x: 24, y: 24 } }, CZ10B_SPEC, 0.005)
    expect(takePendingNetVerdict(state)).toBe('TOWER_STRIKE')
    expect(state.mechanism.stage).toBe('FAILED')
    const upright = { x: 0, y: 0, z: 1 }
    expect(strikesNetGantry(24, 0, 50, 2.5, 39, upright)).toBe(true)
    expect(strikesNetGantry(24, 0, 10, 2.5, 39, upright)).toBe(false)
    expect(strikesNetGantry(24, 24, 70.01, 2.5, 39, upright)).toBe(false)
    expect(strikesNetGantry(0, 0, 40, 2.5, 39, upright)).toBe(false)
    expect(strikesNetGantry(19, 24, 55, 2.5, 39, { x: 0.4, y: 0, z: Math.sqrt(0.84) })).toBe(true)
    expect(netContactSurfaceHeight(25, 72)).toBe(0)
    expect(netContactSurfaceHeight(25, 72.01)).toBe(-5.5)
  })
})
