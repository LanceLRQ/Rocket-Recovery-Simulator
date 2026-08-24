/**
 * 5 种相机模式：CHASE / ONBOARD / PAD / ORBIT / SPLIT。
 * docs/04 第 6.3 节。
 */

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

export type CameraMode = 'CHASE' | 'ONBOARD' | 'PAD' | 'ORBIT' | 'SPLIT'

// ============================================================
// 阻尼计算（纯函数，可单元测试）
// ============================================================

/**
 * 帧率无关的指数阻尼，向 target 收敛，时间常数 tau (s)。
 * dt <= 0 或 tau <= 0 时直接返回 target（视为瞬间收敛，避免除零/负数衰减）。
 */
export function expDamp(current: number, target: number, dt: number, tau: number): number {
  if (dt <= 0) return current
  if (tau <= 0) return target
  const factor = 1 - Math.exp(-dt / tau)
  return current + (target - current) * factor
}

export function expDampVec3(
  current: THREE.Vector3,
  target: THREE.Vector3,
  dt: number,
  tau: number,
): THREE.Vector3 {
  current.set(
    expDamp(current.x, target.x, dt, tau),
    expDamp(current.y, target.y, dt, tau),
    expDamp(current.z, target.z, dt, tau),
  )
  return current
}

/** 四元数版本，用球面插值近似指数阻尼（阻尼系数用同一套 tau 换算成 slerp 权重）。 */
export function dampedSlerpFactor(dt: number, tau: number): number {
  if (dt <= 0) return 0
  if (tau <= 0) return 1
  return 1 - Math.exp(-dt / tau)
}

/**
 * 把“箭体朝北时定义好的偏移”按箭体当前水平航向重新定向，只随航向旋转，
 * 不随俯仰/滚转变化（避免箭体倒转、垂直俯冲时跟随相机跟着一起翻转）。
 *
 * 航向按罗盘习惯（从北顺时针，0=北/-Z，90°=东/+X）计算；而 Three.js 绕 +Y
 * 的旋转是右手定则（从 +Y 往下看是逆时针），二者转向相反，所以旋转时取
 * 负的航向角。
 */
export function headingRelativeOffset(quaternion: THREE.Quaternion, offsetAtHeadingZero: THREE.Vector3): THREE.Vector3 {
  const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion)
  const heading = Math.atan2(nose.x, -nose.z)
  return offsetAtHeadingZero.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -heading)
}

// ============================================================
// 自由绕飞（CHASE 叠加用户输入）—— 纯数学部分，不依赖 DOM，可单测
// ============================================================

/** 追焦相机相对箭体的球坐标偏移状态：方位角/俯仰角为弧度，distance 为米。 */
export interface ChaseOrbitState {
  /** 方位角，绕 +Y 轴，0 时对应正后方（+Z）。 */
  azimuth: number
  /** 俯仰角，0 为水平，正值向上。 */
  elevation: number
  /** 与箭体的跟随距离（米）。 */
  distance: number
}

/** 俯仰角夹紧范围：接近 ±90° 时 lookAt 的 up 向量会退化/翻转，留 5° 余量。 */
const CHASE_MAX_ELEVATION_RAD = (85 * Math.PI) / 180

/** 距离下限：约为一级箭体长度（40 m 级）量级，再近会穿模。 */
const CHASE_MIN_DISTANCE = 30
/** 距离上限：留在 far plane 内，避免超出后被裁剪。 */
const CHASE_MAX_DISTANCE = 2_000_000

export function clampChaseElevation(elevation: number): number {
  return Math.max(-CHASE_MAX_ELEVATION_RAD, Math.min(CHASE_MAX_ELEVATION_RAD, elevation))
}

export function clampChaseDistance(distance: number): number {
  return Math.max(CHASE_MIN_DISTANCE, Math.min(CHASE_MAX_DISTANCE, distance))
}

/**
 * 把球坐标状态换算成“箭体朝北时”参考系下的偏移向量，供 headingRelativeOffset
 * 按当前航向重定向。方位角以正后方（+Z）为零点，绕 +Y 轴旋转；俯仰角把偏移
 * 抬离水平面。这样拖拽只需要改 azimuth/elevation 两个标量，不用直接摆弄向量。
 */
export function chaseOrbitOffset(state: ChaseOrbitState): THREE.Vector3 {
  const horizontal = state.distance * Math.cos(state.elevation)
  return new THREE.Vector3(
    horizontal * Math.sin(state.azimuth),
    state.distance * Math.sin(state.elevation),
    horizontal * Math.cos(state.azimuth),
  )
}

/** 此前固定写死的偏移量 (25, 40, 100) 换算出的球坐标，作为拖拽后双击复位的默认视角。 */
const DEFAULT_CHASE_DISTANCE = new THREE.Vector3(25, 40, 100).length()
const DEFAULT_CHASE_AZIMUTH = Math.atan2(25, 100)
const DEFAULT_CHASE_ELEVATION = Math.asin(40 / DEFAULT_CHASE_DISTANCE)

function defaultChaseOrbit(): ChaseOrbitState {
  return { azimuth: DEFAULT_CHASE_AZIMUTH, elevation: DEFAULT_CHASE_ELEVATION, distance: DEFAULT_CHASE_DISTANCE }
}

/** 拖拽灵敏度：像素→弧度。 */
const DRAG_AZIMUTH_SENSITIVITY = 0.005
const DRAG_ELEVATION_SENSITIVITY = 0.005

/**
 * 滚轮 deltaMode 归一化用的换算系数。同一次物理滚动动作在不同浏览器/输入
 * 设备下 deltaY 的量级能差出两个数量级（Mac 触控板走 PIXEL 模式，deltaY
 * 常见 1~10；多数鼠标滚轮在 Firefox 等浏览器走 LINE 模式，deltaY 常见
 * ±3），若不归一化直接乘固定系数，必然在一部分设备上「几乎没反应」、在
 * 另一部分上「跳得没法用」。
 */
/** 一“行”对应的像素高度，沿用 normalize-wheel 一类库的经验值（约等于一行文字高度）。 */
const WHEEL_LINE_HEIGHT_PX = 16
/** 一“页”对应的像素高度，取常见视口高度量级；不必精确，量级足够触发下面的限幅即可。 */
const WHEEL_PAGE_HEIGHT_PX = 800
/**
 * 单次滚轮事件的有效像素增量上限。Mac 触控板惯性滚动（手指离开后仍连续
 * 派发事件）在动能较大时会给出远超正常单次滚动的 deltaY，指数缩放若不
 * 限幅，会让距离在一次事件内跳变数倍。限幅后即使是最激进的单次事件，效
 * 果也不超过一次“大步”滚动（约 20%，见 WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL
 * 的换算）。
 */
const MAX_WHEEL_STEP_PX = 120
/**
 * 滚轮缩放灵敏度：按归一化后的像素增量指数缩放当前距离（而非等量加减），
 * 近处步幅小、远处步幅大，符合“越远滚动越快”的直觉，也避免远距离时滚
 * 半天挪不动。数值按以下典型场景标定（详见 cameras.test.ts）：
 *   - 触控板一次轻扫的典型单事件 deltaY=4（PIXEL 模式）→ 距离变化约 0.6%，
 *     两指连续轻扫几次能感觉到明显但不突兀的推拉。
 *   - 鼠标滚轮一格：LINE 模式 deltaY=3 → 换算 48px → 距离变化约 7.5%；
 *     部分浏览器/系统给出 PIXEL 模式 deltaY=100 → 距离变化约 16.2%，两者
 *     都落在“一格是一个舒服步进”的范围内。
 *   - 触控板惯性滚动的尖峰或 PAGE 模式跳变，会先被 MAX_WHEEL_STEP_PX 限
 *     幅到 120px，单次效果封顶约 exp(120*0.0015)-1 ≈ 19.7%，不会因为一次
 *     事件把距离乘出好几倍。
 */
const WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL = 0.0015

/**
 * 把浏览器 WheelEvent 的 (deltaY, deltaMode) 归一化成统一的“等效像素”尺度。
 * deltaMode 是 DOM 标准的滚动单位枚举：
 *   0 = DOM_DELTA_PIXEL：Mac 触控板/Magic Mouse 及多数现代浏览器的默认鼠标
 *       滚轮走这条，deltaY 本身已是像素，直接使用。
 *   1 = DOM_DELTA_LINE：部分浏览器（如 Firefox）的鼠标滚轮按“行”计数。
 *   2 = DOM_DELTA_PAGE：极少数场景（如 Shift+滚轮翻页）按“页”计数。
 * 抽成纯函数是因为 WheelEvent 在 node 测试环境不好构造，用 (number, number)
 * 入参就能覆盖三种 deltaMode 而不依赖 DOM。
 */
export function normalizeWheelDeltaToPixels(deltaY: number, deltaMode: number): number {
  switch (deltaMode) {
    case 1:
      return deltaY * WHEEL_LINE_HEIGHT_PX
    case 2:
      return deltaY * WHEEL_PAGE_HEIGHT_PX
    default:
      return deltaY
  }
}

/**
 * 对归一化后的单次滚轮像素增量做限幅，吸收 Mac 惯性滚动（momentum scrolling）
 * 派发的异常大 deltaY 尖峰，避免一次事件把距离指数级放大好几倍。
 */
export function clampWheelStepPixels(pixelDelta: number): number {
  return Math.max(-MAX_WHEEL_STEP_PX, Math.min(MAX_WHEEL_STEP_PX, pixelDelta))
}

// ============================================================
// 相机行为参数
// ============================================================

const CHASE_POSITION_TAU = 0.35
const CHASE_LOOKAT_TAU = 0.2

const PAD_HEIGHT = 8
const PAD_TELEPHOTO_FOV = 18

const NEAR_DEFAULT = 0.1
const FAR_DEFAULT = 5_000_000

/**
 * 近裁剪面动态取值：near 与 far 的比值决定深度缓冲精度，固定 near=0.1 配
 * far=5e6 时比值达 5×10⁷，观察点稍远就会 z-fighting。这里按当前观察距离
 * 的千分之一动态抬高 near——距离 30 m 时 near≈0.1（贴回下限，不影响近处
 * 观察），距离 2,000,000 m（CHASE_MAX_DISTANCE）时 near=2000，深度比降到
 * 2500 量级，肉眼可见地缓解远处闪烁。下限 0.1 保底，避免极近距离时 near
 * 反而比 NEAR_DEFAULT 还小导致近处穿模。
 */
const NEAR_DISTANCE_RATIO = 0.001

export function computeDynamicNear(distanceM: number): number {
  return Math.max(NEAR_DEFAULT, distanceM * NEAR_DISTANCE_RATIO)
}

export interface Viewport {
  x: number
  y: number
  width: number
  height: number
}

export interface ActiveCamera {
  camera: THREE.PerspectiveCamera
  viewport: Viewport
}

/** 相机跟随的目标信息，来自箭体当前渲染状态。 */
export interface CameraTarget {
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  /** 机载相机安装点在箭体局部坐标系的偏移（模型 +Y 为机头方向）。 */
  onboardLocalOffset: THREE.Vector3
}

export class CameraRig {
  private mode: CameraMode = 'CHASE'

  private readonly chaseCamera: THREE.PerspectiveCamera
  private readonly onboardCamera: THREE.PerspectiveCamera
  private readonly padCamera: THREE.PerspectiveCamera
  private readonly orbitCamera: THREE.PerspectiveCamera
  private readonly controls: OrbitControls
  private readonly domElement: HTMLElement

  private readonly chasePosition = new THREE.Vector3(0, 40, 120)
  private readonly chaseLookAt = new THREE.Vector3()
  private readonly padPosition: THREE.Vector3

  // CHASE 叠加的自由绕飞状态：拖拽/滚轮改这三个标量，松手后保持不弹回
  private chaseOrbit: ChaseOrbitState = defaultChaseOrbit()
  private isDragging = false
  private dragPointerId: number | null = null
  private lastPointerX = 0
  private lastPointerY = 0

  // ORBIT 的 target 需要阻尼跟随箭体，否则火箭高速飞行时画面会抖；
  // 首帧直接对齐，避免从场景原点向箭体位置猛跳一次。
  private readonly orbitTarget = new THREE.Vector3()
  private orbitTargetInitialized = false

  private width = 1
  private height = 1

  constructor(domElement: HTMLElement, padWorldPosition: THREE.Vector3) {
    this.domElement = domElement
    this.chaseCamera = new THREE.PerspectiveCamera(50, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.onboardCamera = new THREE.PerspectiveCamera(70, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.padCamera = new THREE.PerspectiveCamera(PAD_TELEPHOTO_FOV, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.orbitCamera = new THREE.PerspectiveCamera(55, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.orbitCamera.position.set(150, 100, 150)

    this.padPosition = padWorldPosition.clone().add(new THREE.Vector3(0, PAD_HEIGHT, 0))
    this.padCamera.position.copy(this.padPosition)

    this.controls = new OrbitControls(this.orbitCamera, domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 5
    this.controls.maxDistance = 4_000_000
    // OrbitControls 常驻监听同一个 domElement，但只在 ORBIT 模式下才应该响应拖拽/
    // 滚轮——否则和下面 CHASE 自己的拖拽逻辑会同时收到同一批指针事件，互相打架。
    this.controls.enabled = this.mode === 'ORBIT'

    domElement.addEventListener('pointerdown', this.onPointerDown)
    domElement.addEventListener('pointermove', this.onPointerMove)
    domElement.addEventListener('pointerup', this.onPointerUp)
    domElement.addEventListener('pointercancel', this.onPointerUp)
    domElement.addEventListener('wheel', this.onWheel, { passive: false })
    domElement.addEventListener('dblclick', this.onDoubleClick)
  }

  // CHASE 拖拽绕飞：只在 CHASE/SPLIT（都会渲染 chaseCamera）下响应，避免在
  // ONBOARD/PAD/ORBIT 模式下拖拽画面却什么反应都没有的迷惑体验。
  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.mode !== 'CHASE' && this.mode !== 'SPLIT') return
    this.isDragging = true
    this.dragPointerId = event.pointerId
    this.lastPointerX = event.clientX
    this.lastPointerY = event.clientY
    this.domElement.setPointerCapture(event.pointerId)
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.isDragging || event.pointerId !== this.dragPointerId) return
    const dx = event.clientX - this.lastPointerX
    const dy = event.clientY - this.lastPointerY
    this.lastPointerX = event.clientX
    this.lastPointerY = event.clientY
    this.chaseOrbit.azimuth -= dx * DRAG_AZIMUTH_SENSITIVITY
    this.chaseOrbit.elevation = clampChaseElevation(this.chaseOrbit.elevation + dy * DRAG_ELEVATION_SENSITIVITY)
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.dragPointerId) return
    this.isDragging = false
    this.dragPointerId = null
  }

  private readonly onWheel = (event: WheelEvent): void => {
    if (this.mode !== 'CHASE' && this.mode !== 'SPLIT') return
    event.preventDefault()
    const pixelDelta = clampWheelStepPixels(normalizeWheelDeltaToPixels(event.deltaY, event.deltaMode))
    this.chaseOrbit.distance = clampChaseDistance(
      this.chaseOrbit.distance * Math.exp(pixelDelta * WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
    )
  }

  /** 复位方式：双击画面。选双击而非按键，是因为按键复位要和输入框聚焦判断打通，
   *  而那套判断在 ui/paramEditor.ts（另一位 Agent 负责），双击直接绑在 canvas 上
   *  不会和其它交互抢事件，复用成本最低。 */
  private readonly onDoubleClick = (): void => {
    if (this.mode !== 'CHASE' && this.mode !== 'SPLIT') return
    this.chaseOrbit = defaultChaseOrbit()
  }

  setMode(mode: CameraMode): void {
    this.mode = mode
    this.controls.enabled = mode === 'ORBIT'
  }

  getMode(): CameraMode {
    return this.mode
  }

  resize(width: number, height: number): void {
    this.width = width
    this.height = height
    const fullAspect = width / height
    const halfAspect = width / 2 / height

    if (this.mode === 'SPLIT') {
      this.chaseCamera.aspect = halfAspect
      this.padCamera.aspect = halfAspect
    } else {
      this.chaseCamera.aspect = fullAspect
      this.padCamera.aspect = fullAspect
    }
    this.onboardCamera.aspect = fullAspect
    this.orbitCamera.aspect = fullAspect

    this.chaseCamera.updateProjectionMatrix()
    this.onboardCamera.updateProjectionMatrix()
    this.padCamera.updateProjectionMatrix()
    this.orbitCamera.updateProjectionMatrix()
  }

  /** 每帧更新所有相机的姿态跟随，dt 单位秒。 */
  update(dt: number, target: CameraTarget): void {
    // CHASE：跟随箭体当前航向的“后上方”偏移，偏移量由用户拖拽/滚轮改出的
    // 球坐标状态算出，再按当前航向重定向 —— 保留原有的指数阻尼跟随手感，
    // 只是被跟随的“基准偏移”从写死的常量换成了可变状态。
    const offset = headingRelativeOffset(target.quaternion, chaseOrbitOffset(this.chaseOrbit))
    const desiredChasePos = target.position.clone().add(offset)
    expDampVec3(this.chasePosition, desiredChasePos, dt, CHASE_POSITION_TAU)
    expDampVec3(this.chaseLookAt, target.position, dt, CHASE_LOOKAT_TAU)
    this.chaseCamera.position.copy(this.chasePosition)
    this.chaseCamera.up.set(0, 1, 0)
    this.chaseCamera.lookAt(this.chaseLookAt)
    this.chaseCamera.near = computeDynamicNear(this.chaseOrbit.distance)
    this.chaseCamera.updateProjectionMatrix()

    // ONBOARD：箭体固连，安装在级间段附近侧向观察栅格翼与箭体动作
    const mountOffset = target.onboardLocalOffset.clone().applyQuaternion(target.quaternion)
    this.onboardCamera.position.copy(target.position).add(mountOffset)
    const onboardForward = new THREE.Vector3(0.9, -0.15, 0).applyQuaternion(target.quaternion)
    this.onboardCamera.up.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(target.quaternion))
    this.onboardCamera.lookAt(this.onboardCamera.position.clone().add(onboardForward))

    // PAD：位置固定，镜头随箭体转动跟踪（长焦复现直播视角）
    this.padCamera.position.copy(this.padPosition)
    this.padCamera.up.set(0, 1, 0)
    this.padCamera.lookAt(target.position)

    // ORBIT：target 阻尼跟随箭体位置（不能硬设，否则高速飞行时画面会抖），
    // 用户则通过 OrbitControls 控制方位/俯仰/距离。
    if (!this.orbitTargetInitialized) {
      this.orbitTarget.copy(target.position)
      this.orbitTargetInitialized = true
    } else {
      expDampVec3(this.orbitTarget, target.position, dt, CHASE_LOOKAT_TAU)
    }
    this.controls.target.copy(this.orbitTarget)
    this.orbitCamera.near = computeDynamicNear(this.orbitCamera.position.distanceTo(this.orbitTarget))
    this.orbitCamera.updateProjectionMatrix()
    this.controls.update()
  }

  getActiveCameras(): ActiveCamera[] {
    const full: Viewport = { x: 0, y: 0, width: this.width, height: this.height }
    switch (this.mode) {
      case 'CHASE':
        return [{ camera: this.chaseCamera, viewport: full }]
      case 'ONBOARD':
        return [{ camera: this.onboardCamera, viewport: full }]
      case 'PAD':
        return [{ camera: this.padCamera, viewport: full }]
      case 'ORBIT':
        return [{ camera: this.orbitCamera, viewport: full }]
      case 'SPLIT': {
        const half = this.width / 2
        return [
          { camera: this.chaseCamera, viewport: { x: 0, y: 0, width: half, height: this.height } },
          { camera: this.padCamera, viewport: { x: half, y: 0, width: half, height: this.height } },
        ]
      }
    }
  }

  dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown)
    this.domElement.removeEventListener('pointermove', this.onPointerMove)
    this.domElement.removeEventListener('pointerup', this.onPointerUp)
    this.domElement.removeEventListener('pointercancel', this.onPointerUp)
    this.domElement.removeEventListener('wheel', this.onWheel)
    this.domElement.removeEventListener('dblclick', this.onDoubleClick)
    this.controls.dispose()
  }
}
