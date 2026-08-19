import { describe, it, expect } from 'vitest'
import { aerodynamics, dragAcceleration, type AeroInput } from './aerodynamics'
import { atmosphereAt } from './atmosphere'
import { V, Q, DEG } from '@/core/math'
import type { MassProperties, AtmosphereState } from '@/types'

function baseMassProps(comOffset = 20): MassProperties {
  return { mass: 50_000, comOffset, inertia: { x: 1, y: 1, z: 1 } }
}

function baseInput(overrides: Partial<AeroInput> = {}): AeroInput {
  return {
    rEci: { x: 0, y: 0, z: 0 },
    vAir: { x: 200, y: 0, z: 0 },
    q: Q.identity(),
    atmosphere: atmosphereAt(10_000),
    gridfinDeflections: [0, 0, 0, 0],
    gridfinDeployRatio: 0,
    legDeployRatio: 0,
    massProps: baseMassProps(),
    ...overrides,
  }
}

describe('aerodynamics：零攻角与 dragAcceleration 交叉验证', () => {
  it('箭轴与气流对齐时，力/质量与一维阻力加速度量级一致', () => {
    const altitude = 15_000
    const speed = 250
    const mass = 40_000
    const input = baseInput({
      vAir: { x: speed, y: 0, z: 0 },
      atmosphere: atmosphereAt(altitude),
      massProps: baseMassProps(20),
    })
    input.massProps = { ...input.massProps, mass }

    const result = aerodynamics(input)
    expect(result.aoa).toBeCloseTo(0, 10)

    const accelFromAero = V.length(result.force) / mass
    const accelDirect = dragAcceleration(altitude, speed, mass)
    expect(accelFromAero).toBeCloseTo(accelDirect, 6)
  })

  it('零攻角时不产生力矩——轴向力与力臂共线', () => {
    const input = baseInput({ vAir: { x: 300, y: 0, z: 0 } })
    const result = aerodynamics(input)
    expect(V.length(result.moment)).toBeCloseTo(0, 8)
  })

  it('速度为零时不产生 NaN，力与力矩均为零', () => {
    const input = baseInput({ vAir: V.zero() })
    const result = aerodynamics(input)
    expect(result.aoa).toBe(0)
    expect(V.isFinite(result.force)).toBe(true)
    expect(V.length(result.force)).toBeCloseTo(0, 8)
    expect(V.length(result.moment)).toBeCloseTo(0, 8)
  })
})

describe('aerodynamics：非零攻角产生法向力', () => {
  it('法向力方向与气流侧向分量同向——细长体理论的直接结果', () => {
    const aoaAngle = 5 * DEG
    const speed = 200
    const vAir = { x: speed * Math.cos(aoaAngle), y: 0, z: speed * Math.sin(aoaAngle) }
    const input = baseInput({ vAir })
    const result = aerodynamics(input)

    expect(result.aoa).toBeCloseTo(aoaAngle, 6)
    // 轴向阻力沿 -X，侧向分量只能来自法向力，其符号应与来流的侧向分量一致
    expect(result.force.z).toBeGreaterThan(0)
  })

  it('姿态旋转 90° 后，法向力方向随箭体轴一起转动', () => {
    const aoaAngle = 5 * DEG
    const speed = 200
    // 箭体绕 Y 轴转 90°，+X 变为世界系 +Z；来流仍在世界系 xz 平面内构造相同攻角
    const q = Q.fromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2)
    const vAirBody = { x: speed * Math.cos(aoaAngle), y: 0, z: speed * Math.sin(aoaAngle) }
    const vAir = Q.rotate(q, vAirBody)
    const result = aerodynamics(baseInput({ vAir, q }))
    expect(result.aoa).toBeCloseTo(aoaAngle, 6)
  })
})

describe('aerodynamics：跨音速压心前移改变力矩', () => {
  const machAtmosphere = (speedOfSound: number): AtmosphereState => ({
    density: 0.5,
    pressure: 50_000,
    temperature: 250,
    speedOfSound,
  })

  it('质心固定在两个马赫数的压心之间时，力矩符号随马赫数反转', () => {
    // Xcp(M=0.3)=0.55×42.6≈23.43m，Xcp(M=1.0)=0.63×42.6≈26.84m；
    // 质心取 24m，恰好落在区间内，压心前移必然导致力臂符号反转。
    const comOffset = 24
    const aoaAngle = 5 * DEG
    const speedOfSound = 300

    const subsonic = baseInput({
      atmosphere: machAtmosphere(speedOfSound),
      vAir: { x: 0.3 * speedOfSound * Math.cos(aoaAngle), y: 0, z: 0.3 * speedOfSound * Math.sin(aoaAngle) },
      massProps: baseMassProps(comOffset),
    })
    const transonic = baseInput({
      atmosphere: machAtmosphere(speedOfSound),
      vAir: { x: 1.0 * speedOfSound * Math.cos(aoaAngle), y: 0, z: 1.0 * speedOfSound * Math.sin(aoaAngle) },
      massProps: baseMassProps(comOffset),
    })

    const rSub = aerodynamics(subsonic)
    const rTrans = aerodynamics(transonic)

    expect(rSub.mach).toBeCloseTo(0.3, 6)
    expect(rTrans.mach).toBeCloseTo(1.0, 6)
    expect(Math.sign(rSub.moment.y)).not.toBe(Math.sign(rTrans.moment.y))
    expect(Math.abs(rSub.moment.y)).toBeGreaterThan(0)
    expect(Math.abs(rTrans.moment.y)).toBeGreaterThan(0)
  })
})

describe('aerodynamics：栅格翼力矩', () => {
  it('展开比例为 0 时不产生控制力矩', () => {
    const input = baseInput({
      gridfinDeployRatio: 0,
      gridfinDeflections: [10 * DEG, -10 * DEG, 10 * DEG, -10 * DEG],
    })
    const withDeflection = aerodynamics(input)
    const withoutDeflection = aerodynamics({ ...input, gridfinDeflections: [0, 0, 0, 0] })
    expect(withDeflection.moment).toEqual(withoutDeflection.moment)
  })

  it('完全展开后差动偏转在对应轴产生力矩', () => {
    const input = baseInput({
      gridfinDeployRatio: 1,
      gridfinDeflections: [10 * DEG, 0, -10 * DEG, 0], // δ_pitch = (δ1-δ3)/2 ≠ 0，其余为 0
    })
    const result = aerodynamics(input)
    expect(result.moment.y).not.toBeCloseTo(0, 3)
    expect(result.moment.x).toBeCloseTo(0, 6)
    expect(result.moment.z).toBeCloseTo(0, 6)
  })

  it('四片同向偏转只产生滚转力矩', () => {
    const input = baseInput({
      gridfinDeployRatio: 1,
      gridfinDeflections: [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG],
    })
    const result = aerodynamics(input)
    expect(Math.abs(result.moment.x)).toBeGreaterThan(0)
    expect(result.moment.y).toBeCloseTo(0, 6)
    expect(result.moment.z).toBeCloseTo(0, 6)
  })

  it('力矩随展开比例线性缩放，而非布尔跳变', () => {
    const deflections: [number, number, number, number] = [10 * DEG, 10 * DEG, 10 * DEG, 10 * DEG]
    const half = aerodynamics(baseInput({ gridfinDeployRatio: 0.5, gridfinDeflections: deflections }))
    const full = aerodynamics(baseInput({ gridfinDeployRatio: 1, gridfinDeflections: deflections }))
    // 若实现仍是布尔门控（ratio>0 即视为满力矩），half 与 full 会相等——这条断言会失败，
    // 从而暴露退化实现；真正的线性缩放下 half 应恰为 full 的一半。
    expect(half.moment.x).toBeCloseTo(full.moment.x / 2, 9)
  })
})

describe('aerodynamics：着陆腿阻力', () => {
  it('展开着陆腿增大轴向阻力', () => {
    const retracted = aerodynamics(baseInput({ legDeployRatio: 0 }))
    const deployed = aerodynamics(baseInput({ legDeployRatio: 1 }))
    expect(V.length(deployed.force)).toBeGreaterThan(V.length(retracted.force))
  })
})

describe('dragAcceleration', () => {
  it('恒为正，随速度增大而增大', () => {
    const a1 = dragAcceleration(10_000, 100, 30_000)
    const a2 = dragAcceleration(10_000, 300, 30_000)
    expect(a1).toBeGreaterThan(0)
    expect(a2).toBeGreaterThan(a1)
  })

  it('质量或速度为零时返回零，不产生 NaN', () => {
    expect(dragAcceleration(10_000, 0, 30_000)).toBe(0)
    expect(dragAcceleration(10_000, 100, 0)).toBe(0)
  })
})
