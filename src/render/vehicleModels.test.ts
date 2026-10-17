import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { BOOSTER_CATCH_PIN_HEIGHT, BOOSTER_LENGTH, BOOSTER_RADIUS, SuperHeavyModel } from './superHeavy'
import { SHIP_CATCH_PIN_HEIGHT, SHIP_LENGTH, SHIP_RADIUS, StarshipModel, shipHeatingLevel } from './starship'
import { RocketModel } from './rocket'
import { firingEngineIndices } from './plume'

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

describe('超重模型', () => {
  const model = new SuperHeavyModel()
  const s = sample('PRELAUNCH')
  model.update(s.state, s.derived, s.actuator, 0)

  it('原点 = 尾裙底面：箭体最低处（不含喷管）在 y=0，热分离环顶端在 72.3 m', () => {
    expect(boxOf(model.object, 'booster-aft-skirt').min.y).toBeCloseTo(0, 6)
    expect(boxOf(model.object, 'hot-stage-ring').max.y).toBeCloseTo(BOOSTER_LENGTH, 1)
  })

  it('33 个排气挂点；外环喷管外缘不超出箭体外壁', () => {
    const mounts = model.getEngineExhaustMounts()
    expect(mounts).toHaveLength(33)
    const nozzles = boxOf(model.object, 'booster-nozzle')
    expect(Math.max(nozzles.max.x, -nozzles.min.x, nozzles.max.z, -nozzles.min.z)).toBeLessThanOrEqual(BOOSTER_RADIUS + 1e-3)
    expect(nozzles.min.y).toBeLessThan(0)
  })

  it('捕获销底面在箭底以上 65 m，沿 ±X 伸出；栅格翼不在 ±X 方位', () => {
    const pins = boxOf(model.object, 'booster-catch-pins')
    expect(pins.min.y).toBeCloseTo(BOOSTER_CATCH_PIN_HEIGHT, 6)
    expect(pins.max.x).toBeGreaterThan(BOOSTER_RADIUS + 0.9)
    expect(pins.min.x).toBeLessThan(-BOOSTER_RADIUS - 0.9)
    const fins: THREE.Box3[] = []
    model.object.traverse((o) => {
      if (o instanceof THREE.Mesh && o.name === 'booster-grid-fin') fins.push(new THREE.Box3().setFromObject(o))
    })
    expect(fins).toHaveLength(3)
    for (const fin of fins) {
      const center = fin.getCenter(new THREE.Vector3())
      const azimuth = Math.abs(Math.atan2(center.z, center.x))
      // 离 0° 与 180° 都至少 20°
      expect(Math.min(azimuth, Math.PI - azimuth)).toBeGreaterThan((20 * Math.PI) / 180)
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

describe('飞船模型', () => {
  const model = new StarshipModel()
  const s = sample('PRELAUNCH')
  model.update(s.state, s.derived, s.actuator, 0)

  it('全长 52 m，6 个排气挂点；捕获销底面在 42 m', () => {
    expect(boxOf(model.object, 'ship-steel').max.y).toBeCloseTo(SHIP_LENGTH, 0)
    expect(model.getEngineExhaustMounts()).toHaveLength(6)
    expect(boxOf(model.object, 'ship-catch-pins').min.y).toBeCloseTo(SHIP_CATCH_PIN_HEIGHT, 6)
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
