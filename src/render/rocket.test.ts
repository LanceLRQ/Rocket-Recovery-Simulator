import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import type { ActuatorState, DerivedState, VehicleState } from '@/types'
import { RocketModel } from './rocket'
import { enuToThreeVector3 } from './adapters'

// STAGE1_LENGTH [docs/01]，与 rocket.ts 内部常量保持一致，测试独立复制一份避免
// import 私有常量。
const STAGE1_LENGTH = 42.6

function makeVehicleState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 0,
    r: { x: 0, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: 100_000,
    mRcs: 50,
    phase: 'PRELAUNCH',
    ...overrides,
  }
}

function makeDerivedState(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 3,
    downrange: 0,
    speed: 0,
    groundSpeed: 0,
    verticalSpeed: 0,
    mach: 0,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 500_000,
    airDensity: 1.225,
    pitch: Math.PI / 2, // 竖直向上，PRELAUNCH 姿态
    yaw: 0,
    roll: 0,
    enuPosition: { x: 0, y: 0, z: -17.22 },
    enuVelocity: { x: 0, y: 0, z: 0 },
    comOffset: 15,
    inertia: { x: 1, y: 1, z: 1 },
    ...overrides,
  }
}

function makeActuatorState(overrides: Partial<ActuatorState> = {}): ActuatorState {
  return {
    throttleActual: 0,
    enginesFiring: 0,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
    ...overrides,
  }
}

describe('RocketModel 箭体锚点', () => {
  it('update() 之后箭底世界坐标等于 enuPosition（stage1 原点即箭底）', () => {
    const rocket = new RocketModel()
    const enu = { x: 12, y: -8, z: -17.22 }
    rocket.update(makeVehicleState(), makeDerivedState({ enuPosition: enu }), makeActuatorState(), 0.01)

    const expected = enuToThreeVector3(enu)
    const base = rocket.getBasePosition()
    expect(base.x).toBeCloseTo(expected.x, 6)
    expect(base.y).toBeCloseTo(expected.y, 6)
    expect(base.z).toBeCloseTo(expected.z, 6)
  })

  it('getBodyPosition() 返回几何中心，姿态竖直时比箭底高 STAGE1_HALF', () => {
    const rocket = new RocketModel()
    const enu = { x: 0, y: 0, z: -17.22 }
    // pitch = 90° 竖直向上，机头朝天，local +Y 与 world +Y 对齐
    rocket.update(makeVehicleState(), makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }), makeActuatorState(), 0.01)

    const base = rocket.getBasePosition()
    const center = rocket.getBodyPosition()
    // 几何中心不能与箭底重合——这正是本次修复要断言的主要缺陷
    expect(center.y - base.y).toBeCloseTo(STAGE1_LENGTH / 2, 4)
    expect(center.x).toBeCloseTo(base.x, 6)
    expect(center.z).toBeCloseTo(base.z, 6)
  })

  it('getBodyPosition() 复用内部暂存向量，不每帧分配新对象', () => {
    const rocket = new RocketModel()
    rocket.update(makeVehicleState(), makeDerivedState(), makeActuatorState(), 0.01)
    const first = rocket.getBodyPosition()
    rocket.update(makeVehicleState({ t: 0.01 }), makeDerivedState(), makeActuatorState(), 0.01)
    const second = rocket.getBodyPosition()
    expect(first).toBe(second)
  })

  it('着陆腿全展开后脚底落在箭底平面附近（略低几十厘米，印证箭底=触地平面）', () => {
    const rocket = new RocketModel()
    const enu = { x: 0, y: 0, z: -3 }
    rocket.update(
      makeVehicleState({ phase: 'TOUCHDOWN' }),
      makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }),
      makeActuatorState({ legDeployRatio: 1 }),
      // legDeployRatioSmoothed 用 dt*6 逼近目标值，给足够大的 dt 让它在一步内基本到位
      10,
    )

    const base = rocket.getBasePosition()
    // 通过 object.traverse 找到某条腿的脚（footGeometry 是唯一的 0.5 半径/0.15 高圆柱）
    let footWorldY = Number.NaN
    rocket.object.traverse((child) => {
      const mesh = child as THREE.Mesh
      if (mesh.geometry instanceof THREE.CylinderGeometry) {
        const params = mesh.geometry.parameters
        if (params.radiusTop === 0.5 && params.radiusBottom === 0.5 && Math.abs(params.height - 0.15) < 1e-9) {
          const worldPos = new THREE.Vector3()
          mesh.getWorldPosition(worldPos)
          footWorldY = worldPos.y
        }
      }
    })

    expect(Number.isNaN(footWorldY)).toBe(false)
    const delta = footWorldY - base.y
    // 契约给出的自检：脚底应在箭底附近，略低（几何算下来约 -0.3 m）
    expect(delta).toBeLessThan(0.1)
    expect(delta).toBeGreaterThan(-1)
  })

  it('二级分离前，挂载点在一级顶端（箭底 + 一级全长）', () => {
    const rocket = new RocketModel()
    const enu = { x: 0, y: 0, z: -17.22 }
    rocket.update(
      makeVehicleState({ phase: 'PRELAUNCH' }),
      makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }),
      makeActuatorState(),
      0.01,
    )

    const base = rocket.getBasePosition()
    // stage2 是 private，但可以从 object 的子节点里找到（第二个子节点）
    const stage2 = rocket.object.children[1]!
    expect(stage2.position.y - base.y).toBeCloseTo(STAGE1_LENGTH, 4)
  })

  it('reset() 不抛异常，可在重跑仿真时调用', () => {
    const rocket = new RocketModel()
    rocket.update(makeVehicleState(), makeDerivedState(), makeActuatorState(), 0.01)
    expect(() => rocket.reset()).not.toThrow()
  })

  it('dispose() 不抛异常', () => {
    const rocket = new RocketModel()
    expect(() => rocket.dispose()).not.toThrow()
  })
})
