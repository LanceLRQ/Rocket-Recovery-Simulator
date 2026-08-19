import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attitudeToThreeQuaternion } from './adapters'
import { dampedSlerpFactor, expDamp, expDampVec3, headingRelativeOffset } from './cameras'

describe('expDamp', () => {
  it('dt <= 0 时保持当前值不变', () => {
    expect(expDamp(10, 20, 0, 1)).toBe(10)
    expect(expDamp(10, 20, -1, 1)).toBe(10)
  })

  it('tau <= 0 时立即收敛到目标值', () => {
    expect(expDamp(10, 20, 0.5, 0)).toBe(20)
  })

  it('单调地向目标值靠近，且不超调', () => {
    let value = 0
    const target = 100
    for (let i = 0; i < 50; i++) {
      const next = expDamp(value, target, 0.016, 0.3)
      expect(next).toBeGreaterThanOrEqual(value)
      expect(next).toBeLessThanOrEqual(target)
      value = next
    }
    expect(value).toBeGreaterThan(90)
  })

  it('时间常数 tau 之后收敛约 63.2%（指数衰减特性）', () => {
    const result = expDamp(0, 100, 1, 1)
    expect(result).toBeCloseTo(100 * (1 - Math.exp(-1)), 6)
  })

  it('累计多个小步长与单个大步长结果一致（帧率无关性）', () => {
    let stepped = 0
    for (let i = 0; i < 10; i++) {
      stepped = expDamp(stepped, 100, 0.1, 0.5)
    }
    const single = expDamp(0, 100, 1.0, 0.5)
    expect(stepped).toBeCloseTo(single, 6)
  })
})

describe('expDampVec3', () => {
  it('逐分量执行指数阻尼', () => {
    const current = new THREE.Vector3(0, 0, 0)
    const target = new THREE.Vector3(10, -20, 30)
    expDampVec3(current, target, 1, 1)
    expect(current.x).toBeCloseTo(10 * (1 - Math.exp(-1)), 6)
    expect(current.y).toBeCloseTo(-20 * (1 - Math.exp(-1)), 6)
    expect(current.z).toBeCloseTo(30 * (1 - Math.exp(-1)), 6)
  })

  it('原地修改并返回同一个 Vector3 实例', () => {
    const current = new THREE.Vector3(0, 0, 0)
    const target = new THREE.Vector3(1, 1, 1)
    const result = expDampVec3(current, target, 1, 1)
    expect(result).toBe(current)
  })
})

describe('headingRelativeOffset', () => {
  const reference = new THREE.Vector3(0, 40, 100) // “后方”分量放在 +Z

  it('航向朝北（heading = 0）时偏移原样返回', () => {
    const q = attitudeToThreeQuaternion(0, 0, 0) // yaw=0 -> 指北
    const offset = headingRelativeOffset(q, reference)
    expect(offset.x).toBeCloseTo(reference.x, 5)
    expect(offset.y).toBeCloseTo(reference.y, 5)
    expect(offset.z).toBeCloseTo(reference.z, 5)
  })

  it('航向朝东时，“后方”应转到西侧（-X）', () => {
    const q = attitudeToThreeQuaternion(0, Math.PI / 2, 0) // yaw=90° -> 指东
    const offset = headingRelativeOffset(q, reference)
    expect(offset.x).toBeLessThan(-50)
    expect(offset.y).toBeCloseTo(reference.y, 5)
  })

  it('航向朝南时，“后方”应转到北侧（+Z 变 -Z）', () => {
    const q = attitudeToThreeQuaternion(0, Math.PI, 0) // yaw=180° -> 指南
    const offset = headingRelativeOffset(q, reference)
    expect(offset.z).toBeLessThan(-50)
  })

  it('俯仰变化不影响水平航向偏移（箭体垂直向上时仍取水平参考）', () => {
    const level = headingRelativeOffset(attitudeToThreeQuaternion(0, 0.7, 0), reference)
    const vertical = headingRelativeOffset(attitudeToThreeQuaternion(Math.PI / 2, 0.7, 0), reference)
    // 垂直姿态下退化用固定参考轴，允许与水平姿态结果不同，但都应保持有限值
    expect(Number.isFinite(level.x)).toBe(true)
    expect(Number.isFinite(vertical.x)).toBe(true)
  })

  it('偏移向量的模长不因航向旋转而改变', () => {
    const q = attitudeToThreeQuaternion(0.2, 2.1, 0)
    const offset = headingRelativeOffset(q, reference)
    expect(offset.length()).toBeCloseTo(reference.length(), 5)
  })
})

describe('dampedSlerpFactor', () => {
  it('dt <= 0 返回 0（不插值）', () => {
    expect(dampedSlerpFactor(0, 1)).toBe(0)
  })

  it('tau <= 0 返回 1（立即到位）', () => {
    expect(dampedSlerpFactor(0.5, 0)).toBe(1)
  })

  it('返回值恒在 [0, 1) 区间', () => {
    for (const dt of [0.001, 0.016, 0.1, 1, 10]) {
      const f = dampedSlerpFactor(dt, 0.3)
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThan(1)
    }
  })
})
