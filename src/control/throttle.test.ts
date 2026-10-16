import { describe, expect, it } from 'vitest'
import { V } from '@/core/math'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import { computeThrottle, type ThrottleInput } from './throttle'

function baseInput(overrides: Partial<ThrottleInput> = {}): ThrottleInput {
  return {
    spec: FALCON9_SPEC,
    aCmd: V.zero(),
    mass: 30_000,
    engineCount: 1,
    throttleMin: 0.4,
    thrustScale: 1.0,
    fallbackThrottle: 0.5,
    ...overrides,
  }
}

describe('computeThrottle', () => {
  it('engineCount=0 时输出零节流，不看 aCmd', () => {
    const result = computeThrottle(baseInput({ engineCount: 0, aCmd: V.create(0, 0, 20) }))
    expect(result.throttle).toBe(0)
    expect(result.engineCount).toBe(0)
  })

  it('aCmd 接近零时采用制导给出的兜底节流', () => {
    const result = computeThrottle(baseInput({ aCmd: V.create(0, 0, 0), fallbackThrottle: 0.62 }))
    expect(result.throttle).toBeCloseTo(0.62, 6)
  })

  it('按 T_cmd=m·|a_cmd| 与单台海平面推力反解节流，未饱和时精确匹配', () => {
    const mass = 27_000
    const aMag = 22 // m/s²，使需求节流落在 (throttleMin, 1) 区间内
    const result = computeThrottle(baseInput({ mass, aCmd: V.create(0, 0, aMag) }))
    const expectedThrottle = (mass * aMag) / FALCON9_SPEC.engine.thrustSeaLevel
    expect(expectedThrottle).toBeGreaterThan(0.4)
    expect(expectedThrottle).toBeLessThan(1.0)
    expect(result.throttle).toBeCloseTo(expectedThrottle, 6)
    expect(result.saturated).toEqual([])
  })

  it('需求推力超过单台满推时钳位到 1.0 并标记 throttle_max', () => {
    const result = computeThrottle(baseInput({ mass: 30_000, aCmd: V.create(0, 0, 100) }))
    expect(result.throttle).toBe(1.0)
    expect(result.saturated).toContain('throttle_max')
  })

  it('需求推力低于节流下限时钳位到 throttleMin 并标记 throttle_min', () => {
    const result = computeThrottle(baseInput({ mass: 27_000, aCmd: V.create(0, 0, 0.5), throttleMin: 0.4 }))
    expect(result.throttle).toBe(0.4)
    expect(result.saturated).toContain('throttle_min')
  })

  it('三台机时按台数均分推力需求（同一 aCmd 下所需节流为单台的 1/3）', () => {
    // throttleMin=0.4 意味着单台若不饱和，三台必然低于 throttleMin 而被钳位，
    // 两者不可能同时落在未饱和区间——因此让单台饱和到 1.0，只验证三台机
    // 自身按公式算出的未饱和节流是否正确，这才是本测试真正要覆盖的行为。
    const mass = 30_000
    const aMag = 50
    const single = computeThrottle(baseInput({ engineCount: 1, mass, aCmd: V.create(0, 0, aMag) }))
    const triple = computeThrottle(baseInput({ engineCount: 3, mass, aCmd: V.create(0, 0, aMag) }))
    expect(single.throttle).toBe(1.0)
    expect(single.saturated).toContain('throttle_max')
    const expectedTriple = (mass * aMag) / (3 * FALCON9_SPEC.engine.thrustSeaLevel)
    expect(triple.throttle).toBeCloseTo(expectedTriple, 6)
    expect(triple.saturated).toEqual([])
  })

  it('非法台数兜底为 0（关机）', () => {
    const result = computeThrottle(baseInput({ engineCount: 5 as never, aCmd: V.create(0, 0, 10) }))
    expect(result.engineCount).toBe(0)
    expect(result.throttle).toBe(0)
  })

  it('thrustScale 按比例影响所需节流（用于鲁棒性测试）', () => {
    const input = baseInput({ mass: 27_000, aCmd: V.create(0, 0, 22) }) // 未饱和基准场景
    const nominal = computeThrottle(input)
    const scaled = computeThrottle({ ...input, thrustScale: 1.03 })
    expect(nominal.saturated).toEqual([])
    expect(scaled.saturated).toEqual([])
    expect(scaled.throttle).toBeLessThan(nominal.throttle)
    expect(scaled.throttle).toBeCloseTo(nominal.throttle / 1.03, 6)
  })
})
