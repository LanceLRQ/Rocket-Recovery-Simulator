import { describe, it, expect } from 'vitest'
import { groundEnuZ } from './world'

describe('groundEnuZ', () => {
  it('目标点自身（d=0，海拔与目标点相同）恒为 0——ENU 原点锚定在目标点地表', () => {
    expect(groundEnuZ(0, 3, 3)).toBeCloseTo(0, 9)
    expect(groundEnuZ(0, 0, 0)).toBeCloseTo(0, 9)
  })

  it('RTLS：发射场距着陆区 14.85 km，曲率下沉约 17.28 m [派工契约 §0 实测]', () => {
    // LC-39A 海拔 3 m，LZ-1（RTLS 目标）海拔 3 m
    const z = groundEnuZ(14_850, 3, 3)
    expect(z).toBeCloseTo(-17.28, 1)
  })

  it('ASDS：发射场距驳船 403 km，曲率下沉约 12.7 km [派工契约 §0 实测]', () => {
    // LC-39A 海拔 3 m，驳船（ASDS 目标）海拔 0 m
    const z = groundEnuZ(403_000, 3, 0)
    expect(z).toBeCloseTo(-12_727.5, -2)
  })

  it('目标点与地标海拔不同、距离为 0 时，退化为纯海拔差', () => {
    expect(groundEnuZ(0, 5, 2)).toBeCloseTo(3, 9)
  })

  it('曲率下沉随距离单调递增（幅值），保证越远地形沉得越深', () => {
    const near = groundEnuZ(1_000, 3, 3)
    const far = groundEnuZ(10_000, 3, 3)
    expect(far).toBeLessThan(near)
  })
})
