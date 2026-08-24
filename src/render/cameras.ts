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

/**
 * 距离下限：8 m，足够贴近看清发动机喷管/栅格翼细节（KSP 式贴近观察），仍留
 * 出安全余量不穿模——箭体半径量级在 2 m 左右，8 m 时相机在箭体轮廓外。原先
 * 30 m（约等于一级箭体全长）导致滚到底也只能看到一整根箭，是「滚轮靠不近」
 * 的主因，比灵敏度更关键。
 */
const CHASE_MIN_DISTANCE = 8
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
 * 半天挪不动。同一套系数也用于 ORBIT 的球半径缩放与 ONBOARD/PAD 的 FOV
 * 缩放（见 applyExponentialZoom），保证四个模式滚轮手感一致。数值按以下
 * 典型场景标定（详见 cameras.test.ts）：
 *   - 触控板一次轻扫的典型单事件 deltaY=4（PIXEL 模式）→ 距离变化约 1.4%，
 *     两指连续轻扫几次能感觉到明显但不突兀的推拉。
 *   - 鼠标滚轮一格：LINE 模式 deltaY=3 → 换算 48px → 距离变化约 18.3%；
 *     部分浏览器/系统给出 PIXEL 模式 deltaY=100 → 距离变化约 41.9%，两者
 *     都是「滚一格就该有感」的力度——CHASE_MIN_DISTANCE 降到 8 m 后，若还
 *     用旧灵敏度（0.0015），从远处滚到贴近箭体要转几十格滚轮，体验依旧是
 *     「滚不动」，所以连同下限一起调整。
 *   - 触控板惯性滚动的尖峰或 PAGE 模式跳变，会先被 MAX_WHEEL_STEP_PX 限
 *     幅到 120px，单次效果封顶约 exp(120*0.0035)-1 ≈ 52.2%，仍在同一次
 *     事件内完成，不会因为一次事件把距离乘出好几倍以上。
 */
export const WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL = 0.0035

/**
 * 把归一化+限幅后的滚轮像素增量，按指数缩放应用到任意“当前值”上——CHASE/
 * ORBIT 的距离、ONBOARD/PAD 的 FOV 共用这一个纯函数，只是各自传入不同的
 * current 值与夹紧范围（调用方负责 clamp），确保四个模式的滚轮手感由同一套
 * 数学关系决定，不会各写一份而悄悄跑偏。
 */
export function applyExponentialZoom(current: number, pixelDelta: number, sensitivityPerPixel: number): number {
  return current * Math.exp(pixelDelta * sensitivityPerPixel)
}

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
// ORBIT：接管 OrbitControls 的滚轮缩放（球半径），手感与 CHASE 对齐
// ============================================================

/** 与 controls.minDistance 对齐（见构造函数），复用 CHASE 同一下限量级。 */
const ORBIT_MIN_DISTANCE = CHASE_MIN_DISTANCE
/** 与 controls.maxDistance 对齐。 */
const ORBIT_MAX_DISTANCE = 4_000_000

export function clampOrbitDistance(distance: number): number {
  return Math.max(ORBIT_MIN_DISTANCE, Math.min(ORBIT_MAX_DISTANCE, distance))
}

// ============================================================
// ONBOARD：可转头（yaw/pitch）+ 滚轮变焦（FOV）
// ============================================================

/** yaw 限幅：±80°，超出后画面会转到看不见箭体本身，意义不大。 */
const ONBOARD_MAX_YAW_RAD = (80 * Math.PI) / 180
/** pitch 限幅：±60°，比 yaw 更紧——机载相机固连箭体，pitch 太大画面里只剩天/地。 */
const ONBOARD_MAX_PITCH_RAD = (60 * Math.PI) / 180

export function clampOnboardYaw(yaw: number): number {
  return Math.max(-ONBOARD_MAX_YAW_RAD, Math.min(ONBOARD_MAX_YAW_RAD, yaw))
}

export function clampOnboardPitch(pitch: number): number {
  return Math.max(-ONBOARD_MAX_PITCH_RAD, Math.min(ONBOARD_MAX_PITCH_RAD, pitch))
}

const ONBOARD_FOV_MIN = 30
const ONBOARD_FOV_MAX = 100

export function clampOnboardFov(fov: number): number {
  return Math.max(ONBOARD_FOV_MIN, Math.min(ONBOARD_FOV_MAX, fov))
}

const PAD_FOV_MIN = 8
const PAD_FOV_MAX = 60

export function clampPadFov(fov: number): number {
  return Math.max(PAD_FOV_MIN, Math.min(PAD_FOV_MAX, fov))
}

/**
 * 机载相机的默认观察方向（箭体局部系，模型 +Y 为机头方向），沿用此前写死的
 * 那个侧向偏航角，保证不转头时画面与改造前一致。
 */
export const ONBOARD_DEFAULT_FORWARD = new THREE.Vector3(0.9, -0.15, 0)
/** 转头的“竖直”参考轴：箭体局部系里的机头方向——yaw 绕它转（像沿箭体滚转轴
 *  环视一圈），pitch 再绕由它算出的水平轴转（抬头看机头/低头看尾焰）。 */
const ONBOARD_UP_LOCAL = new THREE.Vector3(0, 1, 0)

/**
 * 把 (yaw, pitch) 两个标量转成箭体局部系下的观察方向：以 baseForward 为
 * yaw=0/pitch=0 时的默认朝向，先绕 up 轴转 yaw，再绕由“转完 yaw 后的方向”
 * 与 up 叉出的水平轴转 pitch。这样 (0, 0) 精确复现 baseForward，拖拽只是在
 * 它基础上叠加两个角度，不会在初始化时就把默认画面转变样。
 */
export function onboardLookDirection(
  baseForward: THREE.Vector3,
  up: THREE.Vector3,
  yaw: number,
  pitch: number,
): THREE.Vector3 {
  const yawed = baseForward.clone().applyAxisAngle(up, yaw)
  const right = new THREE.Vector3().crossVectors(up, yawed).normalize()
  return yawed.applyAxisAngle(right, pitch)
}

// ============================================================
// PAD：发射台 / 着陆区两个候选机位间硬切（导播式切镜头，不插值）
// ============================================================

export type PadCandidate = 'launchPad' | 'target'

/**
 * 两个地面机位共用的横向站位方向：取「发射台 → 着陆区」连线在水平面内的**法向**。
 *
 * 选法向而不是随便挑一个方位，是因为箭体的整条弹道基本就在这条连线所在的竖直面里
 * ——站在法向上看到的是弹道的**侧视**（升空、翻转、返场、下降的高度剖面一目了然），
 * 站在连线方向上则是正对/背对，箭体只在画面里做一维缩放，什么也读不出来。
 *
 * 法向有两个朝向，这里固定取 (-axisZ, 0, axisX) 这一侧：RTLS 下它把发射台机位放到
 * 台心西侧约 184 m，而塔架在台心东侧 15 m，两者自然错开约 199 m；取另一侧则会把
 * 相机放到塔架同侧。两站重合（理论上不会发生）时退化为 +X，只是数值兜底。
 */
export function padStandoffDirection(
  launchPadPosition: THREE.Vector3,
  targetPosition: THREE.Vector3,
): THREE.Vector3 {
  const axisX = targetPosition.x - launchPadPosition.x
  const axisZ = targetPosition.z - launchPadPosition.z
  const length = Math.hypot(axisX, axisZ)
  if (length < 1e-6) return new THREE.Vector3(1, 0, 0)
  return new THREE.Vector3(-axisZ / length, 0, axisX / length)
}

/**
 * 切换阈值差 500 m：若不加滞回，箭体水平位置刚好落在两个候选点连线中点附近
 * 时，帧间的微小抖动会让“更近的那个”来回横跳，画面在两个机位间连续闪切，
 * 比选错机位更难看。滞回意味着“留在当前机位”享受一点优先权——只有当另一
 * 个候选点比当前近了超过这个阈值，才会真的切过去。
 */
const PAD_SITE_HYSTERESIS_M = 500

/**
 * 在发射台 / 着陆区两个候选机位间选出离火箭更近的一个（导播硬切，不插值）。
 * `current` 是上一帧的选择，用于施加滞回——只有当另一候选点比当前近了超过
 * PAD_SITE_HYSTERESIS_M，才切换过去，避免在中点附近来回抖动。
 */
export function selectPadSite(
  launchPadPosition: THREE.Vector3,
  targetPosition: THREE.Vector3,
  rocketPosition: THREE.Vector3,
  current: PadCandidate,
  hysteresisM: number = PAD_SITE_HYSTERESIS_M,
): PadCandidate {
  const distLaunch = rocketPosition.distanceTo(launchPadPosition)
  const distTarget = rocketPosition.distanceTo(targetPosition)
  if (current === 'launchPad') {
    return distTarget + hysteresisM < distLaunch ? 'target' : 'launchPad'
  }
  return distLaunch + hysteresisM < distTarget ? 'launchPad' : 'target'
}

// ============================================================
// 相机行为参数
// ============================================================

const CHASE_POSITION_TAU = 0.35
const CHASE_LOOKAT_TAU = 0.2

const PAD_HEIGHT = 8
const PAD_TELEPHOTO_FOV = 18
/**
 * 地面机位相对站点中心的横向站位 (m)。**不能把相机架在站点正中心**，实测两头都废：
 *   - 发射台：塔架（6 m 见方、90 m 高）就在台心外 15 m，18° 长焦下角径 22.6° > FOV，
 *     整个画面被塔架糊成一块黑。
 *   - 着陆区：箭体正是落在 ENU 原点，落地瞬间相机会被顶进箭体内部。
 * 200 m 处看 70 m 高的全箭，角径 2·atan(35/200) ≈ 19.8°，与长焦 FOV 恰好匹配；
 * 塔架在这个距离上只剩 1.7° 的细条，不再挡视线。这也接近真实发射转播的地面机位距离。
 */
const PAD_STANDOFF = 200
/** ONBOARD 默认 FOV，与原来写死的机载相机 FOV 保持一致。 */
const ONBOARD_DEFAULT_FOV = 70
/** ORBIT 双击复位用的默认偏移（相对 orbitTarget），与构造函数里的初始相机位置一致。 */
const DEFAULT_ORBIT_OFFSET = new THREE.Vector3(150, 100, 150)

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

  // PAD 两个候选机位（发射台 / 着陆区，都已加上 PAD_HEIGHT 观察高度），每帧
  // 按 selectPadSite 硬切，不做位置插值。
  private readonly padPositionLaunch: THREE.Vector3
  private readonly padPositionTarget: THREE.Vector3
  private padSite: PadCandidate | null = null
  private padFov = PAD_TELEPHOTO_FOV

  // ONBOARD 转头状态（箭体局部系下的 yaw/pitch）与滚轮变焦的 FOV。
  private onboardYaw = 0
  private onboardPitch = 0
  private onboardFov = ONBOARD_DEFAULT_FOV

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

  constructor(domElement: HTMLElement, launchPadWorldPosition: THREE.Vector3, targetSiteWorldPosition: THREE.Vector3) {
    this.domElement = domElement
    this.chaseCamera = new THREE.PerspectiveCamera(50, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.onboardCamera = new THREE.PerspectiveCamera(this.onboardFov, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.padCamera = new THREE.PerspectiveCamera(this.padFov, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.orbitCamera = new THREE.PerspectiveCamera(55, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.orbitCamera.position.set(150, 100, 150)

    // 两个机位都从站点中心沿同一条法向退开 PAD_STANDOFF，再抬高 PAD_HEIGHT，
    // 否则发射台机位会被塔架挡死、着陆区机位会在触地瞬间被箭体顶穿（见常量注释）。
    const standoff = padStandoffDirection(launchPadWorldPosition, targetSiteWorldPosition)
      .multiplyScalar(PAD_STANDOFF)
      .setY(PAD_HEIGHT)
    this.padPositionLaunch = launchPadWorldPosition.clone().add(standoff)
    this.padPositionTarget = targetSiteWorldPosition.clone().add(standoff)
    this.padCamera.position.copy(this.padPositionTarget)

    this.controls = new OrbitControls(this.orbitCamera, domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = ORBIT_MIN_DISTANCE
    this.controls.maxDistance = ORBIT_MAX_DISTANCE
    // OrbitControls 常驻监听同一个 domElement，但只在 ORBIT 模式下才应该响应拖拽——
    // 否则和下面 CHASE/ONBOARD 自己的拖拽逻辑会同时收到同一批指针事件，互相打架。
    // 缩放改由我们自己的 onWheel 接管（见下），与 CHASE/ONBOARD/PAD 走同一套
    // 归一化+限幅+指数缩放，四个模式滚轮手感保持一致。
    this.controls.enabled = this.mode === 'ORBIT'
    this.controls.enableZoom = false

    domElement.addEventListener('pointerdown', this.onPointerDown)
    domElement.addEventListener('pointermove', this.onPointerMove)
    domElement.addEventListener('pointerup', this.onPointerUp)
    domElement.addEventListener('pointercancel', this.onPointerUp)
    domElement.addEventListener('wheel', this.onWheel, { passive: false })
    domElement.addEventListener('dblclick', this.onDoubleClick)
  }

  // 拖拽：CHASE/SPLIT 绕飞箭体（沿用原逻辑），ONBOARD 转头（yaw/pitch）。
  // ORBIT 的拖拽交给 OrbitControls 自己的监听处理，PAD 不支持拖拽。
  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.mode !== 'CHASE' && this.mode !== 'SPLIT' && this.mode !== 'ONBOARD') return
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
    if (this.mode === 'ONBOARD') {
      this.onboardYaw = clampOnboardYaw(this.onboardYaw - dx * DRAG_AZIMUTH_SENSITIVITY)
      this.onboardPitch = clampOnboardPitch(this.onboardPitch + dy * DRAG_ELEVATION_SENSITIVITY)
    } else {
      this.chaseOrbit.azimuth -= dx * DRAG_AZIMUTH_SENSITIVITY
      this.chaseOrbit.elevation = clampChaseElevation(this.chaseOrbit.elevation + dy * DRAG_ELEVATION_SENSITIVITY)
    }
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.dragPointerId) return
    this.isDragging = false
    this.dragPointerId = null
  }

  // 滚轮：CHASE/SPLIT 改跟随距离，ORBIT 改球半径（接管 OrbitControls 的缩放），
  // ONBOARD/PAD 改 FOV（望远/广角）。四个分支共用同一套归一化+限幅+指数缩放。
  private readonly onWheel = (event: WheelEvent): void => {
    // 五个分支都要吃掉滚轮事件（否则页面会跟着滚），所以统一提到 switch 之前，
    // 不在每个 case 里各写一遍。
    event.preventDefault()
    const pixelDelta = clampWheelStepPixels(normalizeWheelDeltaToPixels(event.deltaY, event.deltaMode))
    switch (this.mode) {
      case 'CHASE':
      case 'SPLIT':
        this.chaseOrbit.distance = clampChaseDistance(
          applyExponentialZoom(this.chaseOrbit.distance, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
        )
        break
      case 'ORBIT': {
        const offset = this.orbitCamera.position.clone().sub(this.orbitTarget)
        const distance = offset.length()
        if (distance > 0) {
          const newDistance = clampOrbitDistance(
            applyExponentialZoom(distance, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
          )
          offset.setLength(newDistance)
          this.orbitCamera.position.copy(this.orbitTarget).add(offset)
        }
        break
      }
      case 'ONBOARD':
        this.onboardFov = clampOnboardFov(
          applyExponentialZoom(this.onboardFov, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
        )
        this.onboardCamera.fov = this.onboardFov
        this.onboardCamera.updateProjectionMatrix()
        break
      case 'PAD':
        this.padFov = clampPadFov(
          applyExponentialZoom(this.padFov, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
        )
        this.padCamera.fov = this.padFov
        this.padCamera.updateProjectionMatrix()
        break
    }
  }

  /** 复位方式：双击画面。选双击而非按键，是因为按键复位要和输入框聚焦判断打通，
   *  而那套判断在 ui/paramEditor.ts（另一位 Agent 负责），双击直接绑在 canvas 上
   *  不会和其它交互抢事件，复用成本最低。四个模式各复位各自的状态。 */
  private readonly onDoubleClick = (): void => {
    switch (this.mode) {
      case 'CHASE':
      case 'SPLIT':
        this.chaseOrbit = defaultChaseOrbit()
        break
      case 'ONBOARD':
        this.onboardYaw = 0
        this.onboardPitch = 0
        this.onboardFov = ONBOARD_DEFAULT_FOV
        this.onboardCamera.fov = this.onboardFov
        this.onboardCamera.updateProjectionMatrix()
        break
      case 'PAD':
        this.padFov = PAD_TELEPHOTO_FOV
        this.padCamera.fov = this.padFov
        this.padCamera.updateProjectionMatrix()
        break
      case 'ORBIT':
        this.orbitCamera.position.copy(this.orbitTarget).add(DEFAULT_ORBIT_OFFSET)
        break
    }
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

    // ONBOARD：箭体固连，安装在级间段附近侧向观察栅格翼与箭体动作；观察方向
    // 由 onboardYaw/onboardPitch 叠加到默认方向上，可拖拽转头。
    const mountOffset = target.onboardLocalOffset.clone().applyQuaternion(target.quaternion)
    this.onboardCamera.position.copy(target.position).add(mountOffset)
    const onboardLocalForward = onboardLookDirection(
      ONBOARD_DEFAULT_FORWARD,
      ONBOARD_UP_LOCAL,
      this.onboardYaw,
      this.onboardPitch,
    )
    const onboardForward = onboardLocalForward.applyQuaternion(target.quaternion)
    this.onboardCamera.up.copy(ONBOARD_UP_LOCAL.clone().applyQuaternion(target.quaternion))
    this.onboardCamera.lookAt(this.onboardCamera.position.clone().add(onboardForward))

    // PAD：在发射台/着陆区两个候选机位间按距火箭远近硬切（导播式切镜头，见
    // selectPadSite）。首帧没有“上一次选择”，把滞回阈值传 0 就等价于“直接取更近的
    // 那个”，不必为首帧另写一套比较逻辑。
    this.padSite = selectPadSite(
      this.padPositionLaunch,
      this.padPositionTarget,
      target.position,
      this.padSite ?? 'target',
      this.padSite === null ? 0 : undefined,
    )
    this.padCamera.position.copy(this.padSite === 'launchPad' ? this.padPositionLaunch : this.padPositionTarget)
    this.padCamera.up.set(0, 1, 0)
    this.padCamera.lookAt(target.position)

    // ORBIT：target 阻尼跟随箭体位置（不能硬设，否则高速飞行时画面会抖），
    // 用户则通过 OrbitControls 控制方位/俯仰/距离。
    //
    // ⚠️ 只把 controls.target 挪到箭体上是**不够**的：OrbitControls.update() 内部是
    //   _v = position − target;  …;  position = target + _v
    // 用刚写入的新 target 反算偏移再加回去，是个恒等变换——相机的世界坐标原地不动，
    // target 跑了多远，相机与箭体的距离就多出多远。实测后果是箭体飞到几十公里外时
    // ORBIT 相机仍钉在起飞点上空（maxDistance 4e6 根本拦不到），"环绕视角"里看不见
    // 火箭。所以这里必须**先记下相对上一帧 target 的偏移，再在新 target 上原样加回**，
    // 让相机随箭体整体平移、方位/俯仰/距离保持不变——这正是 KSP 式跟随环绕的行为。
    const orbitOffset = this.orbitCamera.position.clone().sub(this.controls.target)
    if (!this.orbitTargetInitialized) {
      this.orbitTarget.copy(target.position)
      this.orbitTargetInitialized = true
    } else {
      expDampVec3(this.orbitTarget, target.position, dt, CHASE_LOOKAT_TAU)
    }
    this.controls.target.copy(this.orbitTarget)
    this.orbitCamera.position.copy(this.controls.target).add(orbitOffset)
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
