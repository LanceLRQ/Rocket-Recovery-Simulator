import { describe, expect, it } from 'vitest'
import {
  preciseGeodeticOffsetEnu,
  attitudeToThreeQuaternion,
  enuToThreeVector3,
  quatToThree,
  threeToEnuVector3,
  threeToQuat,
  threeToVec3,
  vec3ToThree,
} from './adapters'
import { EARTH, SITES } from '@/core/constants'
import * as THREE from 'three'

describe('vec3ToThree / threeToVec3', () => {
  it('往返转换保持分量不变', () => {
    const v = { x: 1.5, y: -2.25, z: 3 }
    const three = vec3ToThree(v)
    expect(three.x).toBe(v.x)
    expect(three.y).toBe(v.y)
    expect(three.z).toBe(v.z)
    expect(threeToVec3(three)).toEqual(v)
  })
})

describe('quatToThree / threeToQuat', () => {
  it('标量在前 <-> (x,y,z,w) 顺序转换正确', () => {
    const q = { w: 0.5, x: 0.5, y: 0.5, z: 0.5 }
    const three = quatToThree(q)
    expect(three.x).toBe(0.5)
    expect(three.y).toBe(0.5)
    expect(three.z).toBe(0.5)
    expect(three.w).toBe(0.5)
    expect(threeToQuat(three)).toEqual(q)
  })
})

describe('enuToThreeVector3 / threeToEnuVector3', () => {
  it('East 分量映射到 three X 轴', () => {
    const v = enuToThreeVector3({ x: 10, y: 0, z: 0 })
    expect(v.x).toBeCloseTo(10)
    expect(v.y).toBeCloseTo(0)
    expect(v.z).toBeCloseTo(0)
  })

  it('Up 分量映射到 three Y 轴', () => {
    const v = enuToThreeVector3({ x: 0, y: 0, z: 10 })
    expect(v.x).toBeCloseTo(0)
    expect(v.y).toBeCloseTo(10)
    expect(v.z).toBeCloseTo(0)
  })

  it('North 分量映射到 three 负 Z 轴（保证右手系）', () => {
    const v = enuToThreeVector3({ x: 0, y: 10, z: 0 })
    expect(v.x).toBeCloseTo(0)
    expect(v.y).toBeCloseTo(0)
    expect(v.z).toBeCloseTo(-10)
  })

  it('往返转换恢复原始 ENU 分量', () => {
    const enu = { x: 12.3, y: -45.6, z: 78.9 }
    const roundTrip = threeToEnuVector3(enuToThreeVector3(enu))
    expect(roundTrip.x).toBeCloseTo(enu.x)
    expect(roundTrip.y).toBeCloseTo(enu.y)
    expect(roundTrip.z).toBeCloseTo(enu.z)
  })
})

describe('attitudeToThreeQuaternion', () => {
  it('pitch = 90°（垂直向上）时机头指向 three +Y', () => {
    const q = attitudeToThreeQuaternion(Math.PI / 2, 0, 0)
    const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(nose.x).toBeCloseTo(0, 5)
    expect(nose.y).toBeCloseTo(1, 5)
    expect(nose.z).toBeCloseTo(0, 5)
  })

  it('pitch = 0、yaw = 0（水平指北）时机头指向 three -Z', () => {
    const q = attitudeToThreeQuaternion(0, 0, 0)
    const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(nose.x).toBeCloseTo(0, 5)
    expect(nose.y).toBeCloseTo(0, 5)
    expect(nose.z).toBeCloseTo(-1, 5)
  })

  it('pitch = 0、yaw = 90°（水平指东）时机头指向 three +X', () => {
    const q = attitudeToThreeQuaternion(0, Math.PI / 2, 0)
    const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(nose.x).toBeCloseTo(1, 5)
    expect(nose.y).toBeCloseTo(0, 5)
    expect(nose.z).toBeCloseTo(0, 5)
  })

  it('roll 不改变机头指向，只旋转横截面基向量', () => {
    const q0 = attitudeToThreeQuaternion(Math.PI / 4, 0.3, 0)
    const q1 = attitudeToThreeQuaternion(Math.PI / 4, 0.3, Math.PI / 3)
    const nose0 = new THREE.Vector3(0, 1, 0).applyQuaternion(q0)
    const nose1 = new THREE.Vector3(0, 1, 0).applyQuaternion(q1)
    expect(nose0.x).toBeCloseTo(nose1.x, 5)
    expect(nose0.y).toBeCloseTo(nose1.y, 5)
    expect(nose0.z).toBeCloseTo(nose1.z, 5)

    const lateral0 = new THREE.Vector3(1, 0, 0).applyQuaternion(q0)
    const lateral1 = new THREE.Vector3(1, 0, 0).applyQuaternion(q1)
    expect(lateral0.dot(lateral1)).toBeLessThan(0.99)
  })

  it('返回单位四元数', () => {
    const q = attitudeToThreeQuaternion(0.4, 1.2, -0.7)
    const len = Math.hypot(q.x, q.y, q.z, q.w)
    expect(len).toBeCloseTo(1, 5)
  })
})

describe('preciseGeodeticOffsetEnu', () => {
  it('相同坐标返回零偏移（含 up）', () => {
    const site = { latitude: 28.6, longitude: -80.6, elevation: 0 }
    const offset = preciseGeodeticOffsetEnu(site, site, 6_378_137, 6_356_752.314_245)
    expect(offset.east).toBeCloseTo(0)
    expect(offset.north).toBeCloseTo(0)
    expect(offset.up).toBeCloseTo(0)
  })

  it('纬度差 1° 对应约 111.3 km 的北向偏移', () => {
    const from = { latitude: 28.6, longitude: -80.6, elevation: 0 }
    const to = { latitude: 29.6, longitude: -80.6, elevation: 0 }
    const offset = preciseGeodeticOffsetEnu(from, to, 6_378_137, 6_356_752.314_245)
    expect(offset.north).toBeGreaterThan(110_000)
    expect(offset.north).toBeLessThan(112_500)
    expect(offset.east).toBeCloseTo(0, 3)
  })

  it('经度差在纬向收窄，随 cos(纬度) 衰减', () => {
    const from = { latitude: 60, longitude: 0, elevation: 0 }
    const to = { latitude: 60, longitude: 1, elevation: 0 }
    const offset = preciseGeodeticOffsetEnu(from, to, 6_378_137, 6_356_752.314_245)
    // cos(60°) = 0.5，东向偏移应明显小于赤道处的 ~111.3 km
    expect(offset.east).toBeGreaterThan(50_000)
    expect(offset.east).toBeLessThan(60_000)
  })

  /**
   * 回归：LC-39A → LZ-1（RTLS 尺度，~15 km）的三分量精确值。
   *
   * 数字由 ECEF 差分公式独立算出（未复用 preciseGeodeticOffsetEnu 之外的任何
   * 生产代码），容差 ±5 m 足以锁死实现（换成旧的等距圆柱近似在这个尺度上偏
   * 差不到 1 m，不会误触发）。
   */
  it('LC-39A → LZ-1 的精确 ENU 偏移', () => {
    const offset = preciseGeodeticOffsetEnu(
      SITES.launchPad,
      SITES.landingZone,
      EARTH.equatorialRadius,
      EARTH.polarRadius,
    )
    expect(offset.east).toBeCloseTo(5_864, -1)
    expect(offset.north).toBeCloseTo(-13_581, -1)
    expect(offset.up).toBeCloseTo(-17.2, 0)
    expect(Math.hypot(offset.east, offset.north)).toBeCloseTo(14_793, -1)
  })

  /**
   * 回归：这是这次要修的核心缺陷——LC-39A → 已解算驳船站点（ASDS 尺度，
   * ~580 km）的精确 ENU 偏移。等距圆柱近似（原 `approxGeodeticOffsetEnu`）
   * 在这个距离上北向分量偏差达 14.2 km（见 preciseGeodeticOffsetEnu 的注释），
   * 这条测试锁死精确解的三分量，任何退回近似公式的改动都会在这里差出
   * 公里级，而不是这条测试容差（±50 m）能放过的量。
   *
   * 期望值同样是用 ECEF 差分公式独立算出，不经由 world.ts 的任何函数。
   *
   * ⚠️ **这三个数跟着 `SITES.droneShipSolved` 走**，而那是个可重解的常量（改
   * 质量/推力/增益/风扰后要重新解算），不是物理常数。它一动这条就会红，红的
   * 原因是期望值过期而不是坐标变换错了——判断方法：偏差是米级（站点挪了）
   * 还是公里级（真退回了等距圆柱近似）。重解之后必须**用 ECEF 差分公式独立
   * 重算**这三个数，不能拿 `preciseGeodeticOffsetEnu` 的输出回填，否则这条
   * 测试就变成用实现验自己、失去意义。
   *
   * 上一次重算：E55 压紧装置修正后驳船东移 769 m，三分量随之更新
   * （旧值 −578_276 / 41_669 / −26_383）。
   */
  it('LC-39A → 已解算驳船站点的精确 ENU 偏移（ASDS 尺度，~580 km）', () => {
    const offset = preciseGeodeticOffsetEnu(
      SITES.droneShipSolved,
      SITES.launchPad,
      EARTH.equatorialRadius,
      EARTH.polarRadius,
    )
    expect(offset.east).toBeCloseTo(-579_045, -2)
    expect(offset.north).toBeCloseTo(41_734, -2)
    expect(offset.up).toBeCloseTo(-26_453, -1)
  })
})
