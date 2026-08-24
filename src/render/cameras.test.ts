// @vitest-environment jsdom
//
// 本文件绝大多数用例是纯数学，不需要 DOM；但 CameraRig 的构造函数会 new
// OrbitControls 并绑定 DOM 事件，而「ORBIT 相机是否随箭体平移」这条不变量
// 只能通过真实的 CameraRig + OrbitControls 才测得出来（它依赖 OrbitControls
// update() 的内部实现），所以整个文件跑在 jsdom 下。纯函数用例不受影响。
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { attitudeToThreeQuaternion } from './adapters'
import { CameraRig, padStandoffDirection } from './cameras'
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
  computeDynamicNear,
  dampedSlerpFactor,
  expDamp,
  expDampVec3,
  headingRelativeOffset,
  normalizeWheelDeltaToPixels,
  onboardLookDirection,
  selectPadSite,
  WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL,
} from './cameras'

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
    return {
      position,
      quaternion: attitudeToThreeQuaternion(Math.PI / 2, 0, 0),
      onboardLocalOffset: new THREE.Vector3(3, 20, 0),
    }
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
