import * as THREE from 'three'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ActuatorState, CompanionSnapshot, DerivedState, VehicleState } from '@/types'
import { createActuatorState } from '@/vehicle/actuators'
import { NEW_SHEPARD_SPEC } from '@/vehicle/newShepard'
import { NewShepardModel } from './newShepard'
import { createParachuteCluster } from './capsuleChute'
import { WorldScenery } from './world'

const zero = { x: 0, y: 0, z: 0 }
const state: VehicleState = { t: 0, r: zero, v: zero, w: zero, q: { ...zero, w: 1 }, mProp: 0, mRcs: 0, phase: 'PRELAUNCH' }
const vertical: DerivedState = {
  enuPosition: zero, enuVelocity: zero, pitch: Math.PI / 2, yaw: 0, roll: 0,
  altitude: 0, terminalHeight: 0, downrange: 0, speed: 0, groundSpeed: 0, verticalSpeed: 0,
  mach: 0, dynamicPressure: 0, axialAccel: 0, aoa: 0, mass: 1, airDensity: 1, comOffset: 0, inertia: zero,
}
const idle = createActuatorState(NEW_SHEPARD_SPEC)
const capsuleFrame = { nose: { x: 0, y: 0, z: 1 }, belly: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 } }
const snapshot = (phase: CompanionSnapshot['phase'], drogue = 0, main = 0): CompanionSnapshot => ({
  phase, state, enuPosition: { x: 12, y: 19, z: 31 }, enuVelocity: zero, enuFrame: capsuleFrame,
  altitudeM: 1151, altitudeAglM: 31, speedMs: 7, verticalSpeedMs: -7, mach: 0.02, dynamicPressurePa: 25,
  // 顺序不构成契约，按级的 id 选择伞具。
  chuteState: [{ id: 'main', canopyCount: 3, inflation: main }, { id: 'drogue', canopyCount: 2, inflation: drogue }],
  retroActive: phase === 'RETRO_CUSHION', outcome: null, distanceFromPadM: 22.5,
})

function vehicle() {
  const model = new NewShepardModel()
  onTestFinished(() => model.dispose())
  return model
}

function bounds(node: THREE.Object3D) {
  node.updateWorldMatrix(true, false)
  return new THREE.Box3().setFromObject(node, true)
}

it('推进模块高 14.5 m、筒径 3.7 m，外环悬空并经四组支臂固定', () => {
  const model = vehicle()
  const stage = model.object.getObjectByName('ns-propulsion-module')!
  expect(bounds(stage).min.y).toBeCloseTo(0, 6)
  expect(bounds(stage).max.y).toBeCloseTo(14.5, 6)
  expect(bounds(stage.getObjectByName('ns-barrel')!).getSize(new THREE.Vector3()).x).toBeCloseTo(3.7, 5)
  const ring = stage.getObjectByName('ns-ring-fin')!
  const diameter = bounds(ring).getSize(new THREE.Vector3()).x
  expect(diameter).toBeGreaterThan(4.2)
  expect(diameter).toBeLessThan(4.35)
  const upward = new THREE.Raycaster(new THREE.Vector3(1.92, 12.5, 0), new THREE.Vector3(0, 1, 0))
  expect(upward.intersectObject(ring)).toHaveLength(0)
  expect(stage.getObjectsByProperty('name', 'ns-ring-struts')).toHaveLength(4)
  expect(stage.getObjectsByProperty('name', 'ns-wedge-fin')).toHaveLength(4)
  expect(model.getRcsMounts()).toHaveLength(4)
})

it('八扇弧板逐级外翻到 75°，四片尾舵分别随各自的执行器转动', () => {
  const model = vehicle()
  const brakes = model.object.getObjectsByProperty('name', 'ns-drag-brake')
  expect(brakes).toHaveLength(8)
  for (const ratio of [0, 0.5, 1, 0.25]) {
    model.setDragBrakeDeploy(ratio)
    brakes.forEach((brake, index) => {
      expect(brake.rotation.z).toBeCloseTo(-ratio * 75 * Math.PI / 180)
      const tip = brake.localToWorld(new THREE.Vector3(0, 0.8, 0))
      expect(Math.hypot(tip.x, tip.z)).toBeCloseTo(2.105 + 0.8 * Math.sin(ratio * 75 * Math.PI / 180), 6)
      const angle = index * Math.PI / 4
      expect(Math.cos(angle) * tip.x - Math.sin(angle) * tip.z).toBeGreaterThan(2)
      expect(brake.getObjectByName('ns-brake-ribs')).toBeDefined()
    })
  }
  const angles: ActuatorState['gridfinActual'] = [0.25, -0.17, 0.1, -0.33]
  model.update(state, vertical, { ...idle, gridfinActual: angles })
  const fins = model.object.getObjectsByProperty('name', 'ns-aft-fin')
  expect(fins.map(fin => fin.rotation.x)).toEqual(angles)
  model.reset()
  expect(fins.every(fin => fin.rotation.x === 0)).toBe(true)
  expect(brakes.every(hinge => hinge.rotation.z === 0)).toBe(true)
})

it('发动机绕喉部摆动，挂点始终位于真实钟口中心，半径与尾焰吻合', () => {
  const model = vehicle()
  const [exit] = model.getEngineExhaustMounts()
  const bell = model.object.getObjectByName('ns-be3pm-bell') as THREE.Mesh
  const p = bell.geometry.getAttribute('position')
  const rim: THREE.Vector3[] = []
  const bottom = bounds(bell).min.y
  for (let i = 0; i < p.count; i++) {
    const v = bell.localToWorld(new THREE.Vector3().fromBufferAttribute(p, i))
    if (Math.abs(v.y - bottom) < 1e-6) rim.push(new THREE.Vector3().fromBufferAttribute(p, i))
  }
  expect(rim.length).toBeGreaterThan(50)
  for (const [pitch, yaw] of [[0, 0], [0.08, -0.06]]) {
    model.update(state, vertical, { ...idle, gimbalPitch: pitch, gimbalYaw: yaw })
    const center = exit!.getWorldPosition(new THREE.Vector3())
    const direction = new THREE.Vector3(0, -1, 0).applyQuaternion(exit!.getWorldQuaternion(new THREE.Quaternion()))
    const radius = Math.max(...rim.map(point => {
      const offset = bell.localToWorld(point.clone()).sub(center)
      expect(offset.dot(direction)).toBeCloseTo(0, 6)
      return offset.length()
    }))
    expect(radius).toBeCloseTo(model.plumeProfile.exitRadii[0]!, 5)
    expect(direction.x).toBeCloseTo(Math.sin(yaw), 5)
    if (pitch) expect(Math.hypot(center.x, center.z)).toBeGreaterThan(0.08)
  }
})

it('舱门先行打开，四腿绕开尾翼和喷口，整段展开无穿地，脚垫接触跨度 7.8 m', () => {
  const model = vehicle()
  const legs = model.object.getObjectsByProperty('name', 'ns-leg')
  const doors = model.object.getObjectsByProperty('name', 'ns-leg-door')
  expect(legs).toHaveLength(4)
  expect(doors).toHaveLength(4)
  expect(legs.every(leg => !leg.visible)).toBe(true)
  for (let step = 1; step <= 24; step++) {
    model.update(state, vertical, { ...idle, legDeployRatio: step / 24 })
    model.object.updateMatrixWorld(true)
    for (const [i, leg] of legs.entries()) {
      const door = doors[i]!
      expect(door.rotation.z).toBeLessThan(0)
      expect(bounds(door).min.y).toBeGreaterThan(0.09)
      const foot = leg.getObjectByName('ns-leg-foot')!
      const sole = bounds(foot)
      expect(sole.min.y).toBeGreaterThan(-0.000001)
      const center = foot.getWorldPosition(new THREE.Vector3())
      // 腿位在两相邻尾翼正中，主柱从铰点至脚踝的视线不穿门板。
      expect(Math.abs(Math.abs(center.x) - Math.abs(center.z))).toBeLessThan(1e-5)
      expect(Math.hypot(center.x, center.z)).toBeGreaterThan(1.1)
      const root = leg.getWorldPosition(new THREE.Vector3())
      const direction = center.clone().sub(root)
      const ray = new THREE.Raycaster(root, direction.clone().normalize(), 0, direction.length())
      expect(ray.intersectObject(door)).toHaveLength(0)
      if (step === 24) {
        expect(sole.min.y).toBeCloseTo(0, 6)
        const farEdge = foot.localToWorld(new THREE.Vector3(0.245, 0, 0))
        expect(Math.hypot(farEdge.x, farEdge.z) * 2).toBeCloseTo(7.8, 5)
      }
    }
  }
  model.update(state, { ...vertical, pitch: Math.PI / 2 - 0.018,
    groundContact: { surfaceY: 6, compression: 0.09, upright: true } }, { ...idle, legDeployRatio: 1 })
  for (const leg of legs) expect(bounds(leg.getObjectByName('ns-leg-foot')!).min.y).toBeCloseTo(6, 5)
  model.reset()
  expect(doors.every(door => door.rotation.z === 0)).toBe(true)
})

it('洁净与微熏黑贴图切换可逆，尾裙变暗且保留上部羽毛与字标', () => {
  const model = vehicle()
  const skin = (model.object.getObjectByName('ns-barrel') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material
  const clean = skin.map as THREE.DataTexture
  model.setSootEnabled(true)
  const soot = skin.map as THREE.DataTexture
  expect(clean).toBeInstanceOf(THREE.DataTexture)
  expect(soot).toBeInstanceOf(THREE.DataTexture)
  expect(soot).not.toBe(clean)
  const { data, width, height } = clean.image
  const pixel = (x: number, y: number) => 4 * (x + width * Math.floor(y * height))
  expect(soot.image.data![pixel(16, 0.1)]).toBeLessThan(data![pixel(16, 0.1)])
  let featherInk = 0, wordInk = 0
  for (let y = Math.floor(height * 0.35); y < height * 0.7; y += 2) {
    for (let x = 0; x < width / 2; x++) {
      const i = 4 * (y * width + x)
      if (data![i + 2]! > data![i]! * 2) {
        if (x < 145) featherInk++
        else wordInk++
      }
    }
  }
  expect(featherInk).toBeGreaterThan(600)
  expect(wordInk).toBeGreaterThan(600)
  const i = pixel(23, 0.75)
  expect(soot.image.data!.slice(i, i + 4)).toEqual(data!.slice(i, i + 4))
  model.setSootEnabled(false)
  expect(skin.map).toBe(clean)
})

it('舱底紧贴倾斜推进模块分离面，分离后独立采用快照的位置和朝向', () => {
  const model = vehicle()
  const capsule = model.setCompanionState(null)
  expect(bounds(capsule).getSize(new THREE.Vector3()).x).toBeCloseTo(3.8, 5)
  expect(bounds(capsule).getSize(new THREE.Vector3()).y).toBeCloseTo(4, 5)
  for (let i = 0; i < 6; i++) {
    expect(capsule.getObjectByName('ns-window-' + i)).toBeInstanceOf(THREE.Mesh)
    expect(capsule.getObjectByName('ns-window-frame-' + i)).toBeInstanceOf(THREE.Mesh)
  }
  model.update(state, { ...vertical, pitch: 0.8, yaw: 0.9, enuPosition: { x: 2, y: 7, z: 25 } }, idle)
  expect(capsule.position.distanceTo(new THREE.Vector3(0, 14.5, 0).applyQuaternion(model.getBodyQuaternion())
    .add(model.getBasePosition()))).toBeLessThan(1e-6)
  expect(capsule.quaternion.angleTo(model.getBodyQuaternion())).toBeLessThan(1e-6)
  expect(model.getFramingPosition().distanceTo(model.getBasePosition())).toBeCloseTo(18.5 / 2)
  const separated = model.setCompanionState(snapshot('COASTING'))
  expect(separated).toBe(capsule)
  expect(separated.position.toArray()).toEqual([12, 31, -19])
  expect(separated.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0)
  expect(model.getFramingPosition().distanceTo(model.getBodyPosition())).toBeCloseTo(0)
  model.update(state, vertical, idle)
  expect(separated.position.toArray()).toEqual([12, 31, -19])
  model.reset()
  expect(capsule.position.y).toBeCloseTo(14.5)
})

it('双级伞先牵直绳束再充满，切伞后只有下一级可见，反推扬尘扩散至触地后消散', () => {
  const model = vehicle()
  const capsule = model.setCompanionState(null)
  const drogue = capsule.getObjectByName('ns-drogue')!, main = capsule.getObjectByName('ns-main')!
  expect(drogue.visible || main.visible).toBe(false)
  for (const [phase, stage, count] of [['DROGUE_DESCENT', drogue, 2], ['MAIN_CHUTE_DESCENT', main, 3]] as const) {
    const set = (f: number) => model.setCompanionState(snapshot(phase, stage === drogue ? f : 0, stage === main ? f : 0))
    set(0.26)
    expect(stage.visible).toBe(true)
    expect((stage === drogue ? main : drogue).visible).toBe(false)
    const open = stage.getObjectByName('canopy-0')!
    const firstWidth = open.scale.x, firstHeight = open.position.y
    set(1)
    expect(firstHeight).toBeGreaterThan(open.position.y * 0.93)
    expect(firstWidth).toBeLessThan(open.scale.x * 0.08)
    const canopies = open.parent!.children.filter(o => o instanceof THREE.Mesh)
    expect(canopies).toHaveLength(count)
    for (const [i, canopy] of canopies.entries()) {
      const lines = stage.getObjectByName('lines-' + i) as THREE.LineSegments
      const cords = lines.geometry.getAttribute('position')
      expect(cords.count).toBeGreaterThanOrEqual(16)
      const vertex = canopy.geometry.getAttribute('position')
      const hem = Array.from({ length: vertex.count }, (_, j) => canopy.localToWorld(new THREE.Vector3().fromBufferAttribute(vertex, j)))
      for (let j = 0; j < cords.count; j += 2) {
        const origin = lines.localToWorld(new THREE.Vector3().fromBufferAttribute(cords, j))
        const tip = lines.localToWorld(new THREE.Vector3().fromBufferAttribute(cords, j + 1))
        expect(origin.distanceTo(stage.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-6)
        expect(hem.some(p => p.distanceToSquared(tip) < 1e-9)).toBe(true)
      }
      for (const next of canopies.slice(i + 1)) {
        expect(canopy.position.distanceTo(next.position)).toBeGreaterThan(canopy.scale.x + next.scale.x)
      }
    }
  }
  const fired = { ...snapshot('RETRO_CUSHION', 0, 1), altitudeAglM: 1.4 }
  model.setCompanionState(fired)
  const dust = model.object.getObjectByName('capsule-retro-dust')!
  expect(dust.visible).toBe(true)
  expect(dust.position.y).toBeCloseTo(capsule.position.y - 1.4)
  const landed = { ...snapshot('TOUCHDOWN', 0, 1), state: { ...state, t: 0.3 } }
  model.setCompanionState(landed)
  expect(main.visible || drogue.visible).toBe(false)
  expect(dust.visible).toBe(true)
  model.update(state, vertical, idle, 4)
  model.setCompanionState(landed)
  expect(dust.visible).toBe(false)
})

it('可复用单伞支持环带和棋盘图案，确定性摆动不依赖渲染帧序', () => {
  const maps: Uint8Array[] = []
  for (const pattern of ['rings', 'checker', 'stripes'] as const) {
    const cluster = createParachuteCluster({ canopyCount: 1, canopyRadius: 4, riserLength: 9,
      pattern, primaryColor: 0xffffff, secondaryColor: 0xff6411 })
    onTestFinished(() => cluster.dispose())
    const canopy = cluster.object.getObjectByName('canopy-0') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const tex = canopy.material.map as THREE.DataTexture
    expect(tex).toBeInstanceOf(THREE.DataTexture)
    maps.push(tex.image.data as Uint8Array)
    cluster.update(1, 3)
    const initial = canopy.getWorldPosition(new THREE.Vector3())
    cluster.update(1, 5)
    expect(canopy.getWorldPosition(new THREE.Vector3()).distanceTo(initial)).toBeGreaterThan(0.01)
    cluster.update(1, 3)
    expect(canopy.getWorldPosition(new THREE.Vector3()).distanceTo(initial)).toBe(0)
  }
  expect(maps[0]!.some((v, i) => v !== maps[1]![i])).toBe(true)
  expect(maps[1]!.some((v, i) => v !== maps[2]![i])).toBe(true)
  expect(maps[0]!.some((v, i) => v !== maps[2]![i])).toBe(true)
})

it('Corn Ranch 承座托住尾裙，真实喷口截面的射线穿过地形开口直抵沟底', () => {
  const model = vehicle()
  const world = new WorldScenery({ vehicle: 'NEW_SHEPARD', recoveryMode: 'RTLS', droneShipSite: null })
  onTestFinished(() => world.dispose())
  const pad = world.launchPadPosition
  model.update(state, { ...vertical, enuPosition: { x: pad.x, y: -pad.z, z: pad.y } }, idle)
  world.object.updateMatrixWorld(true)
  const exit = model.getEngineExhaustMounts()[0]!
  const down = new THREE.Vector3(0, -1, 0)
  const launch = world.object.getObjectByName('corn-ranch-launch')!
  const land = world.object.getObjectByName('land-patch')!
  for (const r of [0, model.plumeProfile.exitRadii[0]!]) for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4
    const origin = exit.localToWorld(new THREE.Vector3(r * Math.cos(a), 0, r * Math.sin(a)))
    const [hit] = new THREE.Raycaster(origin, down).intersectObjects([land, launch])
    expect(hit?.object.name).toBe('corn-ranch-trench-floor')
    expect(hit!.point.y).toBeLessThan(pad.y - 2)
  }
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2
    const origin = pad.clone().add(new THREE.Vector3(1.58 * Math.cos(a), 0.05, 1.58 * Math.sin(a)))
    const [hit] = new THREE.Raycaster(origin, down).intersectObject(launch)
    expect(hit?.object.name).toBe('launch-mount-top')
    expect(hit!.point.y).toBeCloseTo(bounds(model.object.getObjectByName('ns-base-ring')!).min.y, 5)
  }
  const target = world.landingPadPositions.core
  expect(pad.z - target.z).toBeCloseTo(3205, -1)
  expect(pad.x).toBeCloseTo(target.x, 3)
  expect(bounds(world.object.getObjectByName('landing-pad')!).getSize(new THREE.Vector3()).x).toBeCloseTo(44)
})

it('所有模型与场站几何、材质、贴图（含备用熏黑图和着色器采样器）各释放一次', () => {
  const model = new NewShepardModel()
  const world = new WorldScenery({ vehicle: 'NEW_SHEPARD', recoveryMode: 'RTLS', droneShipSite: null })
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  function collect(root: THREE.Object3D) {
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh || node instanceof THREE.LineSegments)) return
      resources.add(node.geometry)
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        resources.add(material)
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) resources.add(value)
        if (material instanceof THREE.ShaderMaterial) for (const { value } of Object.values(material.uniforms)) {
          if (value instanceof THREE.Texture) resources.add(value)
        }
      }
    })
  }
  collect(model.object)
  model.setSootEnabled(true)
  collect(model.object)
  collect(world.object)
  const calls = [...resources].map(resource => vi.spyOn(resource, 'dispose'))
  // 尾焰系统可在模型构建之后向挂点添加自有资源。
  const guest = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  const guestDispose = vi.spyOn(guest.geometry, 'dispose')
  model.getEngineExhaustMounts()[0]!.add(guest)
  model.dispose()
  world.dispose()
  expect(calls.every(call => call.mock.calls.length === 1)).toBe(true)
  expect(guestDispose).not.toHaveBeenCalled()
  guest.geometry.dispose()
  guest.material.dispose()
})
