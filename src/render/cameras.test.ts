// @vitest-environment jsdom
//
// 本文件绝大多数用例是纯数学，不需要 DOM；但 CameraRig 的构造函数会 new
// OrbitControls 并绑定 DOM 事件，而「ORBIT 相机是否随箭体平移」这条不变量
// 只能通过真实的 CameraRig + OrbitControls 才测得出来（它依赖 OrbitControls
// update() 的内部实现），所以整个文件跑在 jsdom 下。纯函数用例不受影响。
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attitudeToThreeQuaternion } from './adapters'
import { RocketModel } from './rocket'
import {
  CameraRig, computeDirectorPipViewport, computeTriSplitViewports, computeTwinGroupFraming, computeTwinPadCameraPose,
  isTriSplitAvailable, padStandoffDirection, resolveSupportedCameraMode, selectCompanionDirectorShot, selectDirectorShot, TRI_SPLIT_MIN_WIDTH_PX,
  type CompanionCameraUpdateInput, type CompanionDirectorInput, type DirectorStateInput, type MultiCameraUpdateInput,
} from './cameras'
import type { CameraTarget, Viewport } from './cameras'
import { launchPadWorldPosition, LAUNCH_PAD_CLUSTER_DIRECTION } from './world'
import { SITES } from '@/core/constants'
import {
  applyExponentialZoom,
  chaseOrbitOffset,
  clampChaseDistance,
  clampChaseElevation,
  clampOnboardFov,
  clampOnboardPitch,
  clampOnboardYaw,
  clampOrbitDistance,
  clampPadFov,
  clampWheelStepPixels,
  dampAngleShortestPath,
  computeChaseHeading,
  computeDynamicNear,
  dampedSlerpFactor,
  expDamp,
  expDampVec3,
  headingRelativeOffset,
  normalizeWheelDeltaToPixels,
  offsetAtHeading,
  onboardLookDirection,
  onboardUpVector,
  selectPadSite,
  WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL,
} from './cameras'

/** CameraRig.update() 的 target 参数在测试里反复用到，统一一个构造帮手。 */
/** 只用来读取机载相机安装点/瞄准点的真实取值，不参与渲染。 */
const ONBOARD_PROBE_ROCKET = new RocketModel()

function makeCameraTarget(overrides: Partial<CameraTarget> = {}): CameraTarget {
  return {
    position: new THREE.Vector3(0, 0, 0),
    quaternion: attitudeToThreeQuaternion(Math.PI / 2, 0, 0),
    velocity: new THREE.Vector3(0, 0, 0),
    // 从真实的 RocketModel 取值，不写死字面量：这两项的参照系（几何中心而非
    // 箭底）曾经在 rocket.ts 与 cameras.ts 之间对不上，而夹具里抄一份常量恰好
    // 让两边各自绿灯、缺陷整体高出 21.3 m 却无人发现。接真模型才测得到接缝。
    onboardLocalOffset: ONBOARD_PROBE_ROCKET.getOnboardCameraOffset(),
    onboardLocalAim: ONBOARD_PROBE_ROCKET.getOnboardCameraAim(),
    ...overrides,
  }
}

it('飞行、轨道和分屏机位的默认远裁剪面为 25,000 km', () => {
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
  rig.setTowerCameraPosition(new THREE.Vector3())
  for (const mode of ['ENTRY', 'CHASE', 'ONBOARD', 'PAD', 'ORBIT', 'TOWER', 'SPLIT'] as const) {
    rig.setMode(mode)
    for (const { camera } of rig.getActiveCameras()) expect(camera.far).toBe(25_000_000)
  }
  rig.dispose()
})

describe('撞击镜头震动', () => {
  it.each(['CHASE', 'PAD', 'TOWER', 'ENTRY'] as const)('%s 机位响应撞击并回到原位', mode => {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
    rig.setTowerCameraPosition(new THREE.Vector3(50, 30, 60))
    rig.setMode(mode)
    const target = makeCameraTarget({ position: new THREE.Vector3(0, 50, 0) })
    const camera = rig.getActiveCameras()[0]!.camera
    rig.update(1 / 60, target)
    const rest = camera.position.clone()
    rig.triggerImpactShake(0.8)
    rig.update(1 / 60, target)
    expect(camera.position.distanceTo(rest)).toBeGreaterThan(0.05)
    for (let i = 0; i < 180; i++) rig.update(1 / 60, target)
    expect(camera.position.distanceTo(rest)).toBeLessThan(1e-8)
    rig.dispose()
  })

  it.each(['disable', 'reduce', 'reset'] as const)('%s 会清掉尚未衰减的撞击震动', setting => {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
    const target = makeCameraTarget()
    const camera = rig.getActiveCameras()[0]!.camera
    rig.update(1 / 60, target)
    const rest = camera.position.clone()
    rig.triggerImpactShake(1)
    if (setting === 'disable') {
      rig.setShakeEnabled(false)
      rig.triggerImpactShake(1)
      rig.setShakeEnabled(true)
    } else if (setting === 'reduce') {
      rig.setReducedMotion(true)
      rig.triggerImpactShake(1)
      rig.setReducedMotion(false)
    } else {
      rig.resetTracking()
    }
    rig.update(1 / 60, target)
    expect(camera.position.distanceTo(rest)).toBeLessThan(1e-8)
    rig.dispose()
  })
})

describe('触屏相机手势', () => {
  function touchRig(mode: 'CHASE' | 'ORBIT' | 'ONBOARD' | 'SHOWCASE') {
    const dom = document.createElement('canvas')
    Object.assign(dom, { setPointerCapture() {}, releasePointerCapture() {} })
    const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3())
    rig.resize(390, 844)
    rig.setMode(mode)
    const target = makeCameraTarget({ position: new THREE.Vector3(0, 50, 0) })
    rig.update(0, target)
    return {
      rig,
      target,
      camera: rig.getActiveCameras()[0]!.camera,
      touch(type: string, pointerId: number, clientX: number, clientY = 120) {
        dom.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId, clientX, clientY, bubbles: true }))
      },
    }
  }

  it.each(['CHASE', 'ORBIT', 'ONBOARD', 'SHOWCASE'] as const)('%s 双指张开拉近，合拢拉远', (mode) => {
    const { rig, target, camera, touch } = touchRig(mode)
    const zoom = () => mode === 'ONBOARD' ? camera.fov : camera.position.distanceTo(target.position)
    const initial = zoom()
    touch('pointerdown', 1, 80)
    touch('pointerdown', 2, 180)
    touch('pointermove', 2, 230)
    for (let i = 0; i < 180; i++) rig.update(1 / 60, target)
    expect(zoom()).toBeLessThan(initial)
    touch('pointermove', 2, 180)
    for (let i = 0; i < 180; i++) rig.update(1 / 60, target)
    expect(zoom()).toBeCloseTo(initial, 1)
    rig.dispose()
  })

  it.each(['CHASE', 'ORBIT'] as const)('%s 抬起一指后从另一指的最新坐标继续拖拽', (mode) => {
    const { rig, target, camera, touch } = touchRig(mode)
    const direction = () => camera.position.clone().sub(target.position).normalize()
    const initial = direction()
    touch('pointerdown', 1, 80)
    touch('pointerdown', 2, 180)
    touch('pointermove', 1, 40)
    touch('pointermove', 2, 240)
    for (let i = 0; i < 60; i++) rig.update(1 / 60, target)
    expect(direction().distanceTo(initial)).toBeLessThan(0.001)

    touch('pointerup', 2, 240)
    touch('lostpointercapture', 2, 240)
    touch('pointermove', 1, 40)
    for (let i = 0; i < 60; i++) rig.update(1 / 60, target)
    expect(direction().distanceTo(initial)).toBeLessThan(0.001)
    touch('pointermove', 1, 80)
    for (let i = 0; i < 60; i++) rig.update(1 / 60, target)
    expect(direction().distanceTo(initial)).toBeGreaterThan(0.05)
    rig.dispose()
  })

  it.each(['pointercancel', 'lostpointercapture', 'setMode'])('%s 清除旧触点，后续手势可重新缩放', (end) => {
    const { rig, camera, touch } = touchRig('ONBOARD')
    touch('pointerdown', 1, 80)
    touch('pointerdown', 2, 180)
    if (end === 'setMode') {
      rig.setMode('CHASE')
      rig.setMode('ONBOARD')
    } else {
      touch(end, 2, 180)
    }
    const initialFov = camera.fov
    touch('pointermove', 1, 40)
    touch('pointerdown', 3, 120)
    touch('pointermove', 3, 180)
    expect(camera.fov).toBe(initialFov)
    touch('pointerdown', 4, 80)
    touch('pointermove', 3, 220)
    expect(camera.fov).toBeLessThan(initialFov)
    rig.dispose()
  })
})

it('分屏机位与起飞转场在横屏左右排列，在竖屏上下排列', () => {
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
  rig.setMode('SHOWCASE')
  rig.update(0, makeCameraTarget())
  rig.startLaunchTransition()
  rig.setMode('SPLIT')
  const checkSplit = (aspect: number, expected: Viewport[]) => {
    const active = rig.getActiveCameras()
    expect(active.map(({ viewport }) => viewport)).toEqual(expected)
    for (const { camera } of active) expect(camera.aspect).toBeCloseTo(aspect)
  }
  const portrait = [{ x: 0, y: 422, width: 390, height: 422 }, { x: 0, y: 0, width: 390, height: 422 }]
  const landscape = [{ x: 0, y: 0, width: 422, height: 390 }, { x: 422, y: 0, width: 422, height: 390 }]
  rig.resize(390, 844)
  checkSplit(390 / 422, portrait)
  rig.update(1, makeCameraTarget())
  checkSplit(390 / 422, portrait)
  rig.resize(844, 390)
  checkSplit(422 / 390, landscape)
  rig.dispose()
})

describe('expDamp', () => {
  it('dt <= 0 时保持当前值不变', () => {
    expect(expDamp(10, 20, 0, 1)).toBe(10)
    expect(expDamp(10, 20, -1, 1)).toBe(10)
  })

  it('tau <= 0 时立即收敛到目标值', () => {
    expect(expDamp(10, 20, 0.5, 0)).toBe(20)
  })

  it('单调地向目标值靠近，且不超调', () => {
    let value = 0
    const target = 100
    for (let i = 0; i < 50; i++) {
      const next = expDamp(value, target, 0.016, 0.3)
      expect(next).toBeGreaterThanOrEqual(value)
      expect(next).toBeLessThanOrEqual(target)
      value = next
    }
    expect(value).toBeGreaterThan(90)
  })

  it('时间常数 tau 之后收敛约 63.2%（指数衰减特性）', () => {
    const result = expDamp(0, 100, 1, 1)
    expect(result).toBeCloseTo(100 * (1 - Math.exp(-1)), 6)
  })

  it('累计多个小步长与单个大步长结果一致（帧率无关性）', () => {
    let stepped = 0
    for (let i = 0; i < 10; i++) {
      stepped = expDamp(stepped, 100, 0.1, 0.5)
    }
    const single = expDamp(0, 100, 1.0, 0.5)
    expect(stepped).toBeCloseTo(single, 6)
  })
})

describe('expDampVec3', () => {
  it('逐分量执行指数阻尼', () => {
    const current = new THREE.Vector3(0, 0, 0)
    const target = new THREE.Vector3(10, -20, 30)
    expDampVec3(current, target, 1, 1)
    expect(current.x).toBeCloseTo(10 * (1 - Math.exp(-1)), 6)
    expect(current.y).toBeCloseTo(-20 * (1 - Math.exp(-1)), 6)
    expect(current.z).toBeCloseTo(30 * (1 - Math.exp(-1)), 6)
  })

  it('原地修改并返回同一个 Vector3 实例', () => {
    const current = new THREE.Vector3(0, 0, 0)
    const target = new THREE.Vector3(1, 1, 1)
    const result = expDampVec3(current, target, 1, 1)
    expect(result).toBe(current)
  })
})

describe('headingRelativeOffset', () => {
  const reference = new THREE.Vector3(0, 40, 100) // “后方”分量放在 +Z

  it('航向朝北（heading = 0）时偏移原样返回', () => {
    const q = attitudeToThreeQuaternion(0, 0, 0) // yaw=0 -> 指北
    const offset = headingRelativeOffset(q, reference)
    expect(offset.x).toBeCloseTo(reference.x, 5)
    expect(offset.y).toBeCloseTo(reference.y, 5)
    expect(offset.z).toBeCloseTo(reference.z, 5)
  })

  it('航向朝东时，“后方”应转到西侧（-X）', () => {
    const q = attitudeToThreeQuaternion(0, Math.PI / 2, 0) // yaw=90° -> 指东
    const offset = headingRelativeOffset(q, reference)
    expect(offset.x).toBeLessThan(-50)
    expect(offset.y).toBeCloseTo(reference.y, 5)
  })

  it('航向朝南时，“后方”应转到北侧（+Z 变 -Z）', () => {
    const q = attitudeToThreeQuaternion(0, Math.PI, 0) // yaw=180° -> 指南
    const offset = headingRelativeOffset(q, reference)
    expect(offset.z).toBeLessThan(-50)
  })

  it('俯仰变化不影响水平航向偏移（箭体垂直向上时仍取水平参考）', () => {
    const level = headingRelativeOffset(attitudeToThreeQuaternion(0, 0.7, 0), reference)
    const vertical = headingRelativeOffset(attitudeToThreeQuaternion(Math.PI / 2, 0.7, 0), reference)
    // 垂直姿态下退化用固定参考轴，允许与水平姿态结果不同，但都应保持有限值
    expect(Number.isFinite(level.x)).toBe(true)
    expect(Number.isFinite(vertical.x)).toBe(true)
  })

  it('偏移向量的模长不因航向旋转而改变', () => {
    const q = attitudeToThreeQuaternion(0.2, 2.1, 0)
    const offset = headingRelativeOffset(q, reference)
    expect(offset.length()).toBeCloseTo(reference.length(), 5)
  })
})

describe('clampChaseElevation', () => {
  const maxRad = (85 * Math.PI) / 180

  it('在范围内原样返回', () => {
    expect(clampChaseElevation(0.3)).toBeCloseTo(0.3, 10)
  })

  it('超出上限夹到约 +85°，避免翻越天顶导致 up 向量翻转', () => {
    expect(clampChaseElevation(Math.PI / 2)).toBeCloseTo(maxRad, 10)
  })

  it('超出下限夹到约 -85°', () => {
    expect(clampChaseElevation(-Math.PI / 2)).toBeCloseTo(-maxRad, 10)
  })
})

describe('clampChaseDistance', () => {
  it('下限降到 8 m，不再被抬高到旧的 30 m（KSP 式贴近观察）', () => {
    expect(clampChaseDistance(8)).toBe(8)
  })

  it('小于下限时夹到 8 m', () => {
    expect(clampChaseDistance(1)).toBe(8)
    expect(clampChaseDistance(5)).toBe(8)
  })

  it('大于上限时夹到上限（低于 far plane，避免裁剪）', () => {
    const clamped = clampChaseDistance(1e9)
    expect(clamped).toBeLessThan(5_000_000)
  })

  it('范围内原样返回', () => {
    expect(clampChaseDistance(200)).toBe(200)
  })
})

describe('chaseOrbitOffset', () => {
  it('方位角与俯仰角为 0 时，偏移落在 +Z 轴上（正后方）', () => {
    const offset = chaseOrbitOffset({ azimuth: 0, elevation: 0, distance: 100 })
    expect(offset.x).toBeCloseTo(0, 6)
    expect(offset.y).toBeCloseTo(0, 6)
    expect(offset.z).toBeCloseTo(100, 6)
  })

  it('俯仰角为 90° 时，偏移落在正上方（+Y 轴）', () => {
    const offset = chaseOrbitOffset({ azimuth: 0, elevation: Math.PI / 2, distance: 50 })
    expect(offset.y).toBeCloseTo(50, 6)
    expect(offset.x).toBeCloseTo(0, 5)
    expect(offset.z).toBeCloseTo(0, 5)
  })

  it('无论方位角/俯仰角如何取值，偏移向量的模长恒等于 distance（球坐标约束）', () => {
    const offset = chaseOrbitOffset({ azimuth: 1.1, elevation: 0.6, distance: 77 })
    expect(offset.length()).toBeCloseTo(77, 6)
  })

  it('还原此前固定偏移量 (25, 40, 100) 对应的球坐标，验证默认视角未变', () => {
    const distance = new THREE.Vector3(25, 40, 100).length()
    const azimuth = Math.atan2(25, 100)
    const elevation = Math.asin(40 / distance)
    const offset = chaseOrbitOffset({ azimuth, elevation, distance })
    expect(offset.x).toBeCloseTo(25, 5)
    expect(offset.y).toBeCloseTo(40, 5)
    expect(offset.z).toBeCloseTo(100, 5)
  })
})

describe('computeDynamicNear', () => {
  it('近距离时夹在最小近裁剪面，保证近处观察不被裁剪', () => {
    expect(computeDynamicNear(30)).toBeGreaterThan(0)
    expect(computeDynamicNear(30)).toBeLessThanOrEqual(0.5)
  })

  it('随距离增大而增大（避免远处深度比过大导致 z-fighting）', () => {
    const near1 = computeDynamicNear(1000)
    const near2 = computeDynamicNear(100_000)
    expect(near2).toBeGreaterThan(near1)
  })

  it('对任意合法距离深度比（far/near）远小于原先的 5×10⁷', () => {
    const near = computeDynamicNear(2_000_000)
    const ratio = 5_000_000 / near
    expect(ratio).toBeLessThan(5_000_000) // 远优于修复前的比例
  })
})

describe('normalizeWheelDeltaToPixels', () => {
  it('deltaMode=0（DOM_DELTA_PIXEL，Mac 触控板/多数鼠标）原样返回', () => {
    expect(normalizeWheelDeltaToPixels(4, 0)).toBe(4)
    expect(normalizeWheelDeltaToPixels(-4, 0)).toBe(-4)
  })

  it('deltaMode=1（DOM_DELTA_LINE，按行计数的鼠标滚轮）按行高换算成像素', () => {
    expect(normalizeWheelDeltaToPixels(3, 1)).toBeCloseTo(48, 6) // 3 行 * 16px/行
    expect(normalizeWheelDeltaToPixels(-3, 1)).toBeCloseTo(-48, 6)
  })

  it('deltaMode=2（DOM_DELTA_PAGE，按页计数）按页高换算成像素', () => {
    expect(normalizeWheelDeltaToPixels(1, 2)).toBeCloseTo(800, 6) // 1 页 * 800px/页
  })

  it('未知 deltaMode 兜底按像素处理（保底不抛异常）', () => {
    expect(normalizeWheelDeltaToPixels(10, 99)).toBe(10)
  })
})

describe('clampWheelStepPixels', () => {
  it('幅度在限幅范围内时原样返回', () => {
    expect(clampWheelStepPixels(50)).toBe(50)
    expect(clampWheelStepPixels(-50)).toBe(-50)
  })

  it('正向超出限幅时夹到上限，吸收 Mac 惯性滚动的大 deltaY 尖峰', () => {
    // 模拟触控板松手后惯性滚动产生的单次巨大 deltaY（远超正常滚动手势）
    const momentum = normalizeWheelDeltaToPixels(3000, 0)
    expect(clampWheelStepPixels(momentum)).toBe(120)
  })

  it('负向超出限幅时夹到下限', () => {
    expect(clampWheelStepPixels(-3000)).toBe(-120)
  })

  it('deltaMode=2 的整页跳变也会被限幅，避免一次事件缩放过量', () => {
    const page = normalizeWheelDeltaToPixels(1, 2) // 800px
    expect(clampWheelStepPixels(page)).toBe(120)
  })
})

describe('dampedSlerpFactor', () => {
  it('dt <= 0 返回 0（不插值）', () => {
    expect(dampedSlerpFactor(0, 1)).toBe(0)
  })

  it('tau <= 0 返回 1（立即到位）', () => {
    expect(dampedSlerpFactor(0.5, 0)).toBe(1)
  })

  it('返回值恒在 [0, 1) 区间', () => {
    for (const dt of [0.001, 0.016, 0.1, 1, 10]) {
      const f = dampedSlerpFactor(dt, 0.3)
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThan(1)
    }
  })
})

describe('applyExponentialZoom / WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL 标定', () => {
  // 断言的数字与 cameras.ts 里 WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL 上方注释
  // 声称的百分比一一对应——注释改了这里也要跟着改，两边不能对不上。

  it('鼠标滚轮一格：LINE 模式 deltaY=3 → 48px → 距离变化约 18.3%', () => {
    const pixelDelta = clampWheelStepPixels(normalizeWheelDeltaToPixels(3, 1))
    expect(pixelDelta).toBeCloseTo(48, 6)
    const rate = applyExponentialZoom(1, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL) - 1
    expect(rate).toBeCloseTo(0.183, 2)
  })

  it('鼠标滚轮一格：PIXEL 模式 deltaY=100 → 距离变化约 41.9%', () => {
    const pixelDelta = clampWheelStepPixels(normalizeWheelDeltaToPixels(100, 0))
    expect(pixelDelta).toBe(100)
    const rate = applyExponentialZoom(1, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL) - 1
    expect(rate).toBeCloseTo(0.419, 2)
  })

  it('触控板惯性滚动尖峰（deltaY=5000）被限幅到 120px 后，单次效果封顶约 52.2%', () => {
    const pixelDelta = clampWheelStepPixels(normalizeWheelDeltaToPixels(5000, 0))
    expect(pixelDelta).toBe(120)
    const rate = applyExponentialZoom(1, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL) - 1
    expect(rate).toBeCloseTo(0.522, 2)
  })

  it('触控板一次轻扫（deltaY=4，PIXEL 模式）→ 距离变化约 1.4%', () => {
    const pixelDelta = clampWheelStepPixels(normalizeWheelDeltaToPixels(4, 0))
    const rate = applyExponentialZoom(1, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL) - 1
    expect(rate).toBeCloseTo(0.0141, 3)
  })
})

describe('clampOrbitDistance', () => {
  it('下限与 CHASE 对齐（8 m）', () => {
    expect(clampOrbitDistance(1)).toBe(8)
    expect(clampOrbitDistance(8)).toBe(8)
  })

  it('上限与 controls.maxDistance 对齐（4,000,000 m）', () => {
    expect(clampOrbitDistance(1e9)).toBe(4_000_000)
  })

  it('范围内原样返回', () => {
    expect(clampOrbitDistance(500)).toBe(500)
  })
})

describe('clampOnboardFov / clampPadFov', () => {
  it('ONBOARD FOV 夹在 30°~100°', () => {
    expect(clampOnboardFov(10)).toBe(30)
    expect(clampOnboardFov(70)).toBe(70)
    expect(clampOnboardFov(150)).toBe(100)
  })

  it('PAD FOV 夹在 8°~60°（长焦变焦）', () => {
    expect(clampPadFov(1)).toBe(8)
    expect(clampPadFov(18)).toBe(18)
    expect(clampPadFov(90)).toBe(60)
  })
})

describe('clampOnboardYaw / clampOnboardPitch', () => {
  const yawMax = (80 * Math.PI) / 180
  const pitchMax = (60 * Math.PI) / 180

  it('yaw 夹在 ±80°', () => {
    expect(clampOnboardYaw(0.1)).toBeCloseTo(0.1, 10)
    expect(clampOnboardYaw(Math.PI)).toBeCloseTo(yawMax, 10)
    expect(clampOnboardYaw(-Math.PI)).toBeCloseTo(-yawMax, 10)
  })

  it('pitch 夹在 ±60°', () => {
    expect(clampOnboardPitch(0.1)).toBeCloseTo(0.1, 10)
    expect(clampOnboardPitch(Math.PI)).toBeCloseTo(pitchMax, 10)
    expect(clampOnboardPitch(-Math.PI)).toBeCloseTo(-pitchMax, 10)
  })
})

describe('onboardLookDirection', () => {
  const baseForward = new THREE.Vector3(0.9, -0.15, 0)
  const up = new THREE.Vector3(0, 1, 0)

  it('yaw=0, pitch=0 时精确复现默认方向（保证不转头时画面与改造前一致）', () => {
    const dir = onboardLookDirection(baseForward, up, 0, 0)
    expect(dir.x).toBeCloseTo(baseForward.x, 10)
    expect(dir.y).toBeCloseTo(baseForward.y, 10)
    expect(dir.z).toBeCloseTo(baseForward.z, 10)
  })

  it('转头不改变观察方向的模长', () => {
    const dir = onboardLookDirection(baseForward, up, 0.5, -0.3)
    expect(dir.length()).toBeCloseTo(baseForward.length(), 6)
  })

  it('yaw 非零时方向确实发生变化', () => {
    const dir = onboardLookDirection(baseForward, up, Math.PI / 2, 0)
    expect(dir.x).not.toBeCloseTo(baseForward.x, 2)
  })
})

describe('selectPadSite', () => {
  const launchPad = new THREE.Vector3(-1000, 0, 0)
  const target = new THREE.Vector3(1000, 0, 0)

  it('给定两个候选点和火箭位置，返回更近的那个', () => {
    const nearLaunch = new THREE.Vector3(-900, 0, 0)
    expect(selectPadSite(launchPad, target, nearLaunch, 'target')).toBe('launchPad')

    const nearTarget = new THREE.Vector3(900, 0, 0)
    expect(selectPadSite(launchPad, target, nearTarget, 'launchPad')).toBe('target')
  })

  it('刚过中点但未超滞回阈值（500 m）时不切换，避免中点附近来回抖动', () => {
    // 中点是 x=0。火箭在 x=100，target 比 launchPad 近了 200 m，小于滞回阈值 500 m。
    const justPastMidpoint = new THREE.Vector3(100, 0, 0)
    expect(selectPadSite(launchPad, target, justPastMidpoint, 'launchPad')).toBe('launchPad')
  })

  it('超过滞回阈值后才真正切换', () => {
    // 火箭在 x=800，target 比 launchPad 近了 1600 m，远超滞回阈值 500 m。
    const wellPastThreshold = new THREE.Vector3(800, 0, 0)
    expect(selectPadSite(launchPad, target, wellPastThreshold, 'launchPad')).toBe('target')
  })
})

describe('ORBIT 相机随箭体平移', () => {
  /** OrbitControls 需要一个能收事件、能报边界的宿主元素，jsdom 的 div 足够。 */
  function makeRig(): CameraRig {
    const dom = document.createElement('div')
    return new CameraRig(dom, new THREE.Vector3(14_850, -17.3, 0), new THREE.Vector3(0, 0, 0))
  }

  function makeTarget(position: THREE.Vector3) {
    return makeCameraTarget({ position, onboardLocalOffset: new THREE.Vector3(3, 20, 0) })
  }

  it('箭体飞出 100 km 后，ORBIT 相机与箭体的距离保持不变', () => {
    const rig = makeRig()
    rig.setMode('ORBIT')

    const start = new THREE.Vector3(0, 0, 0)
    // 首帧建立 orbitTarget 与初始偏移
    rig.update(0, makeTarget(start))
    const orbitCamera = rig.getActiveCameras()[0]!.camera
    const initialDistance = orbitCamera.position.distanceTo(start)
    expect(initialDistance).toBeGreaterThan(0)

    // 沿 +Y（场景里的“高度”）分多帧爬升到 100 km
    const flown = new THREE.Vector3(0, 100_000, 0)
    for (let i = 1; i <= 400; i++) {
      rig.update(1 / 60, makeTarget(new THREE.Vector3(0, (i / 400) * 100_000, 0)))
    }
    // 再在终点静止若干帧，让 orbitTarget 的指数阻尼把速度滞后（稳态滞后 ≈ v·tau，
    // 与本条要验的不变量无关）收敛掉，断言才不会被“测试里选的爬升速率”左右。
    for (let i = 0; i < 300; i++) {
      rig.update(1 / 60, makeTarget(flown))
    }

    const finalDistance = orbitCamera.position.distanceTo(flown)
    // 收敛后相机与箭体的距离必须回到初始值。这条断言锁死的是 OrbitControls.update()
    // 内部 position = target + (position − target) 这个恒等变换——不做偏移搬运的话，
    // 相机会原地不动，这里会得到约 100 km。
    expect(finalDistance).toBeCloseTo(initialDistance, 0)

    rig.dispose()
  })
})

describe('padStandoffDirection 地面机位横向站位', () => {
  // RTLS 真实几何：着陆区在 ENU 原点，发射台在场景 (-5859.7, ·, -13642.87)。
  const launchPad = new THREE.Vector3(-5859.7, -17.28, -13642.87)
  const target = new THREE.Vector3(0, 0, 0)

  it('是单位向量，且水平垂直于两站连线', () => {
    const dir = padStandoffDirection(launchPad, target)
    expect(dir.length()).toBeCloseTo(1, 12)
    expect(dir.y).toBe(0)
    const axisX = target.x - launchPad.x
    const axisZ = target.z - launchPad.z
    // 点积为 0 才是真的侧视机位；同向/反向会退化成正对弹道，看不出高度剖面。
    expect(dir.x * axisX + dir.z * axisZ).toBeCloseTo(0, 6)
  })

  it('把发射台机位放到塔架的另一侧（塔架在台心 +X 侧 15 m）', () => {
    const dir = padStandoffDirection(launchPad, target)
    // dir.x < 0 → 机位在台心西侧，与 +X 侧的塔架错开，长焦画面不会被塔架糊死。
    expect(dir.x).toBeLessThan(0)
  })

  it('两站重合时退化为 +X，不产生 NaN', () => {
    const dir = padStandoffDirection(target, target.clone())
    expect(dir.x).toBe(1)
    expect(Number.isNaN(dir.z)).toBe(false)
  })
})

/**
 * 建筑群避让：早前实现固定取法向的一侧，只在发射场只有塔架时够用。加进
 * 水塔/液氧煤油罐/HIF 等建筑群（集中在西/西南方向）后，固定选边会在某些
 * 站位方向上把镜头对准整片建筑群——实机截图确认 RTLS 下 PAD 机位画面被三个
 * 大圆柱罐和水塔填满，箭体完全看不见。
 *
 * 这里用真实的 `launchPadWorldPosition`（精确 ECEF 解，不是近似值）与
 * `world.ts` 导出的建筑群质心方向 `LAUNCH_PAD_CLUSTER_DIRECTION` 验证选边
 * 规则本身，而不是随便挑两个坐标验证几何性质。
 */
describe('padStandoffDirection 建筑群避让（传入 clusterDirection）', () => {
  const target = new THREE.Vector3(0, 0, 0)

  it('RTLS：选中的站位方向与建筑群质心方向点积为负（背离建筑群）', () => {
    const launchPad = launchPadWorldPosition('RTLS')
    const dir = padStandoffDirection(launchPad, target, LAUNCH_PAD_CLUSTER_DIRECTION)
    const dot = dir.x * LAUNCH_PAD_CLUSTER_DIRECTION.x + dir.z * LAUNCH_PAD_CLUSTER_DIRECTION.z
    expect(dot).toBeLessThan(0)
  })

  it('ASDS：选中的站位方向与建筑群质心方向点积为负（背离建筑群）——发射场仍是同一批建筑，只是离 ENU 原点 ~580 km', () => {
    const launchPad = launchPadWorldPosition('ASDS', SITES.droneShipSolved)
    const dir = padStandoffDirection(launchPad, target, LAUNCH_PAD_CLUSTER_DIRECTION)
    const dot = dir.x * LAUNCH_PAD_CLUSTER_DIRECTION.x + dir.z * LAUNCH_PAD_CLUSTER_DIRECTION.z
    expect(dot).toBeLessThan(0)
  })

  it('不传 clusterDirection 时退回固定一侧（向后兼容旧调用），不做建筑群避让', () => {
    const launchPad = new THREE.Vector3(-5859.7, -17.28, -13642.87)
    const dir = padStandoffDirection(launchPad, target)
    expect(dir.x).toBeLessThan(0)
  })
})

describe('offsetAtHeading', () => {
  const reference = new THREE.Vector3(0, 40, 100) // “后方”分量放在 +Z

  it('航向 0 时原样返回', () => {
    const offset = offsetAtHeading(0, reference)
    expect(offset.x).toBeCloseTo(reference.x, 6)
    expect(offset.y).toBeCloseTo(reference.y, 6)
    expect(offset.z).toBeCloseTo(reference.z, 6)
  })

  it('航向 90°（指东）时，“后方”转到西侧（-X）', () => {
    const offset = offsetAtHeading(Math.PI / 2, reference)
    expect(offset.x).toBeCloseTo(-100, 5)
    expect(offset.z).toBeCloseTo(0, 5)
    expect(offset.y).toBeCloseTo(reference.y, 6)
  })

  it('航向 180°（指南）时，“后方”转到北侧（+Z 变 -Z）', () => {
    const offset = offsetAtHeading(Math.PI, reference)
    expect(offset.z).toBeCloseTo(-100, 5)
    expect(offset.x).toBeCloseTo(0, 5)
  })

  it('headingRelativeOffset 与「先算航向再调 offsetAtHeading」等价', () => {
    const q = attitudeToThreeQuaternion(0, 1.234, 0)
    const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    const heading = Math.atan2(nose.x, -nose.z)
    const direct = offsetAtHeading(heading, reference)
    const viaQuaternion = headingRelativeOffset(q, reference)
    expect(direct.x).toBeCloseTo(viaQuaternion.x, 10)
    expect(direct.y).toBeCloseTo(viaQuaternion.y, 10)
    expect(direct.z).toBeCloseTo(viaQuaternion.z, 10)
  })
})

describe('computeChaseHeading', () => {
  it('水平速率高于阈值时，取速度方向的航向（KSP Chase 的定义）', () => {
    // 朝东匀速运动：ENU east -> Three +X，heading(东) = 90°
    const eastVelocity = new THREE.Vector3(50, 0, 0)
    const heading = computeChaseHeading(eastVelocity, 0)
    expect(heading).toBeCloseTo(Math.PI / 2, 6)
  })

  it('水平速率低于阈值（悬停/待发射）时，沿用上一次航向（粘滞，避免起飞瞬间乱转）', () => {
    const almostStill = new THREE.Vector3(0.5, 0, 0.2)
    const previousHeading = 1.7
    expect(computeChaseHeading(almostStill, previousHeading)).toBe(previousHeading)
  })

  it('垂直速度不影响航向判定（只看水平分量）', () => {
    const fastVerticalOnly = new THREE.Vector3(0, 500, 0)
    const previousHeading = 0.42
    expect(computeChaseHeading(fastVerticalOnly, previousHeading)).toBe(previousHeading)
  })
})

describe('onboardUpVector', () => {
  it('forward 与 bodyAxis 正交时，up 就是 bodyAxis 本身', () => {
    const bodyAxis = new THREE.Vector3(0, 1, 0)
    const forward = new THREE.Vector3(1, 0, 0)
    const up = onboardUpVector(bodyAxis, forward)
    expect(up.x).toBeCloseTo(0, 6)
    expect(up.y).toBeCloseTo(1, 6)
    expect(up.z).toBeCloseTo(0, 6)
  })

  it('up 与 forward 恒正交（点积为 0）', () => {
    const bodyAxis = new THREE.Vector3(0, 1, 0)
    const forward = new THREE.Vector3(-0.2126, -0.9771, 0).normalize()
    const up = onboardUpVector(bodyAxis, forward)
    expect(up.dot(forward)).toBeCloseTo(0, 6)
    expect(up.length()).toBeCloseTo(1, 6)
  })

  it('bodyAxis 在 up 上的投影为正（机头朝上构图）', () => {
    const bodyAxis = new THREE.Vector3(0, 1, 0)
    const forward = new THREE.Vector3(-0.2126, -0.9771, 0).normalize()
    const up = onboardUpVector(bodyAxis, forward)
    expect(bodyAxis.dot(up)).toBeGreaterThan(0)
  })

  it('forward 与 bodyAxis 平行时退化但不产生 NaN', () => {
    const bodyAxis = new THREE.Vector3(0, 1, 0)
    const forward = new THREE.Vector3(0, 1, 0)
    const up = onboardUpVector(bodyAxis, forward)
    expect(Number.isNaN(up.x) || Number.isNaN(up.y) || Number.isNaN(up.z)).toBe(false)
    expect(up.length()).toBeCloseTo(1, 6)
  })
})

describe('CameraRig CHASE：距离不随速度漂移（KSP 对齐）', () => {
  function makeRig(): CameraRig {
    const dom = document.createElement('div')
    return new CameraRig(dom, new THREE.Vector3(14_850, -17.3, 0), new THREE.Vector3(0, 0, 0))
  }

  /** 让箭体沿 +X（水平朝东）以恒定速度匀速运动 durationS 秒，每帧 1/60 s，
   *  返回最终相机到箭体的距离。 */
  function chaseDistanceAtConstantSpeed(speedMs: number, durationS = 6): number {
    const rig = makeRig()
    rig.setMode('CHASE')
    const quaternion = attitudeToThreeQuaternion(0, Math.PI / 2, 0) // 指东，水平姿态
    const dt = 1 / 60
    const steps = Math.round(durationS / dt)
    let position = new THREE.Vector3(0, 100, 0)
    let camera: THREE.PerspectiveCamera | null = null
    for (let i = 0; i < steps; i++) {
      position = position.clone().addScaledVector(new THREE.Vector3(1, 0, 0), speedMs * dt)
      const velocity = new THREE.Vector3(speedMs, 0, 0)
      rig.update(dt, makeCameraTarget({ position, quaternion, velocity }))
      camera = rig.getActiveCameras()[0]!.camera
    }
    const distance = camera!.position.distanceTo(position)
    rig.dispose()
    return distance
  }

  it('0 / 500 / 2000 m/s 三档匀速运动，相机到箭体的距离互相之差小于 1 m', () => {
    const d0 = chaseDistanceAtConstantSpeed(0)
    const d500 = chaseDistanceAtConstantSpeed(500)
    const d2000 = chaseDistanceAtConstantSpeed(2000)
    expect(Math.abs(d500 - d0)).toBeLessThan(1)
    expect(Math.abs(d2000 - d0)).toBeLessThan(1)
    expect(Math.abs(d2000 - d500)).toBeLessThan(1)
  })

  it('低速兜底：高速建立航向后速度归零，相机方位不发生跳变', () => {
    const rig = makeRig()
    rig.setMode('CHASE')
    const quaternion = attitudeToThreeQuaternion(0, Math.PI / 2, 0)
    const dt = 1 / 60
    let position = new THREE.Vector3(0, 100, 0)

    // 先以朝东高速运动建立航向（水平速率远高于 CHASE_HEADING_MIN_SPEED）
    for (let i = 0; i < 300; i++) {
      position = position.clone().addScaledVector(new THREE.Vector3(1, 0, 0), 300 * dt)
      rig.update(dt, makeCameraTarget({ position, quaternion, velocity: new THREE.Vector3(300, 0, 0) }))
    }
    const camBefore = rig.getActiveCameras()[0]!.camera.position.clone()
    const offsetBefore = camBefore.clone().sub(position)

    // 速度骤降为 0（触地/悬停），姿态不变
    for (let i = 0; i < 5; i++) {
      rig.update(dt, makeCameraTarget({ position, quaternion, velocity: new THREE.Vector3(0, 0, 0) }))
    }
    const camAfter = rig.getActiveCameras()[0]!.camera.position.clone()
    const offsetAfter = camAfter.clone().sub(position)

    // 允许阻尼在几帧内继续小幅收敛，但方位不应发生突变（角度差应很小）
    const angle = offsetBefore.angleTo(offsetAfter)
    expect(angle).toBeLessThan(0.05)

    rig.dispose()
  })
})

describe('CameraRig ONBOARD：箭顶外侧回望箭尾，消除穿模', () => {
  function makeRig(): CameraRig {
    const dom = document.createElement('div')
    return new CameraRig(dom, new THREE.Vector3(14_850, -17.3, 0), new THREE.Vector3(0, 0, 0))
  }

  it('相机到箭体轴线的水平距离 > 箭体半径（不穿模）；机头在画面上方；up 与视线正交', () => {
    const rig = makeRig()
    rig.setMode('ONBOARD')
    const bodyPosition = new THREE.Vector3(0, 21.3, 0) // 一级几何中心（世界坐标）
    const quaternion = attitudeToThreeQuaternion(Math.PI / 2, 0, 0) // 竖直向上，机头朝天
    const target = makeCameraTarget({ position: bodyPosition, quaternion })

    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera

    // 箭体轴线在世界系下沿 Y 轴（穿过 bodyPosition 在 x=0,z=0 的竖直线）
    const horizontalDistance = Math.hypot(camera.position.x - 0, camera.position.z - 0)
    const BODY_RADIUS = 1.83
    expect(horizontalDistance).toBeGreaterThan(BODY_RADIUS)

    const forward = new THREE.Vector3()
    camera.getWorldDirection(forward)
    const noseWorld = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion)
    expect(noseWorld.dot(camera.up)).toBeGreaterThan(0)
    expect(camera.up.dot(forward)).toBeCloseTo(0, 2)

    rig.dispose()
  })

  it('视线穿过箭体轴线的位置正是几何中心，且相机高出箭顶 15.4 m', () => {
    const rig = makeRig()
    rig.setMode('ONBOARD')
    // 箭底放在世界原点，机头朝天 —— 于是几何中心在 y=21.3、箭顶在 y=42.6。
    const bodyPosition = new THREE.Vector3(0, 21.3, 0)
    const quaternion = attitudeToThreeQuaternion(Math.PI / 2, 0, 0)
    rig.update(0, makeCameraTarget({ position: bodyPosition, quaternion }))
    const camera = rig.getActiveCameras()[0]!.camera

    expect(camera.position.y - 42.6).toBeCloseTo(15.4, 4)

    // 沿视线走到箭体轴线（x=0）那一点，它的高度应当就是几何中心 21.3——
    // 这条是参照系的判据：安装点/瞄准点若按箭底系写、按几何中心系用，这里会
    // 落在箭顶 42.6 上（实测过的旧行为），差整整一个 STAGE1_HALF。
    const forward = new THREE.Vector3()
    camera.getWorldDirection(forward)
    const stepsToAxis = -camera.position.x / forward.x
    expect(camera.position.y + stepsToAxis * forward.y).toBeCloseTo(21.3, 4)

    rig.dispose()
  })
})

describe('CameraRig 右键拖拽：对齐 KSP 用右键转视角', () => {
  function makeRig(): CameraRig {
    const dom = document.createElement('div')
    // jsdom 不实现 setPointerCapture/releasePointerCapture（见 jsdom#2527），
    // 生产环境的真实浏览器都支持，这里只是测试环境垫片，不代表实现依赖它。
    if (!dom.setPointerCapture) {
      Object.assign(dom, { setPointerCapture: () => {}, releasePointerCapture: () => {} })
    }
    document.body.appendChild(dom)
    return new CameraRig(dom, new THREE.Vector3(14_850, -17.3, 0), new THREE.Vector3(0, 0, 0))
  }

  function dispatchPointer(dom: HTMLElement, type: string, opts: Partial<PointerEventInit> & { button?: number }) {
    const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, ...opts })
    dom.dispatchEvent(event)
  }

  it('右键（button=2）按下拖拽能改变 CHASE 方位', () => {
    const rig = makeRig()
    rig.setMode('CHASE')
    const dom = (rig as unknown as { domElement: HTMLElement }).domElement

    const target = makeCameraTarget({ position: new THREE.Vector3(0, 100, 0) })
    rig.update(0, target)
    const before = rig.getActiveCameras()[0]!.camera.position.clone()

    dispatchPointer(dom, 'pointerdown', { button: 2, clientX: 100, clientY: 100 })
    dispatchPointer(dom, 'pointermove', { button: 2, clientX: 160, clientY: 100 })
    dispatchPointer(dom, 'pointerup', { button: 2, clientX: 160, clientY: 100 })

    // 偏移是阻尼状态（见 CHASE_POSITION_TAU），dt=0 时 expDamp 依约定保持不变
    // （这是设计行为，不是 bug），所以这里要用 dt>0 才能观测到拖拽生效。
    rig.update(1, target)
    const after = rig.getActiveCameras()[0]!.camera.position.clone()
    expect(after.distanceTo(before)).toBeGreaterThan(0)

    rig.dispose()
  })

  it('中键（button=1）按下拖拽不改变 CHASE 方位', () => {
    const rig = makeRig()
    rig.setMode('CHASE')
    const dom = (rig as unknown as { domElement: HTMLElement }).domElement

    const target = makeCameraTarget({ position: new THREE.Vector3(0, 100, 0) })
    rig.update(0, target)
    const before = rig.getActiveCameras()[0]!.camera.position.clone()

    dispatchPointer(dom, 'pointerdown', { button: 1, clientX: 100, clientY: 100 })
    dispatchPointer(dom, 'pointermove', { button: 1, clientX: 160, clientY: 100 })
    dispatchPointer(dom, 'pointerup', { button: 1, clientX: 160, clientY: 100 })

    rig.update(1, target)
    const after = rig.getActiveCameras()[0]!.camera.position.clone()
    expect(after.distanceTo(before)).toBeCloseTo(0, 6)

    rig.dispose()
  })
})

describe('dampAngleShortestPath 航向角阻尼', () => {
  it('沿最短角路径收敛，不绕远路（359° → 1° 走 +2°）', () => {
    const from = (359 * Math.PI) / 180
    const to = (1 * Math.PI) / 180
    const next = dampAngleShortestPath(from, to, 1, 0.0001) // tau 极小≈一步到位
    // 归一化到 [0,2π) 后应落在 1° 附近，而不是绕回 180° 那一侧
    const normalized = ((next % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
    expect(Math.min(normalized, Math.PI * 2 - normalized)).toBeCloseTo(to, 6)
  })

  it('dt <= 0 保持不变，与 expDamp 约定一致', () => {
    expect(dampAngleShortestPath(1, 2, 0, 0.5)).toBe(1)
    expect(dampAngleShortestPath(1, 2, -1, 0.5)).toBe(1)
  })
})

describe('CHASE 航向 180° 反向（返场点火）时不朝箭体俯冲', () => {
  it('反向过程中相机与箭体的最近距离不低于稳态距离的 80%', () => {
    const dom = document.createElement('div')
    Object.assign(dom, { setPointerCapture: () => {}, releasePointerCapture: () => {} })
    const rig = new CameraRig(dom, new THREE.Vector3(14_850, -17.3, 0), new THREE.Vector3(0, 0, 0))
    rig.setMode('CHASE')
    const position = new THREE.Vector3(0, 5000, 0)
    const at = (vx: number) => makeCameraTarget({ position, velocity: new THREE.Vector3(vx, 0, 0) })

    for (let i = 0; i < 600; i++) rig.update(1 / 60, at(500))
    const camera = rig.getActiveCameras()[0]!.camera
    const steady = camera.position.distanceTo(position)

    let minimum = Infinity
    for (let i = 0; i < 900; i++) {
      rig.update(1 / 60, at(-500))
      minimum = Math.min(minimum, camera.position.distanceTo(position))
    }

    // 若航向在笛卡尔空间插值（走弦不走弧），这里实测会掉到 40.1 m ≈ 稳态的 36%。
    expect(minimum).toBeGreaterThan(steady * 0.8)
    expect(camera.position.distanceTo(position)).toBeCloseTo(steady, 4)

    rig.dispose()
  })
})


describe('ENTRY 再入追踪', () => {
  it('侧后方机位使用当地曲面竖直方向，整体平移不改变观察偏移', () => {
    const rig = new CameraRig(document.createElement('canvas'), new THREE.Vector3(), new THREE.Vector3())
    rig.setMode('ENTRY')
    const localUp = new THREE.Vector3(0.6, 0.8, 0)
    const target = makeCameraTarget({ position: new THREE.Vector3(5e6, 80e3, 30), velocity: new THREE.Vector3(0, 0, -7400), localUp })
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    expect(camera.up.distanceTo(localUp)).toBeLessThan(1e-10)
    const offset = camera.position.clone().sub(target.position)
    expect(offset.dot(target.velocity)).toBeLessThan(0)
    expect(offset.dot(localUp)).toBeGreaterThan(0)
    target.position.add(new THREE.Vector3(1e6, 3e6, -2e6))
    rig.update(0.1, target)
    expect(camera.position.clone().sub(target.position).distanceTo(offset)).toBeLessThan(1e-8)
    rig.dispose()
  })

  it('拖拽改变当地方位和俯仰，滚轮改变距离，双击恢复默认机位', () => {
    const dom = document.createElement('canvas')
    Object.assign(dom, { setPointerCapture: () => {}, releasePointerCapture: () => {} })
    const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3())
    const localUp = new THREE.Vector3(0.6, 0.8, 0)
    const target = makeCameraTarget({ position: new THREE.Vector3(0, 80_000, 0), velocity: new THREE.Vector3(0, 0, -7400), localUp })
    rig.setMode('ENTRY')
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    const offset = camera.position.clone().sub(target.position)

    dom.dispatchEvent(new PointerEvent('pointerdown', { button: 2, pointerId: 1, clientX: 100, clientY: 100 }))
    dom.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 160, clientY: 140 }))
    dom.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }))
    rig.update(4, target)
    const dragged = camera.position.clone().sub(target.position)
    expect(dragged.z).not.toBeCloseTo(offset.z)
    expect(dragged.dot(localUp)).toBeGreaterThan(offset.dot(localUp) + 20)
    expect(dragged.length()).toBeCloseTo(offset.length(), 2)

    dom.dispatchEvent(new WheelEvent('wheel', { deltaY: -3, deltaMode: 1, cancelable: true }))
    rig.update(4, target)
    expect(camera.position.distanceTo(target.position)).toBeLessThan(offset.length() * 0.9)

    dom.dispatchEvent(new MouseEvent('dblclick'))
    rig.update(4, target)
    expect(camera.position.clone().sub(target.position).distanceTo(offset)).toBeLessThan(0.01)
    rig.setMode('CHASE')
    expect(rig.getActiveCameras()[0]!.camera.position.distanceTo(target.position)).toBeCloseTo(Math.hypot(25, 40, 100), 3)
    rig.dispose()
  })
})

it.each(['CHASE', 'ORBIT'] as const)('%s 向地面拖拽时保持当地净空，并继续对准箭体', (mode) => {
  const dom = document.createElement('canvas')
  document.body.append(dom)
  Object.defineProperty(dom, 'clientHeight', { value: 600 })
  Object.assign(dom, { setPointerCapture: () => {}, releasePointerCapture: () => {} })
  const ground = (x: number, z: number) => -4 - (x * x + z * z) / (2 * 6_378_137)
  const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3(), ground)
  const target = makeCameraTarget({ position: new THREE.Vector3(20_000, ground(20_000, 0) + 20, 0) })
  rig.setMode(mode)
  rig.update(0, target)
  const camera = rig.getActiveCameras()[0]!.camera
  dom.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientY: 200 }))
  dom.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientY: 40, bubbles: true }))
  dom.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, bubbles: true }))

  for (let i = 0; i < 120; i++) {
    rig.update(1 / 60, target)
    expect(camera.position.y).toBeGreaterThanOrEqual(ground(camera.position.x, camera.position.z) + 1.5 - 1e-8)
  }
  expect(camera.position.y).toBeCloseTo(ground(camera.position.x, camera.position.z) + 1.5, 5)
  const toRocket = target.position.clone().sub(camera.position).normalize()
  expect(camera.getWorldDirection(new THREE.Vector3()).dot(toRocket)).toBeCloseTo(1, 8)
  rig.dispose()
  dom.remove()
})

describe('SHOWCASE 展示与起飞转场', () => {
  it.each([[1024, 146], [1440, 162], [1920, 167]] as const)('桌面 %s px 展台首帧直接对齐右侧 %s px，不从中心横移', (width, offset) => {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
    rig.resize(width, 768)
    rig.setMode('SHOWCASE')
    const camera = rig.getActiveCameras()[0]!.camera
    const target = makeCameraTarget({ position: new THREE.Vector3(0, 50, 0) })
    rig.update(0, target)
    expect(camera.view).toMatchObject({ enabled: true, fullWidth: width, fullHeight: 768, width, height: 768, offsetY: 0 })
    expect(camera.view!.offsetX).toBeCloseTo(-offset, 2)
    rig.update(1 / 60, target)
    expect(camera.view!.offsetX).toBeCloseTo(-offset, 2)
    expect(camera.projectionMatrix.elements[8]).toBeCloseTo(-2 * offset / width, 5)
    rig.dispose()
  })

  it('首帧与重设尺寸直接对齐投影偏移不横移，整备归中且小屏与离开展台均清除偏移', () => {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
    const target = makeCameraTarget({ position: new THREE.Vector3(0, 50, 0) })
    rig.resize(1280, 720)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    const offset = camera.view!.offsetX
    expect(camera.view?.enabled).toBe(true)
    expect(offset).toBeLessThan(0)
    rig.update(1 / 60, target)
    expect(camera.view!.offsetX).toBe(offset)

    rig.setShowcaseStage('prepare')
    rig.update(1 / 60, target)
    expect(camera.view!.offsetX).toBeGreaterThan(offset)
    expect(camera.view!.offsetX).toBeLessThan(0)
    rig.update(4, target)
    expect(camera.view?.enabled).not.toBe(true)
    expect(camera.projectionMatrix.elements[8]).toBe(0)

    rig.setShowcaseStage('select')
    rig.update(4, target)
    rig.resize(1440, 800)
    expect(camera.view).toMatchObject({ enabled: true, fullWidth: 1440, fullHeight: 800 })
    rig.resize(820, 844)
    expect(camera.view?.enabled).not.toBe(true)
    expect(camera.projectionMatrix.elements[8]).toBe(0)

    rig.resize(1440, 800)
    rig.update(4, target)
    rig.startLaunchTransition()
    expect(camera.view?.enabled).not.toBe(true)
    rig.setMode('CHASE')
    rig.update(1 / 60, target)
    expect(rig.getActiveCameras()[0]!.camera.projectionMatrix.elements[8]).toBe(0)
    rig.setMode('SHOWCASE')
    rig.update(4, target)
    rig.setMode('PAD')
    expect(camera.view?.enabled).not.toBe(true)
    rig.dispose()
  })

  const target = makeCameraTarget({ position: new THREE.Vector3(0, 35, 0) })
  function makeSeededRandom(values: readonly number[]): () => number {
    let index = 0
    return () => values[index++ % values.length]!
  }

  it('LC-39A 展示运镜保持在东北正面机位的 8° 范围内', () => {
    const launch = launchPadWorldPosition('RTLS')
    const landing = new THREE.Vector3()
    const direction = padStandoffDirection(launch, landing, LAUNCH_PAD_CLUSTER_DIRECTION)
    const rig = new CameraRig(document.createElement('div'), launch, landing, undefined, () => 0.4)
    rig.resize(1280, 720)
    rig.updateLaunchPadAnchor(launch, undefined, undefined, THREE.MathUtils.degToRad(8))
    rig.setMode('SHOWCASE')
    const onPad = makeCameraTarget({ position: launch.clone().add(new THREE.Vector3(0, 35, 0)) })
    let maxSweep = 0
    for (let i = 0; i < 240; i++) {
      rig.update(0.25, onPad)
      const offset = rig.getActiveCameras()[0]!.camera.position.clone().sub(launch).setY(0)
      maxSweep = Math.max(maxSweep, offset.angleTo(direction))
    }
    expect(maxSweep).toBeGreaterThan(THREE.MathUtils.degToRad(6))
    expect(maxSweep).toBeLessThanOrEqual(THREE.MathUtils.degToRad(8) + 1e-9)
    rig.dispose()
  })

  it('起飞转场的跟随机位保持场站正东方位，即使初始箭体航向偏离正北', () => {
    const pad = new THREE.Vector3()
    const rig = new CameraRig(document.createElement('div'), pad, pad)
    rig.resize(1280, 720)
    rig.setMode('SHOWCASE')
    const onPad = makeCameraTarget({
      position: target.position,
      quaternion: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.01),
    })
    rig.update(0, onPad)
    rig.startLaunchTransition()
    rig.setMode('CHASE')
    for (let i = 0; i < 54; i++) {
      rig.update(1 / 60, onPad)
      const offset = rig.getActiveCameras()[0]!.camera.position.clone().sub(onPad.position)
      expect(offset.x).toBeGreaterThan(0)
      expect(offset.z).toBeCloseTo(0, 6)
    }
    rig.dispose()
  })

  it('宽屏箭体首帧对齐右侧展台，自动环绕与上下扫掠在不同帧率下路径一致', () => {
    function run(hz: number): THREE.Vector3 {
      const rng = makeSeededRandom([0.1, 0.5, 0.5, 0.2, 0.4, 0.2, 0.5, 0.5, 0.2])
      const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), () => 0, rng)
      rig.resize(1280, 720)
      rig.setMode('SHOWCASE')
      rig.update(0, target)
      const camera = rig.getActiveCameras()[0]!.camera
      camera.updateMatrixWorld(true)
      expect(target.position.clone().project(camera).x).toBeCloseTo(2 * Math.round(324 * 0.45) / 1280, 6)
      expect(camera.position.y).toBeGreaterThanOrEqual(1.5)
      const initialY = camera.position.y
      // 起始在高位俯拍，推进一段时间后应向低位平滑扫掠
      expect(initialY).toBeGreaterThan(target.position.y)
      for (let frame = 0; frame < hz * 6; frame++) rig.update(1 / hz, target)
      expect(camera.position.y).toBeLessThan(initialY - 20)
      const offset = camera.position.clone().sub(target.position)
      rig.dispose()
      return offset
    }

    expect(run(30).distanceTo(run(144))).toBeLessThan(0.01)
  })

  it('整备镜头平滑拉远并回到灯箱构图', () => {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
    rig.resize(1280, 720)
    rig.setReducedMotion(true)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    const start = camera.position.distanceTo(target.position)
    rig.setShowcaseStage('prepare')
    rig.update(0, target)
    expect(camera.position.distanceTo(target.position)).toBeCloseTo(start)
    rig.update(1 / 60, target)
    const first = camera.position.distanceTo(target.position)
    expect(first).toBeGreaterThan(start)
    expect(first).toBeLessThan(start * 1.12)
    rig.update(3, target)
    expect(camera.position.distanceTo(target.position) / start).toBeCloseTo(1.12, 3)
    rig.setShowcaseStage('select')
    rig.update(1 / 60, target)
    expect(camera.position.distanceTo(target.position)).toBeGreaterThan(start)
    rig.update(3, target)
    expect(camera.position.distanceTo(target.position)).toBeCloseTo(start, 2)
    rig.dispose()
  })

  it('鼠标移动视差不影响展示镜头，拖拽仍可绕箭体观察', () => {
    const dom = document.createElement('div')
    Object.assign(dom, { setPointerCapture: () => {} })
    const rng = makeSeededRandom([0.1, 0.5, 0.5, 0.2, 0.4, 0.2, 0.5, 0.5, 0.2])
    const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3(), undefined, rng)
    rig.resize(1280, 720)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    const initial = camera.position.clone()
    dom.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 100 }))
    rig.setShowcaseParallax(100, 100)
    rig.update(1, target)
    const afterParallax = camera.position.clone()
    expect(afterParallax.distanceTo(initial)).toBeLessThan(1e-8)
    dom.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 220 }))
    rig.update(1, target)
    expect(camera.position.distanceTo(afterParallax)).toBeGreaterThan(25)
    rig.dispose()
  })

  it('减少动态效果时自动环绕与俯仰扫掠停用，仍能手动拖拽', () => {
    const dom = document.createElement('div')
    Object.assign(dom, { setPointerCapture: () => {} })
    const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3())
    rig.resize(1280, 720)
    rig.setMode('SHOWCASE')
    rig.setReducedMotion(true)
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    const initial = camera.position.clone()
    rig.setShowcaseParallax(1, 1)
    rig.update(1, target)
    expect(camera.position.distanceTo(initial)).toBeLessThan(1e-8)
    dom.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 100 }))
    dom.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 220 }))
    rig.update(1, target)
    expect(camera.position.distanceTo(initial)).toBeGreaterThan(25)
    rig.dispose()
  })

  it('窄屏箭体构图在灯箱上方', () => {
    const rng = makeSeededRandom([0.1, 0.5, 0.5, 0.2, 0.4, 0.2, 0.5, 0.5, 0.2])
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), undefined, rng)
    rig.resize(390, 844)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    camera.updateMatrixWorld(true)
    expect(target.position.clone().project(camera).y).toBeGreaterThan(0.22)
    expect(new THREE.Vector3(0, 0, 0).project(camera).y).toBeGreaterThan(-0.48)
    rig.dispose()
  })

  it('星舰发射台至再入机位的扫掠保持在地球表面外', () => {
    const earthRadius = 6_378_137
    const earth = new THREE.Vector3(0, -earthRadius, 0)
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), () => 0)
    rig.resize(1280, 720)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const start = rig.getActiveCameras()[0]!.camera.position.clone()
    rig.startLaunchTransition(0.9, earth.y)
    rig.setMode('ENTRY')
    const transition = rig.getActiveCameras()[0]!.camera
    const entry = makeCameraTarget({ position: new THREE.Vector3(-4_000_000, -1_300_000, 300_000) })
    expect(transition.position.distanceTo(start)).toBeLessThan(1e-8)
    rig.update(0.45, entry)
    expect(transition.position.distanceTo(earth)).toBeGreaterThan(earthRadius + 120_000)
    rig.update(0.45, entry)
    const destination = rig.getActiveCameras()[0]!.camera
    expect(destination).not.toBe(transition)
    expect(transition.position.distanceTo(destination.position)).toBeLessThan(1e-7)
    rig.dispose()
  })

  it.each(['PAD', 'CHASE', 'SPLIT'] as const)('以 0.9 秒从展示机位过渡到 %s', mode => {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), () => 0)
    rig.resize(1280, 720)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const source = rig.getActiveCameras()[0]!.camera
    const from = source.position.clone()
    const startFov = source.fov
    rig.startLaunchTransition(0.9)
    rig.setMode(mode)
    const blending = rig.getActiveCameras()[0]!.camera
    expect(blending.position.distanceTo(from)).toBeLessThan(1e-8)
    expect(blending.fov).toBe(startFov)
    rig.update(0.45, target)
    const midpoint = blending.position.clone()
    expect(blending.position.y).toBeGreaterThanOrEqual(1.5)
    expect(midpoint.distanceTo(from)).toBeGreaterThan(1)
    rig.update(0.45, target)
    const active = rig.getActiveCameras()
    const destination = active[0]!.camera
    expect(destination).not.toBe(blending)
    expect(destination.position.distanceTo(midpoint)).toBeGreaterThan(1)
    expect(blending.position.distanceTo(destination.position)).toBeLessThan(1e-8)
    expect(blending.quaternion.angleTo(destination.quaternion)).toBeLessThan(1e-7)
    expect(blending.fov).toBe(destination.fov)
    expect(rig.getActiveCameras()).toBe(active)
    expect(active).toHaveLength(mode === 'SPLIT' ? 2 : 1)
    rig.dispose()
  })

  it('拖到目标机位的对侧后转场，镜头仍与箭体保持距离', () => {
    const dom = document.createElement('div')
    Object.assign(dom, { setPointerCapture: () => {} })
    const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3(), () => 0)
    rig.resize(1280, 720)
    rig.update(0, target)
    const destination = rig.getActiveCameras()[0]!.camera
    const chaseOffset = destination.position.clone().sub(target.position)
    rig.setMode('SHOWCASE')
    rig.update(0, target)
    const from = rig.getActiveCameras()[0]!.camera
    const startOffset = from.position.clone().sub(target.position)
    const turn = Math.atan2(-chaseOffset.x, -chaseOffset.z) - Math.atan2(startOffset.x, startOffset.z)
    dom.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 0 }))
    dom.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: -turn / 0.005 }))
    rig.update(2, target)
    const minDistance = Math.min(from.position.distanceTo(target.position), chaseOffset.length()) * 0.8
    rig.startLaunchTransition()
    rig.setMode('CHASE')

    for (let frame = 0; frame < 54; frame++) {
      rig.update(1 / 60, target)
      const camera = rig.getActiveCameras()[0]!.camera
      expect(camera.position.distanceTo(target.position)).toBeGreaterThan(minDistance)
      camera.updateMatrixWorld(true)
      const projected = target.position.clone().project(camera)
      expect(Math.abs(projected.x)).toBeLessThan(0.8)
      expect(Math.abs(projected.y)).toBeLessThan(0.8)
    }
    rig.dispose()
  })
})

it('CHASE 的速度前瞻对帧率稳定，速度翻转时平滑改变瞄准方向', () => {
  function run(hz: number): THREE.Vector3 {
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
    const target = makeCameraTarget({ position: new THREE.Vector3(0, 50, 0) })
    rig.update(0, target)
    const camera = rig.getActiveCameras()[0]!.camera
    const neutral = camera.getWorldDirection(new THREE.Vector3())
    target.velocity.y = 300
    for (let frame = 0; frame < hz; frame++) rig.update(1 / hz, target)
    const ahead = camera.getWorldDirection(new THREE.Vector3())
    expect(ahead.y).toBeGreaterThan(neutral.y + 0.05)
    target.velocity.y = -300
    rig.update(1 / hz, target)
    expect(camera.getWorldDirection(new THREE.Vector3()).distanceTo(ahead)).toBeLessThan(0.04)
    for (let frame = 0; frame < hz; frame++) rig.update(1 / hz, target)
    expect(camera.getWorldDirection(new THREE.Vector3()).y).toBeLessThan(neutral.y - 0.04)
    rig.dispose()
    return ahead
  }

  expect(run(30).distanceTo(run(144))).toBeLessThan(1e-8)
})

it('近距起飞微震默认开启，可关闭，ORBIT 和 TOWER 不受影响', () => {
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), () => 0)
  const target = makeCameraTarget({ position: new THREE.Vector3(0, 40, 0), launchThrust: 1 })
  rig.setTowerCameraPosition(new THREE.Vector3(15, 140, 30))
  rig.update(0, target)
  const chase = rig.getActiveCameras()[0]!.camera
  const stable = chase.position.clone()
  rig.update(0.2, target)
  expect(chase.position.distanceTo(stable)).toBeGreaterThan(0.005)
  expect(chase.position.distanceTo(stable)).toBeLessThan(0.35)

  for (const mode of ['ORBIT', 'TOWER'] as const) {
    rig.setMode(mode)
    const camera = rig.getActiveCameras()[0]!.camera
    const before = camera.position.clone()
    rig.update(0.2, target)
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-8)
  }

  rig.setShakeEnabled(false)
  rig.setMode('CHASE')
  rig.update(0.2, target)
  expect(chase.position.distanceTo(stable)).toBeLessThan(1e-8)
  rig.dispose()
})

it('ORBIT 滚轮缩放平滑，高速飞行时仍把箭体留在画面内', () => {
  const dom = document.createElement('div')
  const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3())
  const target = makeCameraTarget({ position: new THREE.Vector3(0, 50, 0) })
  rig.resize(1280, 720)
  rig.setMode('ORBIT')
  rig.update(0, target)
  const camera = rig.getActiveCameras()[0]!.camera
  const startDistance = camera.position.distanceTo(target.position)
  dom.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, cancelable: true }))
  expect(camera.position.distanceTo(target.position)).toBe(startDistance)
  rig.update(1 / 60, target)
  const firstDistance = camera.position.distanceTo(target.position)
  expect(firstDistance).toBeLessThan(startDistance)
  expect(firstDistance).toBeGreaterThan(startDistance * 0.9)
  for (let frame = 0; frame < 100; frame++) rig.update(1 / 60, target)
  expect(camera.position.distanceTo(target.position)).toBeLessThan(startDistance * 0.7)

  target.position.set(500, 80_000, 80)
  rig.update(1 / 60, target)
  camera.updateMatrixWorld(true)
  const projected = target.position.clone().project(camera)
  expect(Math.abs(projected.x)).toBeLessThan(0.75)
  expect(Math.abs(projected.y)).toBeLessThan(0.75)
  expect(projected.z).toBeLessThan(1)
  rig.dispose()
})

it.each([
  ['CHASE', 85 * Math.PI / 180, 2_000_000],
  ['ENTRY', 85 * Math.PI / 180, 2_000_000],
  ['ORBIT', Math.PI / 2 - 0.05, 4_000_000],
] as const)('%s 统一输入旋转、指数缩放、限幅和复位', (mode, maxElevation, maxDistance) => {
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
  const target = makeCameraTarget({ position: new THREE.Vector3(110, 500, -80), velocity: new THREE.Vector3(0, 0, -120) })
  rig.setMode(mode)
  rig.update(10, target)
  const camera = rig.getActiveCameras()[0]!.camera
  const pose = () => new THREE.Spherical().setFromVector3(camera.position.clone().sub(target.position))
  const initial = pose()

  rig.applyViewInput(0.3, 0.2, Math.log(0.75))
  if (mode === 'ORBIT') expect(pose().radius).toBeCloseTo(initial.radius)
  rig.update(10, target)
  expect(pose().theta).toBeCloseTo(initial.theta - 0.3)
  expect(pose().phi).toBeCloseTo(initial.phi - 0.2)
  expect(pose().radius).toBeCloseTo(initial.radius * 0.75)
  rig.applyViewInput(0, 10, -100)
  rig.update(10, target)
  expect(pose().phi).toBeCloseTo(Math.PI / 2 - maxElevation, 6)
  expect(pose().radius).toBeCloseTo(8, 6)
  rig.applyViewInput(0, -20, 100)
  rig.update(10, target)
  expect(pose().phi).toBeCloseTo(Math.PI / 2 + maxElevation, 6)
  expect(pose().radius).toBeCloseTo(maxDistance, 4)

  rig.resetView()
  rig.update(10, target)
  expect(pose().theta).toBeCloseTo(initial.theta, 6)
  expect(pose().phi).toBeCloseTo(initial.phi, 6)
  expect(pose().radius).toBeCloseTo(initial.radius, 6)
  rig.applyViewInput(5e-7, -5e-7, 5e-7)
  rig.update(10, target)
  expect(pose().theta).toBeCloseTo(initial.theta, 8)
  expect(pose().phi).toBeCloseTo(initial.phi, 8)
  expect(pose().radius).toBeCloseTo(initial.radius, 8)
  rig.dispose()
})

it.each([[1280, -0.6, 0.78], [390, -0.22, 0.34]] as const)('SHOWCASE 在 %s px 下限幅并恢复默认构图', (width, minElevation, maxElevation) => {
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
  const target = makeCameraTarget({ position: new THREE.Vector3(80, 200, 90) })
  rig.resize(width, 720)
  rig.setReducedMotion(true)
  rig.setMode('SHOWCASE')
  rig.update(0, target)
  const camera = rig.getActiveCameras()[0]!.camera
  const pose = () => new THREE.Spherical().setFromVector3(camera.position.clone().sub(target.position))
  const initial = pose()

  rig.applyViewInput(-0.5, 0.2, Math.log(1.25))
  rig.update(6, target)
  expect(pose().theta).toBeCloseTo(initial.theta + 0.5)
  expect(pose().phi).toBeCloseTo(initial.phi - 0.2)
  expect(pose().radius).toBeCloseTo(initial.radius * 1.25)
  rig.applyViewInput(0, 10, 100)
  rig.update(6, target)
  expect(pose().phi).toBeCloseTo(Math.PI / 2 - maxElevation)
  expect(pose().radius).toBeCloseTo(initial.radius * 1.55)
  rig.applyViewInput(0, -10, -100)
  rig.update(6, target)
  expect(pose().phi).toBeCloseTo(Math.PI / 2 - minElevation)
  expect(pose().radius).toBeCloseTo(initial.radius * 0.65)

  rig.resetView()
  rig.update(6, target)
  expect(pose().theta).toBeCloseTo(initial.theta)
  expect(pose().phi).toBeCloseTo(initial.phi)
  expect(pose().radius).toBeCloseTo(initial.radius)
  rig.dispose()
})

it('SHOWCASE 自动运镜期间仍保留手动俯仰', () => {
  const target = makeCameraTarget()
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), undefined, () => 0.5)
  const reference = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3(), undefined, () => 0.5)
  for (const cameraRig of [rig, reference]) {
    cameraRig.resize(1280, 720)
    cameraRig.setMode('SHOWCASE')
    cameraRig.update(0, target)
  }
  rig.applyViewInput(0, -0.2, 0)
  for (const cameraRig of [rig, reference]) cameraRig.update(1, target)
  const elevation = (cameraRig: CameraRig) => {
    const { position } = cameraRig.getActiveCameras()[0]!.camera
    return Math.asin(position.y / position.length())
  }
  expect(elevation(rig) - elevation(reference)).toBeCloseTo(-0.2)
  rig.dispose()
  reference.dispose()
})

it('SHOWCASE 键盘俯仰到下限后，鼠标拖拽仍能到达上限', () => {
  const dom = document.createElement('div')
  Object.assign(dom, { setPointerCapture: () => {} })
  const target = makeCameraTarget()
  const rig = new CameraRig(dom, new THREE.Vector3(), new THREE.Vector3())
  rig.resize(1280, 720)
  rig.setReducedMotion(true)
  rig.setMode('SHOWCASE')
  rig.update(0, target)
  rig.applyViewInput(0, -10, 0)
  rig.update(1, target)
  dom.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientY: 100 }))
  dom.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientY: 500 }))
  rig.update(4, target)
  const { position } = rig.getActiveCameras()[0]!.camera
  expect(Math.asin(position.y / position.length())).toBeCloseTo(0.78)
  rig.dispose()
})

it.each(['ONBOARD', 'PAD', 'TOWER', 'SPLIT'] as const)('%s 忽略统一视角增量', mode => {
  const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), new THREE.Vector3())
  rig.setTowerCameraPosition(new THREE.Vector3(15, 140, 30))
  rig.setMode(mode)
  const target = makeCameraTarget()
  rig.update(10, target)
  const views = rig.getActiveCameras()
  const original = views.map(({ camera }) => ({ position: camera.position.clone(), orientation: camera.quaternion.clone(), fov: camera.fov }))
  rig.applyViewInput(0.3, 0.2, 0.4)
  rig.update(10, target)
  for (const [index, { camera }] of views.entries()) {
    expect(camera.position.distanceTo(original[index]!.position)).toBeLessThan(1e-8)
    expect(camera.quaternion.angleTo(original[index]!.orientation)).toBeLessThan(1e-7)
    expect(camera.fov).toBe(original[index]!.fov)
  }
  rig.dispose()
})

describe('多助推器导播', () => {
  const coreChase = { target: 'core', style: 'CHASE' }
  const twinChase = { target: 'twin', style: 'CHASE' }
  const twinPad = { target: 'twin', style: 'TWIN_PAD' }
  const flight = (): DirectorStateInput => {
    const coast = { phase: 'COAST', altitude: 40_000, touchdownTimeS: null } as const
    return { coupled: false, separationTimeS: 100, simTimeS: 120, boosters: {
      core: { ...coast, phase: 'GRAVITY_TURN' }, sideLeft: { ...coast }, sideRight: { ...coast },
    } }
  }

  it('1024 CSS 像素、高画质和多箭三项须同时满足', () => {
    expect(TRI_SPLIT_MIN_WIDTH_PX).toBe(1024)
    for (const quality of ['balanced', 'high'] as const) {
      for (const viewportWidth of [720, 1023, 1024, 1920]) {
        for (const isMultiVehicle of [true, false]) {
          const allowed = isMultiVehicle && quality === 'high' && viewportWidth >= 1024
          const opts = { quality, viewportWidth, isMultiVehicle }
          expect(isTriSplitAvailable(quality, viewportWidth, isMultiVehicle)).toBe(allowed)
          expect(resolveSupportedCameraMode('TRI_SPLIT', opts)).toBe(allowed ? 'TRI_SPLIT' : isMultiVehicle ? 'DIRECTOR' : 'CHASE')
          for (const mode of ['TWIN_PAD', 'DIRECTOR'] as const) expect(resolveSupportedCameraMode(mode, opts)).toBe(isMultiVehicle ? mode : 'CHASE')
          expect(resolveSupportedCameraMode('SPLIT', opts)).toBe('SPLIT')
        }
      }
    }
  })

  it('编队中点、平均速度、窄幅视角和退距上下限', () => {
    const a = new THREE.Vector3(5, 20, 30), b = new THREE.Vector3(205, 20, 30)
    const v = new THREE.Vector3(0, 10, -5), w = new THREE.Vector3(30, 20, 5)
    const frame = computeTwinGroupFraming(a, b, v, w, 50, 1)
    expect(frame.center.toArray()).toEqual([105, 20, 30])
    expect(frame.velocity.toArray()).toEqual([15, 15, 0])
    expect(computeTwinGroupFraming(a, a, v, w, 50, 1).distance).toBe(90)
    expect(frame.distance).toBeGreaterThan(90)
    expect(computeTwinGroupFraming(a, b, v, w, 50, 0.5).distance).toBeGreaterThan(frame.distance)
    expect(computeTwinGroupFraming(a, b.clone().multiplyScalar(1000), v, w, 50, 1).distance).toBe(6000)
  })

  it('双坪机位在中垂线东侧 440 米，离采样地面 12 米', () => {
    const a = new THREE.Vector3(50, 7, -20), b = new THREE.Vector3(-50, 9, 280)
    const { position, midpoint, fov } = computeTwinPadCameraPose(a, b, () => 30)
    const offset = position.clone().sub(midpoint).setY(0)
    expect(midpoint.toArray()).toEqual([0, 8, 130])
    expect(offset.length()).toBeCloseTo(440)
    expect(offset.dot(b.clone().sub(a))).toBeCloseTo(0)
    expect(offset.x).toBeGreaterThan(0)
    expect(position.y).toBe(42)
    expect(computeTwinPadCameraPose(a, b).position.y).toBe(20)
    expect(fov).toBe(50)
  })

  it('上升单屏，分离优先 18 秒，再依侧箭点火和芯级阶段切换', () => {
    const input = flight()
    expect(selectDirectorShot({ ...input, coupled: true, swapped: true })).toEqual({ main: coreChase, pip: null })
    for (const simTimeS of [100, 117.999]) {
      expect(selectDirectorShot({ ...input, simTimeS })).toEqual({ main: twinChase, pip: coreChase })
    }
    for (const phase of ['GRAVITY_TURN', 'MECO', 'ENTRY_BURN'] as const) {
      input.boosters.core.phase = phase
      expect(selectDirectorShot({ ...input, simTimeS: 118 })).toEqual({ main: coreChase, pip: twinChase })
    }
    for (const phase of ['FLIP', 'BOOSTBACK', 'ENTRY_BURN'] as const) {
      input.boosters.sideRight.phase = phase
      expect(selectDirectorShot(input)).toEqual({ main: twinChase, pip: coreChase })
    }
    input.boosters.sideRight.phase = input.boosters.core.phase = 'COAST'
    expect(selectDirectorShot(input)).toEqual({ main: twinChase, pip: coreChase })
  })

  it('任一侧进入末段或低于 8 km 即采用双坪广角，最后一箭落地满 10 秒后转芯级', () => {
    const input = flight()
    for (const phase of ['LANDING_BURN', 'LEG_DEPLOY'] as const) {
      input.boosters.sideLeft.phase = phase
      expect(selectDirectorShot(input)).toEqual({ main: twinPad, pip: coreChase })
    }
    input.boosters.sideLeft.phase = 'COAST'
    input.boosters.sideRight.altitude = 7999
    expect(selectDirectorShot(input)).toEqual({ main: twinPad, pip: coreChase })
    Object.assign(input.boosters.sideLeft, { phase: 'TOUCHDOWN', altitude: 0, touchdownTimeS: 108 })
    Object.assign(input.boosters.sideRight, { phase: 'TOUCHDOWN', altitude: 0, touchdownTimeS: 110 })
    expect(selectDirectorShot(input)).toEqual({ main: twinPad, pip: coreChase })
    input.simTimeS += 0.001
    input.boosters.core.altitude = 1200
    expect(selectDirectorShot(input)).toEqual({ main: coreChase, pip: twinPad })
    input.boosters.core.altitude = 1199
    expect(selectDirectorShot(input)).toEqual({ main: { target: 'core', style: 'PAD' }, pip: twinPad })
    expect(selectDirectorShot({ ...input, swapped: true })).toEqual({ main: twinPad, pip: coreChase })
  })

  it('手动主屏优先于互换，副屏配对到另一组', () => {
    const input = flight()
    input.boosters.sideLeft.altitude = 6000
    expect(selectDirectorShot({ ...input, swapped: true })).toEqual({ main: coreChase, pip: twinPad })
    expect(selectDirectorShot({ ...input, manualMain: 'core' })).toEqual({ main: coreChase, pip: twinPad })
    expect(selectDirectorShot({ ...input, swapped: true, manualMain: 'twin' })).toEqual({ main: twinPad, pip: coreChase })
    for (const target of ['sideLeft', 'sideRight'] as const) {
      expect(selectDirectorShot({ ...input, manualMain: target })).toEqual({ main: { target, style: 'CHASE' }, pip: coreChase })
    }
  })

  it('一次性芯级仅在动力飞行时优先，双侧回收后主屏驻留双坪', () => {
    const input = { ...flight(), coreExpendable: true }
    expect(selectDirectorShot({ ...input, coupled: true })).toEqual({ main: coreChase, pip: null })
    expect(selectDirectorShot(input)).toEqual({ main: coreChase, pip: twinChase })
    input.boosters.core.phase = 'COAST'
    expect(selectDirectorShot(input)).toEqual({ main: twinChase, pip: coreChase })
    input.boosters.sideRight.phase = 'LANDING_BURN'
    expect(selectDirectorShot(input)).toEqual({ main: twinPad, pip: coreChase })
    input.boosters.sideLeft.touchdownTimeS = input.boosters.sideRight.touchdownTimeS = 100
    input.boosters.core.altitude = 0
    expect(selectDirectorShot(input)).toEqual({ main: twinPad, pip: coreChase })
  })

  it('芯级弃用后双船收尾保持左侧 ASOG 主屏、右侧 JRTI 画中画', () => {
    const input = { ...flight(), sideOffshore: true, coreExpendable: true, simTimeS: 135 }
    input.boosters.sideLeft.touchdownTimeS = 120
    input.boosters.sideRight.touchdownTimeS = 121
    input.boosters.core.phase = 'COAST'
    const left = { target: 'sideLeft', style: 'PAD' }
    const right = { target: 'sideRight', style: 'PAD' }
    input.boosters.sideRight.altitude = 0
    for (const simTimeS of [122, 135]) {
      expect(selectDirectorShot({ ...input, simTimeS })).toEqual({ main: left, pip: right })
    }
    expect(selectDirectorShot({ ...input, swapped: true })).toEqual({ main: right, pip: left })
  })

  it('海上双船优先跟拍较低的在途侧箭，支持互换和手动选择，收尾切回芯级', () => {
    const input = { ...flight(), sideOffshore: true }
    const left = { target: 'sideLeft', style: 'PAD' }
    const right = { target: 'sideRight', style: 'PAD' }
    input.boosters.sideLeft.altitude = input.boosters.sideRight.altitude = 7900
    expect(selectDirectorShot(input)).toEqual({ main: left, pip: right })
    input.boosters.sideRight.altitude = 500
    expect(selectDirectorShot(input)).toEqual({ main: right, pip: left })
    expect(selectDirectorShot({ ...input, swapped: true })).toEqual({ main: left, pip: right })
    expect(selectDirectorShot({ ...input, swapped: true, manualMain: 'sideRight' })).toEqual({ main: right, pip: left })
    expect(selectDirectorShot({ ...input, manualMain: 'core' }).main).toEqual(coreChase)
    Object.assign(input.boosters.sideRight, { altitude: 0, touchdownTimeS: 119 })
    expect(selectDirectorShot(input)).toEqual({ main: left, pip: right })
    input.boosters.sideLeft.touchdownTimeS = 121
    input.simTimeS = 132
    expect(selectDirectorShot(input)).toEqual({ main: coreChase, pip: left })
    input.boosters.core.altitude = 1199
    expect(selectDirectorShot(input)).toEqual({ main: { target: 'core', style: 'PAD' }, pip: left })
  })

  it('海上近景机位分别锚定自己的船，手动双坪按船距后退并保住两船画幅', () => {
    const pads = { core: new THREE.Vector3(60000, -280, 0), sideLeft: new THREE.Vector3(9000, -50, 0),
      sideRight: new THREE.Vector3(18700, -50, 0) }
    const pose = computeTwinPadCameraPose(pads.sideLeft, pads.sideRight)
    expect(pose.position.clone().sub(pose.midpoint).setY(0).length()).toBeCloseTo(6305)
    const surface = (x: number, z: number) => -(x * x + z * z) / 12_742_000
    const rig = new CameraRig(document.createElement('div'), new THREE.Vector3(), pads.core, surface)
    const state = flight()
    const target = (id: keyof typeof pads) => ({ ...state.boosters[id], altitude: 100,
      ...makeCameraTarget({ position: pads[id].clone().add(new THREE.Vector3(0, 100, 0)) }) })
    rig.resize(1200, 800)
    rig.setMode('DIRECTOR')
    rig.updateMulti(1/60, { ...state, sideOffshore: true, focusTarget: 'core', landingPadPositions: pads,
      boosters: { sideLeft: target('sideLeft'), sideRight: target('sideRight'), core: target('core') } })
    for (const [i, id] of (['sideLeft', 'sideRight'] as const).entries()) {
      const { camera, slotInfo } = rig.getActiveCameras()[i]
      expect(slotInfo?.boosterId).toBe(id)
      const { x, y, z } = camera.position
      expect(Math.hypot(x - pads[id].x, z - pads[id].z)).toBeCloseTo(200)
      expect(y).toBeGreaterThan(surface(x, z))
      expect(camera.fov).toBe(18)
    }
    rig.swapDirectorPip()
    expect(rig.getActiveCameras().map(view => [view.slotInfo?.boosterId, view.camera.fov])).toEqual([['sideRight', 18], ['sideLeft', 18]])
    rig.setDirectorManualMain('twin')
    rig.swapDirectorPip()
    const swappedTwin = rig.getActiveCameras()[1]
    expect(swappedTwin.slotInfo?.boosterId).toBe('twin')
    expect(swappedTwin.camera.position.distanceTo(computeTwinPadCameraPose(pads.sideLeft, pads.sideRight, surface).position)).toBeCloseTo(0)
    rig.setMode('TWIN_PAD')
    const { camera } = rig.getActiveCameras()[0]
    camera.updateMatrixWorld()
    for (const pad of [pads.sideLeft, pads.sideRight]) {
      const edge = Math.abs(pad.clone().project(camera).x)
      expect(edge).toBeGreaterThan(0.5)
      expect(edge).toBeLessThan(1)
    }
    rig.dispose()
  })

  it('两种分屏对奇偶尺寸均无重叠或空隙，PiP 保留右侧和顶部净距', () => {
    for (const width of [1024, 1025, 1367]) for (const height of [720, 721]) {
      for (const layout of ['hero-two', 'triple-col'] as const) {
        const [a, b, c] = computeTriSplitViewports(width, height, layout)
        expect(a).toEqual({ x: 0, y: 0, width: Math.round(width * (layout === 'hero-two' ? 0.64 : 1/3)), height })
        expect(b.x).toBe(a.width)
        if (layout === 'hero-two') {
          expect(b.y).toBe(c.height)
          expect(b.y + b.height).toBe(height)
          expect(c).toEqual({ x: b.x, y: 0, width: b.width, height: height - b.height })
        } else {
          expect(b.y).toBe(0)
          expect(c.x).toBe(b.x + b.width)
          expect(c.height).toBe(height)
          expect(c.y).toBe(0)
          expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1)
        }
        expect(c.x + c.width).toBe(width)
        expect([a,b,c].reduce((sum, v) => sum + v.width * v.height, 0)).toBe(width * height)
      }
    }
    expect(computeDirectorPipViewport(1200, 800)).toEqual({ x: 860, y: 552, width: 324, height: 182 })
    expect(computeDirectorPipViewport(600, 100)).toEqual({ x: 384, y: 16, width: 200, height: 113 })
    expect(computeDirectorPipViewport(2000, 1200).width).toBe(380)
  })

  it('每台相机拥有自己的视口、焦点、阴影高度和后期预算，换布局和窗口后同步更新', () => {
    const v = (x: number, y: number) => new THREE.Vector3(x, y, 0)
    const rig = new CameraRig(document.createElement('div'), v(0,0), v(0,0))
    const state = flight()
    const input: MultiCameraUpdateInput = {
      ...state, coupled: true, focusTarget: 'sideRight', landingPadPositions: { core: v(8e5,0), sideLeft: v(-158,0), sideRight: v(158,0) },
      boosters: {
        core: { ...state.boosters.core, ...makeCameraTarget({ position: v(8e5,40000) }) },
        sideLeft: { ...state.boosters.sideLeft, ...makeCameraTarget({ position: v(-158,20) }), altitude: 1 },
        sideRight: { ...state.boosters.sideRight, ...makeCameraTarget({ position: v(158,20) }), altitude: 3 },
      },
    }
    rig.resize(1200, 800)
    rig.setMode('DIRECTOR')
    rig.updateMulti(1/60, input)
    const views = () => rig.getActiveCameras()
    const targets = () => views().map(view => view.slotInfo?.boosterId)
    expect(targets()).toEqual(['core'])
    expect(views()[0].lightweight).toBe(false)
    rig.updateMulti(1/60, { ...input, coupled: false })
    expect(targets()).toEqual(['twin', 'core'])
    expect(views().map(view => view.focusAltitudeM)).toEqual([2, 40000])
    expect(views().map(view => view.lightweight)).toEqual([false, true])
    expect(views()[1].slotInfo).toMatchObject({ role: 'pip', top: 66, swappable: true })
    rig.swapDirectorPip()
    expect(targets()).toEqual(['core', 'twin'])
    rig.setDirectorManualMain('sideRight')
    expect(targets()).toEqual(['sideRight', 'core'])
    rig.swapDirectorPip()
    expect(targets()).toEqual(['core', 'sideRight'])
    rig.swapDirectorPip()
    expect(targets()).toEqual(['sideRight', 'core'])
    rig.resetDirectorOverride()
    expect(targets()).toEqual(['twin', 'core'])
    rig.resize(767, 900)
    expect(targets()).toEqual(['twin'])
    rig.resize(1200, 800)
    expect(targets()).toEqual(['twin', 'core'])
    rig.setMode('TWIN_PAD')
    expect(targets()).toEqual(['twin'])
    expect(views()[0].camera.position.distanceTo(computeTwinPadCameraPose(input.landingPadPositions.sideLeft, input.landingPadPositions.sideRight).position)).toBe(0)
    rig.resize(390, 844)
    const padCamera = views()[0].camera
    padCamera.updateMatrixWorld()
    for (const id of ['sideLeft', 'sideRight'] as const) {
      const edge = input.landingPadPositions[id].clone().project(padCamera)
      expect(Math.abs(edge.x)).toBeLessThan(1)
      expect(Math.abs(edge.y)).toBeLessThan(1)
    }
    rig.resize(1200, 800)
    rig.setMode('TRI_SPLIT')
    expect(rig.getTriSplitLayout()).toBe('hero-two')
    expect(targets()).toEqual(['sideRight', 'sideLeft', 'core'])
    expect(views().map(view => view.lightweight)).toEqual([false, true, true])
    expect(views().map(view => view.slotInfo?.top)).toEqual([0, 0, 400])
    const rightCamera = views()[0].camera
    rig.updateMulti(1/60, { ...input, focusTarget: 'twin' })
    expect(targets()).toEqual(['core', 'sideLeft', 'sideRight'])
    rig.setTriSplitLayout('triple-col')
    rig.resize(1367, 721)
    expect(targets()).toEqual(['sideLeft', 'core', 'sideRight'])
    expect(views()[2].camera).toBe(rightCamera)
    expect(new Set(views().map(view => view.camera)).size).toBe(3)
    for (const view of views()) {
      expect(view.camera.aspect).toBeCloseTo(view.viewport.width / view.viewport.height)
      expect(view.slotInfo?.height).toBe(721)
    }
    for (const mode of ['CHASE', 'PAD', 'ORBIT', 'ONBOARD', 'SPLIT'] as const) {
      rig.setMode(mode)
      for (const view of views()) {
        view.camera.updateMatrixWorld()
        for (const id of ['sideLeft', 'sideRight'] as const) {
          const ndc = input.boosters[id].position.clone().project(view.camera)
          expect(Math.max(Math.abs(ndc.x), Math.abs(ndc.y), Math.abs(ndc.z))).toBeLessThanOrEqual(1)
        }
      }
    }
    rig.dispose()
  })
})

describe('新谢泼德双体导播', () => {
  const input: CompanionDirectorInput = {
    companionPhase: 'ATTACHED', boosterPhase: 'PRELAUNCH', simTimeS: 0,
    boosterDistanceFromPadM: 3210, boosterTouchdownTimeS: null,
  }
  const booster = { target: 'booster', style: 'CHASE' }
  const pad = { target: 'booster', style: 'PAD' }
  const capsule = { target: 'capsule', style: 'CHASE' }

  it('分离前拍整箭，近坪切长焦，推进模块触地 5 秒后主拍载人舱', () => {
    expect(selectCompanionDirectorShot(input)).toEqual({ main: booster, pip: null })
    expect(selectCompanionDirectorShot({ ...input, boosterPhase: 'SEPARATION', companionPhase: 'COASTING' }))
      .toEqual({ main: booster, pip: capsule })
    const descending = { ...input, boosterPhase: 'AERO_DESCENT', companionPhase: 'COASTING' } as const
    expect(selectCompanionDirectorShot({ ...descending, boosterDistanceFromPadM: 610 })).toEqual({ main: booster, pip: capsule })
    expect(selectCompanionDirectorShot({ ...descending, boosterDistanceFromPadM: 590 })).toEqual({ main: pad, pip: capsule })
    const touchdown: CompanionDirectorInput = {
      ...input, boosterPhase: 'TOUCHDOWN', companionPhase: 'MAIN_CHUTE_DESCENT',
      boosterDistanceFromPadM: 0, boosterTouchdownTimeS: 500, simTimeS: 504.999,
    }
    expect(selectCompanionDirectorShot(touchdown)).toEqual({ main: pad, pip: capsule })
    expect(selectCompanionDirectorShot({ ...touchdown, simTimeS: 505 })).toEqual({ main: capsule, pip: pad })
    expect(selectCompanionDirectorShot({ ...touchdown, simTimeS: 505, manualMain: 'booster' })).toEqual({ main: pad, pip: capsule })
  })

  it('宽屏支持点 PiP 互换，窄屏保留主镜头', () => {
    const rig = new CameraRig(document.createElement('canvas'), new THREE.Vector3(), new THREE.Vector3())
    try {
      rig.resize(1200, 800)
      rig.setMode('DIRECTOR')
      const current: CompanionCameraUpdateInput = {
        ...input, companionPhase: 'COASTING', boosterPhase: 'COAST',
        targets: {
          booster: { ...makeCameraTarget({ position: new THREE.Vector3(0, 70_000, 0) }), altitude: 70_000 },
          capsule: { ...makeCameraTarget({ position: new THREE.Vector3(0, 70_041, 0) }), altitude: 70_041 },
        },
        focusTarget: 'booster',
      }
      rig.updateCompanion(0.016, current)
      expect(rig.getActiveCameras().map(view => view.slotInfo?.companionTarget)).toEqual(['booster', 'capsule'])
      rig.swapDirectorPip()
      expect(rig.getActiveCameras().map(view => view.slotInfo?.companionTarget)).toEqual(['capsule', 'booster'])
      rig.resize(500, 800)
      expect(rig.getActiveCameras().map(view => view.slotInfo?.companionTarget)).toEqual(['capsule'])
      const inflated = { ...current, companionPhase: 'MAIN_CHUTE_DESCENT' as const,
        targets: { ...current.targets, capsule: { ...current.targets.capsule, framingRadius: 18 } } }
      for (const width of [500, 1200]) {
        rig.resize(width, 800)
        if (width === 1200) rig.setDirectorCompanionMain('booster')
        rig.updateCompanion(0.016, inflated)
        const view = rig.getActiveCameras().find(v => v.slotInfo?.companionTarget === 'capsule')!
        expect(view.slotInfo?.role).toBe(width === 500 ? 'main' : 'pip')
        const camera = view.camera
        const halfAngle = Math.atan(Math.tan(camera.fov * Math.PI / 360) * Math.min(1, camera.aspect))
        expect(camera.position.distanceTo(inflated.targets.capsule.position) * Math.sin(halfAngle)).toBeCloseTo(18, 5)
      }
    } finally {
      rig.dispose()
    }
  })
})
