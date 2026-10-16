import { describe, it, expect } from 'vitest'
import { FALCON9_SPEC } from './falcon9'
import { createEngineState, updateEngine, type EngineActuatorState } from './engine'

const baseCmd = { throttle: 1, engineCount: 1 as const, gimbalPitch: 0, gimbalYaw: 0 }

describe('createEngineState', () => {
  it('初始状态全部归零', () => {
    expect(createEngineState()).toEqual({
      throttleActual: 0,
      enginesFiring: 0,
      gimbalPitch: 0,
      gimbalYaw: 0,
    })
  })
})

describe('节流一阶滞后', () => {
  it('小阶跃在一个时间常数后达到约 63% 的跨度', () => {
    const current: EngineActuatorState = { throttleActual: 0.6, enginesFiring: 1, gimbalPitch: 0, gimbalYaw: 0 }
    const cmd = { ...baseCmd, throttle: 0.65 }
    const next = updateEngine(current, cmd, FALCON9_SPEC.engine.throttleTau, FALCON9_SPEC)
    // 0.05 的跨度未触及速率限幅（100%/s * 0.15s = 0.15），纯粹体现一阶滞后
    expect(next.throttleActual).toBeCloseTo(0.6 + 0.05 * (1 - Math.exp(-1)), 4)
  })

  it('原对象未被修改（纯函数）', () => {
    const current: EngineActuatorState = { throttleActual: 0.6, enginesFiring: 1, gimbalPitch: 0, gimbalYaw: 0 }
    const snapshot = { ...current }
    updateEngine(current, { ...baseCmd, throttle: 1 }, 0.1, FALCON9_SPEC)
    expect(current).toEqual(snapshot)
  })
})

describe('节流速率限幅', () => {
  it('大阶跃单步变化量不超过 throttleRate * dt', () => {
    const current: EngineActuatorState = {
      throttleActual: FALCON9_SPEC.engine.throttleMin,
      enginesFiring: 1,
      gimbalPitch: 0,
      gimbalYaw: 0,
    }
    const dt = 0.01
    const next = updateEngine(current, { ...baseCmd, throttle: 1 }, dt, FALCON9_SPEC)
    const delta = next.throttleActual - current.throttleActual
    expect(delta).toBeGreaterThan(0)
    expect(delta).toBeLessThanOrEqual(FALCON9_SPEC.engine.throttleRate * dt + 1e-9)
  })

  it('节流被钳制在 [throttleMin, 1] 区间内', () => {
    const current: EngineActuatorState = { throttleActual: 0.5, enginesFiring: 1, gimbalPitch: 0, gimbalYaw: 0 }
    let s = current
    for (let i = 0; i < 500; i++) s = updateEngine(s, { ...baseCmd, throttle: 2 }, 0.01, FALCON9_SPEC)
    expect(s.throttleActual).toBeCloseTo(1, 6)

    s = current
    for (let i = 0; i < 500; i++) s = updateEngine(s, { ...baseCmd, throttle: -1 }, 0.01, FALCON9_SPEC)
    expect(s.throttleActual).toBeCloseTo(FALCON9_SPEC.engine.throttleMin, 6)
  })
})

describe('点火与关机延迟', () => {
  it('点火指令下达后，推力从零斜坡上升，未到点火延迟前低于节流下限', () => {
    const current = createEngineState()
    const next = updateEngine(current, baseCmd, 0.1, FALCON9_SPEC)
    expect(next.throttleActual).toBeGreaterThan(0)
    expect(next.throttleActual).toBeLessThan(FALCON9_SPEC.engine.throttleMin)
    expect(next.enginesFiring).toBe(1)
  })

  it('点火延迟过后达到节流下限', () => {
    let s = createEngineState()
    for (let i = 0; i < 200; i++) s = updateEngine(s, baseCmd, FALCON9_SPEC.engine.ignitionDelay / 200, FALCON9_SPEC)
    expect(s.throttleActual).toBeGreaterThanOrEqual(FALCON9_SPEC.engine.throttleMin - 1e-6)
  })

  it('关机指令下达后，推力斜坡衰减到零', () => {
    const current: EngineActuatorState = { throttleActual: 1, enginesFiring: 1, gimbalPitch: 0, gimbalYaw: 0 }
    const cmd = { ...baseCmd, engineCount: 0 as const }
    const next = updateEngine(current, cmd, 0.1, FALCON9_SPEC)
    expect(next.throttleActual).toBeGreaterThan(0)
    expect(next.throttleActual).toBeLessThan(1)
    expect(next.enginesFiring).toBe(1)

    let s = next
    for (let i = 0; i < 50; i++) s = updateEngine(s, cmd, 0.1, FALCON9_SPEC)
    expect(s.throttleActual).toBe(0)
    expect(s.enginesFiring).toBe(0)
  })
})

describe('TVC 摆角', () => {
  it('摆角被钳制在 ±gimbalMax', () => {
    let s = createEngineState()
    for (let i = 0; i < 500; i++) s = updateEngine(s, { ...baseCmd, gimbalPitch: 10, gimbalYaw: -10 }, 0.01, FALCON9_SPEC)
    expect(s.gimbalPitch).toBeCloseTo(FALCON9_SPEC.engine.gimbalMax, 6)
    expect(s.gimbalYaw).toBeCloseTo(-FALCON9_SPEC.engine.gimbalMax, 6)
  })

  it('摆角单步变化量不超过 gimbalRate * dt', () => {
    const current = createEngineState()
    const dt = 0.01
    const next = updateEngine(current, { ...baseCmd, gimbalPitch: FALCON9_SPEC.engine.gimbalMax }, dt, FALCON9_SPEC)
    expect(next.gimbalPitch).toBeLessThanOrEqual(FALCON9_SPEC.engine.gimbalRate * dt + 1e-9)
  })
})

describe('点火台数校验', () => {
  it('该箭型没有的点火组合直接抛错，不静默钳位', () => {
    const current = createEngineState()
    expect(() => updateEngine(current, { ...baseCmd, engineCount: 5 }, 0.01, FALCON9_SPEC)).toThrow(/5 台/)
  })

  it('合法台数与 0（关机）都放行', () => {
    const current = createEngineState()
    for (const engineCount of [0, ...FALCON9_SPEC.engineCounts]) {
      expect(() => updateEngine(current, { ...baseCmd, engineCount }, 0.01, FALCON9_SPEC)).not.toThrow()
    }
  })
})
