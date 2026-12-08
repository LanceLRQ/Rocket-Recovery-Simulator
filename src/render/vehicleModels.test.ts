import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { ActuatorState, DerivedState, NetCatchMechanismState, Phase, VehicleState } from '@/types'
import { TOWER } from '@/core/constants'
import { NET_GANTRY } from '@/core/netGeometry'
import { BOOSTER_CATCH_PIN_HEIGHT, BOOSTER_LENGTH, BOOSTER_RADIUS, SuperHeavyModel } from './superHeavy'
import { SHIP_CATCH_PIN_HEIGHT, SHIP_LENGTH, SHIP_RADIUS, StarshipModel, shipHeatingLevel, shipRadiusAt } from './starship'
import { RocketModel } from './rocket'
import { NewGlennModel } from './newGlenn'
import { Zhuque3Model } from './zhuque3'
import { loadVehicleModel } from './vehicleLoader'
import { CZ10BModel } from './cz10b'
import { firingEngineIndices } from './plume'
import { buildStarbase } from './starbase'
import { starshipDemo, superHeavyDemo } from './demoStarship'

function sample(phase: Phase, t = 0, position = { x: 0, y: 0, z: 0 }): { state: VehicleState; derived: DerivedState; actuator: ActuatorState } {
  const state: VehicleState = {
    t,
    r: { x: 0, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: 0,
    mRcs: 0,
    phase,
  }
  const derived: DerivedState = {
    altitude: position.z,
    terminalHeight: position.z,
    downrange: 0,
    speed: 0,
    groundSpeed: 0,
    verticalSpeed: 0,
    mach: 0,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 1,
    airDensity: 1.225,
    pitch: Math.PI / 2,
    yaw: 0,
    roll: 0,
    enuPosition: position,
    enuVelocity: { x: 0, y: 0, z: 0 },
    comOffset: 30,
    inertia: { x: 1, y: 1, z: 1 },
  }
  const actuator: ActuatorState = {
    throttleActual: 0,
    enginesFiring: 0,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
  }
  return { state, derived, actuator }
}

function boxOf(root: THREE.Object3D, name: string): THREE.Box3 {
  const box = new THREE.Box3()
  root.updateWorldMatrix(true, true)
  root.traverse((o) => {
    if (o instanceof THREE.Mesh && o.name === name) box.expandByObject(o)
  })
  return box
}

it('新格伦通过加载器提供 1+6 个与推力档位对应的喷口', async () => {
  const model = await loadVehicleModel('NEW_GLENN')
  const { state, derived, actuator } = sample('MECO')
  model.update(state, derived, actuator, 0)
  const mounts = model.getEngineExhaustMounts()
  const position = () => mounts.map(mount => mount.getWorldPosition(new THREE.Vector3()))
  const undeflected = position()
  expect(model.plumeProfile.propellant).toBe('METHANE')
  expect(model.plumeProfile.exitRadii).toHaveLength(7)
  expect(mounts).toHaveLength(7)
  expect(Math.hypot(undeflected[0]!.x, undeflected[0]!.z)).toBeCloseTo(0)
  expect(model.plumeProfile.firingIndices(7)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(model.plumeProfile.firingIndices(3)).toEqual([0, 1, 4])
  expect(model.plumeProfile.firingIndices(1)).toEqual([0])

  model.update(state, derived, { ...actuator, gimbalPitch: 0.05 }, 0)
  expect(position().flatMap((point, index) => point.equals(undeflected[index]!) ? [] : [index])).toEqual([0, 1, 4])
  model.dispose()
})

it.each([
  ['FALCON9', RocketModel, 'KEROSENE'],
  ['CZ10B', CZ10BModel, 'KEROSENE'],
  ['NEW_GLENN', NewGlennModel, 'METHANE'],
  ['SUPER_HEAVY', SuperHeavyModel, 'METHANE'],
  ['STARSHIP', StarshipModel, 'METHANE'],
  ['zhuque3', Zhuque3Model, 'METHANE'],
] as const)('%s 的尾焰配色由推进剂决定', (_, Model, propellant) => {
  const model = new Model()
  expect(model.plumeProfile.propellant).toBe(propellant)
  expect(model.plumeProfile).not.toHaveProperty('palette')
  model.dispose()
})

it.each([
  ['猎鹰 9 号', RocketModel, 'LIFTOFF'],
  ['超重型助推器', SuperHeavyModel, 'LIFTOFF'],
  ['朱雀三号', Zhuque3Model, 'LIFTOFF'],
  ['新格伦', NewGlennModel, 'LIFTOFF'],
  ['长征十号乙', CZ10BModel, 'LIFTOFF'],
  ['星舰上面级', StarshipModel, 'HYPERSONIC_ENTRY'],
] as const)('%s 的模型鼻轴和腹轴连续穿过上下两个竖直极点', (_, Model, phase) => {
  const model = new Model()
  const s = sample(phase)
  s.state.r.x = 6.4e6
  const zAxis = new THREE.Vector3(0, 0, 1)
  for (const pole of [Math.PI / 2, -Math.PI / 2]) {
    let previous: THREE.Quaternion | undefined
    for (const offset of [-0.06, -0.04, -0.00005, 0, 0.00005, 0.04, 0.06]) {
      const angle = pole + offset
      const east = Math.cos(angle)
      const up = Math.sin(angle)
      s.derived.pitch = Math.asin(up)
      s.derived.yaw = Math.sign(east) * Math.PI / 2
      s.derived.targetEnuFrame = {
        nose: { x: east, y: 0, z: up },
        belly: { x: 0, y: -1, z: 0 },
        up: { x: 0, y: 0, z: 1 },
      }
      model.update(s.state, s.derived, s.actuator, 0)
      const q = model.getBodyQuaternion()
      const expected = new THREE.Quaternion().setFromAxisAngle(zAxis, angle - Math.PI / 2)
      expect(q.angleTo(expected)).toBeLessThan(1e-7)
      if (previous) expect(q.angleTo(previous)).toBeLessThan(0.05)
      previous = q.clone()
    }
  }
  model.dispose()
})

it.each([
  ['猎鹰 9 号', RocketModel, ['engine-nozzle', 'octaweb-flanges']],
  ['超重型助推器', SuperHeavyModel, ['booster-nozzle', 'booster-chines', 'booster-raceways', 'booster-gridfin-housings', 'hot-stage-ring']],
  ['星舰上面级', StarshipModel, ['ship-sl-nozzle', 'ship-rvac-nozzle', 'ship-aft-flanges', 'ship-hinge-windward', 'ship-hinge-leeward', 'ship-raceway', 'ship-payload-door']],
] as const)('%s 的外观细节网格都有有限的顶点、法线、UV 和包围盒', (_, Model, names) => {
  const model = new Model()
  for (const name of names) {
    const meshes = model.object.getObjectsByProperty('name', name) as THREE.Mesh[]
    expect(meshes.length, name).toBeGreaterThan(0)
    for (const geometry of new Set(meshes.map(mesh => mesh.geometry))) {
      for (const attr of Object.values(geometry.attributes)) expect(attr.array.every(Number.isFinite), name).toBe(true)
    }
    const { min, max } = boxOf(model.object, name)
    expect([...min, ...max].every(Number.isFinite), name).toBe(true)
  }
  model.dispose()
})

it('超重外环 20 台喷管合批，无独立外置护套，喷口保持在箭体径向包络内', () => {
  const model = new SuperHeavyModel()
  const nozzles = model.object.getObjectsByProperty('name', 'booster-nozzle')
  expect(nozzles).toHaveLength(14)
  const batch = nozzles.find(o => o instanceof THREE.InstancedMesh)!
  expect(batch.count).toBe(20)
  const mounts = model.getEngineExhaustMounts()
  expect(model.object.getObjectByName('booster-engine-shrouds')).toBeUndefined()
  const matrix = new THREE.Matrix4()
  const point = new THREE.Vector3()
  const positions = batch.geometry.getAttribute('position')
  for (let i = 0; i < batch.count; i++) {
    batch.getMatrixAt(i, matrix)
    const center = new THREE.Vector3().setFromMatrixPosition(matrix)
    const exit = mounts[i + 13]!
    expect(center.distanceTo(exit.parent!.position)).toBeLessThan(1e-6)
    expect(exit.position.y).toBe(-1.8)
    let radius = 0
    for (let j = 0; j < positions.count; j++) {
      point.fromBufferAttribute(positions, j).applyMatrix4(matrix)
      radius = Math.max(radius, Math.hypot(point.x, point.z))
    }
    expect(radius).toBeLessThanOrEqual(BOOSTER_RADIUS + 1e-6)
  }
  model.dispose()
})

it('V3 热分离桁架高 3.6 m，中央高度交替命中立柱、斜撑和三角排气窗', () => {
  const model = new SuperHeavyModel()
  model.object.updateMatrixWorld(true)
  const ring = model.object.getObjectByName('hot-stage-ring')!
  const bounds = boxOf(model.object, ring.name)
  expect(bounds.min.y).toBeCloseTo(68.7, 5)
  expect(bounds.max.y).toBeCloseTo(72.3, 5)
  const ray = new THREE.Raycaster()
  ray.far = 1.25
  for (let i = 0; i < 16; i++) {
    for (const [offset, y, hit] of [
      [0, 70.5, true], [0.25, 70.5, false], [0.5, 70.5, true], [0.75, 70.5, false],
      [0.25, 69, true], [0.25, 72, true],
    ] as const) {
      const angle = (i + offset) * Math.PI * 2 / 16
      const x = Math.cos(angle)
      const z = -Math.sin(angle)
      ray.set(new THREE.Vector3(5 * x, y, 5 * z), new THREE.Vector3(-x, 0, -z))
      expect(ray.intersectObject(ring, false).length > 0).toBe(hit)
    }
  }
  const dome = boxOf(model.object, 'booster-forward-dome')
  expect(dome.min.y).toBeGreaterThan(68.7)
  expect(dome.max.y).toBeGreaterThan(70)
  expect(dome.max.y).toBeLessThan(72.3)
  expect(model.object.getObjectByName('booster-stringers')).toBeUndefined()
  expect(model.object.getObjectByName('booster-conduits')).toBeUndefined()
  model.dispose()
})

it('梅林和星舰发动机新增细节保持在原有喷口包络内，排气点与出口齐平', () => {
  for (const model of [new RocketModel(), new StarshipModel()]) {
    const mounts = model.getEngineExhaustMounts()
    const falcon = model instanceof RocketModel
    expect(mounts).toHaveLength(falcon ? 9 : 6)
    for (const [i, exit] of mounts.entries()) {
      const meshName = falcon ? 'engine-nozzle' : i < 3 ? 'ship-sl-nozzle' : 'ship-rvac-nozzle'
      const radius = falcon ? 0.4 : i < 3 ? 0.6 : 1.15
      const nozzle = exit.parent!.getObjectByName(meshName) as THREE.Mesh
      const p = nozzle.geometry.getAttribute('position')
      let maxRadius = 0
      let minY = Infinity
      for (let j = 0; j < p.count; j++) {
        maxRadius = Math.max(maxRadius, Math.hypot(p.getX(j), p.getZ(j)))
        minY = Math.min(minY, p.getY(j))
      }
      expect(maxRadius).toBeCloseTo(radius, 4)
      expect(minY).toBeCloseTo(exit.position.y, 6)
      if (!falcon) expect(exit.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(-0.3, 6)
    }
    model.dispose()
  }
})

it('星舰四片襟翼在 0°～90° 扫掠中避开箭体和固定整流罩', () => {
  const model = new StarshipModel()
  const flaps = model.object.getObjectsByProperty('name', 'ship-flap') as THREE.Mesh[]
  const covers = ['ship-hinge-windward', 'ship-hinge-leeward'].map(name => {
    const mesh = model.object.getObjectByName(name) as THREE.Mesh
    return mesh.geometry.getAttribute('position')
  })
  const points: THREE.Vector3[] = []
  const point = new THREE.Vector3()
  const angle = Math.PI / 2
  model.body.setFlapAngles([angle, angle, angle, angle])
  model.object.updateMatrixWorld(true)
  for (const flap of flaps) {
    const p = flap.geometry.getAttribute('position')
    const side = Math.sign(flap.parent!.position.x)
    flap.geometry.computeBoundingBox()
    const { min, max } = flap.geometry.boundingBox!
    const roots = [min.y, max.y].map(y => {
      let x = Infinity
      for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i) - y) < 1e-5) x = Math.min(x, side * p.getX(i))
      return new THREE.Vector3(side * x, y, 0)
    })
    const root = flap.localToWorld(roots[0]!.clone())
    const axis = roots[1]!.clone().sub(roots[0]!).normalize()
    const outward = new THREE.Vector3(side * axis.y, -side * axis.x, 0)
    let coverMax = -Infinity
    let flapMin = Infinity
    for (const p of covers) {
      for (let i = 0; i < p.count; i++) {
        if (Math.sign(p.getX(i)) !== side || Math.abs(p.getY(i) - flap.parent!.position.y) > (max.y - min.y) / 2 + 1) continue
        coverMax = Math.max(coverMax, point.fromBufferAttribute(p, i).sub(root).dot(outward))
      }
    }
    points.length = 0
    for (let i = 0; i < p.count; i++) points.push(new THREE.Vector3().fromBufferAttribute(p, i))
    for (let i = 0; i <= 40; i++) {
      for (const z of [min.z, 0, max.z]) points.push(roots[0]!.clone().lerp(roots[1]!, i / 40).setZ(z))
    }
    let skinGap = Infinity
    for (let i = 0; i <= 36; i++) {
      const delta = i * angle / 36
      model.body.setFlapAngles([delta, delta, delta, delta])
      model.object.updateMatrixWorld(true)
      for (const vertex of points) {
        point.copy(vertex).applyMatrix4(flap.matrixWorld)
        skinGap = Math.min(skinGap, Math.hypot(point.x, point.z) - shipRadiusAt(point.y))
        flapMin = Math.min(flapMin, point.sub(root).dot(outward))
      }
    }
    expect(skinGap).toBeGreaterThan(0.025)
    expect(flapMin - coverMax).toBeGreaterThan(0.02)
    model.body.setFlapAngles([angle, angle, angle, angle])
    model.object.updateMatrixWorld(true)
  }
  model.dispose()
})

it.each([
  [RocketModel, 'grid-fin', 4, true],
  [Zhuque3Model, 'zq3-grid-fin', 4, true],
  [SuperHeavyModel, 'booster-grid-fin', 3, false],
] as const)('%s 的 +x 齿缘收起朝外、展开朝向箭底', (Model, name, count, folds) => {
  const model = new Model()
  const s = sample('AERO_DESCENT')
  for (const ratio of [0, 1]) {
    model.update(s.state, s.derived, { ...s.actuator, gridfinDeployRatio: ratio }, 0.1)
    model.object.updateMatrixWorld(true)
    const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(model.getBodyQuaternion())
    const fins = model.object.getObjectsByProperty('name', name)
    expect(fins).toHaveLength(count)
    for (const fin of fins) {
      const front = new THREE.Vector3(1, 0, 0).transformDirection(fin.matrixWorld)
      const radial = fin.getWorldPosition(new THREE.Vector3()).sub(model.getBasePosition()).projectOnPlane(axis).normalize()
      if (folds && ratio === 0) expect(front.dot(radial)).toBeCloseTo(1, 6)
      else expect(front.dot(axis)).toBeCloseTo(-1, 6)
    }
  }
  model.dispose()
})

it('朱雀三号四腿收起时跨过固定拱罩，展开全程保持有效几何和触地净空', () => {
  const model = new Zhuque3Model()
  const s = sample('LANDING_BURN')
  const legs = model.object.getObjectsByProperty('name', 'zq3-landing-leg')
  model.object.updateMatrixWorld(true)
  expect(legs).toHaveLength(4)
  const ray = new THREE.Raycaster()
  for (const leg of legs) {
    const cover = leg.getObjectByName('zq3-leg-fairing')!
    const blister = leg.getObjectByName('zq3-skirt-blister')!
    const inward = new THREE.Vector3(-1, 0, 0).transformDirection(leg.matrixWorld)
    const hits = (z: number, target: THREE.Object3D) => {
      ray.set(leg.localToWorld(new THREE.Vector3(1, 0.25, z)), inward)
      return ray.intersectObject(target, false).length > 0
    }
    expect(hits(0, cover)).toBe(false)
    expect(hits(0, blister)).toBe(true)
    for (const z of [-0.85, 0.85]) expect(hits(z, cover)).toBe(true)
    leg.traverse(object => {
      if (object instanceof THREE.Mesh) {
        expect(object.geometry.getAttribute('position').array.every(Number.isFinite)).toBe(true)
      }
    })
  }

  const bounds = new THREE.Box3()
  for (let step = 0; step <= 40; step++) {
    model.update(s.state, s.derived, { ...s.actuator, legDeployRatio: step / 40 }, 0)
    for (const leg of legs) {
      expect(bounds.setFromObject(leg, true).min.y).toBeGreaterThanOrEqual(-1e-6)
      if (step === 40) expect(bounds.setFromObject(leg.getObjectByName('zq3-foot')!, true).min.y).toBeCloseTo(0, 6)
    }
  }
  model.update({ ...s.state, phase: 'TOUCHDOWN' }, { ...s.derived, pitch: Math.PI / 2 - 0.004 }, {
    ...s.actuator, legDeployRatio: 1,
  }, 0)
  model.object.updateMatrixWorld(true)
  for (const leg of legs) expect(bounds.setFromObject(leg, true).min.y).toBeCloseTo(0, 6)
  for (const compression of [0.08, 0.32, 0.16, 0]) {
    model.update({ ...s.state, phase: 'TOUCHDOWN' }, {
      ...s.derived,
      pitch: Math.PI / 2 - compression * 0.16,
      groundContact: { surfaceY: 0, compression, upright: true },
    }, { ...s.actuator, legDeployRatio: 1 }, 1 / 60)
    model.object.updateMatrixWorld(true)
    for (const leg of legs) {
      expect(bounds.setFromObject(leg.getObjectByName('zq3-foot')!, true).min.y).toBeCloseTo(0, 5)
    }
  }
  model.dispose()
})

describe('超重模型', () => {
  const model = new SuperHeavyModel()
  const s = sample('PRELAUNCH')
  model.update(s.state, s.derived, s.actuator, 0)

  it('原点 = 尾裙底面：箭体最低处（不含喷管）在 y=0，热分离环顶端在 72.3 m', () => {
    expect(boxOf(model.object, 'booster-aft-skirt').min.y).toBeCloseTo(0, 6)
    expect(boxOf(model.object, 'hot-stage-ring').max.y).toBeCloseTo(BOOSTER_LENGTH, 1)
  })

  it('33 台喷管半嵌尾裙，排气挂点齐平于喷口', () => {
    const mounts = model.getEngineExhaustMounts()
    expect(mounts).toHaveLength(33)
    const nozzles = boxOf(model.object, 'booster-nozzle')
    expect(Math.max(nozzles.max.x, -nozzles.min.x, nozzles.max.z, -nozzles.min.z)).toBeLessThanOrEqual(BOOSTER_RADIUS + 1e-3)
    expect(nozzles.min.y).toBeCloseTo(-0.75, 6)
    expect(nozzles.max.y).toBeCloseTo(1.05, 6)
    for (const mount of mounts) expect(mount.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(-0.75, 8)
  })

  it('V3 栅格翼沿 +X、−X、+Z 布置，对向双舵根座与捕获硬点相接', () => {
    const pins = boxOf(model.object, 'booster-catch-pins')
    expect(pins.min.y).toBeCloseTo(66.8, 8)
    expect(pins.max.y).toBeCloseTo(67.45, 6)
    const fins = model.object.getObjectsByProperty('name', 'booster-grid-fin')
    expect(fins).toHaveLength(3)
    const azimuths = []
    for (const fin of fins) {
      const box = new THREE.Box3().setFromObject(fin, true)
      const center = box.getCenter(new THREE.Vector3())
      azimuths.push(THREE.MathUtils.euclideanModulo(Math.round(THREE.MathUtils.radToDeg(Math.atan2(-center.z, center.x))), 360))
      expect(box.max.y).toBeLessThan(68.7)
      expect(fin.parent!.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(67.45, 8)
      expect(fin.localToWorld(new THREE.Vector3(1, 0, 0)).y).toBeLessThan(fin.getWorldPosition(new THREE.Vector3()).y)
    }
    expect(azimuths).toEqual([0, 180, 270])
    const bases = model.object.getObjectByName('booster-gridfin-housings')!
    for (const side of [-1, 1]) {
      const ray = new THREE.Raycaster(new THREE.Vector3(side * 4.56, pins.max.y + 1, 0), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObject(bases, false)[0]!.point.y).toBeGreaterThan(pins.max.y)
      expect(ray.intersectObject(model.object.getObjectByName('booster-catch-pins')!, false)[0]!.point.y).toBeCloseTo(pins.max.y, 6)
    }
  })

  it('点火 3 / 13 / 33 台分别取中心 / 中心+中环 / 全部挂点', () => {
    expect(model.plumeProfile.firingIndices(3)).toEqual([0, 1, 2])
    expect(model.plumeProfile.firingIndices(13)).toEqual(Array.from({ length: 13 }, (_, i) => i))
    expect(model.plumeProfile.firingIndices(33)).toHaveLength(33)
  })

  it('上面级分离前挂在箭顶，分离后加速远离', () => {
    const shipBox = () => boxOf(model.object, 'ship-steel')
    expect(shipBox().min.y).toBeGreaterThan(BOOSTER_LENGTH - 1)
    const flaps = model.object.getObjectsByProperty('name', 'ship-flap')
    for (const [index, angle] of [0.18, 0.18, 0.22, 0.22].entries()) {
      expect(flaps[index]!.parent!.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(Math.PI / 2 - angle, 8)
    }
    const sep = sample('SEPARATION', 100)
    model.update(sep.state, sep.derived, sep.actuator, 0)
    const at0 = shipBox().min.y
    const later = sample('SEPARATION', 110)
    model.update(later.state, later.derived, later.actuator, 0)
    expect(shipBox().min.y - at0).toBeGreaterThan(300)
    model.reset()
  })
})

describe('超重模型：渲染器在飞行中途创建', () => {
  it('首帧就已过分离点时飞船不出现在箭顶（视为早已飞远）', () => {
    const model = new SuperHeavyModel()
    const s = sample('BOOSTBACK', 200)
    model.update(s.state, s.derived, s.actuator, 0)
    expect(model.object.getObjectByName('ship-steel')!.parent!.visible).toBe(false)
    model.reset()
    expect(model.object.getObjectByName('ship-steel')!.parent!.visible).toBe(true)
    model.dispose()
  })
})

it('超重回拨到热分离前或重置时清除上面级尾焰', () => {
  const model = new SuperHeavyModel()
  const hot = sample('HOT_STAGING', 100)
  const separated = sample('SEPARATION', 101)
  const before = sample('LIFTOFF', 1)
  const plumes = model.object.getObjectsByProperty('name', 'engine-plume')
  expect(plumes).toHaveLength(6)

  model.update(hot.state, hot.derived, hot.actuator, 0)
  expect(plumes.every(plume => plume.visible)).toBe(true)
  model.update(separated.state, separated.derived, separated.actuator, 0)
  model.update(before.state, before.derived, before.actuator, 0)
  expect(plumes.every(plume => !plume.visible)).toBe(true)

  model.update(hot.state, hot.derived, hot.actuator, 0)
  expect(plumes.every(plume => plume.visible)).toBe(true)
  model.reset()
  expect(plumes.every(plume => !plume.visible)).toBe(true)
  model.dispose()
})

describe('飞船模型', () => {
  const model = new StarshipModel()
  const s = sample('PRELAUNCH')
  model.update(s.state, s.derived, s.actuator, 0)

  it('全长 52 m，6 个排气挂点；捕获销底面在 42.8 m，加强底座伸至前襟翼下方', () => {
    expect(boxOf(model.object, 'ship-steel').max.y).toBeCloseTo(SHIP_LENGTH, 0)
    expect(model.getEngineExhaustMounts()).toHaveLength(6)
    const pins = boxOf(model.object, 'ship-catch-pins')
    expect(pins.min.y).toBeCloseTo(42.8, 8)
    expect(pins.max.y).toBeGreaterThan(43.2)
    expect(pins.max.y).toBeLessThan(43.3)
  })

  it('鼻锥在 35 m 与筒身相切，单调收至 52 m 球冠顶端，环缝 UV 连续', () => {
    expect(shipRadiusAt(35)).toBe(SHIP_RADIUS)
    expect(shipRadiusAt(35.01)).toBeCloseTo(SHIP_RADIUS, 5)
    expect(shipRadiusAt(49)).toBeLessThan(2)
    expect(shipRadiusAt(52)).toBe(0)
    for (let y = 35; y < 52; y += 0.05) expect(shipRadiusAt(y + 0.05)).toBeLessThan(shipRadiusAt(y))
    for (const name of ['ship-steel', 'ship-tiles']) {
      const mesh = model.object.getObjectByName(name) as THREE.Mesh
      const positions = mesh.geometry.getAttribute('position')
      const uv = mesh.geometry.getAttribute('uv')
      for (let i = 0; i < positions.count; i++) {
        expect(uv.getY(i)).toBeCloseTo(positions.getY(i) / SHIP_LENGTH, 6)
      }
    }
  })

  it('隔热瓦只在 +Z（迎风 / 腹部）半周，不锈钢在 −Z 半周', () => {
    expect(boxOf(model.object, 'ship-tiles').min.z).toBeGreaterThan(-1e-3)
    expect(boxOf(model.object, 'ship-steel').max.z).toBeLessThan(1e-3)
  })

  it('襟翼 90° 垂直展开时伸出箭体两侧且贴在 X-Y 平面；0° 时收向背风面（−Z）', () => {
    model.update(s.state, s.derived, { ...s.actuator, flapActual: [Math.PI / 2, Math.PI / 2, Math.PI / 2, Math.PI / 2] }, 0)
    const open = boxOf(model.object, 'ship-flap')
    expect(open.max.x).toBeGreaterThan(SHIP_RADIUS + 3)
    expect(open.min.x).toBeLessThan(-SHIP_RADIUS - 3)
    expect(Math.max(Math.abs(open.min.z), Math.abs(open.max.z))).toBeLessThan(0.5)
    model.update(s.state, s.derived, { ...s.actuator, flapActual: [0, 0, 0, 0] }, 0)
    const folded = boxOf(model.object, 'ship-flap')
    expect(folded.min.z).toBeLessThan(-3)
    expect(folded.max.x).toBeLessThan(SHIP_RADIUS + 0.5)
  })

  it('辉光只读取仿真热流，缺省关闭，不由密度或对地速度估算', () => {
    model.update(s.state, { ...s.derived, airDensity: 0, groundSpeed: 0, heatFlux: 3e5 }, s.actuator, 0)
    expect(model.body.heatUniform.value).toBe(1)
    model.update(s.state, { ...s.derived, airDensity: 1, groundSpeed: 7800 }, s.actuator, 0)
    expect(model.body.heatUniform.value).toBe(0)
    model.reset()
  })

  it('再入辉光：低热流为 0，高热流饱和，随物理热流单调', () => {
    expect(shipHeatingLevel(0)).toBe(0)
    expect(shipHeatingLevel(3e5)).toBe(1)
    const levels = [5e4, 1e5, 2e5, 4e5].map((flux) => shipHeatingLevel(flux))
    for (let i = 1; i < levels.length; i++) expect(levels[i]!).toBeGreaterThanOrEqual(levels[i - 1]!)
  })

  it('瓦面、活动襟翼和等离子读同一个热态，关闭时恢复原有整船包围盒', () => {
    const delta = Math.PI / 4
    const actuator: ActuatorState = { ...s.actuator, flapActual: [delta, delta, delta, delta] }
    model.update(s.state, s.derived, actuator, 0)
    const bounds = new THREE.Box3().setFromObject(model.object)
    const tiles = (model.object.getObjectByName('ship-tiles') as THREE.Mesh).material as THREE.MeshStandardMaterial
    const steel = (model.object.getObjectByName('ship-steel') as THREE.Mesh).material as THREE.MeshPhysicalMaterial
    const flaps = model.object.getObjectsByProperty('name', 'ship-flap') as THREE.Mesh[]
    expect(tiles.onBeforeCompile).not.toBe(steel.onBeforeCompile)
    expect(flaps.every(flap => (flap.material as THREE.Material).onBeforeCompile !== steel.onBeforeCompile)).toBe(true)

    const entry = { ...s.derived, heatFlux: 3e5, mach: 16, dynamicPressure: 4500, altitude: 57_000 }
    model.update(s.state, entry, actuator, 0)
    expect(model.body.reentry.group.children.filter(mesh => mesh.visible)).toHaveLength(7)
    expect(model.getReentryParticles()?.emitters).toHaveLength(6)
    model.update(s.state, entry, { ...s.actuator, flapActual: [0, 0, 0, 0] }, 0)
    const folded = model.getReentryParticles()!.emitters[2]!.clone()
    model.update(s.state, entry, actuator, 0)
    expect(model.getReentryParticles()!.emitters[2]!.distanceTo(folded)).toBeGreaterThan(0.4)

    for (const heatFlux of [undefined, 0]) {
      model.update(s.state, { ...entry, heatFlux }, actuator, 0)
      expect(model.body.heatUniform.value).toBe(0)
      expect(model.body.reentry.group.children.every(mesh => !mesh.visible)).toBe(true)
      expect(model.getReentryParticles()).toBeUndefined()
      expect(new THREE.Box3().setFromObject(model.object).equals(bounds)).toBe(true)
    }
  })
})

it.each([
  { Model: SuperHeavyModel, pinName: 'booster-catch-pins', pinHeight: BOOSTER_CATCH_PIN_HEIGHT },
  { Model: StarshipModel, pinName: 'ship-catch-pins', pinHeight: SHIP_CATCH_PIN_HEIGHT },
])('$pinName 两侧平底承力垫在缓冲全程贴合导轨', ({ Model, pinName, pinHeight }) => {
  const starbase = buildStarbase({ groundYAtLocal: () => -TOWER.catchPlaneHeight, track: () => {} })
  const model = new Model()
  const pin = model.object.getObjectByName(pinName)!
  const inner = TOWER.armClosedGap / 2
  for (const [stroke, alongArm] of [[0, -4], [0.5, 0], [0.8, 4]] as const) {
    starbase.setMechanism({ armOpenAngle: 0, carriageHeight: TOWER.catchPlaneHeight + pinHeight - stroke, quickDisconnectAngle: Math.PI / 2 })
    const s = sample('CATCH', 0, { x: 0, y: -alongArm, z: -stroke })
    model.update(s.state, s.derived, s.actuator, 0)
    expect(boxOf(model.object, pinName).max.x).toBeCloseTo(inner + 0.5, 6)
    expect(boxOf(model.object, pinName).min.x).toBeCloseTo(-inner - 0.5, 6)
    for (const side of [-1, 1]) {
      const arm = starbase.group.getObjectByName(side < 0 ? 'catch-arm-left' : 'catch-arm-right')!
      const rail = boxOf(arm, 'catch-rail')
      for (const [x, z] of [[inner + 0.05, alongArm - 0.25], [inner + 0.45, alongArm + 0.25]] as const) {
        expect(side * x).toBeGreaterThan(rail.min.x)
        expect(side * x).toBeLessThan(rail.max.x)
        expect(z).toBeGreaterThan(rail.min.z)
        expect(z).toBeLessThan(rail.max.z)
        const ray = new THREE.Raycaster(new THREE.Vector3(side * x, rail.max.y - 1, z), new THREE.Vector3(0, 1, 0))
        expect(ray.intersectObject(pin, false)[0]?.point.y).toBeCloseTo(rail.max.y, 8)
      }
    }
  }
  model.dispose()
})

it.each([
  { demo: superHeavyDemo, pinHeight: BOOSTER_CATCH_PIN_HEIGHT, contactTime: 418 },
  { demo: starshipDemo, pinHeight: SHIP_CATCH_PIN_HEIGHT, contactTime: 1030 },
])('演示在 T+$contactTime 捕获并保持承力面贴合', ({ demo, pinHeight, contactTime }) => {
  for (const elapsed of [0, 0.6, 1.2, 2]) {
    const { state, derived, mechanism } = demo.sample(contactTime + elapsed)
    expect(state.phase).toBe('CATCH')
    expect(derived.enuPosition.z + pinHeight + TOWER.catchPlaneHeight).toBeCloseTo(mechanism.carriageHeight, 9)
  }
  expect(demo.sample(demo.duration).derived.enuPosition.z).toBeCloseTo(-0.8, 9)
})

describe('猎鹰 9 号尾焰参数不变', () => {
  it('9 个挂点、喷口 0.4 m、长度 4~42 m，点火映射沿用原函数', () => {
    const rocket = new RocketModel()
    expect(rocket.plumeProfile.exitRadii).toEqual(Array.from({ length: 9 }, () => 0.4))
    expect([rocket.plumeProfile.minLength, rocket.plumeProfile.maxLength]).toEqual([4, 42])
    expect(rocket.plumeProfile.firingIndices).toBe(firingEngineIndices)
    rocket.dispose()
  })
})


it('飞船真实姿态读取目标 ENU 鼻轴与迎风面，演示仍沿用欧拉姿态', () => {
  const model = new StarshipModel()
  const s = sample('HYPERSONIC_ENTRY')
  s.state.r.x = 5e6
  s.derived.targetEnuFrame = {
    nose: { x: 0.8, y: 0, z: 0.6 },
    belly: { x: 0.6, y: 0, z: -0.8 },
    up: { x: 0.6, y: 0, z: 0.8 },
  }
  model.update(s.state, s.derived, s.actuator, 0)
  const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(model.getBodyQuaternion())
  const belly = new THREE.Vector3(0, 0, 1).applyQuaternion(model.getBodyQuaternion())
  expect(nose.distanceTo(new THREE.Vector3(0.8, 0.6, 0))).toBeLessThan(1e-10)
  expect(belly.distanceTo(new THREE.Vector3(0.6, -0.8, 0))).toBeLessThan(1e-10)
  s.state.r.x = 0
  model.update(s.state, s.derived, s.actuator, 0)
  expect(new THREE.Vector3(0, 1, 0).applyQuaternion(model.getBodyQuaternion()).y).toBeCloseTo(1, 10)
  model.dispose()
})

it('长征十号乙使用首飞构型，喷口索引与捕获机构分别跟随仿真', async () => {
  const model = await loadVehicleModel('CZ10B', undefined, 'cz10b-maiden-63.6m')
  expect(model).toBeInstanceOf(CZ10BModel)
  expect(new THREE.Box3().setFromObject(model.object, true).max.y).toBeCloseTo(63.6)
  const mounts = model.getEngineExhaustMounts()
  expect(mounts).toHaveLength(7)
  expect(mounts[0]!.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([0, 0, 0])
  expect(model.plumeProfile.propellant).toBe('KEROSENE')
  expect(model.plumeProfile.firingIndices(3)).toEqual([0, 2, 5])
  const firstHook = model.object.getObjectByName('cz10b-capture-hook')!
  model.object.updateMatrixWorld(true)
  expect(new THREE.Box3().setFromObject(firstHook, true).max.y).toBeCloseTo(35, 1)
  const { state, derived, actuator } = sample('LANDING_BURN', 10)
  model.update(state, derived, { ...actuator, gimbalPitch: 0.08, gridfinDeployRatio: 1, hookDeployRatio: 1 }, 1)
  model.object.updateMatrixWorld(true)
  expect(mounts.flatMap((mount, i) => mount.parent!.rotation.x !== 0 ? [i] : [])).toEqual([0, 1, 4])
  const hooks = model.object.getObjectsByProperty('name', 'cz10b-hook-contact')
  expect(hooks).toHaveLength(4)
  for (const hook of hooks) {
    const p = hook.getWorldPosition(new THREE.Vector3())
    expect(Math.hypot(p.x, p.z)).toBeCloseTo(7.5, 10)
    expect(p.y).toBeCloseTo(29.2, 10)
    expect(Math.abs(p.x)).toBeCloseTo(Math.abs(p.z), 10)
  }
  const hinges = model.object.getObjectsByProperty('name', 'cz10b-capture-hook')
  expect(hinges).toHaveLength(4)
  expect(hinges.every(hinge => hinge.rotation.z === -Math.PI / 2)).toBe(true)
  const fins = model.object.getObjectsByProperty('name', 'cz10b-grid-fin')
  expect(fins).toHaveLength(4)
  const bounds = new THREE.Box3().setFromObject(fins[0]!, true)
  expect(bounds.max.x).toBeCloseTo(4.41, 6)
  const halfClearance = NET_GANTRY.cinchedBoxSize / 2 - NET_GANTRY.mainRopeRadius
  expect(halfClearance).toBeCloseTo(5.1, 10)
  expect(bounds.max.x + 0.57).toBeLessThan(halfClearance)
  expect(fins[0]!.parent!.parent!.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(33.9, 10)
  expect(bounds.min.y).toBeGreaterThan(29.2)
  const jaw = firstHook.getObjectByName('cz10b-hook-jaw') as THREE.Mesh
  const jawPosition = jaw.geometry.getAttribute('position')
  let noseRadius = 0
  for (let i = 0; i < jawPosition.count; i++) {
    const vertex = new THREE.Vector3().fromBufferAttribute(jawPosition, i).applyMatrix4(jaw.matrixWorld)
    noseRadius = Math.max(noseRadius, Math.hypot(vertex.x, vertex.z))
  }
  expect(noseRadius).toBeCloseTo(8.15, 1)
  model.dispose()
})

it('构型标识缺省或未知时回落到各箭型默认构型', async () => {
  for (const [vehicle, length] of [['CZ10B', 63.6], ['zhuque3', 66.1]] as const) {
    const a = await loadVehicleModel(vehicle)
    const b = await loadVehicleModel(vehicle, undefined, 'unknown')
    expect(a.stackLength).toBe(length)
    expect(b.stackLength).toBe(length)
    expect(new THREE.Box3().setFromObject(a.object, true).equals(new THREE.Box3().setFromObject(b.object, true))).toBe(true)
    a.dispose()
    b.dispose()
  }
})

it('长征十号乙动态记录烟熏并随仿真快照锁爪，重跑重新堆叠', () => {
  const model = new CZ10BModel()
  const upper = model.object.getObjectByName('cz10b-upper-stage')!
  const launch = sample('PRELAUNCH')
  model.update(launch.state, launch.derived, launch.actuator, 0)
  const shot = sample('ENTRY_BURN', 26)
  const actuator = { ...shot.actuator, enginesFiring: 3 as const, throttleActual: 0.9, hookDeployRatio: 1 }
  model.update(shot.state, shot.derived, actuator, 2)
  model.update({ ...shot.state, t: 27 }, shot.derived, actuator, 1)
  expect(upper.position.y).toBeGreaterThan(39)
  expect(upper.visible).toBe(true)

  const hull = model.object.getObjectByName('cz10b-core') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, THREE.IUniform> }
  hull.material.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  expect(shader.uniforms.uCZ10BSoot!.value).toBe(0)
  model.setSootEnabled(true)
  expect(shader.uniforms.uCZ10BSoot!.value).toBeGreaterThan(0)
  model.setSootEnabled(false)
  expect(shader.uniforms.uCZ10BSoot!.value).toBe(0)
  model.setSootEnabled(true)
  expect(shader.uniforms.uCZ10BSoot!.value).toBeGreaterThan(0)
  const locked: NetCatchMechanismState = {
    stage: 'DAMPING', cinchRatio: 1, netCenterOffset: { x: 0, y: 0 }, netHeight: 50,
    hookDrop: 2, carriageDrop: 1.4, hookEngaged: true, tensionRatio: 0.5,
    pendulumPitch: 0, pendulumRoll: 0, settleElapsed: 0.3,
  }
  model.update({ ...shot.state, phase: 'CATCH', t: 28 }, shot.derived, actuator, 1, locked)
  const jaws = model.object.getObjectsByProperty('name', 'cz10b-hook-claw')
  expect(jaws.map(jaw => jaw.rotation.z)).toEqual([0.04, 0.04, 0.04, 0.04])
  const contacts = model.object.getObjectsByProperty('name', 'cz10b-hook-contact')
  expect(contacts.every(contact => Math.abs(contact.getWorldPosition(new THREE.Vector3()).y - 29.2) < 1e-10)).toBe(true)
  model.reset()
  expect(shader.uniforms.uCZ10BSoot!.value).toBeGreaterThan(0)
  model.setSootEnabled(false)
  expect(shader.uniforms.uCZ10BSoot!.value).toBe(0)
  expect(upper.position.y).toBeCloseTo(39)
  expect(jaws.every(jaw => jaw.rotation.z === 0)).toBe(true)
  model.update({ ...shot.state, phase: 'CATCH', t: 28 }, shot.derived, actuator, 0, locked)
  expect(upper.visible).toBe(false)
  model.dispose()
})
