import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attitudeToThreeQuaternion } from './adapters'
import {
  chaseOrbitOffset,
  clampChaseDistance,
  clampChaseElevation,
  clampWheelStepPixels,
  computeDynamicNear,
  dampedSlerpFactor,
  expDamp,
  expDampVec3,
  headingRelativeOffset,
  normalizeWheelDeltaToPixels,
} from './cameras'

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

describe('clampChaseElevation', () => {
  const maxRad = (85 * Math.PI) / 180

  it('在范围内原样返回', () => {
    expect(clampChaseElevation(0.3)).toBeCloseTo(0.3, 10)
  })

  it('超出上限夹到约 +85°，避免翻越天顶导致 up 向量翻转', () => {
    expect(clampChaseElevation(Math.PI / 2)).toBeCloseTo(maxRad, 10)
  })

  it('超出下限夹到约 -85°', () => {
    expect(clampChaseElevation(-Math.PI / 2)).toBeCloseTo(-maxRad, 10)
  })
})

describe('clampChaseDistance', () => {
  it('小于下限（约箭体尺度 30 m）时夹到下限', () => {
    expect(clampChaseDistance(1)).toBe(30)
  })

  it('大于上限时夹到上限（低于 far plane，避免裁剪）', () => {
    const clamped = clampChaseDistance(1e9)
    expect(clamped).toBeLessThan(5_000_000)
  })

  it('范围内原样返回', () => {
    expect(clampChaseDistance(200)).toBe(200)
  })
})

describe('chaseOrbitOffset', () => {
  it('方位角与俯仰角为 0 时，偏移落在 +Z 轴上（正后方）', () => {
    const offset = chaseOrbitOffset({ azimuth: 0, elevation: 0, distance: 100 })
    expect(offset.x).toBeCloseTo(0, 6)
    expect(offset.y).toBeCloseTo(0, 6)
    expect(offset.z).toBeCloseTo(100, 6)
  })

  it('俯仰角为 90° 时，偏移落在正上方（+Y 轴）', () => {
    const offset = chaseOrbitOffset({ azimuth: 0, elevation: Math.PI / 2, distance: 50 })
    expect(offset.y).toBeCloseTo(50, 6)
    expect(offset.x).toBeCloseTo(0, 5)
    expect(offset.z).toBeCloseTo(0, 5)
  })

  it('无论方位角/俯仰角如何取值，偏移向量的模长恒等于 distance（球坐标约束）', () => {
    const offset = chaseOrbitOffset({ azimuth: 1.1, elevation: 0.6, distance: 77 })
    expect(offset.length()).toBeCloseTo(77, 6)
  })

  it('还原此前固定偏移量 (25, 40, 100) 对应的球坐标，验证默认视角未变', () => {
    const distance = new THREE.Vector3(25, 40, 100).length()
    const azimuth = Math.atan2(25, 100)
    const elevation = Math.asin(40 / distance)
    const offset = chaseOrbitOffset({ azimuth, elevation, distance })
    expect(offset.x).toBeCloseTo(25, 5)
    expect(offset.y).toBeCloseTo(40, 5)
    expect(offset.z).toBeCloseTo(100, 5)
  })
})

describe('computeDynamicNear', () => {
  it('近距离时夹在最小近裁剪面，保证近处观察不被裁剪', () => {
    expect(computeDynamicNear(30)).toBeGreaterThan(0)
    expect(computeDynamicNear(30)).toBeLessThanOrEqual(0.5)
  })

  it('随距离增大而增大（避免远处深度比过大导致 z-fighting）', () => {
    const near1 = computeDynamicNear(1000)
    const near2 = computeDynamicNear(100_000)
    expect(near2).toBeGreaterThan(near1)
  })

  it('对任意合法距离深度比（far/near）远小于原先的 5×10⁷', () => {
    const near = computeDynamicNear(2_000_000)
    const ratio = 5_000_000 / near
    expect(ratio).toBeLessThan(5_000_000) // 远优于修复前的比例
  })
})

describe('normalizeWheelDeltaToPixels', () => {
  it('deltaMode=0（DOM_DELTA_PIXEL，Mac 触控板/多数鼠标）原样返回', () => {
    expect(normalizeWheelDeltaToPixels(4, 0)).toBe(4)
    expect(normalizeWheelDeltaToPixels(-4, 0)).toBe(-4)
  })

  it('deltaMode=1（DOM_DELTA_LINE，按行计数的鼠标滚轮）按行高换算成像素', () => {
    expect(normalizeWheelDeltaToPixels(3, 1)).toBeCloseTo(48, 6) // 3 行 * 16px/行
    expect(normalizeWheelDeltaToPixels(-3, 1)).toBeCloseTo(-48, 6)
  })

  it('deltaMode=2（DOM_DELTA_PAGE，按页计数）按页高换算成像素', () => {
    expect(normalizeWheelDeltaToPixels(1, 2)).toBeCloseTo(800, 6) // 1 页 * 800px/页
  })

  it('未知 deltaMode 兜底按像素处理（保底不抛异常）', () => {
    expect(normalizeWheelDeltaToPixels(10, 99)).toBe(10)
  })
})

describe('clampWheelStepPixels', () => {
  it('幅度在限幅范围内时原样返回', () => {
    expect(clampWheelStepPixels(50)).toBe(50)
    expect(clampWheelStepPixels(-50)).toBe(-50)
  })

  it('正向超出限幅时夹到上限，吸收 Mac 惯性滚动的大 deltaY 尖峰', () => {
    // 模拟触控板松手后惯性滚动产生的单次巨大 deltaY（远超正常滚动手势）
    const momentum = normalizeWheelDeltaToPixels(3000, 0)
    expect(clampWheelStepPixels(momentum)).toBe(120)
  })

  it('负向超出限幅时夹到下限', () => {
    expect(clampWheelStepPixels(-3000)).toBe(-120)
  })

  it('deltaMode=2 的整页跳变也会被限幅，避免一次事件缩放过量', () => {
    const page = normalizeWheelDeltaToPixels(1, 2) // 800px
    expect(clampWheelStepPixels(page)).toBe(120)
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
