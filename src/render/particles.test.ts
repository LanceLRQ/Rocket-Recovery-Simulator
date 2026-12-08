import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import type { CompanionSnapshot } from '@/types'
import { createCapsuleRetroDust, createRandom, MAX_PARTICLES, ParticleSystem, type ParticleContext } from './particles'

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
  it('氢氧点火时导流槽和台面产生更浓的纯白水蒸气，切换箭型恢复普通水汽', () => {
    const system = new ParticleSystem()
    const context = liftoffContext({ phase: 'PRELAUNCH', dt: 0.25 })
    system.setPropellant('HYDROGEN')
    system.update(context)
    const count = system.liveCount
    const colors = system.object.geometry.getAttribute('iColorAlpha')
    for (let i = 0; i < count; i++) expect([colors.getX(i), colors.getY(i), colors.getZ(i)]).toEqual([1, 1, 1])
    system.reset()
    system.setPropellant('KEROSENE')
    system.update(context)
    expect(system.liveCount).toBeGreaterThan(0)
    expect(count).toBeGreaterThan(system.liveCount * 1.3)
    expect(colors.getX(0)).toBeLessThan(1)
    system.dispose()
  })

  it('Corn Ranch 白汽从低于台面的两个南北沟口向外喷出', () => {
    const system = new ParticleSystem()
    system.setPropellant('HYDROGEN')
    const pad = new THREE.Vector3(28, 7, -17)
    system.update(liftoffContext({ phase: 'PRELAUNCH', dt: 0.02, launchPad: pad, rocketBase: pad }))
    const p = system.object.geometry.getAttribute('iPositionSize')
    expect(system.liveCount).toBe(2)
    for (const [i, side] of [[0, -1], [1, 1]] as const) {
      expect(Math.abs(p.getX(i) - pad.x)).toBeLessThan(2.15)
      expect(p.getY(i) - pad.y).toBeGreaterThan(-2.2)
      expect(p.getY(i) - pad.y).toBeLessThan(-1.7)
      expect((p.getZ(i) - pad.z) * side).toBeGreaterThan(10)
      expect((p.getZ(i) - pad.z) * side).toBeLessThan(10.7)
    }
    system.dispose()
  })

  it('反推扬尘贴地扩散、留在点火位置，暂停、倒放和重新播放可复现', () => {
    const dust = createCapsuleRetroDust()
    const mesh = dust.object.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>
    const vec = { x: 0, y: 0, z: 0 }
    const snapshot = (t: number, phase: CompanionSnapshot['phase'], altitudeAglM: number, retroActive = false): CompanionSnapshot => ({
      phase, state: { t, r: vec, v: vec, q: { w: 1, ...vec } }, enuPosition: vec, enuVelocity: vec,
      enuFrame: { nose: vec, belly: vec, up: vec }, altitudeM: 1120 + altitudeAglM, altitudeAglM,
      speedMs: 1, verticalSpeedMs: -1, mach: 0, dynamicPressurePa: 0, chuteState: [], retroActive,
      outcome: null, distanceFromPadM: 0,
    })
    const origin = new THREE.Vector3(8, 12, -4)
    const ignition = snapshot(20, 'MAIN_CHUTE_DESCENT', 1, true)
    const contact = snapshot(20.3, 'TOUCHDOWN', 0)
    const shape = () => Array.from(mesh.geometry.getAttribute('iPositionSize').array)
    dust.update(snapshot(19, 'MAIN_CHUTE_DESCENT', 4), origin)
    expect(dust.object.visible).toBe(false)
    dust.update(ignition, origin)
    expect(dust.object.visible).toBe(true)
    expect(dust.object.position.toArray()).toEqual([8, 11, -4])
    const early = shape()
    const drifted = new THREE.Vector3(8.3, 11, -4)
    dust.update(contact, drifted, 0.5)
    expect(dust.object.position.toArray()).toEqual([8, 11, -4])
    const later = shape()
    expect(Math.abs(later[0]!)).toBeGreaterThan(Math.abs(early[0]!))
    const opacity = mesh.geometry.getAttribute('iColorAlpha')
    const atHalfSecond = opacity.getW(0)
    const position = mesh.geometry.getAttribute('iPositionSize') as THREE.InstancedBufferAttribute
    expect(position.getY(2)).toBeGreaterThan(position.getY(0))
    const uploads = position.version
    dust.update(contact, drifted, 0.5)
    expect(shape()).toEqual(later)
    expect(position.version).toBe(uploads)
    dust.update(contact, drifted, 1.3)
    expect(opacity.getW(0)).toBeLessThan(atHalfSecond)
    dust.update(contact, drifted, 4)
    expect(dust.object.visible).toBe(false)
    dust.update(contact, drifted, 0.5)
    expect(dust.object.visible).toBe(true)
    expect(shape()).toEqual(later)
    dust.update(null, origin)
    expect(dust.object.visible).toBe(false)
    dust.update(ignition, origin)
    expect(shape()).toEqual(early)
    const disposed: string[] = []
    mesh.geometry.addEventListener('dispose', () => disposed.push('geometry'))
    mesh.material.addEventListener('dispose', () => disposed.push('material'))
    const noise = mesh.material.uniforms.uNoise.value as THREE.Texture
    noise.addEventListener('dispose', () => disposed.push('noise'))
    dust.dispose()
    expect(disposed.sort()).toEqual(['geometry', 'material', 'noise'])
  })

  it('再入火星和微粒向下游运动，冻结、撤销热态及重跑均复用原池', () => {
    const system = new ParticleSystem()
    const geom = system.object.geometry
    const context = liftoffContext({
      phase: 'HYPERSONIC_ENTRY', enginesFiring: 0, altitude: 60_000,
      reentry: {
        intensity: 1,
        downstream: new THREE.Vector3(0, 0, -1),
        emitters: [new THREE.Vector3(0, 20, 2), new THREE.Vector3(4, 25, 2)],
      },
    })
    system.update({ ...context, dt: 0 })
    expect(system.liveCount).toBe(0)
    system.update(context)
    expect(geom.instanceCount).toBeGreaterThan(0)
    const initial = positions(system)
    const shape = geom.getAttribute('iReentry')
    expect(new Set(Array.from({ length: system.liveCount }, (_, i) => shape.getW(i)))).toEqual(new Set([1, 2]))
    expect(Array.from({ length: system.liveCount }, (_, i) => shape.getZ(i)).every(v => v < 0)).toBe(true)
    system.update({ ...context, dt: 0 })
    expect(positions(system)).toEqual(initial)
    system.update({ ...context, dt: 0, reentry: undefined })
    expect(geom.instanceCount).toBe(0)
    system.reset()
    system.update(context)
    expect(positions(system)).toEqual(initial)
    system.dispose()
  })

  it.each([['explosion', 118], ['splash', 75], ['hard', 40]] as const)('%s 撞击在原有实例池中产生可复现的粒子', (kind, count) => {
    const system = new ParticleSystem()
    const object = system.object
    const { geometry, material } = object
    const origin = new THREE.Vector3(52, 5, -30)
    const context = liftoffContext({ phase: 'FAILED', enginesFiring: 0 })
    system.triggerImpactBurst(origin, kind)
    expect(system.hasTransientEffects()).toBe(true)
    system.update(context)
    expect(system.liveCount).toBe(count)
    expect(geometry.instanceCount).toBe(count)
    expect(object.geometry).toBe(geometry)
    expect(object.material).toBe(material)
    const first = positions(system)
    expect(first[0]).toBeCloseTo(origin.x, -1)
    system.update(context)
    expect(positions(system)).not.toEqual(first)
    system.reset()
    expect(system.hasTransientEffects()).toBe(false)
    expect(geometry.instanceCount).toBe(0)
    system.triggerImpactBurst(origin, kind)
    system.update(context)
    expect(positions(system)).toEqual(first)
    system.dispose()
  })

  it('爆炸补光随时间回落到尾焰参数，瞬态尾效在 3.5 秒后结束', () => {
    const system = new ParticleSystem()
    system.setGlowColor(0.36, 0.68, 1)
    const { uniforms } = system.object.material as THREE.ShaderMaterial
    const origin = new THREE.Vector3(15, 8, 3)
    const context = liftoffContext({ phase: 'FAILED', dt: 0.25, enginesFiring: 0 })
    system.triggerImpactBurst(origin, 'explosion')
    system.update(context)
    const strength = uniforms.uGlowStrength!.value
    expect(strength).toBeGreaterThan(0)
    expect(uniforms.uGlowPosition!.value.equals(origin)).toBe(true)
    expect(uniforms.uGlowColor!.value.toArray()).toEqual([1, 0.48, 0.14])
    system.update(context)
    expect(uniforms.uGlowStrength!.value).toBeLessThan(strength)
    for (let frame = 2; frame < 13; frame++) system.update(context)
    expect(system.hasTransientEffects()).toBe(true)
    expect(uniforms.uGlowStrength!.value).toBe(0)
    expect(uniforms.uGlowColor!.value.toArray()).toEqual([0.36, 0.68, 1])
    system.update(context)
    expect(system.hasTransientEffects()).toBe(false)
    expect(system.liveCount).toBe(0)
    system.triggerImpactBurst(origin, 'explosion')
    system.update(context)
    system.reset()
    expect(system.hasTransientEffects()).toBe(false)
    expect(uniforms.uGlowStrength!.value).toBe(0)
    expect(uniforms.uGlowColor!.value.toArray()).toEqual([0.36, 0.68, 1])
    system.dispose()
  })

  it('粒子补光默认是暖色，可更新为甲烷尾焰蓝光', () => {
    const system = new ParticleSystem()
    const { uniforms } = system.object.material as THREE.ShaderMaterial
    expect(uniforms.uGlowColor.value.toArray()).toEqual([1.0, 0.55, 0.20])
    system.setGlowColor(0.36, 0.68, 1.0)
    expect(uniforms.uGlowColor.value.toArray()).toEqual([0.36, 0.68, 1.0])
    system.dispose()
  })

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

  it('低空 RCS 比真空羽流更稀疏、更紧凑、更淡，关阀后消散更快', () => {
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
      return { system, context }
    }
    const { system: low, context: lowContext } = run(2_999)
    const { system: high, context: highContext } = run(80_000)
    expect(low.liveCount).toBeGreaterThan(0)
    expect(low.liveCount).toBeLessThan(high.liveCount / 3)
    expect(high.liveCount).toBeGreaterThanOrEqual(56)
    const plume = (system: ParticleSystem) => {
      const p = system.object.geometry.getAttribute('iPositionSize')
      const c = system.object.geometry.getAttribute('iColorAlpha')
      let length = 0
      let width = 0
      let opacity = 0
      for (let i = 0; i < system.liveCount; i++) {
        length = Math.max(length, p.getX(i))
        width = Math.max(width, p.getW(i))
        opacity = Math.max(opacity, c.getW(i))
      }
      return { length, width, opacity }
    }
    const near = plume(low)
    const far = plume(high)
    expect(near.length).toBeLessThan(far.length / 2)
    expect(near.width).toBeLessThan(1.5)
    expect(far.width).toBeGreaterThan(4)
    expect(near.opacity).toBeLessThan(far.opacity / 2)
    expect(far.opacity).toBeGreaterThan(0.09)

    for (let i = 0; i < 18; i++) {
      low.update({ ...lowContext, rcsFiring: false })
      high.update({ ...highContext, rcsFiring: false })
    }
    expect(low.liveCount).toBe(0)
    expect(high.liveCount).toBeGreaterThan(0)
    low.dispose()
    high.dispose()
  })

  it('只标记活粒子占用的缓冲区，零粒子时不提交上传', () => {
    const system = new ParticleSystem()
    const attributes = ['iPositionSize', 'iColorAlpha', 'iSpin'].map(name =>
      system.object.geometry.getAttribute(name) as THREE.InstancedBufferAttribute)
    system.update(liftoffContext({ enginesFiring: 0 }))
    expect(attributes.map(attr => attr.version)).toEqual([0, 0, 0])

    system.update(liftoffContext())
    expect(system.liveCount).toBeGreaterThan(0)
    system.update(liftoffContext())
    for (const attr of attributes) {
      expect(attr.updateRanges).toEqual([{ start: 0, count: system.liveCount * attr.itemSize }])
    }
    const versions = attributes.map(attr => attr.version)
    system.update(liftoffContext({ dt: 0 }))
    expect(attributes.map(attr => attr.version)).toEqual(versions)
    system.dispose()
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
    const touchdown = { ...landing(0), phase: 'TOUCHDOWN' as const, enginesFiring: 0, throttle: 0 }
    low.update(touchdown)
    expect(low.liveCount).toBeGreaterThan(0)
    for (let k = 0; k < 17; k++) low.update(touchdown)
    expect(low.liveCount).toBe(0)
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
