import { describe, it, expect } from 'vitest'
import {
  earthRotationAngle,
  createSpheroidFrames,
  altitudeOf,
  localUp,
  siteEciPosition,
  siteEciVelocity,
  eciToEnu,
  enuToEci,
  eciVectorToEnu,
  enuVectorToEci,
  airRelativeVelocity,
  groundRange,
} from './frames'
import { EARTH_BODY, MOON_BODY, MARS_BODY } from '@/core/bodies'
import { V } from '@/core/math'
import { EARTH, SITES } from '@/core/constants'
import type { GeodeticSite, Vec3 } from '@/types'

const EQUATOR_SITE: GeodeticSite = { name: 'EQ', latitude: 0, longitude: 0, elevation: 0 }

function expectClose(a: number, b: number, tol: number) {
  expect(Math.abs(a - b)).toBeLessThan(tol)
}

describe('earthRotationAngle', () => {
  it('t=0 时为 0', () => {
    expect(earthRotationAngle(0)).toBe(0)
  })

  it('等于 ω·t，随 t 单调增大', () => {
    expect(earthRotationAngle(100)).toBeCloseTo(EARTH.rotationRate * 100, 12)
    expect(earthRotationAngle(200)).toBeGreaterThan(earthRotationAngle(100))
  })
})

describe('altitudeOf', () => {
  it('赤道海平面点（r = 赤道半径）给出高度 0', () => {
    const r = V.create(EARTH.equatorialRadius, 0, 0)
    expectClose(altitudeOf(r), 0, 1e-3)
  })

  it('极点海平面点（r = 极半径）给出高度 0', () => {
    const r = V.create(0, 0, EARTH.polarRadius)
    expectClose(altitudeOf(r), 0, 1)
  })

  it('沿赤道径向外推 10 km 给出高度约 10 km', () => {
    const r = V.create(EARTH.equatorialRadius + 10_000, 0, 0)
    expectClose(altitudeOf(r), 10_000, 1)
  })

  it('发射场站点的 ECI 位置换算回海拔，约等于站点海拔（3 m）', () => {
    const rEci = siteEciPosition(SITES.launchPad, 0)
    expectClose(altitudeOf(rEci), SITES.launchPad.elevation, 0.5)
  })
})

describe('localUp', () => {
  it('是单位矢量', () => {
    const r = V.create(EARTH.equatorialRadius + 5000, 1_000_000, 2_000_000)
    const up = localUp(r)
    expect(V.length(up)).toBeCloseTo(1, 9)
  })

  it('赤道上 up 与位置矢量方向一致（球对称退化情形）', () => {
    const r = V.create(EARTH.equatorialRadius + 1000, 0, 0)
    const up = localUp(r)
    expectClose(up.x, 1, 1e-6)
    expectClose(up.y, 0, 1e-6)
    expectClose(up.z, 0, 1e-6)
  })
})

describe('siteEciPosition / siteEciVelocity', () => {
  it('t=0 时站点 ECI 位置等于其 ECEF 构造（无旋转）', () => {
    const rAtZero = siteEciPosition(SITES.launchPad, 0)
    const rLater = siteEciPosition(SITES.launchPad, 1000)
    // 位置模长（到地心距离）不因自转改变
    expect(V.length(rLater)).toBeCloseTo(V.length(rAtZero), 6)
  })

  it('赤道站点的自转牵连速度约 465 m/s', () => {
    const v = siteEciVelocity(EQUATOR_SITE, 0)
    expectClose(V.length(v), 465.1, 1)
  })

  it('自转牵连速度与位置矢量垂直（切向运动）', () => {
    const t = 1234
    const r = siteEciPosition(SITES.launchPad, t)
    const v = siteEciVelocity(SITES.launchPad, t)
    expect(V.dot(r, v)).toBeCloseTo(0, 3)
  })
})

describe('ENU ↔ ECI 变换自洽性', () => {
  const samplePoints: Vec3[] = [
    V.create(EARTH.equatorialRadius + 100_000, 500_000, 300_000),
    V.create(EARTH.equatorialRadius - 2_000_000, -1_500_000, 4_000_000),
    V.create(6_800_000, 0, 1_000_000),
  ]
  const sampleTimes = [0, 137.5, 480]

  it('eciToEnu 与 enuToEci 互为逆变换，往返误差 < 1e-6 m', () => {
    for (const t of sampleTimes) {
      for (const p of samplePoints) {
        const enu = eciToEnu(p, SITES.launchPad, t)
        const back = enuToEci(enu, SITES.launchPad, t)
        expect(V.distance(p, back)).toBeLessThan(1e-6)
      }
    }
  })

  it('eciVectorToEnu 与 enuVectorToEci 互为逆变换（纯方向）', () => {
    const vectors: Vec3[] = [V.create(100, 200, 300), V.create(-465, 0, 12), V.create(0, 0, 0)]
    for (const t of sampleTimes) {
      for (const v of vectors) {
        const enu = eciVectorToEnu(v, SITES.launchPad, t)
        const back = enuVectorToEci(enu, SITES.launchPad, t)
        expect(V.distance(v, back)).toBeLessThan(1e-6)
      }
    }
  })

  it('站点在自身 ENU 中位置为原点', () => {
    for (const t of sampleTimes) {
      const rSite = siteEciPosition(SITES.launchPad, t)
      const enu = eciToEnu(rSite, SITES.launchPad, t)
      expect(V.length(enu)).toBeLessThan(1e-6)
    }
  })

  it('ENU z 轴（Up）分量对应海拔差', () => {
    const site = SITES.launchPad
    const t = 0
    const above = V.add(siteEciPosition(site, t), V.scale(localUp(siteEciPosition(site, t)), 1000))
    const enu = eciToEnu(above, site, t)
    expectClose(enu.z, 1000, 1)
    expectClose(enu.x, 0, 1)
    expectClose(enu.y, 0, 1)
  })
})

describe('airRelativeVelocity', () => {
  it('随地球共转的物体（无风）相对气流速度为 0', () => {
    const r = V.create(EARTH.equatorialRadius, 0, 0)
    const v = V.cross(V.create(0, 0, EARTH.rotationRate), r)
    const rel = airRelativeVelocity(r, v, V.zero())
    expect(V.length(rel)).toBeLessThan(1e-6)
  })

  it('扣除风速：静止大气中顺风参照系相对速度为 0', () => {
    const r = V.create(EARTH.equatorialRadius, 0, 0)
    const wind = V.create(20, 0, 0)
    const v = V.add(V.cross(V.create(0, 0, EARTH.rotationRate), r), wind)
    const rel = airRelativeVelocity(r, v, wind)
    expect(V.length(rel)).toBeLessThan(1e-6)
  })
})

describe('groundRange', () => {
  it('同一点距离为 0', () => {
    const r = siteEciPosition(SITES.launchPad, 0)
    expect(groundRange(r, r)).toBeCloseTo(0, 6)
  })

  it('发射场到 LZ-1 的地表距离与独立 haversine 参考值一致（数量级校验，见报告"契约问题"）', () => {
    // SITES.landingZone 的经纬度实际对应约 14.8 km，与 constants.ts 注释标注的
    // "~9 km" 不符——这里只验证 groundRange 本身的正确性（与独立 haversine 公式
    // 比对），不对常数表的数值背书。
    const a = siteEciPosition(SITES.launchPad, 0)
    const b = siteEciPosition(SITES.landingZone, 0)
    const range = groundRange(a, b)

    const toRad = (d: number) => (d * Math.PI) / 180
    const lat1 = toRad(SITES.launchPad.latitude)
    const lat2 = toRad(SITES.landingZone.latitude)
    const dLat = lat2 - lat1
    const dLon = toRad(SITES.landingZone.longitude - SITES.launchPad.longitude)
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
    const haversineRange = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)) * 6_371_008.8

    expect(Math.abs(range - haversineRange) / haversineRange).toBeLessThan(0.01)
  })

  it('对共同旋转（相同 t）的两点，结果与 t 无关', () => {
    const a0 = siteEciPosition(SITES.launchPad, 0)
    const b0 = siteEciPosition(SITES.droneShip, 0)
    const a1 = siteEciPosition(SITES.launchPad, 999)
    const b1 = siteEciPosition(SITES.droneShip, 999)
    expect(groundRange(a1, b1)).toBeCloseTo(groundRange(a0, b0), 3)
  })
})

it('地球工厂的十一项变换与原入口逐位一致', () => {
  const frames = createSpheroidFrames(EARTH_BODY)
  const site = SITES.launchPad
  const t = 117.25
  const r = V.create(3_200_100, -4_801_000, 2_673_000)
  const v = V.create(-100, 150, 241)
  const wind = V.create(10, 1, 3)
  expect(frames.rotationAngle(t)).toBe(earthRotationAngle(t))
  expect(frames.altitudeOf(r)).toBe(altitudeOf(r))
  expect(frames.localUp(r)).toEqual(localUp(r))
  expect(frames.siteEciPosition(site, t)).toEqual(siteEciPosition(site, t))
  expect(frames.siteEciVelocity(site, t)).toEqual(siteEciVelocity(site, t))
  expect(frames.eciToEnu(r, site, t)).toEqual(eciToEnu(r, site, t))
  expect(frames.enuToEci(v, site, t)).toEqual(enuToEci(v, site, t))
  expect(frames.eciVectorToEnu(v, site, t)).toEqual(eciVectorToEnu(v, site, t))
  expect(frames.enuVectorToEci(v, site, t)).toEqual(enuVectorToEci(v, site, t))
  expect(frames.airRelativeVelocity(r, v, wind)).toEqual(airRelativeVelocity(r, v, wind))
  expect(frames.groundRange(r, v)).toBe(groundRange(r, v))
})

it.each([MOON_BODY, MARS_BODY])('$id 的站点随天体自转，位置与方向变换可逆', body => {
  const f = createSpheroidFrames(body)
  const site = SITES.launchPad
  const t = 2031
  expect(f.siteEciPosition(EQUATOR_SITE, 0).x).toBe(body.equatorialRadius)
  expect(f.altitudeOf(V.create(0, 0, body.polarRadius + 8))).toBe(8)
  expect(f.rotationAngle(t)).toBe(body.rotationRate * t)
  const r = f.siteEciPosition(site, t)
  expect(f.altitudeOf(r)).toBeCloseTo(site.elevation, 6)
  expect(V.distance(f.localUp(r), f.enuVectorToEci(V.create(0, 0, 1), site, t))).toBeLessThan(1e-12)
  expect(V.length(f.airRelativeVelocity(r, f.siteEciVelocity(site, t), V.zero()))).toBe(0)
  const enu = V.create(-127, 463, 928)
  expect(V.distance(f.eciToEnu(f.enuToEci(enu, site, t), site, t), enu)).toBeLessThan(1e-6)
  expect(V.distance(f.eciVectorToEnu(f.enuVectorToEci(enu, site, t), site, t), enu)).toBeLessThan(1e-9)
})
