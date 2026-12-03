import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { createRandom, MAX_PARTICLES, ParticleSystem, type ParticleContext } from './particles'

function liftoffContext(overrides: Partial<ParticleContext> = {}): ParticleContext {
  return {
    phase: 'LIFTOFF',
    dt: 0.1,
    rocketBase: new THREE.Vector3(0, 10, 0),
    rocketAxis: new THREE.Vector3(0, 1, 0),
    enginesFiring: 9,
    throttle: 1,
    altitude: 13,
    rcsFiring: false,
    rcsNozzles: [],
    launchPad: new THREE.Vector3(0, 0, 0),
    targetGroundY: -3,
    seaLanding: false,
    ...overrides,
  }
}

/** 读出当前全部活粒子的位置（实例属性前 count 项）。 */
function positions(system: ParticleSystem): number[] {
  const attribute = (system.object.geometry as THREE.InstancedBufferGeometry).getAttribute('iPositionSize')
  return Array.from((attribute.array as Float32Array).slice(0, system.liveCount * 4))
}

describe('ParticleSystem', () => {
  it('PRNG 确定：同一种子两次序列相同，不同种子不同', () => {
    const a = createRandom(7)
    const b = createRandom(7)
    const c = createRandom(8)
    const sa = Array.from({ length: 5 }, a)
    expect(Array.from({ length: 5 }, b)).toEqual(sa)
    expect(Array.from({ length: 5 }, c)).not.toEqual(sa)
  })

  it('同一组输入跑两遍，粒子位置逐位相同（重跑仿真画面一致）', () => {
    const run = (): number[] => {
      const system = new ParticleSystem()
      for (let k = 0; k < 30; k++) system.update(liftoffContext())
      return positions(system)
    }
    const first = run()
    expect(first.length).toBeGreaterThan(0)
    expect(run()).toEqual(first)
  })

  it('起飞时在发射台附近生成水汽与尾迹', () => {
    const system = new ParticleSystem()
    for (let k = 0; k < 10; k++) system.update(liftoffContext())
    expect(system.liveCount).toBeGreaterThan(50)
  })

  it('发射台建压时已生成水汽，准备阶段关机时没有水汽', () => {
    const system = new ParticleSystem()
    const context = liftoffContext({ phase: 'PRELAUNCH', throttle: 0, enginesFiring: 0 })
    system.update(context)
    expect(system.liveCount).toBe(0)

    context.throttle = 0.5
    context.enginesFiring = 9
    for (let i = 0; i < 10; i++) system.update(context)
    expect(system.liveCount).toBeGreaterThan(50)
    system.dispose()
  })

  it('暂停（dt = 0）时既不生成也不移动', () => {
    const system = new ParticleSystem()
    for (let k = 0; k < 10; k++) system.update(liftoffContext())
    const before = positions(system)
    const count = system.liveCount
    for (let k = 0; k < 10; k++) system.update(liftoffContext({ dt: 0 }))
    expect(system.liveCount).toBe(count)
    expect(positions(system)).toEqual(before)
  })

  it('发动机关机、远离发射台与着陆面时不生成任何粒子', () => {
    const system = new ParticleSystem()
    for (let k = 0; k < 20; k++) {
      system.update(liftoffContext({ phase: 'COAST', enginesFiring: 0, throttle: 0, rocketBase: new THREE.Vector3(0, 90_000, 0), altitude: 90_000 }))
    }
    expect(system.liveCount).toBe(0)
  })

  it('RCS 每帧生成重叠的低透明度羽流，高空尾端更宽', () => {
    const run = (altitude: number) => {
      const system = new ParticleSystem()
      const context = liftoffContext({
        phase: 'COAST',
        dt: 1 / 60,
        enginesFiring: 0,
        altitude,
        rcsFiring: true,
        rcsNozzles: [{ position: new THREE.Vector3(0, 10, 0), direction: new THREE.Vector3(1, 0, 0) }],
      })
      for (let i = 0; i < 24; i++) system.update(context)
      return system
    }
    const low = run(0)
    const high = run(80_000)
    const near = positions(low)
    const far = positions(high)
    expect(low.liveCount).toBeGreaterThanOrEqual(56)
    expect(high.liveCount).toBe(low.liveCount)
    const alpha = high.object.geometry.getAttribute('iColorAlpha')
    for (let i = 0; i < low.liveCount; i++) {
      expect(near[4 * i]).toBeGreaterThan(0)
      expect(near[4 * i + 3]).toBeGreaterThan(1.2)
      expect(alpha.getW(i)).toBeLessThan(0.15)
    }
    expect(far[3]).toBeGreaterThan(near[3]! + 2)
    expect(Math.hypot(far[1]! - 10, far[2]!)).toBeGreaterThan(Math.hypot(near[1]! - 10, near[2]!))
    low.dispose()
    high.dispose()
  })

  it('高速平移时 RCS 短羽流仍接在喷口附近，关阀后消散', () => {
    const system = new ParticleSystem()
    const nozzle = { position: new THREE.Vector3(0, 11, 0), direction: new THREE.Vector3(1, 0, 0) }
    const context = liftoffContext({ phase: 'COAST', dt: 1 / 60, enginesFiring: 0, altitude: 80_000, rcsFiring: true, rcsNozzles: [nozzle] })
    for (let i = 0; i < 30; i++) {
      context.rocketBase.z -= 120
      nozzle.position.z = context.rocketBase.z
      system.update(context)
    }
    const p = positions(system)
    expect(system.liveCount).toBeGreaterThan(0)
    for (let i = 0; i < system.liveCount; i++) expect(Math.abs(p[4 * i + 2]! - nozzle.position.z)).toBeLessThan(4)
    context.rcsFiring = false
    for (let i = 0; i < 60; i++) system.update(context)
    expect(system.liveCount).toBe(0)
    system.dispose()
  })

  it('着陆扬尘只在箭底离着陆面 60 m 内出现，且贴着着陆面生成', () => {
    const landing = (height: number): ParticleContext =>
      liftoffContext({
        phase: 'LANDING_BURN',
        enginesFiring: 1,
        throttle: 0.6,
        rocketBase: new THREE.Vector3(0, -3 + height, 0),
        launchPad: new THREE.Vector3(-6000, -17, -13000),
        altitude: height,
      })
    const high = new ParticleSystem()
    for (let k = 0; k < 10; k++) high.update(landing(200))
    expect(high.liveCount).toBe(0)

    const low = new ParticleSystem()
    low.update(landing(10))
    expect(low.liveCount).toBeGreaterThan(0)
    const p = positions(low)
    for (let i = 0; i < low.liveCount; i++) expect(p[i * 4 + 1]!).toBeLessThan(-3 + 3)
  })

  it('长时间连续发射也不超过池上限', () => {
    const system = new ParticleSystem()
    const context = liftoffContext({
      dt: 0.25,
      rcsFiring: true,
      rcsNozzles: Array.from({ length: 4 }, () => ({ position: new THREE.Vector3(0, 10, 0), direction: new THREE.Vector3(1, 0, 0) })),
    })
    for (let k = 0; k < 600; k++) {
      system.update(context)
      expect(system.object.geometry.instanceCount).toBe(system.liveCount)
      expect(system.liveCount).toBeLessThanOrEqual(MAX_PARTICLES)
    }
  })

  it('reset() 清空全部粒子并重新播种（重置后的输出与新建的系统相同）', () => {
    const fresh = new ParticleSystem()
    for (let k = 0; k < 10; k++) fresh.update(liftoffContext())

    const reused = new ParticleSystem()
    for (let k = 0; k < 25; k++) reused.update(liftoffContext())
    reused.reset()
    expect(reused.liveCount).toBe(0)
    for (let k = 0; k < 10; k++) reused.update(liftoffContext())
    expect(positions(reused)).toEqual(positions(fresh))
  })
})
