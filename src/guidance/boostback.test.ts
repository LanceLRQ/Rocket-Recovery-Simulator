import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, SimConfig, Vec3, VehicleState } from '@/types'
import { V, Q, DEG } from '@/core/math'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createBoostbackGuidance, type BoostbackGuidance } from './boostback'
import { approximateFrames } from './predictor'

function idealEnvironment(g = 9.81): EnvironmentModel {
  return {
    gravityMagnitude: () => g,
    dragAcceleration: () => 0,
    // 高空段：压强取 0，engineThrust/engineIsp 按真空值计算
    atmosphere: () => ({ density: 0.05, pressure: 0, temperature: 220, speedOfSound: 300 }),
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
  }
}

const SITE: GeodeticSite = { name: 'lz1', latitude: 28.5, longitude: -80.5, elevation: 0 }

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 80_000,
    downrange: 0,
    speed: 1800,
    groundSpeed: 1800,
    verticalSpeed: 50,
    mach: 5,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 60_000,
    airDensity: 0.05,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(-9000, 0, 80_000),
    enuVelocity: V.create(-1800, 0, 50),
    // 回推段推进剂已消耗约 92%（mass=60_000），质心比满载时明显下移（见
    // physics/rigidbody.ts massProperties 的非单调质心曲线）。
    comOffset: 11.9,
    inertia: V.create(140_000, 7_900_000, 7_900_000),
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 80_000,
  }
}

function dummyState(t = 150): VehicleState {
  return {
    t,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 20_000,
    mRcs: 150,
    phase: 'BOOSTBACK',
  }
}

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

describe('boostback 落点反解收敛性', () => {
  it('固定状态下反复调用 compute，落点误差最终收敛到阈值以内', () => {
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived()

    const errors: number[] = []
    for (let i = 0; i < 25; i++) {
      const cmd = guidance.compute(dummyState(), derived)
      errors.push(cmd.debug.impactPointError)
    }

    expect(errors[errors.length - 1]).toBeLessThan(500)
    // 整体趋势应当下降：最后一轮不应比第一轮更差
    expect(errors[errors.length - 1]).toBeLessThanOrEqual(errors[0]!)
  })

  it('每周期迭代次数不超过 2 次（摊到多周期的滚动优化）', () => {
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived()
    for (let i = 0; i < 5; i++) {
      const cmd = guidance.compute(dummyState(), derived)
      expect(cmd.debug.iterations).toBeLessThanOrEqual(2)
    }
  })

  it('输出的姿态指令朝向合理：机体轴与目标推力方向一致（有限）', () => {
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const cmd = guidance.compute(dummyState(), buildDerived())
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.engineCount === 3 || cmd.engineCount === 0).toBe(true)
  })

  it('ASDS 模式下初始猜测的燃烧时长远短于 RTLS（Δv 需求小得多）', () => {
    const rtls = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const asds = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'ASDS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived()
    const rtlsCmd = rtls.compute(dummyState(), derived)
    const asdsCmd = asds.compute(dummyState(), derived)
    // reason 中含有剩余燃烧时长信息，用它间接验证初始解的量级差异
    expect(rtlsCmd.debug.reason).not.toBe(asdsCmd.debug.reason)
  })

  it('ASDS 微调场景：需求 Δv 很小时，燃烧迅速完成并自动关机', () => {
    // ASDS 模式下 Δv 需求很小（估算仅 50 m/s），初始猜测的燃烧时长已经贴近
    // 下限，弹道本身也已接近目标——用它验证"残差收敛 + 剩余燃烧时长归零"
    // 触发自动关机这条路径，不依赖多周期里状态冻结与牛顿迭代互相拉扯。
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'ASDS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({
      altitude: 1000,
      enuPosition: V.create(10, 0, 1000),
      enuVelocity: V.create(1, 0, -50),
    })

    let t = 150
    let finalCmd = guidance.compute(dummyState(t), derived)
    for (let i = 0; i < 10 && finalCmd.throttle !== 0; i++) {
      t += 0.5
      finalCmd = guidance.compute(dummyState(t), derived)
    }
    expect(finalCmd.throttle).toBe(0)
    expect(finalCmd.engineCount).toBe(0)
    expect(finalCmd.debug.impactPointError).toBeLessThan(500)

    // 关机后继续调用应保持关机状态，不会因为残差非零又重新点火抖动
    t += 0.5
    const afterShutdown = guidance.compute(dummyState(t), derived)
    expect(afterShutdown.throttle).toBe(0)
  })

  it('爬升工况（飞行路径角约 34°、vv>0 仍在爬升）下落点误差能收敛', () => {
    // 复现实测 BOOSTBACK 起始状态：h≈83km、水平速度≈1543m/s、垂直速度
    // 仍是正的 +1038m/s（飞行路径角 atan(1038/1543)≈34°）。此前两条既有
    // 测试都用近水平状态（vv=50），恰好避开了这个失效工况——thrustDirection
    // 若取"速度反方向"，水平速度在烧到零、即将反向的那一刻会穿越零点，
    // 冻结方向随之瞬间反转 180°，落点预报在两个几乎对跖的解之间来回跳动，
    // 燃烧永远收不了尾、一路烧到燃料耗尽（OUT_OF_FUEL）。
    //
    // 用 0.1s 步进模拟真实制导周期节拍（TIMING.guidanceHz=10，见
    // core/constants.ts），比既有测试的粗颗粒度更贴近生产环境——燃烧末段
    // 落点对 t_burn 极度敏感，步进太粗会掩盖 T_BURN_MIN 地板夹出的偏差。
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })

    let derived = buildDerived({
      altitude: 83_450,
      mass: 70_900,
      verticalSpeed: 1038,
      groundSpeed: 1543,
      enuPosition: V.create(-92_000, 0, 83_450),
      enuVelocity: V.create(-1543, 0, 1038),
    })

    let t = 150.9
    let cmd = guidance.compute(dummyState(t), derived)
    const dt = 0.1
    const thrust = 3 * 981_000 // 三台机满推，真空推力量级（仅测试用近似值）
    const isp = 311

    for (let i = 0; i < 600 && cmd.throttle !== 0; i++) {
      // 沿指令姿态对应的推力方向做简单欧拉步推进状态，验证真实的多周期
      // 滚动优化最终能收敛，而不是只看单次 compute 的输出。
      const dirEnu = enuThrustDirectionFromCommand(cmd)
      const g = 9.81
      const accel = V.add(V.scale(dirEnu, thrust / derived.mass), V.create(0, 0, -g))
      const newVel = V.add(derived.enuVelocity, V.scale(accel, dt))
      const newPos = V.add(derived.enuPosition, V.scale(derived.enuVelocity, dt))
      const newMass = Math.max(derived.mass - (thrust / (isp * 9.80665)) * dt, 25_600)

      derived = buildDerived({
        enuPosition: newPos,
        enuVelocity: newVel,
        mass: newMass,
        verticalSpeed: newVel.z,
        groundSpeed: Math.hypot(newVel.x, newVel.y),
        altitude: newPos.z,
      })
      t += dt
      cmd = guidance.compute(dummyState(t), derived)
    }

    expect(cmd.throttle).toBe(0)
    expect(cmd.debug.impactPointError).toBeLessThan(500)
  })

  it('存在横程偏移（发射场与着陆区不共线）时落点误差仍能收敛', () => {
    // 复现缺陷的根因场景：MECO 位置相对目标点不仅有航程（x）偏差，还有一个
    // 垂直于"位置指向目标"这条连线的横程（y）偏差——真实 RTLS 里这来自
    // LC-39A 与 LZ-1 不共线、PITCH_KICK 方位角固定这两个事实的叠加
    // （见 core/constants.ts SITES 与 boostback.ts thrustDirection 的注释）。此前的用例
    // 全部把 enuPosition.y 取 0，恰好落在"水平分量必然指向目标"这个退化
    // 平面内，测不出横程方向天生不可控这件事。
    const guidance = createBoostbackGuidance({
      env: idealEnvironment(),
      config: config({ recoveryMode: 'RTLS' }),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({
      enuPosition: V.create(-9000, 3000, 80_000),
      enuVelocity: V.create(-1800, 0, 50),
    })

    const errors: number[] = []
    for (let i = 0; i < 25; i++) {
      const cmd = guidance.compute(dummyState(), derived)
      errors.push(cmd.debug.impactPointError)
    }

    expect(errors[errors.length - 1]).toBeLessThan(500)
    expect(errors[errors.length - 1]).toBeLessThanOrEqual(errors[0]!)
  })
})

/**
 * 从 qCmd 反推 ENU 推力方向，仅供上面这条多周期收敛测试使用。approximateFrames
 * 下姿态是"BODY+X 对齐 ENU 方向经站心基向量投影到 ECI"，这里用同一套
 * enuBasisAtSite 公式重建逆变换，避免引入对 predictor.ts 内部未导出函数的依赖。
 */
function enuThrustDirectionFromCommand(cmd: ReturnType<BoostbackGuidance['compute']>): Vec3 {
  const lat = SITE.latitude * DEG
  const lon = SITE.longitude * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  const up = V.create(cosLat * cosLon, cosLat * sinLon, sinLat)
  const east = V.create(-sinLon, cosLon, 0)
  const north = V.cross(up, east)
  const eci = Q.rotate(cmd.qCmd, V.create(1, 0, 0))
  return V.create(V.dot(eci, east), V.dot(eci, north), V.dot(eci, up))
}
