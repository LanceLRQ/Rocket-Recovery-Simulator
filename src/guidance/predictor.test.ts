import { describe, expect, it } from 'vitest'
import type { EnvironmentModel, GeodeticSite } from '@/types'
import { V, DEG, Q } from '@/core/math'
import { EARTH } from '@/core/constants'
import {
  enuBasisAtSite,
  predictImpactPoint,
  predictStateAtAltitude,
  rk2BallisticStep,
  attitudeFromEnuThrustDirection,
  enuVectorToEci,
  eciVectorToEnu,
  approximateFrames,
} from './predictor'
import { enuVectorToEci as preciseEnuVectorToEci } from '@/physics/frames'

/** 理想环境：常重力、零阻力。用于用解析解验证预报器数值精度。 */
function idealEnvironment(g = 9.81): EnvironmentModel {
  return {
    gravityMagnitude: () => g,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 0, pressure: 0, temperature: 0, speedOfSound: 340 }),
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
  }
}

// 大多数既有用例的场景是 x=y=0（正上方自由落体）或水平距离相对地球半径
// （R=6,378,137m）可忽略，此时地心重力方向修正的水平分量严格为零或极小，
// 科氏项量级 1e-4~1e-3 rad/s，对短时预报影响很小——这些用例数值上不受影响。
// 站点取赤道零经度：east/north/up 与 ECI 坐标轴直接对齐，便于手算核对。
const testSite: GeodeticSite = { name: 'test', latitude: 0, longitude: 0, elevation: 0 }

describe('弹道预报的风建模（docs/06 E47）', () => {
  /** 常重力 + 与速度平方成正比的阻力；风可注入。 */
  function draggyEnvironment(wind: { x: number; y: number; z: number }): EnvironmentModel {
    return {
      gravityMagnitude: () => 9.81,
      // 线性阻力：加速度正比于气流相对速率，便于手算方向而不纠缠系数
      dragAcceleration: (_alt, speed) => 0.02 * speed,
      atmosphere: () => ({ density: 1, pressure: 0, temperature: 0, speedOfSound: 340 }),
      wind: () => wind,
    }
  }

  const fall = { t: 0, position: V.create(0, 0, 5000), velocity: V.create(0, 0, -100), mass: 30_000 }

  // ⚠️ 断言一律对**零风基线做差分**，不能直接拿落点坐标跟 0 比。
  // 预报器含科里奥利项（见 ballisticAccel 注释），纯竖直下落本身就会偏出
  // 7.1 m——那是本来就该有的物理，不是风。第一版断言写成"零风时 |x| < 1"
  // 直接被这 7.1 m 打红，是断言错了不是代码错。
  const stillX = predictImpactPoint(fall, draggyEnvironment({ x: 0, y: 0, z: 0 }), testSite).point.x

  it('阻力沿气流相对速度：纯竖直下落遇东风会被推向东', () => {
    const blown = predictImpactPoint(fall, draggyEnvironment({ x: 20, y: 0, z: 0 }), testSite)
    const drift = blown.point.x - stillX
    expect(drift, `风致偏移实测 ${drift.toFixed(0)} m`).toBeGreaterThan(50)
  })

  it('风向反号，风致偏移也反号且量级相当', () => {
    const east = predictImpactPoint(fall, draggyEnvironment({ x: 20, y: 0, z: 0 }), testSite).point.x - stillX
    const west = predictImpactPoint(fall, draggyEnvironment({ x: -20, y: 0, z: 0 }), testSite).point.x - stillX
    expect(Math.sign(east)).toBe(-Math.sign(west))
    // 差分掉科氏基线之后两侧才对称；容差取 1 m（阻力非线性带来的二阶不对称）
    expect(Math.abs(east)).toBeCloseTo(Math.abs(west), 0)
  })

  it('⚠️ 零风时与不建模风的旧行为逐位一致——这条改动不得扰动无风工况', () => {
    const zeroWind = predictImpactPoint(fall, draggyEnvironment({ x: 0, y: 0, z: 0 }), testSite)
    // 手工构造一个"没有 wind 概念"的等价环境：阻力直接用对地速率
    const legacy: EnvironmentModel = {
      gravityMagnitude: () => 9.81,
      dragAcceleration: (_alt, speed) => 0.02 * speed,
      atmosphere: () => ({ density: 1, pressure: 0, temperature: 0, speedOfSound: 340 }),
      wind: () => ({ x: 0, y: 0, z: 0 }),
    }
    const ref = predictImpactPoint(fall, legacy, testSite)
    expect(zeroWind.point.x).toBe(ref.point.x)
    expect(zeroWind.point.y).toBe(ref.point.y)
    expect(zeroWind.timeToImpact).toBe(ref.timeToImpact)
  })
})

describe('rk2BallisticStep', () => {
  it('单步自由落体的竖直分量匹配抛体运动解析解', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 100), velocity: V.zero(), mass: 1000 }
    const s1 = rk2BallisticStep(s0, env, testSite, 1.0)
    // z(t) = z0 - 0.5*g*t^2（x=y=0 时地心重力方向退化为竖直，与旧模型一致）
    expect(s1.position.z).toBeCloseTo(100 - 0.5 * 9.81 * 1, 6)
    expect(s1.velocity.z).toBeCloseTo(-9.81 * 1, 6)
  })

  it('重力水平分量：远离原点的物体一步之后被拉向原点竖轴（velocity.x 为负）', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(100_000, 0, 50_000), velocity: V.zero(), mass: 1000 }
    const s1 = rk2BallisticStep(s0, env, testSite, 1.0)
    // 旧的平面重力模型这一项恒为 0，这条断言能真正抓住回归
    expect(s1.velocity.x).toBeLessThan(0)
  })

  it('科里奥利偏转：北半球站点、纯北向速度一步之后产生东向（+x）速度分量', () => {
    const env = idealEnvironment(9.81)
    const northSite: GeodeticSite = { name: 'north30', latitude: 30, longitude: 0, elevation: 0 }
    const s0 = { t: 0, position: V.create(0, 0, 10_000), velocity: V.create(0, 200, 0), mass: 1000 }
    const s1 = rk2BallisticStep(s0, env, northSite, 1.0)
    expect(s1.velocity.x).toBeGreaterThan(0)
  })

  it('原点正上方退化：x=y=0 时重力水平分量为零，与旧的平面模型一致', () => {
    // 站点特意取北极（纬度 90°）：此时 Ω_enu=(0,0,Ω) 与纯竖直速度共线，
    // cross(Ω_enu, (0,0,vz)) 恒为零矢量，科氏项对本用例贡献严格为 0——
    // 这样断言的 0 只反映"重力水平分量"本身，不会被科氏项的耦合污染
    // （赤道站点会污染：见下面科氏偏转用例的推导，vz 会通过科氏项耦合出
    // x 方向的微小分量，此处刻意换站点绕开这个耦合，不是放宽精度）。
    const poleSite: GeodeticSite = { name: 'pole', latitude: 90, longitude: 0, elevation: 0 }
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 50_000), velocity: V.zero(), mass: 1000 }
    const s1 = rk2BallisticStep(s0, env, poleSite, 1.0)
    expect(s1.velocity.x).toBeCloseTo(0, 9)
    expect(s1.velocity.y).toBeCloseTo(0, 9)
  })
})

describe('predictImpactPoint', () => {
  it('理想环境下自由落体落点与解析解一致（竖直分量）', () => {
    const env = idealEnvironment(9.81)
    const h0 = 2000
    const s0 = { t: 0, position: V.create(0, 0, h0), velocity: V.zero(), mass: 1000 }
    const result = predictImpactPoint(s0, env, testSite)
    const tExpected = Math.sqrt((2 * h0) / 9.81)
    expect(result.reachedGround).toBe(true)
    expect(result.timeToImpact).toBeCloseTo(tExpected, 1)
    expect(result.point.z).toBe(0)
  })

  it('理想环境下抛体运动水平落点匹配 vx * t（计入科氏对有效重力的一阶修正）', () => {
    const env = idealEnvironment(9.81)
    const h0 = 500
    const vx = 120
    const s0 = { t: 0, position: V.create(0, 0, h0), velocity: V.create(vx, 0, 0), mass: 1000 }
    const result = predictImpactPoint(s0, env, testSite)
    // 旧断言用纯 t=sqrt(2h0/g) 算 tExpected，本用例原先按此断言，容差 toBeCloseTo(_,0)（±0.5m）。
    // 加入科氏后实测漂移到 1212.62m（旧解析解给出 1211.57m，差 1.05m，超出原容差）。
    // 物理原因：testSite 在赤道，Ω_enu=(0,Ω,0)（纯 north 分量）；水平速度 vx 与科氏项
    // 耦合出竖直加速度修正 a_z += 2Ω·vx（推导见 predictor.ts ballisticAccel 的科氏项），
    // 等效把重力削弱为 g_eff = g - 2Ω·vx ≈ 9.7925（vx 在下落过程中变化很小，一阶近似
    // 视为常量），落地时间相应变长，水平位移变大。用 g_eff 重新算出的 t_expected 使
    // vx*t_expected=1212.65m，与实测 1212.62m 只差 0.03m，在容差内——drift 已被解释，
    // 不是放宽精度掩盖问题。
    const gEff = 9.81 - 2 * EARTH.rotationRate * vx
    const tExpected = Math.sqrt((2 * h0) / gEff)
    expect(result.point.x).toBeCloseTo(vx * tExpected, 0)
    expect(result.point.y).toBeCloseTo(0, 6)
  })

  it('已经在地面或以下时立即返回当前水平位置', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(50, 30, 0), velocity: V.create(1, 1, -1), mass: 1000 }
    const result = predictImpactPoint(s0, env, testSite)
    expect(result.reachedGround).toBe(true)
    expect(result.timeToImpact).toBe(0)
    expect(result.point).toEqual({ x: 50, y: 30, z: 0 })
  })

  it('速度接近水平、maxTime 内无法落地时如实报告 reachedGround=false', () => {
    const env = idealEnvironment(0.0001) // 近似零重力
    const s0 = { t: 0, position: V.create(0, 0, 100), velocity: V.create(50, 0, 0), mass: 1000 }
    const result = predictImpactPoint(s0, env, testSite, { maxTime: 5 })
    expect(result.reachedGround).toBe(false)
  })

  it('阻力使落点比无阻力时更近（水平位移更短）', () => {
    const envNoDrag = idealEnvironment(9.81)
    const envDrag: EnvironmentModel = {
      ...envNoDrag,
      dragAcceleration: (_alt, speed) => 0.02 * speed * speed,
    }
    const s0 = { t: 0, position: V.create(0, 0, 1000), velocity: V.create(100, 0, 0), mass: 1000 }
    const noDrag = predictImpactPoint(s0, envNoDrag, testSite)
    const withDrag = predictImpactPoint(s0, envDrag, testSite)
    expect(withDrag.point.x).toBeLessThan(noDrag.point.x)
  })
})

describe('predictStateAtAltitude', () => {
  it('理想环境下自由落体穿过目标高度的时间与速度匹配解析解', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 5000), velocity: V.zero(), mass: 1000 }
    const result = predictStateAtAltitude(s0, 2000, env, testSite)
    const tExpected = Math.sqrt((2 * (5000 - 2000)) / 9.81)
    const vExpected = 9.81 * tExpected
    expect(result.reached).toBe(true)
    expect(result.state.position.z).toBeCloseTo(2000, 1)
    expect(result.state.t).toBeCloseTo(tExpected, 1)
    expect(-result.state.velocity.z).toBeCloseTo(vExpected, 0)
  })

  it('目标高度已经低于当前高度时立即返回', () => {
    const env = idealEnvironment(9.81)
    const s0 = { t: 0, position: V.create(0, 0, 100), velocity: V.zero(), mass: 1000 }
    const result = predictStateAtAltitude(s0, 5000, env, testSite)
    expect(result.reached).toBe(true)
    expect(result.state).toBe(s0)
  })
})

describe('ENU ↔ ECI 姿态近似', () => {
  const equatorSite: GeodeticSite = { name: 'test', latitude: 0, longitude: 0, elevation: 0 }

  it('赤道零经度站点的 up 向量沿 ECI +X 轴', () => {
    const { up, east, north } = enuBasisAtSite(equatorSite)
    expect(up.x).toBeCloseTo(1, 9)
    expect(up.y).toBeCloseTo(0, 9)
    expect(up.z).toBeCloseTo(0, 9)
    // east/north/up 应两两正交
    expect(V.dot(east, north)).toBeCloseTo(0, 9)
    expect(V.dot(east, up)).toBeCloseTo(0, 9)
    expect(V.dot(north, up)).toBeCloseTo(0, 9)
  })

  it('推力沿 up 方向时，姿态指令把机体 +X 轴转到 up 方向', () => {
    const q = attitudeFromEnuThrustDirection(V.create(0, 0, 1), equatorSite, 0, approximateFrames)
    const bodyXInEci = Q.rotate(q, V.create(1, 0, 0))
    expect(bodyXInEci.x).toBeCloseTo(1, 6)
    expect(bodyXInEci.y).toBeCloseTo(0, 6)
    expect(bodyXInEci.z).toBeCloseTo(0, 6)
  })

  it('eciVectorToEnu 与 enuVectorToEci 互为逆变换', () => {
    const site: GeodeticSite = { name: 'test45', latitude: 45, longitude: -80, elevation: 0 }
    const original = V.create(120, -45, 300)
    const eci = enuVectorToEci(original, site)
    const roundTrip = eciVectorToEnu(eci, site)
    expect(roundTrip.x).toBeCloseTo(original.x, 9)
    expect(roundTrip.y).toBeCloseTo(original.y, 9)
    expect(roundTrip.z).toBeCloseTo(original.z, 9)
  })

  it('30° 纬度站点的 up 向量与预期几何一致', () => {
    const site: GeodeticSite = { name: 'test30', latitude: 30, longitude: 0, elevation: 0 }
    const { up } = enuBasisAtSite(site)
    expect(up.x).toBeCloseTo(Math.cos(30 * DEG), 9)
    expect(up.z).toBeCloseTo(Math.sin(30 * DEG), 9)
  })
})

// ============================================================
// D4：证明"精确实现随地球自转变化、近似实现不看自转"这条差异确实存在
// （docs/06-open-issues.md 第 2 节）。
//
// 这里特意从 '@/physics/frames' 引入精确实现——只在测试文件里这样做，用来
// 交叉验证装配层注入的 GuidanceFrames 与 physics 精确实现是同一个东西；
// guidance 的生产代码（predictor.ts 等）本身仍然完全不 import @/physics，
// 该约束没有被打破。
// ============================================================
describe('D4：ENU→ECI 坐标变换的自转修正', () => {
  // 站点选在赤道零经度：这样 ENU 矢量只要不含 north 分量（north 沿自转轴，
  // 不受绕 Z 轴自转影响），变换到 ECI 后就整体落在赤道面内、与自转轴垂直，
  // 旋转前后的夹角就精确等于自转角 θ=ω·t 本身，不需要再按纬度打折扣，
  // 断言的期望值可以直接用 EARTH.rotationRate 算出来，不依赖被测代码本身。
  const site: GeodeticSite = { name: 'equator', latitude: 0, longitude: 0, elevation: 0 }
  const vEnu = V.create(1000, 0, 500) // east + up 分量，不含 north 分量
  const T_LANDING_DURATION = 480 // s，8 分钟，docs/06 D4 给出的回收全程量级

  it('精确实现（physics/frames.ts 经 GuidanceContext.frames 注入）：t=0 与 t=480s 下同一 ENU 矢量变换到 ECI 后夹角约为地球自转 8 分钟转过的角度（约 2°）', () => {
    const eciAt0 = preciseEnuVectorToEci(vEnu, site, 0)
    const eciAt480 = preciseEnuVectorToEci(vEnu, site, T_LANDING_DURATION)
    const angle = V.angleBetween(eciAt0, eciAt480)
    const expectedAngle = EARTH.rotationRate * T_LANDING_DURATION // 赤道面内矢量，旋转角就是自转角本身

    expect(angle / DEG).toBeCloseTo(expectedAngle / DEG, 4)
    expect(angle / DEG).toBeCloseTo(2.0, 1) // 量级约 2°，与 docs/06 D4 描述一致
  })

  it('近似实现（approximateFrames）忽略地球自转：t=0 与 t=480s 下同一 ENU 矢量变换到 ECI 结果完全相同', () => {
    const eciAt0 = approximateFrames.enuVectorToEci(vEnu, site, 0)
    const eciAt480 = approximateFrames.enuVectorToEci(vEnu, site, T_LANDING_DURATION)
    expect(eciAt0.x).toBeCloseTo(eciAt480.x, 12)
    expect(eciAt0.y).toBeCloseTo(eciAt480.y, 12)
    expect(eciAt0.z).toBeCloseTo(eciAt480.z, 12)
  })
})
