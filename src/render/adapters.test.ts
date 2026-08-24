import { describe, expect, it } from 'vitest'
import {
  approxGeodeticOffsetEnu,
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

describe('approxGeodeticOffsetEnu', () => {
  it('相同坐标返回零偏移', () => {
    const site = { latitude: 28.6, longitude: -80.6 }
    const offset = approxGeodeticOffsetEnu(site, site, 6_378_137, 6_356_752.314_245)
    expect(offset.east).toBeCloseTo(0)
    expect(offset.north).toBeCloseTo(0)
  })

  it('纬度差 1° 对应约 111.3 km 的北向偏移', () => {
    const from = { latitude: 28.6, longitude: -80.6 }
    const to = { latitude: 29.6, longitude: -80.6 }
    const offset = approxGeodeticOffsetEnu(from, to, 6_378_137, 6_356_752.314_245)
    expect(offset.north).toBeGreaterThan(110_000)
    expect(offset.north).toBeLessThan(112_500)
    expect(offset.east).toBeCloseTo(0, 3)
  })

  it('经度差在纬向收窄，随 cos(纬度) 衰减', () => {
    const from = { latitude: 60, longitude: 0 }
    const to = { latitude: 60, longitude: 1 }
    const offset = approxGeodeticOffsetEnu(from, to, 6_378_137, 6_356_752.314_245)
    // cos(60°) = 0.5，东向偏移应明显小于赤道处的 ~111.3 km
    expect(offset.east).toBeGreaterThan(50_000)
    expect(offset.east).toBeLessThan(60_000)
  })

  /**
   * 回归：北向分量必须用**子午线曲率半径** M(φ)，不是赤道半径 a。
   *
   * M(φ) = a(1−e²)/(1−e²sin²φ)^1.5，在 28.6°N 处约 6,350.0 km，比 a=6,378.1 km
   * 小 0.44%。LC-39A→LZ-1 北向跨度 13.58 km，误差摊上去就是 60 m——发射场建筑
   * 群按发射台坐标布置，错 60 m 意味着火箭站在建筑外的空地上。
   *
   * 容差 ±5 m：足以锁死「用了 M 而不是 a」（两者相差 60 m，是容差的 12 倍），
   * 又不会因将来换 WGS-84 常数的末位精度而误报。
   */
  it('LC-39A → LZ-1 的北向分量按子午线曲率半径计算', () => {
    const offset = approxGeodeticOffsetEnu(
      SITES.launchPad,
      SITES.landingZone,
      EARTH.equatorialRadius,
      EARTH.polarRadius,
    )
    expect(offset.north).toBeCloseTo(-13_583, -1)
    expect(offset.east).toBeCloseTo(5_857, -1)
    // 站间距离应落在文档记载的「约 14.8 km」上（旧实现给出 14.85 km）
    expect(Math.hypot(offset.east, offset.north)).toBeCloseTo(14_791, -1)
  })
})
