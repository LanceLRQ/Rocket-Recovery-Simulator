import * as THREE from 'three'
import { expect, it, onTestFinished } from 'vitest'
import { EARTH, FH_WORLD_ORIGIN, SITES } from '@/core/constants'
import type { BoosterWorldPose, GeodeticSite } from '@/types'
import { preciseGeodeticOffsetEnu, threeToEnuVector3 } from './adapters'
import { superHeavyDemo } from './demoStarship'
import { FalconHeavyModel } from './falconHeavy'
import { ParticleSystem, type ParticleContext } from './particles'
import { TrajectoryTrail } from './trajectory'
import { loadVehicleModel } from './vehicleLoader'
import { DRONE_SHIP_FREEBOARD_M, WorldScenery } from './world'

it('展示态只有一个上面级、两个 3.8 m 鼻锥，27 个喷口按局部 Z 轴分列', async () => {
  const model = await loadVehicleModel('FALCON_HEAVY') as FalconHeavyModel
  onTestFinished(() => model.dispose())
  expect(model).toBeInstanceOf(FalconHeavyModel)
  const sample = superHeavyDemo.sample(0)
  const position = { x: 12, y: -20, z: 7 }
  const derived = { ...sample.derived, enuPosition: position, targetEnuFrame: undefined, localEnuFrame: undefined, pitch: Math.PI / 2 }
  model.update(sample.state, derived, sample.actuator, 0)
  expect(model.getSideStrutsVisible()).toBe(true)
  expect(model.stackLength).toBe(70)
  expect(model.object.getObjectsByProperty('name', 'fairing')).toHaveLength(1)
  expect(model.getEngineExhaustMounts()).toHaveLength(27)
  const sources = model.getBoosterPlumeSources()
  const base = model.getBasePosition()
  for (const [id, z] of [['core', 0], ['sideLeft', -4.27], ['sideRight', 4.27]] as const) {
    expect(sources[id].getEngineExhaustMounts()).toHaveLength(9)
    expect(model.getBoosterRcsMounts(id)).toHaveLength(4)
    const local = model.getBoosterBasePosition(id).clone().sub(base).applyQuaternion(model.getBodyQuaternion().clone().invert())
    expect(local.length()).toBeCloseTo(Math.abs(z), 8)
    expect(local.z).toBeCloseTo(z, 8)
    if (id !== 'core') {
      const cone = model.boosters[id].object.getObjectByName('side-nose-cone') as THREE.Mesh
      cone.geometry.computeBoundingBox()
      expect(cone.geometry.boundingBox!.getSize(new THREE.Vector3()).y).toBeCloseTo(3.8)
    }
  }

  const worldEnuFrame = { nose: { x: 1, y: 0, z: 0 }, belly: { x: 0, y: 0, z: 1 }, up: { x: 0, y: 0, z: 1 } }
  const input = (x: number) => ({ ...sample, derived, worldEnuPosition: { x, y: 4, z: -11 },
    worldEnuFrame, worldEnuVelocity: { x: 0, y: 0, z: 0 } } satisfies BoosterWorldPose & typeof sample)
  const inputs = { core: input(1e6), sideLeft: input(88), sideRight: input(-200) }
  model.updateMulti(inputs, false, 0.1)
  expect(model.getSideStrutsVisible()).toBe(false)
  for (const id of ['core', 'sideLeft', 'sideRight'] as const) {
    expect(model.getBoosterBasePosition(id).toArray()).toEqual([inputs[id].worldEnuPosition.x, -11, -4])
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(model.getBoosterQuaternion(id)).x).toBeCloseTo(1)
  }
  model.updateMulti(inputs, true, 0)
  expect(model.getSideStrutsVisible()).toBe(true)
})

it('抛弃芯级只收起并隐藏芯级回收硬件，切回后恢复可见', () => {
  const model = new FalconHeavyModel()
  onTestFinished(() => model.dispose())
  const sample = superHeavyDemo.sample(0)
  const actuator = { ...sample.actuator, legDeployRatio: 1, gridfinDeployRatio: 1 }
  const core = model.boosters.core.object
  const finPivot = core.getObjectByName('grid-fin')!.parent!.parent!
  const legPivot = core.getObjectByName('leg-panel')!.parent!
  model.update(sample.state, sample.derived, actuator, 1)
  const deployedLegAngle = legPivot.rotation.z
  expect(model.isCoreExpendable()).toBe(false)
  for (const expendable of [true, false]) {
    model.setCoreExpendable(expendable)
    model.update(sample.state, sample.derived, actuator, 1)
    expect(model.isCoreExpendable()).toBe(expendable)
    for (const [id, booster] of Object.entries(model.boosters)) {
      const visible: string[] = []
      booster.object.traverseVisible(object => visible.push(object.name))
      const installed = id !== 'core' || !expendable
      for (const name of ['grid-fin', 'leg-hinge', 'leg-foot']) {
        expect(visible.filter(n => n === name)).toHaveLength(installed ? 4 : 0)
      }
      expect(visible.includes('gridfin-housings')).toBe(installed)
    }
    expect(finPivot.rotation.z).toBeCloseTo(expendable ? 0 : -Math.PI / 2)
    if (expendable) expect(legPivot.rotation.z).not.toBeCloseTo(deployedLegAngle)
    else expect(legPivot.rotation.z).toBeCloseTo(deployedLegAngle)
  }
})

function expectedPosition(site: GeodeticSite): THREE.Vector3 {
  const p = preciseGeodeticOffsetEnu(FH_WORLD_ORIGIN, site, EARTH.equatorialRadius, EARTH.polarRadius)
  return new THREE.Vector3(p.east, p.up, -p.north)
}

it('四场址共用 LZ 中点原点，远海甲板、海面和白浪使用同一船位', () => {
  const world = new WorldScenery({ vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS', droneShipSite: null })
  onTestFinished(() => world.dispose())
  expect(world.object.getObjectByName('launch-pad-complex')).toBeDefined()
  expect(world.launchPadPosition).toEqual(expectedPosition(SITES.launchPad))
  expect(world.surfaceHeightAt(world.launchPadPosition.x, world.launchPadPosition.z)).toBeCloseTo(world.launchPadPosition.y)
  for (const [id, site, name] of [['sideLeft', SITES.landingZone, 'lz1-complex'], ['sideRight', SITES.landingZone2, 'lz2-complex']] as const) {
    const pos = world.landingPadPositions[id]
    expect(pos).toEqual(expectedPosition(site))
    expect(world.object.getObjectByName(name)?.getObjectByName('landing-pad')).toBeDefined()
    expect(world.surfaceHeightAt(pos.x, pos.z)).toBeCloseTo(pos.y + site.surfaceElevation - site.elevation)
  }
  const ship = world.object.getObjectByName('ocisly-complex')!
  const pos = world.landingPadPositions.core
  expect(pos).toEqual(expectedPosition(SITES.fhDroneShipSolved))
  expect(ship.position).toEqual(pos)
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(ship.quaternion)
  expect(up.angleTo(new THREE.Vector3(0, 1, 0)) * 180 / Math.PI).toBeCloseTo(9, 0)
  for (const x of [-35, 0, 35]) {
    const deck = ship.localToWorld(new THREE.Vector3(x, 0, 0))
    expect(world.surfaceHeightAt(deck.x, deck.z)).toBeCloseTo(deck.y, 6)
  }
  const sea = ship.getObjectByName('sea-surface') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const water = ship.localToWorld(new THREE.Vector3(90, -DRONE_SHIP_FREEBOARD_M, 0))
  expect(world.surfaceHeightAt(water.x, water.z)).toBeCloseTo(water.y, 2)
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, THREE.IUniform> }
  sea.material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  expect(shader.uniforms.uPatchCenter!.value.toArray()).toEqual([pos.x, pos.z])
  expect(shader.fragmentShader).toContain('shipXZ = worldXZ - uPatchCenter')
})

it('一次性芯级保留发射台和双陆坪，场景没有远海船或海面', () => {
  const world = new WorldScenery({ vehicle: 'FALCON_HEAVY', recoveryMode: 'RTLS', heavyCoreMode: 'EXPENDABLE', droneShipSite: SITES.fhDroneShipSolved })
  onTestFinished(() => world.dispose())
  for (const name of ['launch-pad-complex', 'lz1-complex', 'lz2-complex']) expect(world.object.getObjectByName(name)).toBeDefined()
  for (const name of ['ocisly-complex', 'sea-surface']) expect(world.object.getObjectByName(name)).toBeUndefined()
  const { core, sideLeft } = world.landingPadPositions
  expect(core).toEqual(sideLeft)
  expect(world.targetSurfaceY).toBe(world.surfaceHeightAt(core.x, core.z))
  expect(world.seaLanding).toBe(false)
})

it('双船一次性芯级场景以 ASOG 为参考，ASOG 和 JRTI 共用海面', () => {
  const world = new WorldScenery({ vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS', heavySideMode: 'ASDS',
    heavyCoreMode: 'EXPENDABLE', droneShipSite: null })
  onTestFinished(() => world.dispose())
  for (const name of ['lz1-complex', 'lz2-complex', 'ocisly-complex']) expect(world.object.getObjectByName(name)).toBeUndefined()
  for (const [name, site] of [['asog-complex', SITES.fhDualAsdsSideShipLeftSolved],
    ['jrti-complex', SITES.fhDualAsdsSideShipRightSolved]] as const) {
    expect(world.object.getObjectByName(name)?.position).toEqual(expectedPosition(site))
  }
  expect(world.object.getObjectByName('side-offshore-sea')?.getObjectByName('sea-surface')).toBeDefined()
  expect(world.object.getObjectsByProperty('name', 'sea-surface')).toHaveLength(1)
  expect(world.landingPadPositions.core).toEqual(world.landingPadPositions.sideLeft)
  expect(world.targetSurfaceY).toBe(world.landingPadPositions.sideLeft.y)
})

it('三船按各自站点和当地竖直方向安装，邻近侧船共用中点海面', () => {
  const world = new WorldScenery({ vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS', heavySideMode: 'ASDS', droneShipSite: null })
  onTestFinished(() => world.dispose())
  expect(world.seaLanding).toBe(true)
  expect(world.targetSurfaceY).toBe(world.landingPadPositions.core.y)
  expect(world.object.getObjectByName('launch-pad-complex')).toBeDefined()
  for (const name of ['lz1-complex', 'lz2-complex']) expect(world.object.getObjectByName(name)).toBeUndefined()
  const shared = world.object.getObjectByName('side-offshore-sea')!
  const { sideLeft, sideRight } = world.landingPadPositions
  expect(shared.position.x).toBeCloseTo((sideLeft.x + sideRight.x) / 2)
  expect(shared.position.z).toBeCloseTo((sideLeft.z + sideRight.z) / 2)
  expect(shared.getObjectsByProperty('name', 'sea-surface')).toHaveLength(1)
  expect(world.object.getObjectsByProperty('name', 'sea-surface')).toHaveLength(2)
  for (const [id, name, site] of [
    ['sideLeft', 'asog-complex', SITES.fhSideShipLeftSolved],
    ['sideRight', 'jrti-complex', SITES.fhSideShipRightSolved],
    ['core', 'ocisly-complex', SITES.fhTripleAsdsCoreShipSolved],
  ] as const) {
    const ship = world.object.getObjectByName(name)!
    const pos = expectedPosition(site)
    expect(world.landingPadPositions[id]).toEqual(pos)
    expect(ship.position).toEqual(pos)
    const up = new THREE.Vector3(pos.x, pos.y - world.earthCenterY, pos.z).normalize()
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(ship.quaternion).distanceTo(up)).toBeLessThan(1e-10)
    for (const x of [-35, 0, 35]) {
      const deck = ship.localToWorld(new THREE.Vector3(x, 0, 9))
      expect(world.surfaceHeightAt(deck.x, deck.z)).toBeCloseTo(deck.y, 6)
    }
    const sea = ship.localToWorld(new THREE.Vector3(90, -DRONE_SHIP_FREEBOARD_M, 0))
    expect(Math.abs(world.surfaceHeightAt(sea.x, sea.z) - sea.y)).toBeLessThan(0.1)
    expect(ship.getObjectsByProperty('name', 'sea-surface')).toHaveLength(id === 'core' ? 1 : 0)
  }
})

it('自定义侧船间距超过共享阈值时各用自己的海面', () => {
  const right = { ...SITES.fhSideShipRightSolved, latitude: SITES.fhSideShipRightSolved.latitude + 0.8 }
  const left = { ...SITES.fhSideShipLeftSolved, longitude: SITES.fhSideShipLeftSolved.longitude - 0.5 }
  const world = new WorldScenery({ vehicle: 'FALCON_HEAVY', recoveryMode: 'ASDS', heavySideMode: 'ASDS',
    droneShipSite: SITES.fhDroneShipSolved, sideDroneShipLeftSite: left, sideDroneShipRightSite: right })
  onTestFinished(() => world.dispose())
  expect(world.object.getObjectByName('side-offshore-sea')).toBeUndefined()
  for (const [name, site] of [['asog-complex', left], ['jrti-complex', right], ['ocisly-complex', SITES.fhDroneShipSolved]] as const) {
    const ship = world.object.getObjectByName(name)!
    expect(ship.position).toEqual(expectedPosition(site))
    expect(ship.getObjectsByProperty('name', 'sea-surface')).toHaveLength(1)
  }
})

it('远海接地约束使四个脚垫均贴合倾斜甲板，悬挂压缩时仍保持接触', () => {
  const model = new FalconHeavyModel()
  onTestFinished(() => model.dispose())
  const deck = new THREE.Vector3(1_000_000, -80_000, -1200)
  const tilt = Math.PI / 20
  const normal = new THREE.Vector3(Math.sin(tilt), Math.cos(tilt), 0)
  const up = threeToEnuVector3(normal)
  const sample = superHeavyDemo.sample(0)
  for (const compression of [0.28, 0]) {
    const input = { ...sample,
      state: { ...sample.state, phase: 'TOUCHDOWN' as const },
      derived: { ...sample.derived, enuPosition: { x: 0, y: 0, z: 0.05 },
        groundContact: { surfaceY: 0, upright: true, compression } },
      actuator: { ...sample.actuator, legDeployRatio: 1 },
      worldEnuPosition: threeToEnuVector3(deck.clone().addScaledVector(normal, 0.05)),
      worldEnuVelocity: { x: 0, y: 0, z: 0 },
      worldEnuFrame: { nose: up, belly: { x: 0, y: -1, z: 0 }, up },
    }
    model.updateMulti({ core: input, sideLeft: input, sideRight: input }, false, 0.1)
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, deck)
    const feet = model.boosters.core.object.getObjectsByProperty('name', 'leg-foot') as THREE.Mesh[]
    expect(feet).toHaveLength(4)
    for (const foot of feet) {
      const vertices = foot.geometry.getAttribute('position')
      const vertex = new THREE.Vector3()
      let lowest = Infinity
      for (let i = 0; i < vertices.count; i++) {
        foot.localToWorld(vertex.fromBufferAttribute(vertices, i))
        lowest = Math.min(lowest, plane.distanceToPoint(vertex))
      }
      expect(lowest).toBeCloseTo(0, 5)
    }
  }
})

it('三源共用实例池，按一个 dt 积分，RCS 粒子各随其箭，辉光选择最大节流', () => {
  const pool = new ParticleSystem(7000)
  onTestFinished(() => pool.dispose())
  const context = (x: number, throttle: number): ParticleContext => ({
    phase: 'COAST', dt: 0.1, rocketBase: new THREE.Vector3(x, 10, 0), rocketAxis: new THREE.Vector3(0, 1, 0),
    enginesFiring: 1, throttle, rcsFiring: true, altitude: 0, launchPad: new THREE.Vector3(), targetGroundY: 0,
    seaLanding: false, rcsNozzles: [{ position: new THREE.Vector3(x, 30, 0), direction: new THREE.Vector3(1, 0, 0) }],
  })
  const sources = [context(100, 0.3), context(200, 0.9), context(300, 0.5)]
  pool.updateMulti(sources)
  const attr = pool.object.geometry.getAttribute('iPositionSize')
  expect(attr.count).toBe(7000)
  expect(pool.object.geometry.instanceCount).toBe(15)
  expect([0, 5, 10].map(i => attr.getX(i))).toEqual([100, 200, 300])
  const uniforms = (pool.object.material as THREE.ShaderMaterial).uniforms
  expect(uniforms.uGlowPosition!.value).toEqual(sources[1]!.rocketBase)
  expect(uniforms.uGlowStrength!.value).toBeCloseTo(0.81)
  sources[1]!.rocketBase.x += 1000
  for (const source of sources) source.rcsFiring = false
  pool.updateMulti(sources, true)
  // 速度 20–32 m/s，单步阻尼后向外移约 2 m，若积分三次会消失或越界。
  for (const [i, base] of [[0, 100], [5, 1200], [10, 300]] as const) {
    expect(attr.getX(i) - base).toBeGreaterThan(1)
    expect(attr.getX(i) - base).toBeLessThan(3)
  }
  pool.reset()
  expect(pool.liveCount).toBe(0)
})

it('轨迹弱化后可恢复原来的不透明度', () => {
  const trail = new TrajectoryTrail()
  onTestFinished(() => trail.dispose())
  const line = trail.createWarmupLine()
  trail.setDimmed(true)
  expect(line.material.opacity).toBe(0.25)
  trail.setDimmed(false)
  expect(line.material.opacity).toBe(1)
})
