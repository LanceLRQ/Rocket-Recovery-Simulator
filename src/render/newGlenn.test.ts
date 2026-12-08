import * as THREE from 'three'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { NewGlennModel } from './newGlenn'

const zero = { x: 0, y: 0, z: 0 }
const state: VehicleState = { r: zero, v: zero, w: zero, q: { w: 1, ...zero }, t: 0, phase: 'PRELAUNCH', mProp: 0, mRcs: 0 }
const vertical: DerivedState = {
  enuPosition: zero, enuVelocity: zero, pitch: Math.PI / 2, yaw: 0, roll: 0,
  altitude: 0, terminalHeight: 0, downrange: 0, speed: 0, groundSpeed: 0, verticalSpeed: 0,
  mach: 0, dynamicPressure: 0, axialAccel: 0, aoa: 0, mass: 1, airDensity: 1, comOffset: 0, inertia: zero,
}
const idle: ActuatorState = {
  gimbalPitch: 0, gimbalYaw: 0, gridfinActual: [0, 0, 0, 0], gridfinDeployRatio: 0,
  legDeployRatio: 0, throttleActual: 0, enginesFiring: 0, rcsTorque: zero, rcsFiring: false,
}
let model: NewGlennModel
beforeEach(() => { model = new NewGlennModel() })
afterEach(() => model.dispose())

function meshes(name: string) {
  return model.object.getObjectsByProperty('name', name) as THREE.Mesh[]
}
function bounds(o: THREE.Object3D) {
  o.updateWorldMatrix(true, true)
  return new THREE.Box3().setFromObject(o, true)
}
function update(phase: Phase, t: number, actuators: Partial<ActuatorState> = {}, pose: Partial<DerivedState> = {}, dt = 0) {
  model.update({ ...state, phase, t }, { ...vertical, ...pose }, { ...idle, ...actuators }, dt)
}

it('实测喷口到级间环/罩顶的距离、箭径与两片边条翼的对称面', () => {
  const exit = model.getEngineExhaustMounts()[0]!.getWorldPosition(new THREE.Vector3()).y
  expect(bounds(meshes('ng-fairing')[0]!).max.y - exit).toBeCloseTo(98, 5)
  expect(bounds(meshes('ng-interstage')[0]!).max.y - exit).toBeCloseTo(57.5, 5)
  for (const name of ['ng-core', 'ng-fairing']) expect(bounds(meshes(name)[0]!).getSize(new THREE.Vector3()).x).toBeCloseTo(7, 5)
  expect(bounds(meshes('ng-skirt')[0]!).getSize(new THREE.Vector3()).x).toBeCloseTo(7.7, 4)
  const strakes = meshes('ng-strake').map(bounds)
  expect(strakes).toHaveLength(2)
  expect(strakes[0]!.min.y).toBeCloseTo(3.5)
  expect(strakes[0]!.max.y).toBeCloseTo(21)
  expect(strakes[0]!.max.x).toBeCloseTo(-strakes[1]!.min.x)
  expect(strakes[0]!.max.x - 3.5).toBeCloseTo(1.48)
  expect(meshes('ng-strake-fillet')).toHaveLength(2)
})

it('四片常驻前舵沿各自径向轴转动，RCS 喷口沿四个象限径向向外', () => {
  const fins = meshes('ng-forward-fin')
  expect(fins).toHaveLength(4)
  const mounts = model.getRcsMounts()
  expect(mounts).toHaveLength(4)
  const neutral = fins.map(fin => fin.getWorldQuaternion(new THREE.Quaternion()))
  const angles: ActuatorState['gridfinActual'] = [0.25, -0.17, 0.36, -0.22]
  for (const gridfinDeployRatio of [0, 0.5, 1]) {
    update('AERO_DESCENT', 120, { gridfinDeployRatio, gridfinActual: angles })
    for (const [i, fin] of fins.entries()) {
      const q = fin.getWorldQuaternion(new THREE.Quaternion())
      const radial = new THREE.Vector3(1, 0, 0).applyQuaternion(neutral[i]!)
      expect(new THREE.Vector3(1, 0, 0).applyQuaternion(q).distanceTo(radial)).toBeLessThan(1e-8)
      const expected = neutral[i]!.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angles[i]!))
      expect(q.angleTo(expected)).toBeLessThan(1e-7)
      expect(fin.visible).toBe(true)
      const tip = fin.localToWorld(new THREE.Vector3(3.2, 0, 0))
      expect(Math.hypot(tip.x, tip.z)).toBeGreaterThan(7)
      const exit = mounts[i]!.getWorldPosition(new THREE.Vector3())
      expect(exit.setY(0).normalize().distanceTo(radial)).toBeLessThan(1e-8)
      expect(new THREE.Vector3(1, 0, 0).applyQuaternion(mounts[i]!.getWorldQuaternion(q)).distanceTo(radial)).toBeLessThan(1e-8)
    }
  }
  model.reset()
  expect(fins.map(f => f.rotation.x)).toEqual([0, 0, 0, 0])
})

it('四片前舵居中于级间瓦段，根弦和钝翼尖均关于径向转轴对称', () => {
  const band = bounds(meshes('ng-interstage')[0]!)
  const tps = meshes('ng-interstage')[0]!.material
  for (const fin of meshes('ng-forward-fin')) {
    const [skin, edge] = fin.material as THREE.MeshStandardMaterial[]
    expect(skin).toBe(tps)
    expect(edge!.color.r).toBeGreaterThan(0.45)
    const center = fin.getWorldPosition(new THREE.Vector3())
    expect(center.y).toBeCloseTo((band.min.y + band.max.y) / 2)
    const p = fin.geometry.getAttribute('position')
    const chords = new Map<number, number[]>()
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i)
      if (!chords.has(x)) chords.set(x, [])
      chords.get(x)!.push(p.getY(i))
    }
    const spans = [...chords.values()].map(ys => {
      expect(Math.max(...ys)).toBeCloseTo(-Math.min(...ys), 5)
      return Math.max(...ys) - Math.min(...ys)
    })
    expect(spans.at(-1)!).toBeGreaterThan(1)
    expect(spans.at(-1)!).toBeLessThan(spans[0]! * 0.6)
    expect(bounds(fin).min.y).toBeGreaterThan(band.min.y)
    expect(bounds(fin).max.y).toBeLessThan(band.max.y)
  }
  model.object.updateMatrixWorld(true)
  const clusters = meshes('ng-rcs-quad')
  expect(clusters).toHaveLength(4)
  for (const cluster of clusters) {
    // 每个独立圆口的中心应透过金属唇缘，看见深色底板。
    for (const offset of [-0.48, -0.16, 0.16, 0.48]) {
      const origin = cluster.localToWorld(new THREE.Vector3(1, 0, offset))
      const inward = new THREE.Vector3(-1, 0, 0).transformDirection(cluster.matrixWorld)
      const ray = new THREE.Raycaster(origin, inward)
      expect(ray.intersectObject(cluster.parent!)[0]?.object.name).toBe('ng-rcs-base')
      ray.ray.origin.add(new THREE.Vector3(0, 0.105, 0))
      expect(ray.intersectObject(cluster.parent!)[0]?.object).toBe(cluster)
    }
  }
})

it('筒面正背的标识、国旗、蓝拱带、二级羽毛和青铜瓦片实际写入像素', () => {
  const textureAt = (name: string, u: number, v: number) => {
    const material = meshes(name)[0]!.material as THREE.MeshStandardMaterial
    const map = material.map as THREE.DataTexture
    expect(map).toBeInstanceOf(THREE.DataTexture)
    const { width, height, data } = map.image
    const i = 4 * (Math.floor(v * height) * width + Math.floor(u * width))
    return Array.from(data!.subarray(i, i + 3))
  }
  for (const front of [0, 0.5]) {
    const color = (name: string, u: number, v: number) => textureAt(name, (1 + front + u) % 1, v)
    // 两组字各取笔画和字外底色。旧版大扇叶所在的白筒两侧保持干净。
    for (const v of [1307 / 2048, 368 / 2048]) {
      const ink = color('ng-core', -0.001, v)
      expect(ink[2]!).toBeGreaterThan(ink[0]! * 2)
    }
    for (const u of [-0.08, 0.08]) for (const v of [0.28, 0.46, 0.65, 0.73]) {
      expect(Math.min(...color('ng-core', u, v))).toBeGreaterThan(215)
    }
    for (let stripe = 0; stripe < 13; stripe++) {
      const [r, , b] = color('ng-core', 0.028, (1072 + stripe * 5) / 2048)
      if (stripe % 2) expect(b).toBeGreaterThan(220)
      else expect(r!).toBeGreaterThan(b! * 1.7)
    }
    const canton = color('ng-core', -0.048, 1112 / 2048)
    expect(canton[2]!).toBeGreaterThan(canton[0]!)
    expect(color('ng-core', 0, 0.047)[0]).toBeLessThan(60)
    expect(color('ng-core', 0.22, 0.047)[0]).toBeGreaterThan(210)
    for (const [u, v] of [[-0.10, 0.45], [0.10, 0.57]]) expect(color('ng-second-stage', u!, v!)[0]).toBeLessThan(80)
    expect(color('ng-second-stage', -0.1, 0.57)[0]).toBeGreaterThan(210)
  }
  const tile = textureAt('ng-interstage', 0.21, 0.56)
  const skirt = textureAt('ng-skirt', 0.21, 0.56)
  expect(tile[0]!).toBeGreaterThan(tile[1]!)
  expect(tile[1]!).toBeGreaterThan(tile[2]!)
  expect(skirt[0]!).toBeLessThan(tile[0]!)
  const raceways = meshes('ng-raceway')
  expect(raceways).toHaveLength(2)
  for (const side of raceways) {
    const conduit = bounds(side)
    expect(conduit.max.y).toBeGreaterThanOrEqual(bounds(meshes('ng-core')[0]!).max.y)
    expect(conduit.min.y).toBeLessThan(bounds(meshes('ng-skirt')[0]!).max.y - 4)
    expect((side.material as THREE.MeshStandardMaterial).color.getHex()).toBeLessThan(0x424242)
  }
})

it('七个甲烷尾焰挂点和喷口出口在中立与摆动姿态下重合', () => {
  const bells = meshes('ng-nozzle')
  expect(bells).toHaveLength(7)
  for (const angle of [0, 0.08]) {
    update('ENTRY_BURN', 150, { gimbalPitch: angle, gimbalYaw: -angle / 2 })
    for (const [i, bell] of bells.entries()) {
      bell.geometry.computeBoundingBox()
      const local = bell.geometry.boundingBox!
      const center = bell.localToWorld(new THREE.Vector3(0, local.min.y, 0))
      const mount = model.getEngineExhaustMounts()[i]!
      expect(mount.getWorldPosition(new THREE.Vector3()).distanceTo(center)).toBeLessThan(1e-6)
      expect(model.plumeProfile.exitRadii[i]).toBeCloseTo(local.max.x, 6)
      const tilt = mount.getWorldQuaternion(new THREE.Quaternion()).angleTo(new THREE.Quaternion())
      expect(tilt > 0.01).toBe(angle > 0 && [0, 1, 4].includes(i))
    }
  }
})

it('六扇整流罩盖板随主臂绕底铰向外下翻，主臂与三级液压筒从舱内展开，六只脚掌尖到尖 19.5 m', () => {
  const doors = model.object.getObjectsByProperty('name', 'ng-leg-door')
  const arms = model.object.getObjectsByProperty('name', 'ng-leg')
  const feet = meshes('ng-leg-foot')
  for (const list of [doors, arms, feet, meshes('ng-leg-well'), meshes('ng-hydraulic-barrel')]) expect(list).toHaveLength(6)
  expect(arms.every(arm => !arm.visible)).toBe(true)
  const probe = new THREE.Raycaster()
  const yaw = Math.PI / 6
  const inward = new THREE.Vector3(-Math.cos(yaw), 0, Math.sin(yaw))
  probe.set(inward.clone().multiplyScalar(-8).setY(6), inward)
  model.object.updateMatrixWorld(true)
  expect(probe.intersectObjects(meshes('ng-door-panel'))[0]?.distance).toBeLessThan(4.5)
  update('LEG_DEPLOY', 10, { legDeployRatio: 0.06 })
  expect(doors.every(door => door.rotation.z < 0 && door.rotation.y === 0)).toBe(true)
  expect(arms.every(arm => arm.visible && arm.rotation.z === Math.PI)).toBe(true)
  model.object.updateMatrixWorld(true)
  for (const piece of [...meshes('ng-leg-arm'), ...feet, ...meshes('ng-hydraulic-barrel')]) {
    const p = piece.geometry.getAttribute('position')
    const point = new THREE.Vector3()
    for (let i = 0; i < p.count; i++) {
      point.fromBufferAttribute(p, i).applyMatrix4(piece.matrixWorld)
      const skinRadius = THREE.MathUtils.lerp(3.85, 3.5, (point.y - 2.5) / 7.5)
      expect(Math.hypot(point.x, point.z)).toBeLessThan(skinRadius)
    }
  }
  let lastHeight = Infinity
  for (const progress of [0.3, 0.65, 1]) {
    update('LEG_DEPLOY', 11 + progress, { legDeployRatio: progress })
    model.object.updateMatrixWorld(true)
    expect(arms.every(arm => arm.visible)).toBe(true)
    if (progress >= 0.65) expect(probe.intersectObjects(meshes('ng-door-panel'))).toHaveLength(0)
    const center = feet[0]!.getWorldPosition(new THREE.Vector3())
    expect(center.y).toBeLessThan(lastHeight)
    lastHeight = center.y
    const sleeve = meshes('ng-hydraulic-sleeve')[0]!, rod = meshes('ng-hydraulic-rod')[0]!
    expect(rod.position.y).toBeGreaterThan(sleeve.position.y)
    expect(rod.position.y - sleeve.position.y).toBeLessThan(2.38)
  }
  for (const panel of meshes('ng-door-panel')) {
    // 盖板随腿下翻后贴附在主腿下方，不穿甲板也不侧翻外张。
    expect(bounds(panel).min.y).toBeGreaterThan(0.2)
  }
  const tips = feet.map(foot => {
    expect(bounds(foot).min.y).toBeCloseTo(0, 6)
    expect(new THREE.Vector3(0, 1, 0).transformDirection(foot.matrixWorld).y).toBeCloseTo(1, 8)
    const p = foot.geometry.getAttribute('position')
    const toe = new THREE.Vector3()
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) === 0 && p.getX(i) > toe.x) toe.fromBufferAttribute(p, i)
    }
    return foot.localToWorld(toe)
  })
  for (let i = 0; i < 6; i++) {
    expect(tips[i]!.distanceTo(tips[(i + 3) % 6]!)).toBeCloseTo(19.5, 6)
    expect(tips[i]!.distanceTo(tips[(i + 1) % 6]!)).toBeCloseTo(9.75, 6)
  }
  const nozzle = bounds(meshes('ng-nozzle')[0]!)
  expect(nozzle.min.y).toBeCloseTo(0.75)
  model.reset()
  expect(doors.every(door => door.rotation.z === 0 && door.rotation.y === 0)).toBe(true)
  expect(arms.every(arm => !arm.visible)).toBe(true)
})

it('箭体倾斜且腿架压缩时，脚垫六个底面仍贴同一甲板', () => {
  update('TOUCHDOWN', 200, { legDeployRatio: 1 }, {
    pitch: Math.PI / 2 - 0.03, yaw: 0.38, roll: 0.21,
    groundContact: { surfaceY: 7, compression: 0.19, upright: true },
  })
  for (const foot of meshes('ng-leg-foot')) {
    expect(bounds(foot).min.y).toBeCloseTo(7, 6)
    expect(new THREE.Vector3(0, 1, 0).transformDirection(foot.matrixWorld).y).toBeCloseTo(1, 7)
  }
  for (const nozzle of meshes('ng-nozzle')) expect(bounds(nozzle).min.y).toBeGreaterThan(7)
})

it('GS2 从原姿态连续脱开，回退可重播分离与隐藏，中途加入下降帧只显示一级', () => {
  const upper = model.object.getObjectByName('ng-upper-stage')!
  update('AERO_DESCENT', 300)
  expect(upper.visible).toBe(false)
  model.reset()
  update('MECO', 99)
  const joint = upper.position.clone()
  update('SEPARATION', 100)
  expect(upper.position.distanceTo(joint)).toBeLessThan(1e-8)
  update('FLIP', 101, {}, { pitch: 0.1 })
  const after = upper.position.clone()
  expect(after.y).toBeGreaterThan(joint.y)
  expect(upper.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6)
  expect(model.getFramingPosition().distanceTo(model.getBodyPosition())).toBeCloseTo(0)
  update('COAST', 140)
  expect(upper.visible).toBe(false)
  model.rewindTo(101)
  expect(upper.visible).toBe(true)
  expect(upper.position.distanceTo(after)).toBeLessThan(1e-8)
  model.rewindTo(98)
  update('MECO', 98)
  expect(upper.position.distanceTo(joint)).toBeLessThan(1e-8)
  expect(model.getFramingPosition().y).toBeCloseTo(49.75)
  update('SEPARATION', 100)
  update('FLIP', 101)
  expect(upper.position.distanceTo(after)).toBeLessThan(1e-8)
})

it('下部箭身、裙板、边条翼前缘共享可回退的熏黑量，全部网格和着色器纹理只释放一次', () => {
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  const uniforms = new Map<string, THREE.IUniform<number>>()
  model.object.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return
    resources.add(object.geometry)
    for (const m of Array.isArray(object.material) ? object.material : [object.material]) {
      if (resources.has(m)) continue
      resources.add(m)
      if (m.map) resources.add(m.map)
      const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, THREE.IUniform> }
      m.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      if (shader.uniforms.uNewGlennSoot) {
        uniforms.set(m.name, shader.uniforms.uNewGlennSoot)
        resources.add(shader.uniforms.uNewGlennNoise.value)
      }
    }
  })
  expect([...uniforms.keys()].sort()).toEqual(['new-glenn-hull', 'new-glenn-skirt', 'new-glenn-strake-edge'])
  expect(new Set(uniforms.values()).size).toBe(1)
  const soot = uniforms.get('new-glenn-hull')!
  expect(soot.value).toBe(0)
  model.setSootEnabled(true)
  const initial = soot.value
  update('ENTRY_BURN', 150, { throttleActual: 0.7, enginesFiring: 3 }, {}, 3)
  const entry = soot.value
  expect(entry).toBeGreaterThan(initial)
  update('AERO_DESCENT', 156, {}, { dynamicPressure: 5000 }, 6)
  const peak = soot.value
  expect(peak).toBeGreaterThan(entry)
  model.setSootEnabled(false)
  expect(soot.value).toBe(0)
  model.rewindTo(153)
  model.setSootEnabled(true)
  expect(soot.value).toBeCloseTo((entry + peak) / 2)
  model.reset()
  expect(soot.value).toBe(initial)
  model.setSootEnabled(false)
  expect(soot.value).toBe(0)
  expect([...resources].filter(r => r instanceof THREE.Texture)).toHaveLength(6)
  const spies = [...resources].map(r => vi.spyOn(r, 'dispose'))
  onTestFinished(() => expect(spies.every(s => s.mock.calls.length === 1)).toBe(true))
})
