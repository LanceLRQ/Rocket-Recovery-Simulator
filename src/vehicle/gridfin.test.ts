import { describe, it, expect } from 'vitest'
import { DEG } from '@/core/math'
import { FALCON9_SPEC } from './falcon9'
import { createGridFinState, allocateGridFinAngles, updateGridFin, type GridFinAngles } from './gridfin'

describe('createGridFinState', () => {
  it('初始状态四片归零、展开比例为零', () => {
    expect(createGridFinState()).toEqual({ angles: [0, 0, 0, 0], deployRatio: 0 })
  })
})

describe('三轴力矩分配', () => {
  it('纯滚转力矩四片同向偏转相同角度', () => {
    const angles = allocateGridFinAngles({ x: 5 * DEG, y: 0, z: 0 }, FALCON9_SPEC.gridFin.maxDeflect)
    expect(angles[0]).toBeCloseTo(5 * DEG, 9)
    expect(angles[1]).toBeCloseTo(5 * DEG, 9)
    expect(angles[2]).toBeCloseTo(5 * DEG, 9)
    expect(angles[3]).toBeCloseTo(5 * DEG, 9)
  })

  it('纯俯仰力矩：1、3 片反号，2、4 片为零', () => {
    const angles = allocateGridFinAngles({ x: 0, y: 5 * DEG, z: 0 }, FALCON9_SPEC.gridFin.maxDeflect)
    expect(angles[0]).toBeCloseTo(5 * DEG, 9)
    expect(angles[2]).toBeCloseTo(-5 * DEG, 9)
    expect(angles[1]).toBeCloseTo(0, 9)
    expect(angles[3]).toBeCloseTo(0, 9)
  })

  it('超限时按比例整组缩放，力矩方向（各片比例）不变', () => {
    const maxDeflect = FALCON9_SPEC.gridFin.maxDeflect
    const torque = { x: 0, y: 40 * DEG, z: 10 * DEG }
    const angles = allocateGridFinAngles(torque, maxDeflect)
    const peak = Math.max(...angles.map((a) => Math.abs(a)))
    expect(peak).toBeCloseTo(maxDeflect, 9)

    // 缩放前后比例保持一致
    const raw: GridFinAngles = [torque.y, torque.z, -torque.y, -torque.z]
    const ratio01 = angles[0] / angles[1]
    const rawRatio01 = raw[0] / raw[1]
    expect(ratio01).toBeCloseTo(rawRatio01, 6)
  })

  it('未超限时原样返回', () => {
    const angles = allocateGridFinAngles({ x: 1 * DEG, y: 1 * DEG, z: 0 }, FALCON9_SPEC.gridFin.maxDeflect)
    expect(angles[0]).toBeCloseTo(2 * DEG, 9)
  })
})

describe('updateGridFin 展开比例', () => {
  it('deploy=true 时 deployRatio 从 0 线性增长到 1，耗时等于 deployDuration', () => {
    const dt = 0.01
    const steps = FALCON9_SPEC.gridFin.deployDuration / dt
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 0 }

    // 走到耗时一半：比例应接近 0.5，既非 0 也未提前到 1（证明是线性爬升而非阶跃）
    for (let i = 0; i < steps / 2; i++) s = updateGridFin(s, [0, 0, 0, 0], true, dt, FALCON9_SPEC)
    expect(s.deployRatio).toBeCloseTo(0.5, 6)

    for (let i = 0; i < steps / 2; i++) s = updateGridFin(s, [0, 0, 0, 0], true, dt, FALCON9_SPEC)
    expect(s.deployRatio).toBeCloseTo(1, 6)

    // 之后再走多几步，比例应恒定在 1（不会超调）
    for (let i = 0; i < 50; i++) s = updateGridFin(s, [0, 0, 0, 0], true, dt, FALCON9_SPEC)
    expect(s.deployRatio).toBe(1)
  })

  it('deploy=false 时 deployRatio 恒为 0', () => {
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 0 }
    for (let i = 0; i < 500; i++) s = updateGridFin(s, [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG], false, 0.05, FALCON9_SPEC)
    expect(s.deployRatio).toBe(0)
  })

  it('deploy 转为 false 后展开比例保持不回缩', () => {
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 0 }
    for (let i = 0; i < 100; i++) s = updateGridFin(s, [0, 0, 0, 0], true, 0.01, FALCON9_SPEC)
    const reached = s.deployRatio
    expect(reached).toBeGreaterThan(0)
    for (let i = 0; i < 100; i++) s = updateGridFin(s, [0, 0, 0, 0], false, 0.01, FALCON9_SPEC)
    expect(s.deployRatio).toBe(reached)
  })
})

describe('updateGridFin 速率限幅与偏转', () => {
  it('未展开完成（deployRatio < 1）时偏角不产生任何变化', () => {
    const current = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 0 }
    const dt = 0.01
    const next = updateGridFin(current, [FALCON9_SPEC.gridFin.maxDeflect, 0, 0, 0], true, dt, FALCON9_SPEC)
    // 这一步 deployRatio 刚从 0 起步，远未到 1，偏角应仍为 0
    expect(next.angles[0]).toBe(0)
  })

  it('展开完成后单步变化量不超过 rate * dt', () => {
    const current = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 1 }
    const dt = 0.01
    const next = updateGridFin(current, [FALCON9_SPEC.gridFin.maxDeflect, 0, 0, 0], true, dt, FALCON9_SPEC)
    expect(next.angles[0]).toBeGreaterThan(0)
    expect(next.angles[0]).toBeLessThanOrEqual(FALCON9_SPEC.gridFin.rate * dt + 1e-9)
  })

  it('偏角被钳制在 ±maxDeflect', () => {
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 1 }
    for (let i = 0; i < 500; i++) s = updateGridFin(s, [1, 1, 1, 1], true, 0.05, FALCON9_SPEC)
    expect(s.angles[0]).toBeCloseTo(FALCON9_SPEC.gridFin.maxDeflect, 6)
  })

  it('展开完成后偏角能追上指令值', () => {
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployRatio: 1 }
    for (let i = 0; i < 500; i++) s = updateGridFin(s, [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG], true, 0.05, FALCON9_SPEC)
    expect(s.angles[0]).toBeCloseTo(10 * DEG, 6)
  })

  it('原对象未被修改（纯函数）', () => {
    const current = { angles: [1 * DEG, 0, 0, 0] as GridFinAngles, deployRatio: 1 }
    const snapshot = { angles: [...current.angles], deployRatio: current.deployRatio }
    updateGridFin(current, [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG], true, 0.1, FALCON9_SPEC)
    expect(current).toEqual(snapshot)
  })
})
