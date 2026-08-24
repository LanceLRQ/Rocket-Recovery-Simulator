import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import type { ActuatorState, DerivedState, VehicleState } from '@/types'
import { RocketModel } from './rocket'
import { enuToThreeVector3 } from './adapters'

// STAGE1_LENGTH [docs/01]，与 rocket.ts 内部常量保持一致，测试独立复制一份避免
// import 私有常量。
const STAGE1_LENGTH = 42.6

// GROUND_CLEARANCE 数值来自 rocket.ts 同名常量：NOZZLE_HEIGHT(1.1) +
// NOZZLE_GROUND_GAP(1.0) = 2.1——箭体整体抬高的量，为发动机喷管让出离地间隙。
// 测试独立复制一份避免 import 私有常量。
const GROUND_CLEARANCE = 2.1

/**
 * 从场景树里捞出四条着陆腿的脚底与其安装点的**世界坐标**。
 *
 * 走 matrixWorld 而不是复算实现里的公式，测试才有独立判据；识别脚底靠的是
 * 它独有的几何参数（半径 0.5、厚 0.15 的圆柱），rocket.ts 里没有第二处网格
 * 用这组参数——真被改到重名，footCount 断言会立刻红，不会静默漏检。
 */
function collectLegFeet(rocket: RocketModel): { feet: THREE.Vector3[]; mounts: THREE.Vector3[] } {
  const feet: THREE.Vector3[] = []
  const mounts: THREE.Vector3[] = []
  rocket.object.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!(mesh.geometry instanceof THREE.CylinderGeometry)) return
    const params = mesh.geometry.parameters
    if (params.radiusTop !== 0.5 || params.radiusBottom !== 0.5) return
    if (Math.abs(params.height - 0.15) >= 1e-9) return
    feet.push(mesh.getWorldPosition(new THREE.Vector3()))
    // 结构：foot(mesh) 的 parent 是 deployPivot，deployPivot 的 parent 是
    // mountPivot——用 mountPivot 的世界坐标标定该条腿的安装径向方位。
    mounts.push(mesh.parent!.parent!.getWorldPosition(new THREE.Vector3()))
  })
  return { feet, mounts }
}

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
    // 几何中心不能与箭底重合——这正是本次修复要断言的主要缺陷。
    // 抬高 GROUND_CLEARANCE 后，几何中心比箭底高 STAGE1_HALF + GROUND_CLEARANCE
    // （不再单是 STAGE1_HALF），因为整根箭体（含 hull/几何中心）都被抬高了。
    expect(center.y - base.y).toBeCloseTo(STAGE1_LENGTH / 2 + GROUND_CLEARANCE, 4)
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

  it('着陆腿展开后（ratio=1），四条腿脚底半径均为 LEG_FOOT_RADIUS，脚底 y 与箭底齐平，且脚底与安装点同径向', () => {
    const rocket = new RocketModel()
    const enu = { x: 0, y: 0, z: -3 }
    // legDeployRatioSmoothed 是一阶平滑，先用大 dt 一步收敛到目标 ratio，
    // 再额外 update 一次确认已稳定（平滑量不再变化）。
    rocket.update(
      makeVehicleState({ phase: 'TOUCHDOWN' }),
      makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }),
      makeActuatorState({ legDeployRatio: 1 }),
      10,
    )
    rocket.update(
      makeVehicleState({ phase: 'TOUCHDOWN', t: 0.01 }),
      makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }),
      makeActuatorState({ legDeployRatio: 1 }),
      10,
    )

    const base = rocket.getBasePosition()
    const { feet: feetWorld, mounts: mountsWorld } = collectLegFeet(rocket)

    expect(feetWorld.length).toBe(4)

    const LEG_FOOT_RADIUS = 9.0
    const radii: number[] = []
    const angles: number[] = []
    for (let i = 0; i < feetWorld.length; i++) {
      const foot = feetWorld[i]!
      const dx = foot.x - base.x
      const dz = foot.z - base.z
      const radius = Math.hypot(dx, dz)
      radii.push(radius)
      angles.push(Math.atan2(dz, dx))
      expect(radius).toBeCloseTo(LEG_FOOT_RADIUS, 6)
      // 脚垫要平放（法线沿箭体轴），mesh 中心比脚垫落地锚点（footPivot 原点）高
      // 半个厚度 FOOT_HEIGHT/2，脚垫底面才是真正落在箭底平面的那一面——
      // 这是本次修复引入的新几何关系，foot.y（mesh 中心）不再与 base.y 重合。
      const FOOT_HEIGHT = 0.15 // 与 rocket.ts 的 LEG_FOOT_PAD_HEIGHT 保持一致
      expect(foot.y - base.y).toBeCloseTo(FOOT_HEIGHT / 2, 6)

      // 脚底与其安装点须在同一径向方位（点积 > 0），锁死「腿穿过箭体转到对侧」的回归。
      const mount = mountsWorld[i]!
      const mdx = mount.x - base.x
      const mdz = mount.z - base.z
      const dot = dx * mdx + dz * mdz
      expect(dot).toBeGreaterThan(0)
    }

    // 四条腿方位角互差 90°（排序后相邻差值，含首尾环绕）。
    const sorted = [...angles].sort((a, b) => a - b)
    const diffs: number[] = []
    for (let i = 0; i < sorted.length; i++) {
      const next = sorted[(i + 1) % sorted.length]!
      let diff = next - sorted[i]!
      if (diff <= 0) diff += Math.PI * 2
      diffs.push(diff)
    }
    for (const diff of diffs) {
      expect(diff).toBeCloseTo(Math.PI / 2, 6)
    }
  })

  it('着陆腿收起（ratio=0）时，脚底不低于箭底', () => {
    const rocket = new RocketModel()
    const enu = { x: 0, y: 0, z: -3 }
    rocket.update(
      makeVehicleState({ phase: 'PRELAUNCH' }),
      makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }),
      makeActuatorState({ legDeployRatio: 0 }),
      10,
    )

    const base = rocket.getBasePosition()
    const { feet } = collectLegFeet(rocket)

    expect(feet.length).toBe(4)
    expect(Math.min(...feet.map((f) => f.y))).toBeGreaterThanOrEqual(base.y)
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
    // 箭体整体抬高 GROUND_CLEARANCE 后，箭顶（挂载点）随之一起抬高。
    expect(stage2.position.y - base.y).toBeCloseTo(STAGE1_LENGTH + GROUND_CLEARANCE, 4)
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

describe('RocketModel 几何不沉入触地平面', () => {
  /**
   * 遍历整棵场景树，取每个 Mesh 的 boundingBox 八个角点变换到世界系，
   * 返回其中的最小 y。用来抓「喷管/脚垫/支柱端头几何上探入箭底以下」这类缺陷——
   * 只看挂载点（Object3D.position）测不出来，必须真正扫网格的几何范围。
   */
  function minWorldY(rocket: RocketModel): number {
    rocket.object.updateMatrixWorld(true)
    let min = Infinity
    rocket.object.traverse((child) => {
      const mesh = child as THREE.Mesh
      if (!(mesh as THREE.Mesh).isMesh) return
      const geometry = mesh.geometry
      if (!geometry) return
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      const bb = geometry.boundingBox!
      const corners = [
        new THREE.Vector3(bb.min.x, bb.min.y, bb.min.z),
        new THREE.Vector3(bb.min.x, bb.min.y, bb.max.z),
        new THREE.Vector3(bb.min.x, bb.max.y, bb.min.z),
        new THREE.Vector3(bb.min.x, bb.max.y, bb.max.z),
        new THREE.Vector3(bb.max.x, bb.min.y, bb.min.z),
        new THREE.Vector3(bb.max.x, bb.min.y, bb.max.z),
        new THREE.Vector3(bb.max.x, bb.max.y, bb.min.z),
        new THREE.Vector3(bb.max.x, bb.max.y, bb.max.z),
      ]
      for (const corner of corners) {
        corner.applyMatrix4(mesh.matrixWorld)
        if (corner.y < min) min = corner.y
      }
    })
    return min
  }

  it.each([
    ['触地（legDeployRatio=1）', 1],
    ['飞行中收起（legDeployRatio=0）', 0],
  ])('%s：场景树里任何网格的世界坐标最低点不低于箭底', (_label, legDeployRatio) => {
    const rocket = new RocketModel()
    const enu = { x: 0, y: 0, z: -3 }
    rocket.update(
      makeVehicleState({ phase: legDeployRatio === 1 ? 'TOUCHDOWN' : 'PRELAUNCH' }),
      makeDerivedState({ enuPosition: enu, pitch: Math.PI / 2 }),
      makeActuatorState({ legDeployRatio }),
      10,
    )

    const base = rocket.getBasePosition()
    const min = minWorldY(rocket)
    expect(min).toBeGreaterThanOrEqual(base.y - 1e-3)
  })
})

describe('RocketModel 机载相机安装点与瞄准点', () => {
  /**
   * 这两个 getter 的返回值是**相对 getBodyPosition()（几何中心）** 的偏移——
   * cameras.ts 正是把它们加在 CameraTarget.position（即几何中心）上。
   * 只断言「返回值等于某个常量」抓不住参照系写错（旧实现按箭底系写、按中心系用，
   * 整体高出 21.3 m 却一路绿灯），所以这里一律换算到**世界坐标**再断言构图。
   */
  function onboardWorldPoints(rocket: RocketModel) {
    const center = rocket.getBodyPosition().clone()
    const q = rocket.getBodyQuaternion()
    return {
      center,
      base: rocket.getBasePosition().clone(),
      mount: rocket.getOnboardCameraOffset().applyQuaternion(q).add(center),
      aim: rocket.getOnboardCameraAim().applyQuaternion(q).add(center),
    }
  }

  it('竖直姿态下，安装点在箭顶之上 15.4 m、离轴线 8 m，瞄准点就是几何中心', () => {
    const rocket = new RocketModel()
    rocket.update(
      makeVehicleState(),
      makeDerivedState({ enuPosition: { x: 0, y: 0, z: 0 }, pitch: Math.PI / 2 }),
      makeActuatorState(),
      0.01,
    )
    const { center, base, mount, aim } = onboardWorldPoints(rocket)
    // 箭体整体抬高 GROUND_CLEARANCE 后，箭顶随之一起抬高；getOnboardCameraOffset/
    // Aim 的返回值本身未改（相对几何中心的偏移不变，见该方法的类内注释），
    // mount.y - noseY 因此应仍约等于 15.4（几何中心与箭顶一起抬高，相对关系不变）。
    const noseY = base.y + GROUND_CLEARANCE + STAGE1_LENGTH

    expect(mount.y - noseY).toBeCloseTo(15.4, 6)
    // 离轴线的水平距离必须远大于箭体半径 1.83 m，否则又会像旧方案那样贴着
    // 箭体外壁、被栅格翼扫穿。
    expect(Math.hypot(mount.x - center.x, mount.z - center.z)).toBeCloseTo(8, 6)
    expect(aim.distanceTo(center)).toBeCloseTo(0, 6)
    expect(mount.distanceTo(center)).toBeCloseTo(Math.hypot(8, 36.7), 6)
  })

  it('姿态旋转后，安装点与瞄准点随箭体一起转，且相对几何中心的距离不变', () => {
    const rocket = new RocketModel()
    // pitch=0, yaw=90° -> 箭体水平躺倒指向东，local +Y（机头）对齐 world +X
    rocket.update(
      makeVehicleState(),
      makeDerivedState({ enuPosition: { x: 0, y: 0, z: -17.22 }, pitch: 0, yaw: Math.PI / 2 }),
      makeActuatorState(),
      0.01,
    )
    const { center, mount, aim } = onboardWorldPoints(rocket)

    // 躺倒指东后，原本沿机头方向的那 36.7 m 偏移应主要落在 world +X 上。
    expect(mount.x - center.x).toBeCloseTo(36.7, 4)
    expect(aim.distanceTo(center)).toBeCloseTo(0, 6)
    // 刚体旋转不改变距离——这条锁死「偏移被当成世界系常量」之类的回归。
    expect(mount.distanceTo(center)).toBeCloseTo(Math.hypot(8, 36.7), 4)
  })
})
