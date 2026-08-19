import { describe, it, expect } from 'vitest'
import { DEG } from '@/core/math'
import { FALCON9 } from './falcon9'
import { createGridFinState, allocateGridFinAngles, updateGridFin, type GridFinAngles } from './gridfin'

describe('createGridFinState', () => {
  it('初始状态四片归零、未展开', () => {
    expect(createGridFinState()).toEqual({ angles: [0, 0, 0, 0], deployed: false })
  })
})

describe('三轴力矩分配', () => {
  it('纯滚转力矩四片同向偏转相同角度', () => {
    const angles = allocateGridFinAngles({ x: 5 * DEG, y: 0, z: 0 })
    expect(angles[0]).toBeCloseTo(5 * DEG, 9)
    expect(angles[1]).toBeCloseTo(5 * DEG, 9)
    expect(angles[2]).toBeCloseTo(5 * DEG, 9)
    expect(angles[3]).toBeCloseTo(5 * DEG, 9)
  })

  it('纯俯仰力矩：1、3 片反号，2、4 片为零', () => {
    const angles = allocateGridFinAngles({ x: 0, y: 5 * DEG, z: 0 })
    expect(angles[0]).toBeCloseTo(5 * DEG, 9)
    expect(angles[2]).toBeCloseTo(-5 * DEG, 9)
    expect(angles[1]).toBeCloseTo(0, 9)
    expect(angles[3]).toBeCloseTo(0, 9)
  })

  it('超限时按比例整组缩放，力矩方向（各片比例）不变', () => {
    const maxDeflect = FALCON9.gridFin.maxDeflect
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
    const angles = allocateGridFinAngles({ x: 1 * DEG, y: 1 * DEG, z: 0 })
    expect(angles[0]).toBeCloseTo(2 * DEG, 9)
  })
})

describe('updateGridFin 速率限幅与展开', () => {
  it('已展开状态下单步变化量不超过 rate * dt', () => {
    const current = { angles: [0, 0, 0, 0] as GridFinAngles, deployed: true }
    const dt = 0.01
    const next = updateGridFin(current, [FALCON9.gridFin.maxDeflect, 0, 0, 0], dt)
    expect(next.angles[0]).toBeLessThanOrEqual(FALCON9.gridFin.rate * dt + 1e-9)
  })

  it('偏角被钳制在 ±maxDeflect', () => {
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployed: true }
    for (let i = 0; i < 500; i++) s = updateGridFin(s, [1, 1, 1, 1], 0.05)
    expect(s.angles[0]).toBeCloseTo(FALCON9.gridFin.maxDeflect, 6)
  })

  it('展开过程中速率低于正常工作速率', () => {
    const current = { angles: [0, 0, 0, 0] as GridFinAngles, deployed: false }
    const dt = 0.01
    const next = updateGridFin(current, [FALCON9.gridFin.maxDeflect, 0, 0, 0], dt)
    const deployRate = FALCON9.gridFin.maxDeflect / FALCON9.gridFin.deployDuration
    expect(next.angles[0]).toBeCloseTo(deployRate * dt, 9)
    expect(next.angles[0]).toBeLessThan(FALCON9.gridFin.rate * dt)
  })

  it('偏角追上指令值后判定为已展开', () => {
    let s = { angles: [0, 0, 0, 0] as GridFinAngles, deployed: false }
    for (let i = 0; i < 500; i++) s = updateGridFin(s, [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG], 0.05)
    expect(s.deployed).toBe(true)
  })

  it('原对象未被修改（纯函数）', () => {
    const current = { angles: [1 * DEG, 0, 0, 0] as GridFinAngles, deployed: true }
    const snapshot = { angles: [...current.angles], deployed: current.deployed }
    updateGridFin(current, [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG], 0.1)
    expect(current).toEqual(snapshot)
  })
})
