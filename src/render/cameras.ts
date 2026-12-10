/**
 * 飞行、展示与多助推器导播机位。
 * docs/04 第 6.3 节。
 */

import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { BoosterId, CameraMode, CompanionFocusTarget, CompanionPhase, FocusTarget, Phase, TriSplitLayout, ViewportSlotInfo } from '@/types'
import type { RenderQuality } from './quality'
import { LAUNCH_PAD_CLUSTER_DIRECTION } from './world'

export type { CameraMode } from '@/types'

export type ShowcaseStage = 'select' | 'prepare'

const WORLD_UP = new THREE.Vector3(0, 1, 0)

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
 * 把“航向为 0（朝北）时定义好的偏移”按给定航向重新定向，只随航向（水平面内
 * 的方位角）旋转，不涉及俯仰/滚转。
 *
 * 航向按罗盘习惯（从北顺时针，0=北/-Z，90°=东/+X）计算；而 Three.js 绕 +Y
 * 的旋转是右手定则（从 +Y 往下看是逆时针），二者转向相反，所以旋转时取
 * 负的航向角。
 */
export function offsetAtHeading(
  heading: number,
  offsetAtHeadingZero: THREE.Vector3,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  return out.copy(offsetAtHeadingZero).applyAxisAngle(WORLD_UP, -heading)
}

/**
 * 把“箭体朝北时定义好的偏移”按箭体当前水平航向（取机头指向）重新定向，不随
 * 俯仰/滚转变化（避免箭体倒转、垂直俯冲时跟随相机跟着一起翻转）。
 *
 * 保留给 PAD/ORBIT 等仍以“机头指向”为航向定义的调用方；CHASE 已改用
 * `computeChaseHeading`（KSP Chase 的定义：航向取地表速度矢量，见下）。
 */
export function headingRelativeOffset(quaternion: THREE.Quaternion, offsetAtHeadingZero: THREE.Vector3): THREE.Vector3 {
  const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion)
  const heading = Math.atan2(nose.x, -nose.z)
  return offsetAtHeading(heading, offsetAtHeadingZero)
}

/**
 * CHASE 的水平速率低于此阈值（待发射、悬停、触地）时，速度方向在数值上不再
 * 有意义（噪声主导），此时沿用上一次航向（粘滞），否则起飞瞬间速度从 0 突增
 * 会让相机方位跟着乱转。
 */
const CHASE_HEADING_MIN_SPEED = 5

/**
 * CHASE 的航向基准：地表速度矢量的水平分量（KSP Chase 模式的定义），而不是
 * 机头指向——机头会在再入翻转、栅格翼配平等动作中大幅摆动，若跟着机头转，
 * 相机会跟着抽风；速度方向则始终指向“箭体正在去哪”，更符合“跟拍”直觉。
 * 低速时退化为粘滞（见 CHASE_HEADING_MIN_SPEED），初值由调用方（CameraRig）
 * 用机头航向兜底。
 */
export function computeChaseHeading(
  velocityThree: THREE.Vector3,
  previousHeading: number,
  minSpeedMs: number = CHASE_HEADING_MIN_SPEED,
): number {
  const horizontalSpeed = Math.hypot(velocityThree.x, velocityThree.z)
  if (horizontalSpeed < minSpeedMs) return previousHeading
  return Math.atan2(velocityThree.x, -velocityThree.z)
}

/**
 * 角度版指数阻尼：沿**最短角路径**（±π 内）收敛，dt <= 0 时保持不变，与
 * `expDamp` 的约定一致。
 *
 * CHASE 的航向必须用这个、而不是把偏移向量丢进 `expDampVec3` 逐分量插值。
 * 返场点火时水平速度反向，航向翻 180°，笛卡尔插值走的是**弦**不是**弧**：
 * 实测偏移从 +110 m 一侧线性插到 −110 m 一侧的过程中，相机距箭体一度缩到
 * 40.1 m 再退回 110.6 m——画面上就是镜头朝火箭猛冲一下又退开，而且正好发生
 * 在整段飞行最戏剧的时刻。先把角度阻尼好、再由角度算偏移，半径就恒定不变。
 */
export function dampAngleShortestPath(current: number, target: number, dt: number, tau: number): number {
  if (dt <= 0) return current
  if (tau <= 0) return target
  // 用 atan2(sin, cos) 把差值折回 [-π, π]，避免 359° → 1° 这类绕远路。
  const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current))
  return current + delta * (1 - Math.exp(-dt / tau))
}

// ============================================================
// 自由绕飞（CHASE / ENTRY 叠加用户输入）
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
export function chaseOrbitOffset(state: ChaseOrbitState, out = new THREE.Vector3()): THREE.Vector3 {
  const horizontal = state.distance * Math.cos(state.elevation)
  return out.set(
    horizontal * Math.sin(state.azimuth),
    state.distance * Math.sin(state.elevation),
    horizontal * Math.cos(state.azimuth),
  )
}

function orbitStateForOffset(x: number, y: number, z: number): ChaseOrbitState {
  const distance = Math.hypot(x, y, z)
  return { azimuth: Math.atan2(x, z), elevation: Math.asin(y / distance), distance }
}

const DEFAULT_CHASE_ORBIT = orbitStateForOffset(25, 40, 100)
/** ENTRY 沿当地切面从侧后方观察，保留原有 130 m 侧距、45 m 高差与 100 m 后距。 */
const DEFAULT_ENTRY_ORBIT = orbitStateForOffset(130, 45, 100)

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
const ORBIT_MIN_POLAR_ANGLE = 0.05
const ORBIT_MAX_POLAR_ANGLE = Math.PI - ORBIT_MIN_POLAR_ANGLE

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

/** 转头的“竖直”参考轴：箭体局部系里的机头方向——yaw 绕它转（像沿箭体滚转轴
 *  环视一圈），pitch 再绕由它算出的水平轴转（抬头看机头/低头看尾焰）。同一
 *  个轴也是 onboardUpVector() 的 bodyAxis 输入。 */
const ONBOARD_UP_LOCAL = new THREE.Vector3(0, 1, 0)

/**
 * 由“机体轴”与“视线方向”算出 lookAt 用的 up 向量：取机体轴在垂直于视线
 * 的平面内的分量。直接照抄机体轴当 up 在 forward 与机体轴接近平行/反平行
 * 时会退化（lookAt 内部叉乘出的 right 长度趋零，画面翻转/抖动）——ONBOARD
 * 新构图的默认前向 (-0.2126, -0.9771, 0) 与机头轴 (0,1,0) 只夹 12.3°，正踩
 * 在这个坑上，所以必须用投影去掉平行分量再归一化。
 *
 * forward 与 bodyAxis 平行/反平行导致投影退化（长度趋零）时，返回固定参考轴
 * 兜底，不产生 NaN。
 */
export function onboardUpVector(bodyAxis: THREE.Vector3, forward: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
  const along = bodyAxis.dot(forward) / (forward.lengthSq() || 1)
  out.set(bodyAxis.x - forward.x * along, bodyAxis.y - forward.y * along, bodyAxis.z - forward.z * along)
  if (out.lengthSq() < 1e-8) {
    return out.set(1, 0, 0)
  }
  return out.normalize()
}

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
  out = new THREE.Vector3(),
  right = new THREE.Vector3(),
): THREE.Vector3 {
  out.copy(baseForward).applyAxisAngle(up, yaw)
  right.crossVectors(up, out).normalize()
  return out.applyAxisAngle(right, pitch)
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
 * 法向有两个朝向，**必须按建筑布局挑选背离建筑群的那一侧**，不能写死固定一侧：
 * 早前实现固定取 (-axisZ, 0, axisX)，当时发射场只有塔架，RTLS 下这个选择恰好
 * 把塔架甩到另一侧；后来发射场加了水塔/液氧煤油罐/HIF 等建筑群（集中在西/
 * 西南方向），固定选边就会在某些站位方向上把镜头对准整片建筑群——实机截图
 * 确认 RTLS 下画面被三个大圆柱罐和水塔填满，箭体完全看不见。
 *
 * `clusterDirection` 传入建筑群相对发射台中心的质心方向（`world.ts` 导出的
 * `LAUNCH_PAD_CLUSTER_DIRECTION`，Three x/z 分量）时，两个法向候选里选与它
 * 点积为负（即背离建筑群）的那个；不传时退回原来固定取一侧的行为（供不关心
 * 建筑遮挡的调用方/测试使用，两站重合时同样退化为 +X 兜底）。
 *
 * ⚠️ 这个方向同时决定发射台机位（`padPositionLaunch`）与着陆区机位
 * （`padPositionTarget`）——两者共用同一个 standoff 向量，只是加在不同的
 * 中心点上（见 `CameraRig.recomputePadPositions`）。选边只保证发射台一侧不被
 * 建筑群挡死，不单独优化着陆区一侧；已核对 RTLS 的 LZ-1 控制室(60,20)/设备棚
 * (-55,-25) 与 ASDS 的驳船甲板室不在翻转后的站位方向附近（PAD_STANDOFF=200 m
 * 量级下没有新增遮挡，交付报告有数字）。
 */
export function padStandoffDirection(
  launchPadPosition: THREE.Vector3,
  targetPosition: THREE.Vector3,
  clusterDirection?: THREE.Vector3,
): THREE.Vector3 {
  const axisX = targetPosition.x - launchPadPosition.x
  const axisZ = targetPosition.z - launchPadPosition.z
  const length = Math.hypot(axisX, axisZ)
  if (length < 1e-6) return new THREE.Vector3(1, 0, 0)
  const normal = new THREE.Vector3(-axisZ / length, 0, axisX / length)
  if (!clusterDirection) return normal
  const dot = normal.x * clusterDirection.x + normal.z * clusterDirection.z
  return dot > 0 ? normal.multiplyScalar(-1) : normal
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

/**
 * CHASE 相机偏移向量（箭体系→世界系挂点，不再是相机世界坐标本身）的阻尼
 * 时间常数：吸收「航向变化」与「用户拖拽/滚轮改球坐标」这两类输入的跳变，
 * 让画面平滑过渡。位置本身刚性挂在箭体上（`position = target.position +
 * chaseOffset`），不再对世界坐标做阻尼——旧实现阻尼的是相机世界坐标本身，
 * 追一个匀速运动目标时稳态滞后 = v·tau，箭体越快、滚轮设定的跟随距离越
 * 失真（2000 m/s 时实测偏差 700 m），这正是本次要修的缺陷。
 */
const CHASE_POSITION_TAU = 0.35
/**
 * CHASE 航向的角度阻尼时间常数。取得比 CHASE_POSITION_TAU 更大，是因为正常
 * 飞行中航向本来就变得很慢、大 tau 没有代价；唯一真正吃到它的是返场点火时
 * 那次 180° 反向，此时慢一点反而是想要的——镜头绕到另一侧的过程更像一次
 * 有意为之的运镜，而不是一下子甩过去。
 */
const CHASE_HEADING_TAU = 0.8
/** ORBIT 目标跟随与拖拽的阻尼时间常数。 */
const ORBIT_TARGET_TAU = 0.2

const TWIN_PAD_STANDOFF = 440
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
/** 塔顶机位默认视场：覆盖塔下 100 m 处夹臂与箭体上段 */
const TOWER_DEFAULT_FOV = 40
/** ORBIT 双击复位用的默认偏移（相对 orbitTarget），与构造函数里的初始相机位置一致。 */
const DEFAULT_ORBIT_OFFSET = new THREE.Vector3(150, 100, 150)
const DEFAULT_ORBIT_LOG_DISTANCE = Math.log(DEFAULT_ORBIT_OFFSET.length())
const ORBIT_ZOOM_TAU = 0.14
const CHASE_LOOK_AHEAD_TAU = 0.28
const SHOWCASE_FOV = 42
const SHOWCASE_YAW_RATE = 0.04
const SHOWCASE_AUTO_SWEEP_MAX_RAD = (42 * Math.PI) / 180
const SHOWCASE_ELEVATION = -0.22
const SHOWCASE_DAMPING_TAU = 0.18
const SHOWCASE_MIN_ELEVATION = -0.6
const SHOWCASE_MAX_ELEVATION = 0.78
const SHOWCASE_NARROW_MIN_ELEVATION = -0.22
const SHOWCASE_NARROW_MAX_ELEVATION = 0.34
const SHOWCASE_MIN_MANUAL_ZOOM = 0.65
const SHOWCASE_MAX_MANUAL_ZOOM = 1.55
const SHOWCASE_BANDS = {
  high: [0.46, 0.76],
  mid: [0.04, 0.26],
  low: [-0.25, -0.13],
} as const

type ShowcaseBand = keyof typeof SHOWCASE_BANDS

function smootherstep(t: number): number {
  const u = THREE.MathUtils.clamp(t, 0, 1)
  return u * u * u * (u * (u * 6 - 15) + 10)
}

const NEAR_DEFAULT = 0.1
const FAR_DEFAULT = 25_000_000
const SURFACE_CLEARANCE_M = 1.5

/**
 * 按当前观察距离的千分之一抬高近裁剪面，给远景保留深度精度。距离 30 m
 * 时 near 取下限 0.1，距离 2,000,000 m 时 near 为 2,000 m。
 */
const NEAR_DISTANCE_RATIO = 0.001

export function computeDynamicNear(distanceM: number): number {
  return Math.max(NEAR_DEFAULT, distanceM * NEAR_DISTANCE_RATIO)
}

function updateNear(camera: THREE.PerspectiveCamera, distanceM: number): void {
  const near = computeDynamicNear(distanceM)
  if (near === camera.near) return
  camera.near = near
  camera.updateProjectionMatrix()
}

export interface Viewport {
  x: number
  y: number
  width: number
  height: number
}

export const TRI_SPLIT_MIN_WIDTH_PX = 1024

export function isTriSplitAvailable(quality: RenderQuality, viewportWidth: number, isMultiVehicle: boolean): boolean {
  return isMultiVehicle && quality === 'high' && viewportWidth >= TRI_SPLIT_MIN_WIDTH_PX
}

export function resolveSupportedCameraMode(mode: CameraMode, opts: {
  isMultiVehicle: boolean; hasCompanion?: boolean; quality: RenderQuality; viewportWidth: number
}): CameraMode {
  if (mode === 'DIRECTOR' && opts.hasCompanion) return mode
  if (!opts.isMultiVehicle && (mode === 'DIRECTOR' || mode === 'TWIN_PAD' || mode === 'TRI_SPLIT')) return 'CHASE'
  if (mode === 'TRI_SPLIT' && !isTriSplitAvailable(opts.quality, opts.viewportWidth, opts.isMultiVehicle)) return 'DIRECTOR'
  return mode
}

export function computeTwinGroupFraming(leftPos: THREE.Vector3, rightPos: THREE.Vector3,
  leftVel: THREE.Vector3, rightVel: THREE.Vector3, fovDeg: number, aspect: number) {
  // 用较窄方向的半视角包住两箭的外接球，并为箭身与速度前瞻留出余量。
  const halfAngle = Math.atan(Math.tan(THREE.MathUtils.degToRad(fovDeg / 2)) * Math.min(1, aspect))
  const radius = 25 + leftPos.distanceTo(rightPos) * 0.55
  return {
    center: leftPos.clone().lerp(rightPos, 0.5),
    velocity: leftVel.clone().lerp(rightVel, 0.5),
    distance: THREE.MathUtils.clamp(radius / Math.sin(halfAngle), 90, 6000),
  }
}

export function computeTwinPadCameraPose(padA: THREE.Vector3, padB: THREE.Vector3,
  surfaceHeightAt?: (x: number, z: number) => number) {
  const midpoint = padA.clone().lerp(padB, 0.5)
  const normal = new THREE.Vector3(padB.z - padA.z, 0, padA.x - padB.x)
  if (!normal.lengthSq()) normal.set(1, 0, 0)
  if (normal.x < 0) normal.negate()
  const separation = padA.distanceTo(padB)
  const standoff = separation > 1500 ? Math.max(TWIN_PAD_STANDOFF, separation * 0.65) : TWIN_PAD_STANDOFF
  const position = normal.setLength(standoff).add(midpoint)
  position.y = (surfaceHeightAt?.(position.x, position.z) ?? midpoint.y) + 12
  return { position, midpoint, standoff, fov: 50 }
}

interface DirectorBoosterState {
  phase: Phase
  altitude: number
  touchdownTimeS: number | null
}

export interface DirectorStateInput {
  coupled: boolean
  coreExpendable?: boolean
  sideOffshore?: boolean
  simTimeS: number
  separationTimeS: number | null
  boosters: Readonly<Record<BoosterId, DirectorBoosterState>>
  swapped?: boolean
  manualMain?: FocusTarget | null
  manualPip?: FocusTarget | null
}

export interface DirectorDecision {
  main: { target: FocusTarget; style: 'CHASE' | 'TWIN_PAD' | 'PAD' }
  pip: DirectorDecision['main'] | null
}

export function selectDirectorShot(input: DirectorStateInput): DirectorDecision {
  const { boosters, simTimeS, separationTimeS, manualMain } = input
  if (input.coupled) return { main: { target: 'core', style: 'CHASE' }, pip: null }

  const styles: Record<FocusTarget, DirectorDecision['main']['style']> = {
    core: 'CHASE', twin: 'CHASE', sideLeft: 'CHASE', sideRight: 'CHASE',
  }
  const sides = ['sideLeft', 'sideRight'] as const
  const observing = sides.filter(id => {
    const touchdown = boosters[id].touchdownTimeS
    return touchdown === null || simTimeS - touchdown <= 10
  })
  let primary: FocusTarget = 'twin'
  let secondary: FocusTarget = 'core'
  const sinceSeparation = separationTimeS === null ? Infinity : simTimeS - separationTimeS
  if (sinceSeparation < 0 || sinceSeparation >= 18) {
    const bothOffshoreDown = input.coreExpendable && input.sideOffshore && sides.every(id => boosters[id].touchdownTimeS !== null)
    if (observing.length === 0 || bothOffshoreDown) {
      styles.twin = 'TWIN_PAD'
      if (input.coreExpendable && input.sideOffshore) {
        primary = 'sideLeft'
        secondary = 'sideRight'
      } else if (!input.coreExpendable) {
        if (boosters.core.altitude < 1200) styles.core = 'PAD'
        primary = 'core'
        secondary = input.sideOffshore ? 'sideLeft' : 'twin'
      }
    } else if (observing.some(id => {
      const { phase, altitude } = boosters[id]
      return phase === 'LANDING_BURN' || phase === 'LEG_DEPLOY' || altitude < 8000
    })) {
      styles.twin = 'TWIN_PAD'
      if (input.sideOffshore) {
        const airborne = observing.filter(id => boosters[id].touchdownTimeS === null)
        primary = (airborne.length ? airborne : observing).reduce((a, b) =>
          boosters[b].altitude < boosters[a].altitude ? b : a)
        secondary = primary === 'sideLeft' ? 'sideRight' : 'sideLeft'
      }
    } else {
      const firing = observing.some(id => ['FLIP', 'BOOSTBACK', 'ENTRY_BURN'].includes(boosters[id].phase))
      if (!firing && ['GRAVITY_TURN', 'MECO', 'ENTRY_BURN'].includes(boosters.core.phase)) {
        primary = 'core'
        secondary = 'twin'
      }
    }
  }

  const offshoreLanding = input.sideOffshore && styles.twin === 'TWIN_PAD'
  if (offshoreLanding) styles.sideLeft = styles.sideRight = 'PAD'
  const main = manualMain ?? (input.swapped ? secondary : primary)
  // 手选第三个目标时，副屏保留当前主镜头；传统侧箭特写与芯级跟拍配对。
  const paired = main === primary ? secondary : main === secondary || offshoreLanding ? primary : 'core'
  const pip = input.manualPip ?? paired
  const pipChase = !input.sideOffshore && (pip === 'core' || pip !== paired)
  return {
    main: { target: main, style: styles[main] },
    pip: { target: pip, style: pipChase ? 'CHASE' : styles[pip] },
  }
}

export interface CompanionDirectorInput {
  companionPhase: CompanionPhase
  boosterPhase: Phase
  simTimeS: number
  boosterDistanceFromPadM: number
  boosterTouchdownTimeS: number | null
  manualMain?: CompanionFocusTarget | null
}

interface CompanionShot {
  target: CompanionFocusTarget
  style: 'CHASE' | 'PAD'
}

export function selectCompanionDirectorShot(input: CompanionDirectorInput): { main: CompanionShot; pip: CompanionShot | null } {
  const { companionPhase, boosterPhase, simTimeS, boosterDistanceFromPadM, boosterTouchdownTimeS, manualMain } = input
  if (companionPhase === 'ATTACHED') return { main: { target: 'booster', style: 'CHASE' }, pip: null }
  const descending = boosterPhase === 'AERO_DESCENT' || boosterPhase === 'LANDING_BURN'
    || boosterPhase === 'LEG_DEPLOY' || boosterPhase === 'TOUCHDOWN'
  const booster: CompanionShot = { target: 'booster', style: descending && boosterDistanceFromPadM < 600 ? 'PAD' : 'CHASE' }
  const capsule: CompanionShot = { target: 'capsule', style: 'CHASE' }
  const focus = manualMain ?? (boosterTouchdownTimeS !== null && simTimeS >= boosterTouchdownTimeS + 5 ? 'capsule' : 'booster')
  return focus === 'capsule' ? { main: capsule, pip: booster } : { main: booster, pip: capsule }
}

export function computeDirectorPipViewport(width: number, height: number): Viewport {
  const pipWidth = THREE.MathUtils.clamp(Math.round(width * 0.27), 200, 380)
  const pipHeight = Math.round(pipWidth * 9 / 16)
  return { x: width - 16 - pipWidth, y: Math.max(16, height - 66 - pipHeight), width: pipWidth, height: pipHeight }
}

export function computeTriSplitViewports(width: number, height: number, layout: TriSplitLayout): readonly [Viewport, Viewport, Viewport] {
  if (layout === 'triple-col') {
    const left = Math.round(width / 3)
    const right = Math.round(width * 2 / 3)
    return [
      { x: 0, y: 0, width: left, height },
      { x: left, y: 0, width: right - left, height },
      { x: right, y: 0, width: width - right, height },
    ]
  }
  const hero = Math.round(width * 0.64)
  const bottom = Math.floor(height / 2)
  return [
    { x: 0, y: 0, width: hero, height },
    { x: hero, y: bottom, width: width - hero, height: height - bottom },
    { x: hero, y: 0, width: width - hero, height: bottom },
  ]
}

export interface ActiveCamera {
  camera: THREE.PerspectiveCamera
  viewport: Viewport
  focusPosition?: THREE.Vector3
  focusAltitudeM?: number
  lightweight?: boolean
  slotInfo?: ViewportSlotInfo
}

/** 相机跟随的目标信息，来自箭体当前渲染状态。 */
/** 从船艉船桥上方看向井字中心，固定取景保留龙门架与下沉空间。 */
export function netCatchTowerView(deckTopY: number) {
  return {
    position: new THREE.Vector3(14, deckTopY + 59, 74),
    aim: new THREE.Vector3(0, deckTopY + 44, 0),
    fov: 60,
  }
}

export interface CameraTarget {
  position: THREE.Vector3
  framingCenter?: THREE.Vector3
  /** 目标处的当地竖直方向；缺省为场景 +Y。 */
  localUp?: THREE.Vector3
  quaternion: THREE.Quaternion
  /** 场景（Three）坐标系下的速度矢量，CHASE 用其水平分量算航向（KSP Chase
   *  的定义，见 computeChaseHeading）。 */
  velocity: THREE.Vector3
  /** 机载相机安装点在箭体局部坐标系的偏移（模型 +Y 为机头方向）。 */
  onboardLocalOffset: THREE.Vector3
  /** 机载相机瞄准点在箭体局部坐标系的坐标，与 onboardLocalOffset 一起决定
   *  默认观察方向。 */
  onboardLocalAim: THREE.Vector3
  /** 整箭或叠放总成的展示中心、沿箭身方向的全长。 */
  showcaseCenter?: THREE.Vector3
  showcaseSpanM?: number
  /** 发射台附近的归一化推力，其余工况为 0。 */
  launchThrust?: number
}

export interface MultiCameraUpdateInput {
  coupled: boolean
  coreExpendable?: boolean
  sideOffshore?: boolean
  simTimeS: number
  separationTimeS: number | null
  boosters: Readonly<Record<BoosterId, CameraTarget & DirectorBoosterState>>
  landingPadPositions: Readonly<Record<BoosterId, THREE.Vector3>>
  focusTarget: FocusTarget
}

export interface CompanionCameraUpdateInput extends CompanionDirectorInput {
  targets: Readonly<Record<CompanionFocusTarget, CameraTarget & { altitude: number; framingRadius?: number }>>
  focusTarget: CompanionFocusTarget
}

const columnTargets = ['sideLeft', 'core', 'sideRight'] as const
const columnRoles = { sideLeft: 'tri-left', core: 'tri-core', sideRight: 'tri-right' } as const

interface BroadcastView extends ActiveCamera {
  heading: number
  style?: DirectorDecision['main']['style']
}

function broadcastView(): BroadcastView {
  return { heading: 0, camera: new THREE.PerspectiveCamera(50, 1, NEAR_DEFAULT, FAR_DEFAULT), viewport: { x: 0, y: 0, width: 1, height: 1 } }
}

export class CameraRig {
  private mode: CameraMode = 'CHASE'

  private readonly entryCamera = new THREE.PerspectiveCamera(50, 1, NEAR_DEFAULT, FAR_DEFAULT)
  private readonly chaseCamera: THREE.PerspectiveCamera
  private readonly onboardCamera: THREE.PerspectiveCamera
  private readonly padCamera: THREE.PerspectiveCamera
  private readonly orbitCamera: THREE.PerspectiveCamera
  private readonly showcaseCamera = new THREE.PerspectiveCamera(SHOWCASE_FOV, 1, NEAR_DEFAULT, FAR_DEFAULT)
  private readonly transitionCamera = new THREE.PerspectiveCamera(SHOWCASE_FOV, 1, NEAR_DEFAULT, FAR_DEFAULT)
  private readonly controls: OrbitControls
  private readonly domElement: HTMLElement
  private readonly fullViewport: Viewport = { x: 0, y: 0, width: 1, height: 1 }
  private readonly leftViewport: Viewport = { x: 0, y: 0, width: 0.5, height: 1 }
  private readonly rightViewport: Viewport = { x: 0.5, y: 0, width: 0.5, height: 1 }
  private readonly views: Record<CameraMode, ActiveCamera[]>
  private readonly transitionView: ActiveCamera[]
  private readonly splitTransitionView: ActiveCamera[]

  private triLayout: TriSplitLayout = 'hero-two'
  private directorManualPip: FocusTarget | null = null
  private directorManualMain: FocusTarget | null = null
  private readonly directorMain = broadcastView()
  private readonly directorPip = broadcastView()
  private readonly twinPadView = broadcastView()
  private readonly triViews = { sideLeft: broadcastView(), core: broadcastView(), sideRight: broadcastView() }
  private readonly triSlots = [this.triViews.core, this.triViews.sideLeft, this.triViews.sideRight]
  private lastMultiInput?: MultiCameraUpdateInput
  private lastCompanionInput?: CompanionCameraUpdateInput
  private directorCompanionMain: CompanionFocusTarget | null = null

  // CHASE 偏移向量（箭体系挂点，见 CHASE_POSITION_TAU 注释）与其阻尼状态；
  // 首帧直接对齐，避免从 0 向真实偏移收敛导致相机第一帧出现在箭体内部。
  private readonly chaseOffset = new THREE.Vector3()
  private readonly chaseLookAhead = new THREE.Vector3()
  private chaseOffsetInitialized = false
  // CHASE 航向（KSP Chase 定义：地表速度矢量的水平分量，见 computeChaseHeading）
  // 及其低速粘滞状态；首帧用机头指向兜底，此后由 computeChaseHeading 接管。
  private chaseHeading = 0
  /** 航向的**目标**值（由速度矢量算、低速粘滞），chaseHeading 是它的平滑值。 */
  private chaseHeadingTarget = 0
  private chaseHeadingInitialized = false

  // PAD 两个候选机位（发射台 / 着陆区，都已加上 PAD_HEIGHT 观察高度），每帧
  // 按 selectPadSite 硬切，不做位置插值。发射台锚点在布景随配置重建（RTLS/
  // ASDS 切换、驳船解算）后会变，故不再 readonly——见 updateLaunchPadAnchor。
  private readonly padPositionLaunch = new THREE.Vector3()
  private readonly padPositionTarget = new THREE.Vector3()
  /** 着陆区机位相对站点中心的原始位置——恒为 ENU 原点，构造后不变，供
   *  updateLaunchPadAnchor 重算站位方向时使用（见该方法注释）。 */
  private readonly targetSiteWorldPosition: THREE.Vector3
  private padSite: PadCandidate | null = null
  private padFov = PAD_TELEPHOTO_FOV
  private padDefaultFov = PAD_TELEPHOTO_FOV

  // TOWER：固定在塔顶，null 表示当前场站没有发射塔（退回 PAD）
  private readonly towerCamera: THREE.PerspectiveCamera
  private towerPosition: THREE.Vector3 | null = null
  private towerFov = TOWER_DEFAULT_FOV
  private towerDefaultFov = TOWER_DEFAULT_FOV
  private towerAim: THREE.Vector3 | null = null

  // ONBOARD 转头状态（箭体局部系下的 yaw/pitch）与滚轮变焦的 FOV。
  private onboardYaw = 0
  private onboardPitch = 0
  private onboardFov = ONBOARD_DEFAULT_FOV

  // CHASE 与 ENTRY 各自保留拖拽和滚轮状态。
  private readonly chaseOrbit = { ...DEFAULT_CHASE_ORBIT }
  private readonly entryOrbit = { ...DEFAULT_ENTRY_ORBIT }
  private readonly entryOffset = chaseOrbitOffset(DEFAULT_ENTRY_ORBIT)
  private readonly scratchOffset = new THREE.Vector3()
  private readonly scratchForward = new THREE.Vector3()
  private readonly scratchSide = new THREE.Vector3()
  private dragPointerId: number | null = null
  private lastPointerX = 0
  private lastPointerY = 0
  private readonly activeTouchPointers = new Map<number, { x: number; y: number }>()
  private pinchDistance = 0

  // ORBIT 的 target 需要阻尼跟随箭体，否则火箭高速飞行时画面会抖；
  // 首帧直接对齐，避免从场景原点向箭体位置猛跳一次。
  private readonly orbitTarget = new THREE.Vector3()
  private readonly orbitSpherical = new THREE.Spherical()
  private orbitTargetInitialized = false
  private orbitLogDistance = DEFAULT_ORBIT_LOG_DISTANCE
  private orbitLogDistanceTarget = DEFAULT_ORBIT_LOG_DISTANCE

  private showcaseStage: ShowcaseStage = 'select'
  private showcaseStageZoom = 1
  private showcaseAimOffset: number | undefined
  private showcaseViewOffsetX = 0
  private showcaseReady = false
  private showcaseDefaultAzimuth = 0
  private showcaseAzimuth = 0
  private showcaseAzimuthTarget = 0
  private showcaseElevation = SHOWCASE_ELEVATION
  private showcaseElevationTarget = SHOWCASE_ELEVATION
  private showcaseElevationOffset = 0
  private showcaseZoom = 1
  private showcaseManualZoom = 1
  private showcaseBand: ShowcaseBand = 'high'
  private showcaseLegFromElevation = SHOWCASE_ELEVATION
  private showcaseLegToElevation = SHOWCASE_ELEVATION
  private showcaseLegFromZoom = 1
  private showcaseLegToZoom = 1
  private showcaseLegDurationS = 9
  private showcaseLegElapsedS = 0
  private showcaseYawRate = SHOWCASE_YAW_RATE
  private showcaseSweepRad = SHOWCASE_AUTO_SWEEP_MAX_RAD
  private showcaseAutoPhase = 0
  private showcaseChoreographyInitialized = false
  private reducedMotion = false

  private readonly transitionFromPosition = new THREE.Vector3()
  private readonly transitionFromQuaternion = new THREE.Quaternion()
  private readonly transitionToQuaternion = new THREE.Quaternion()
  private transitionGlobeCenterY: number | undefined
  private transitionFromFov = SHOWCASE_FOV
  private transitionFromNear = NEAR_DEFAULT
  private transitionElapsedS = 0
  private transitionDurationS = 0
  private transitionYaw = 0

  private shakeEnabled = true
  private shakeTimeS = 0
  private shakeStrength = 0
  private impactShakeStrength = 0

  constructor(
    domElement: HTMLElement,
    launchPadWorldPosition: THREE.Vector3,
    targetSiteWorldPosition: THREE.Vector3,
    private readonly surfaceHeightAt?: (x: number, z: number) => number,
    private readonly random: () => number = Math.random,
  ) {
    this.domElement = domElement
    this.chaseCamera = new THREE.PerspectiveCamera(50, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.onboardCamera = new THREE.PerspectiveCamera(this.onboardFov, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.padCamera = new THREE.PerspectiveCamera(this.padFov, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.towerCamera = new THREE.PerspectiveCamera(this.towerFov, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.orbitCamera = new THREE.PerspectiveCamera(55, 1, NEAR_DEFAULT, FAR_DEFAULT)
    this.orbitCamera.position.copy(DEFAULT_ORBIT_OFFSET)

    this.views = {
      DIRECTOR: [this.directorMain],
      TWIN_PAD: [this.twinPadView],
      TRI_SPLIT: this.triSlots,
      CHASE: [{ camera: this.chaseCamera, viewport: this.fullViewport }],
      ENTRY: [{ camera: this.entryCamera, viewport: this.fullViewport }],
      ONBOARD: [{ camera: this.onboardCamera, viewport: this.fullViewport }],
      PAD: [{ camera: this.padCamera, viewport: this.fullViewport }],
      ORBIT: [{ camera: this.orbitCamera, viewport: this.fullViewport }],
      TOWER: [{ camera: this.towerCamera, viewport: this.fullViewport }],
      SHOWCASE: [{ camera: this.showcaseCamera, viewport: this.fullViewport }],
      SPLIT: [
        { camera: this.chaseCamera, viewport: this.leftViewport },
        { camera: this.padCamera, viewport: this.rightViewport },
      ],
    }
    this.transitionView = [{ camera: this.transitionCamera, viewport: this.fullViewport }]
    this.splitTransitionView = [
      { camera: this.transitionCamera, viewport: this.leftViewport },
      this.views.SPLIT[1],
    ]

    // 两个机位都从站点中心沿同一条法向退开 PAD_STANDOFF，再抬高 PAD_HEIGHT，
    // 否则发射台机位会被塔架挡死、着陆区机位会在触地瞬间被箭体顶穿（见常量注释）。
    this.targetSiteWorldPosition = targetSiteWorldPosition.clone()
    this.recomputePadPositions(launchPadWorldPosition)
    this.padCamera.position.copy(this.padPositionTarget)

    this.controls = new OrbitControls(this.orbitCamera, domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = ORBIT_MIN_DISTANCE
    this.controls.maxDistance = ORBIT_MAX_DISTANCE
    this.controls.minPolarAngle = ORBIT_MIN_POLAR_ANGLE
    this.controls.maxPolarAngle = ORBIT_MAX_POLAR_ANGLE
    // OrbitControls 常驻监听同一个 domElement，但只在 ORBIT 模式下才应该响应拖拽——
    // 否则和下面 CHASE/ONBOARD 自己的拖拽逻辑会同时收到同一批指针事件，互相打架。
    // 缩放改由我们自己的 onWheel 接管（见下），与 CHASE/ONBOARD/PAD 走同一套
    // 归一化+限幅+指数缩放，四个模式滚轮手感保持一致。
    this.controls.enabled = this.mode === 'ORBIT'
    this.controls.enableZoom = false

    domElement.style.touchAction = 'none'
    domElement.addEventListener('pointerdown', this.onPointerDown, { capture: true })
    domElement.addEventListener('pointermove', this.onPointerMove)
    domElement.addEventListener('pointerup', this.onPointerUp)
    domElement.addEventListener('pointercancel', this.onPointerInterrupted)
    domElement.addEventListener('lostpointercapture', this.onPointerInterrupted)
    domElement.addEventListener('wheel', this.onWheel, { passive: false })
    domElement.addEventListener('dblclick', this.onDoubleClick)
    domElement.addEventListener('contextmenu', this.onContextMenu)
  }

  // 拖拽：CHASE/SPLIT/ENTRY/SHOWCASE 绕飞箭体，ONBOARD 转头（yaw/pitch）。
  // ORBIT 的鼠标拖拽交给 OrbitControls，触摸由这里接管，捏合结束时可从剩余触点续接。
  // PAD 和 TOWER 只支持缩放。
  // 左键（0）与右键（2）都接受——对齐 KSP（右键转视角），中键等其它按键忽略。
  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      // 避免 OrbitControls 缓存触点后在重新启用时使用捏合前的坐标。
      if (this.mode === 'ORBIT') event.stopImmediatePropagation()
      this.domElement.setPointerCapture(event.pointerId)
      this.activeTouchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (this.activeTouchPointers.size >= 2) {
        this.dragPointerId = null
        this.controls.enabled = false
        this.pinchDistance = this.measurePinch()
        return
      }
    } else {
      if (this.mode === 'ORBIT' || this.activeTouchPointers.size > 0) return
      if (event.button !== 0 && event.button !== 2) return
    }
    if (this.mode === 'PAD' || this.mode === 'TOWER' || this.dragPointerId !== null) return
    this.dragPointerId = event.pointerId
    this.lastPointerX = event.clientX
    this.lastPointerY = event.clientY
    if (event.pointerType !== 'touch') this.domElement.setPointerCapture(event.pointerId)
  }

  private measurePinch(): number {
    const [first, second] = this.activeTouchPointers.values()
    return first && second ? Math.hypot(first.x - second.x, first.y - second.y) : 0
  }

  /** 右键拖拽转视角后，阻止浏览器弹出系统右键菜单（KSP 式右键操作视角）。 */
  private readonly onContextMenu = (event: MouseEvent): void => {
    event.preventDefault()
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const touch = this.activeTouchPointers.get(event.pointerId)
    if (touch) {
      touch.x = event.clientX
      touch.y = event.clientY
      if (this.activeTouchPointers.size >= 2) {
        const nextDistance = this.measurePinch()
        if (nextDistance > 0 && this.pinchDistance > 0) {
          this.applyZoomDelta(clampWheelStepPixels(Math.log(this.pinchDistance / nextDistance) * 280))
        }
        this.pinchDistance = nextDistance
        return
      }
    }
    if (event.pointerId !== this.dragPointerId) return
    const dx = event.clientX - this.lastPointerX
    const dy = event.clientY - this.lastPointerY
    this.lastPointerX = event.clientX
    this.lastPointerY = event.clientY
    if (this.mode === 'ORBIT') {
      const radiansPerPixel = 2 * Math.PI / this.fullViewport.height
      if (dx !== 0) this.controls.rotateLeft(dx * radiansPerPixel)
      if (dy !== 0) this.controls.rotateUp(dy * radiansPerPixel)
    } else if (this.mode === 'ONBOARD') {
      this.onboardYaw = clampOnboardYaw(this.onboardYaw - dx * DRAG_AZIMUTH_SENSITIVITY)
      this.onboardPitch = clampOnboardPitch(this.onboardPitch + dy * DRAG_ELEVATION_SENSITIVITY)
    } else if (this.mode === 'SHOWCASE') {
      this.showcaseAzimuthTarget -= dx * DRAG_AZIMUTH_SENSITIVITY
      if (dy !== 0 && this.showcaseElevationOffset !== 0) {
        const elevation = this.clampShowcaseElevation(this.showcaseElevation + this.showcaseElevationOffset)
        this.showcaseElevation = this.showcaseElevationTarget = elevation
        this.showcaseElevationOffset = 0
      }
      this.showcaseElevationTarget = THREE.MathUtils.clamp(this.showcaseElevationTarget + dy * DRAG_ELEVATION_SENSITIVITY,
        SHOWCASE_MIN_ELEVATION, SHOWCASE_MAX_ELEVATION)
    } else {
      const orbit = this.mode === 'ENTRY' ? this.entryOrbit : this.chaseOrbit
      orbit.azimuth -= dx * DRAG_AZIMUTH_SENSITIVITY
      orbit.elevation = clampChaseElevation(orbit.elevation + dy * DRAG_ELEVATION_SENSITIVITY)
    }
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.activeTouchPointers.delete(event.pointerId)) {
      this.pinchDistance = this.measurePinch()
      this.controls.enabled = this.mode === 'ORBIT' && this.activeTouchPointers.size < 2
      const [remaining] = this.activeTouchPointers
      if (this.activeTouchPointers.size === 1 && this.mode !== 'PAD' && this.mode !== 'TOWER' && remaining) {
        const [id, { x, y }] = remaining
        this.dragPointerId = id
        this.lastPointerX = x
        this.lastPointerY = y
        return
      }
    }
    if (event.pointerId !== this.dragPointerId) return
    this.dragPointerId = null
    if (this.mode === 'SHOWCASE' && !this.reducedMotion) {
      const band: ShowcaseBand = this.showcaseElevation > 0.35 ? 'high' : this.showcaseElevation < 0 ? 'low' : 'mid'
      this.startShowcaseLeg(this.showcaseElevation, this.showcaseZoom, this.pickNextShowcaseBand(band))
    }
  }

  private readonly onPointerInterrupted = (event: PointerEvent): void => {
    if (this.activeTouchPointers.has(event.pointerId)) {
      this.onPointerUp(event)
      this.resetPointerGesture()
    } else if (event.pointerType !== 'touch') {
      this.onPointerUp(event)
    }
  }

  private resetPointerGesture(): void {
    for (const id of this.activeTouchPointers.keys()) {
      if (this.domElement.hasPointerCapture?.(id)) this.domElement.releasePointerCapture(id)
    }
    this.activeTouchPointers.clear()
    this.pinchDistance = 0
    if (this.dragPointerId !== null && this.domElement.hasPointerCapture?.(this.dragPointerId)) {
      this.domElement.releasePointerCapture(this.dragPointerId)
    }
    this.dragPointerId = null
    this.controls.enabled = this.mode === 'ORBIT'
  }

  // 滚轮：CHASE/SPLIT/ENTRY 改跟随距离，ORBIT 改球半径，ONBOARD/PAD/TOWER 改 FOV。
  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    this.applyZoomDelta(clampWheelStepPixels(normalizeWheelDeltaToPixels(event.deltaY, event.deltaMode)))
  }

  private applyZoomDelta(pixelDelta: number): void {
    switch (this.mode) {
      case 'CHASE':
      case 'SPLIT':
      case 'ENTRY': {
        const orbit = this.mode === 'ENTRY' ? this.entryOrbit : this.chaseOrbit
        orbit.distance = clampChaseDistance(
          applyExponentialZoom(orbit.distance, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
        )
        break
      }
      case 'ORBIT': {
        const distance = applyExponentialZoom(Math.exp(this.orbitLogDistanceTarget), pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL)
        this.orbitLogDistanceTarget = Math.log(clampOrbitDistance(distance))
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
      case 'TOWER':
        this.towerFov = clampPadFov(
          applyExponentialZoom(this.towerFov, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
        )
        this.towerCamera.fov = this.towerFov
        this.towerCamera.updateProjectionMatrix()
        break
      case 'SHOWCASE':
        this.showcaseManualZoom = THREE.MathUtils.clamp(
          applyExponentialZoom(this.showcaseManualZoom, pixelDelta, WHEEL_DISTANCE_SENSITIVITY_PER_PIXEL),
          SHOWCASE_MIN_MANUAL_ZOOM, SHOWCASE_MAX_MANUAL_ZOOM,
        )
        break
    }
  }

  /** 应用方位角、俯仰角和对数距离增量。 */
  applyViewInput(yawDeltaRad: number, pitchDeltaRad: number, zoomDelta: number): void {
    if (Math.abs(yawDeltaRad) < 1e-6 && Math.abs(pitchDeltaRad) < 1e-6 && Math.abs(zoomDelta) < 1e-6) return
    switch (this.mode) {
      case 'CHASE':
      case 'ENTRY': {
        const orbit = this.mode === 'ENTRY' ? this.entryOrbit : this.chaseOrbit
        orbit.azimuth -= yawDeltaRad
        orbit.elevation = clampChaseElevation(orbit.elevation + pitchDeltaRad)
        orbit.distance = clampChaseDistance(orbit.distance * Math.exp(zoomDelta))
        break
      }
      case 'ORBIT': {
        const offset = this.scratchOffset.subVectors(this.orbitCamera.position, this.controls.target)
        const spherical = this.orbitSpherical.setFromVector3(offset)
        spherical.theta -= yawDeltaRad
        spherical.phi = THREE.MathUtils.clamp(spherical.phi - pitchDeltaRad, ORBIT_MIN_POLAR_ANGLE, ORBIT_MAX_POLAR_ANGLE)
        this.orbitCamera.position.copy(this.controls.target).add(offset.setFromSpherical(spherical))
        this.orbitLogDistanceTarget = Math.log(clampOrbitDistance(Math.exp(this.orbitLogDistanceTarget) * Math.exp(zoomDelta)))
        this.controls.update()
        break
      }
      case 'SHOWCASE': {
        this.showcaseAzimuthTarget -= yawDeltaRad
        if (pitchDeltaRad !== 0) {
          // 手动偏移叠加在当前运镜上，避免下一帧自动俯仰覆盖输入。
          const elevation = this.clampShowcaseElevation(this.showcaseElevation + this.showcaseElevationOffset)
          this.showcaseElevationOffset = this.clampShowcaseElevation(elevation + pitchDeltaRad) - this.showcaseElevation
        }
        this.showcaseManualZoom = THREE.MathUtils.clamp(this.showcaseManualZoom * Math.exp(zoomDelta),
          SHOWCASE_MIN_MANUAL_ZOOM, SHOWCASE_MAX_MANUAL_ZOOM)
        break
      }
    }
  }

  private readonly onDoubleClick = (): void => this.resetView()

  resetView(): void {
    switch (this.mode) {
      case 'CHASE':
      case 'SPLIT':
        Object.assign(this.chaseOrbit, DEFAULT_CHASE_ORBIT)
        break
      case 'ENTRY':
        Object.assign(this.entryOrbit, DEFAULT_ENTRY_ORBIT)
        break
      case 'ONBOARD':
        this.onboardYaw = 0
        this.onboardPitch = 0
        this.onboardFov = ONBOARD_DEFAULT_FOV
        this.onboardCamera.fov = this.onboardFov
        this.onboardCamera.updateProjectionMatrix()
        break
      case 'PAD':
        this.padFov = this.padDefaultFov
        this.padCamera.fov = this.padFov
        this.padCamera.updateProjectionMatrix()
        break
      case 'ORBIT':
        this.orbitTargetInitialized = false
        this.orbitLogDistance = this.orbitLogDistanceTarget = DEFAULT_ORBIT_LOG_DISTANCE
        // 清掉鼠标拖拽的阻尼余量，防止复位后继续旋转。
        this.controls.enableDamping = false
        this.controls.update()
        this.controls.enableDamping = true
        this.controls.target.copy(this.orbitTarget)
        this.orbitCamera.position.copy(this.orbitTarget).add(DEFAULT_ORBIT_OFFSET)
        this.controls.update()
        break
      case 'SHOWCASE':
        this.showcaseManualZoom = 1
        this.showcaseElevationOffset = 0
        this.showcaseElevationTarget = SHOWCASE_ELEVATION
        this.showcaseAzimuthTarget = this.showcaseDefaultAzimuth
        if (!this.reducedMotion) {
          this.startShowcaseLeg(SHOWCASE_ELEVATION, 1, this.pickNextShowcaseBand('low'))
        }
        break
      case 'TOWER':
        this.towerFov = this.towerDefaultFov
        this.towerCamera.fov = this.towerFov
        this.towerCamera.updateProjectionMatrix()
        break
    }
  }

  /** 塔顶机位的世界坐标；`null` = 场站没有发射塔，TOWER 模式退回 PAD。 */
  setTowerCameraPosition(position: THREE.Vector3 | null, aim: THREE.Vector3 | null = null, fov = TOWER_DEFAULT_FOV): void {
    this.towerPosition = position ? position.clone() : null
    this.towerAim = aim
    if (this.towerPosition) this.towerCamera.position.copy(this.towerPosition)
    if (fov !== this.towerDefaultFov) {
      this.towerDefaultFov = this.towerFov = fov
      this.towerCamera.fov = fov
      this.towerCamera.updateProjectionMatrix()
    }
  }

  setMode(mode: CameraMode): void {
    if (mode === this.mode) return
    if (this.mode !== 'SHOWCASE') this.transitionDurationS = 0
    if (mode === 'SHOWCASE') this.initShowcaseChoreography()
    this.mode = mode
    for (const view of this.viewsForMode()) view.slotInfo = undefined
    this.directorPip.slotInfo = undefined
    this.resetPointerGesture()
    this.resize(this.fullViewport.width, this.fullViewport.height)
  }

  getMode(): CameraMode {
    return this.mode
  }

  setShowcaseStage(stage: ShowcaseStage): void {
    this.showcaseStage = stage
  }

  /** 首页展示镜头不再响应鼠标移动视差；保留空实现以兼容旧接口签名。 */
  setShowcaseParallax(_nx: number, _ny: number): void {}

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced
    if (!reduced) return
    this.showcaseElevation = this.showcaseElevationTarget = SHOWCASE_ELEVATION
    this.showcaseZoom = 1
    this.transitionDurationS = 0
    this.shakeStrength = 0
    this.clearImpactShake()
  }

  /** 先保存当前展示镜头，再用 setMode 选择过渡目标。 */
  startLaunchTransition(durationS = 0.9, globeCenterY?: number): void {
    if (this.mode === 'SHOWCASE') this.clearShowcaseViewOffset()
    if (this.reducedMotion || this.mode !== 'SHOWCASE' || !this.showcaseReady || !(durationS > 0)) return
    if (globeCenterY === undefined) {
      // 从发射台大厅进入仿真时，将 CHASE 初始方位对齐到发射场正面无遮挡安全方位，避免转到塔架背后。
      this.chaseOrbit.azimuth = this.showcaseDefaultAzimuth + this.chaseHeading
      this.chaseOrbit.elevation = DEFAULT_CHASE_ORBIT.elevation
      this.chaseOrbit.distance = DEFAULT_CHASE_ORBIT.distance
      this.chaseOffsetInitialized = false
    }
    this.transitionFromPosition.copy(this.showcaseCamera.position)
    this.transitionFromQuaternion.copy(this.showcaseCamera.quaternion)
    this.transitionFromFov = this.showcaseCamera.fov
    this.transitionFromNear = this.showcaseCamera.near
    this.transitionCamera.position.copy(this.transitionFromPosition)
    this.transitionCamera.quaternion.copy(this.transitionFromQuaternion)
    this.transitionCamera.fov = this.transitionFromFov
    this.transitionCamera.near = this.transitionFromNear
    this.transitionElapsedS = 0
    this.transitionDurationS = durationS
    this.transitionYaw = 0
    this.transitionGlobeCenterY = globeCenterY
  }

  setShakeEnabled(enabled: boolean): void {
    this.shakeEnabled = enabled
    if (!enabled) {
      this.shakeStrength = 0
      this.clearImpactShake()
    }
  }

  triggerImpactShake(intensity: number): void {
    if (this.shakeEnabled && !this.reducedMotion) {
      this.impactShakeStrength = Math.max(this.impactShakeStrength, THREE.MathUtils.clamp(intensity, 0, 1))
    }
  }

  clearImpactShake(): void {
    this.impactShakeStrength = 0
  }

  /** 更换起点时从新目标初始化阻尼，避免相机扫过上一条弹道。 */
  resetTracking(): void {
    this.lastMultiInput = undefined
    this.lastCompanionInput = undefined
    this.views.DIRECTOR.length = 1
    for (const views of [...Object.values(this.views), this.transitionView, this.splitTransitionView]) {
      for (const view of views) {
        view.focusPosition = undefined
        view.focusAltitudeM = undefined
        view.slotInfo = undefined
      }
    }
    this.directorPip.slotInfo = undefined
    this.chaseHeadingInitialized = false
    this.chaseOffsetInitialized = false
    this.chaseLookAhead.set(0, 0, 0)
    this.orbitTargetInitialized = false
    this.padSite = null
    this.shakeStrength = 0
    this.clearImpactShake()
    this.showcaseReady = false
    this.showcaseChoreographyInitialized = false
    this.showcaseAzimuth = this.showcaseAzimuthTarget = this.showcaseDefaultAzimuth
    this.showcaseElevation = this.showcaseElevationTarget = SHOWCASE_ELEVATION
    this.showcaseZoom = 1
    this.transitionDurationS = 0
    if (this.mode === 'SHOWCASE') this.initShowcaseChoreography()
  }

  /**
   * 按新的发射台世界坐标重算 PAD 机位（发射台/着陆区两个候选点均受影响——
   * 站位方向 `padStandoffDirection` 由两点连线决定，发射台一动，着陆区那侧
   * 的站位偏移也要跟着重算，不能只改 `padPositionLaunch`）。与构造函数共用
   * 同一份 `recomputePadPositions`，避免两处各写一套站位公式而悄悄分叉。
   *
   * 供 `render/index.ts` 在布景随配置重建（RTLS/ASDS 切换、驳船站点重新解算）
   * 后调用——`WorldScenery` 重建只换了场景里的网格，不会自动通知 `CameraRig`，
   * 不补这个入口的话 PAD 机位会继续盯着旧坐标（例如切到 ASDS 后仍看向 700 km
   * 外画错的 RTLS 发射台位置）。
   */
  updateLaunchPadAnchor(
    launchPadWorldPosition: THREE.Vector3, viewDirection?: THREE.Vector3, fov = PAD_TELEPHOTO_FOV,
    showcaseSweepRad = SHOWCASE_AUTO_SWEEP_MAX_RAD,
  ): void {
    this.recomputePadPositions(launchPadWorldPosition, viewDirection)
    this.showcaseSweepRad = showcaseSweepRad
    if (fov !== this.padDefaultFov) {
      this.padDefaultFov = this.padFov = fov
      this.padCamera.fov = fov
      this.padCamera.updateProjectionMatrix()
    }
  }

  updateLandingPadAnchor(position: THREE.Vector3): void {
    if (this.targetSiteWorldPosition.equals(position)) return
    this.padPositionTarget.sub(this.targetSiteWorldPosition).add(position)
    this.targetSiteWorldPosition.copy(position)
  }

  private recomputePadPositions(launchPadWorldPosition: THREE.Vector3, viewDirection?: THREE.Vector3): void {
    const standoff = (viewDirection?.clone().normalize()
      ?? padStandoffDirection(launchPadWorldPosition, this.targetSiteWorldPosition, LAUNCH_PAD_CLUSTER_DIRECTION))
      .multiplyScalar(PAD_STANDOFF)
      .setY(PAD_HEIGHT)
    this.padPositionLaunch.copy(launchPadWorldPosition).add(standoff)
    this.padPositionTarget.copy(this.targetSiteWorldPosition).add(standoff)
    this.showcaseDefaultAzimuth = Math.atan2(standoff.x, standoff.z)
    this.showcaseAzimuth = this.showcaseAzimuthTarget = this.showcaseDefaultAzimuth
  }

  resize(width: number, height: number): void {
    this.fullViewport.width = width
    this.fullViewport.height = height
    const portrait = height > width
    const splitWidth = portrait ? width : width / 2
    const splitHeight = portrait ? height / 2 : height
    this.leftViewport.width = this.rightViewport.width = splitWidth
    this.leftViewport.height = this.rightViewport.height = splitHeight
    this.leftViewport.y = portrait ? splitHeight : 0
    this.rightViewport.x = portrait ? 0 : splitWidth
    const fullAspect = width / height
    const activeAspect = this.mode === 'SPLIT' ? splitWidth / splitHeight : fullAspect

    this.chaseCamera.aspect = activeAspect
    this.padCamera.aspect = activeAspect
    this.entryCamera.aspect = fullAspect
    this.entryCamera.updateProjectionMatrix()
    this.onboardCamera.aspect = fullAspect
    this.orbitCamera.aspect = fullAspect
    this.showcaseCamera.aspect = fullAspect
    if (this.mode === 'SHOWCASE') {
      const targetOffsetPx = this.showcaseTargetViewOffsetPx(width)
      this.applyShowcaseViewOffset(width, height, targetOffsetPx)
    } else {
      this.clearShowcaseViewOffset()
    }
    this.transitionCamera.aspect = activeAspect
    this.towerCamera.aspect = fullAspect
    this.towerCamera.updateProjectionMatrix()

    this.chaseCamera.updateProjectionMatrix()
    this.onboardCamera.updateProjectionMatrix()
    this.padCamera.updateProjectionMatrix()
    this.orbitCamera.updateProjectionMatrix()
    this.showcaseCamera.updateProjectionMatrix()
    this.transitionCamera.updateProjectionMatrix()
    this.sizeView(this.twinPadView, this.fullViewport)
    this.sizeView(this.directorMain, this.fullViewport)
    this.sizeView(this.directorPip, computeDirectorPipViewport(width, height))
    this.layoutTriViews(this.lastMultiInput?.focusTarget ?? 'core')
    if (this.lastMultiInput && this.mode !== 'SHOWCASE') {
      this.updateMulti(0, this.lastMultiInput)
    } else if (this.lastCompanionInput && this.mode !== 'SHOWCASE') {
      this.updateCompanion(0, this.lastCompanionInput)
    } else {
      this.describeView(this.twinPadView, 'main', 'twin')
      this.describeView(this.directorMain, 'main', 'core')
    }
  }

  private layoutTriViews(focus: FocusTarget): void {
    const { width, height } = this.fullViewport
    const ports = computeTriSplitViewports(width, height, this.triLayout)
    const hero = focus === 'twin' ? 'core' : focus
    const ids = this.triLayout === 'hero-two' ? [hero, ...columnTargets.filter(id => id !== hero)] : columnTargets
    ids.forEach((id, index) => {
      const view = this.triSlots[index] = this.triViews[id]
      this.sizeView(view, ports[index])
      const role = index === 0 && this.triLayout === 'hero-two' ? 'tri-hero' : columnRoles[id]
      this.describeView(view, role, id)
    })
  }

  setTriSplitLayout(layout: TriSplitLayout): void {
    if (this.triLayout === layout) return
    this.triLayout = layout
    this.resize(this.fullViewport.width, this.fullViewport.height)
  }

  getTriSplitLayout(): TriSplitLayout { return this.triLayout }

  swapDirectorPip(): void {
    if (this.mode !== 'DIRECTOR' || this.views.DIRECTOR.length < 2) return
    const pip = this.directorPip.slotInfo
    if (pip?.companionTarget) {
      this.setDirectorCompanionMain(pip.companionTarget)
      return
    }
    this.directorManualPip = this.directorMain.slotInfo?.boosterId ?? null
    this.directorManualMain = pip?.boosterId ?? null
    if (this.lastMultiInput) this.updateMulti(0, this.lastMultiInput)
  }

  resetDirectorOverride(): void {
    this.setDirectorManualMain(null)
    this.setDirectorCompanionMain(null)
  }

  setDirectorCompanionMain(target: CompanionFocusTarget | null): void {
    this.directorCompanionMain = target
    if (this.mode === 'DIRECTOR' && this.lastCompanionInput) this.updateCompanion(0, this.lastCompanionInput)
  }

  setDirectorManualMain(target: FocusTarget | null): void {
    this.directorManualPip = null
    this.directorManualMain = target
    if (this.mode === 'DIRECTOR' && this.lastMultiInput) this.updateMulti(0, this.lastMultiInput)
  }

  private sizeView(view: ActiveCamera, viewport: Viewport): void {
    view.viewport = viewport
    const aspect = Math.max(1, viewport.width) / Math.max(1, viewport.height)
    if (view.camera.aspect !== aspect) {
      view.camera.aspect = aspect
      view.camera.updateProjectionMatrix()
    }
  }

  private keepAboveSurface(position: THREE.Vector3): boolean {
    const minY = (this.surfaceHeightAt?.(position.x, position.z) ?? -Infinity) + SURFACE_CLEARANCE_M
    if (position.y >= minY) return false
    position.y = minY
    return true
  }

  private sampleBandElevation(band: ShowcaseBand): number {
    const [min, max] = SHOWCASE_BANDS[band]
    return min + this.random() * (max - min)
  }

  private pickNextShowcaseBand(current: ShowcaseBand): ShowcaseBand {
    const r = this.random()
    if (current === 'high') return r < 0.75 ? 'low' : 'mid'
    if (current === 'low') return r < 0.75 ? 'high' : 'mid'
    return r < 0.5 ? 'high' : 'low'
  }

  private startShowcaseLeg(fromElevation: number, fromZoom: number, nextBand: ShowcaseBand): void {
    this.showcaseBand = nextBand
    this.showcaseLegFromElevation = fromElevation
    this.showcaseLegToElevation = this.sampleBandElevation(nextBand)
    this.showcaseLegFromZoom = fromZoom
    this.showcaseLegToZoom = 0.94 + this.random() * 0.14
    this.showcaseLegDurationS = 8 + this.random() * 5
    this.showcaseLegElapsedS = 0
  }

  private initShowcaseChoreography(): void {
    this.showcaseChoreographyInitialized = true
    this.showcaseManualZoom = 1
    this.showcaseElevationOffset = 0
    if (this.reducedMotion) {
      this.showcaseElevation = this.showcaseElevationTarget = SHOWCASE_ELEVATION
      this.showcaseZoom = 1
      return
    }
    const r = this.random()
    const startBand: ShowcaseBand = r < 0.55 ? 'high' : r < 0.8 ? 'low' : 'mid'
    const startElevation = this.sampleBandElevation(startBand)
    const startZoom = 0.96 + this.random() * 0.08
    const direction = this.random() < 0.5 ? 1 : -1
    this.showcaseYawRate = direction * SHOWCASE_YAW_RATE * (0.85 + this.random() * 0.35)
    this.showcaseAutoPhase = 0
    this.showcaseElevation = this.showcaseElevationTarget = startElevation
    this.showcaseZoom = startZoom
    this.startShowcaseLeg(startElevation, startZoom, this.pickNextShowcaseBand(startBand))
  }

  private clampShowcaseElevation(elevation: number): number {
    const narrow = this.fullViewport.width <= 820
    return THREE.MathUtils.clamp(elevation,
      narrow ? SHOWCASE_NARROW_MIN_ELEVATION : SHOWCASE_MIN_ELEVATION,
      narrow ? SHOWCASE_NARROW_MAX_ELEVATION : SHOWCASE_MAX_ELEVATION)
  }

  private showcaseTargetViewOffsetPx(width: number): number {
    if (width <= 820 || this.showcaseStage === 'prepare') return 0
    return Math.round(THREE.MathUtils.clamp(width * 0.25, 324, 372) * 0.45)
  }

  private applyShowcaseViewOffset(width: number, height: number, offsetPx: number): void {
    this.showcaseViewOffsetX = offsetPx
    if (offsetPx > 0.5 && width > 0 && height > 0) {
      this.showcaseCamera.setViewOffset(width, height, -offsetPx, 0, width, height)
    } else if (this.showcaseCamera.view?.enabled) {
      this.showcaseCamera.clearViewOffset()
    }
  }

  private clearShowcaseViewOffset(): void {
    this.showcaseViewOffsetX = 0
    if (this.showcaseCamera.view?.enabled) this.showcaseCamera.clearViewOffset()
  }

  private updateShowcase(dt: number, target: CameraTarget): void {
    if (!this.showcaseChoreographyInitialized) this.initShowcaseChoreography()

    const autoMotion = !this.reducedMotion && this.dragPointerId === null && this.activeTouchPointers.size < 2
    if (autoMotion) {
      const prevSweep = Math.sin(this.showcaseAutoPhase) * this.showcaseSweepRad
      this.showcaseAutoPhase += (this.showcaseYawRate / SHOWCASE_AUTO_SWEEP_MAX_RAD) * dt
      const drift = Math.sin(this.showcaseAutoPhase) * this.showcaseSweepRad - prevSweep
      this.showcaseAzimuthTarget += drift
      this.showcaseAzimuth = dampAngleShortestPath(this.showcaseAzimuth + drift, this.showcaseAzimuthTarget, dt, SHOWCASE_DAMPING_TAU)
      if (dt > 0) {
        let remaining = dt
        while (remaining > 0) {
          const left = this.showcaseLegDurationS - this.showcaseLegElapsedS
          if (remaining < left) {
            this.showcaseLegElapsedS += remaining
            remaining = 0
          } else {
            remaining -= left
            this.startShowcaseLeg(
              this.showcaseLegToElevation,
              this.showcaseLegToZoom,
              this.pickNextShowcaseBand(this.showcaseBand),
            )
          }
        }
      }
      const ease = smootherstep(this.showcaseLegElapsedS / this.showcaseLegDurationS)
      this.showcaseElevation = THREE.MathUtils.lerp(this.showcaseLegFromElevation, this.showcaseLegToElevation, ease)
      this.showcaseElevationTarget = this.showcaseElevation
      this.showcaseZoom = THREE.MathUtils.lerp(this.showcaseLegFromZoom, this.showcaseLegToZoom, ease)
    } else {
      this.showcaseAzimuth = dampAngleShortestPath(this.showcaseAzimuth, this.showcaseAzimuthTarget, dt, SHOWCASE_DAMPING_TAU)
      this.showcaseElevation = expDamp(this.showcaseElevation, this.showcaseElevationTarget, dt, SHOWCASE_DAMPING_TAU)
    }

    const camera = this.showcaseCamera
    const center = target.showcaseCenter ?? target.position
    const { width, height } = this.fullViewport
    const narrow = width <= 820
    const preparing = this.showcaseStage === 'prepare'
    const targetOffsetPx = this.showcaseTargetViewOffsetPx(width)
    const nextOffsetPx = !this.showcaseReady || this.reducedMotion ? targetOffsetPx
      : expDamp(this.showcaseViewOffsetX, targetOffsetPx, dt, SHOWCASE_DAMPING_TAU)
    this.applyShowcaseViewOffset(width, height, nextOffsetPx)
    const selectAim = narrow && height > width ? -0.28 : -0.04
    const targetAim = preparing ? 0 : selectAim
    this.showcaseAimOffset = !this.showcaseReady ? targetAim
      : expDamp(this.showcaseAimOffset ?? selectAim, targetAim, dt, SHOWCASE_DAMPING_TAU)
    const targetStageZoom = preparing ? 1.12 : 1
    this.showcaseStageZoom = !this.showcaseReady ? targetStageZoom
      : expDamp(this.showcaseStageZoom, targetStageZoom, dt, SHOWCASE_DAMPING_TAU)
    const frameScale = narrow
      ? Math.max(height <= 600 ? 2.45 : 2.1, 0.9 / camera.aspect)
      : 1.85 * Math.max(1, 680 / Math.max(height, 460))
    const distance = (target.showcaseSpanM ?? 70) * 1.7 * frameScale * (narrow ? 1 : this.showcaseZoom)
      * this.showcaseStageZoom * this.showcaseManualZoom
    const azimuth = this.showcaseAzimuth
    const elevation = this.clampShowcaseElevation(this.showcaseElevation + this.showcaseElevationOffset)
    const horizontal = distance * Math.cos(elevation)
    const offset = this.scratchOffset.set(horizontal * Math.sin(azimuth), distance * Math.sin(elevation), horizontal * Math.cos(azimuth))
    camera.position.copy(center).add(offset)
    this.keepAboveSurface(camera.position)

    const halfHeight = distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    const aim = this.scratchForward.copy(center)
    aim.y += halfHeight * this.showcaseAimOffset
    camera.lookAt(aim)
    updateNear(camera, distance)
    this.showcaseReady = true
  }

  private applyShake(camera: THREE.PerspectiveCamera, position: THREE.Vector3, includeLaunch: boolean): void {
    const launchStrength = includeLaunch ? this.shakeStrength : 0
    if (launchStrength < 1e-4 && this.impactShakeStrength === 0) return
    const distance = camera.position.distanceTo(position)
    const falloff = Math.max(0, 1 - distance / 420)
    const amplitude = 0.32 * launchStrength * falloff * falloff + 1.6 * this.impactShakeStrength / (1 + distance / 260)
    const phase = this.shakeTimeS * 2 * Math.PI
    camera.position.x += amplitude * Math.sin(phase * 3.1)
    camera.position.y += amplitude * 0.7 * Math.sin(phase * 4.3)
    camera.position.z += amplitude * 0.4 * Math.sin(phase * 2.7)
    this.keepAboveSurface(camera.position)
  }

  private describeView(view: ActiveCamera, role: ViewportSlotInfo['role'], id: FocusTarget | CompanionFocusTarget,
    position?: THREE.Vector3, altitude?: number, swappable = false): void {
    const { x, y, width, height } = view.viewport
    view.focusPosition = position
    view.focusAltitudeM = altitude
    const target = id === 'booster' || id === 'capsule' ? { companionTarget: id } : { boosterId: id }
    view.slotInfo = { role, ...target, left: x, top: this.fullViewport.height - y - height, width, height, swappable }
  }

  updateMulti(dt: number, input: MultiCameraUpdateInput): void {
    const { boosters, focusTarget, landingPadPositions: pads } = input
    const { sideLeft, sideRight } = boosters
    const previous = this.lastMultiInput
    this.lastMultiInput = input
    const twinAltitude = (sideLeft.altitude + sideRight.altitude) / 2
    const groupFor = (camera: THREE.PerspectiveCamera) => computeTwinGroupFraming(sideLeft.position, sideRight.position,
      sideLeft.velocity, sideRight.velocity, camera.fov, camera.aspect)

    const frameShot = (view: BroadcastView, shot: DirectorDecision['main'], role: ViewportSlotInfo['role']) => {
      const { camera } = view
      const id = shot.target
      const continuing = previous && input.simTimeS >= previous.simTimeS && view.slotInfo?.boosterId === id && shot.style === view.style
      const target = id === 'twin' ? sideLeft : boosters[id]
      const fov = shot.style === 'PAD' ? PAD_TELEPHOTO_FOV : 50
      // 竖屏双坪用同一机位保留横向覆盖，避免两侧着陆腿被画幅裁掉。
      let zoom = 1
      const pose = shot.style === 'TWIN_PAD' ? computeTwinPadCameraPose(pads.sideLeft, pads.sideRight, this.surfaceHeightAt) : null
      if (pose) {
        const coverage = 2 * pose.standoff * Math.tan(THREE.MathUtils.degToRad(fov / 2)) * camera.aspect
        zoom = Math.min(1, coverage / (pads.sideLeft.distanceTo(pads.sideRight) + 50))
      }
      if (camera.fov !== fov || camera.zoom !== zoom) {
        camera.zoom = zoom
        camera.fov = fov
        camera.updateProjectionMatrix()
      }
      const group = id === 'twin' ? groupFor(camera) : null
      const center = group?.center ?? target.position
      if (pose) {
        camera.position.copy(pose.position)
        // 高空跟住质心，接近着陆时将坪面纳入构图。
        const aim = pose.midpoint.lerp(center, THREE.MathUtils.lerp(0.7, 1, Math.min(1, center.distanceTo(pose.midpoint) / pose.standoff)))
        this.transitionToQuaternion.copy(camera.quaternion)
        camera.lookAt(aim)
        if (continuing) camera.quaternion.slerp(this.transitionToQuaternion, Math.exp(-dt / 0.12))
      } else if (shot.style === 'PAD' && id !== 'twin') {
        camera.position.copy(this.padPositionTarget).sub(this.targetSiteWorldPosition).add(pads[id])
        this.keepAboveSurface(camera.position)
        camera.lookAt(center)
      } else {
        const heading = computeChaseHeading(group?.velocity ?? target.velocity, continuing ? view.heading : 0)
        view.heading = continuing ? dampAngleShortestPath(view.heading, heading, dt, CHASE_HEADING_TAU) : heading
        const offset = chaseOrbitOffset(DEFAULT_CHASE_ORBIT, this.scratchOffset)
        offsetAtHeading(view.heading, offset, offset)
        if (group) offset.setLength(group.distance)
        camera.position.copy(center).add(offset)
        this.keepAboveSurface(camera.position)
        camera.lookAt(center)
      }
      updateNear(camera, camera.position.distanceTo(center))
      view.style = shot.style
      view.lightweight = role === 'pip' || (this.mode === 'TRI_SPLIT' && view !== this.views.TRI_SPLIT[0])
      this.describeView(view, role, id, center, group ? twinAltitude : target.altitude, role === 'pip')
    }

    if (this.mode === 'DIRECTOR') {
      const { main, pip } = selectDirectorShot({ ...input, manualMain: this.directorManualMain, manualPip: this.directorManualPip })
      // 窄屏只保留主画面；原三箭任务沿用单路跟拍。
      const compact = this.fullViewport.width < 768
      frameShot(this.directorMain, compact && !input.sideOffshore && !input.coreExpendable ? { target: main.target, style: 'CHASE' } : main, 'main')
      const views = this.views.DIRECTOR
      views.length = 1
      if (pip && !compact) {
        frameShot(this.directorPip, pip, 'pip')
        views.push(this.directorPip)
      } else this.directorPip.slotInfo = undefined
    } else if (this.mode === 'TWIN_PAD') {
      frameShot(this.twinPadView, { target: 'twin', style: 'TWIN_PAD' }, 'main')
    } else if (this.mode === 'TRI_SPLIT') {
      if (previous?.focusTarget !== focusTarget || !this.triSlots[0].slotInfo) this.layoutTriViews(focusTarget)
      for (const view of this.triSlots) {
        const { boosterId, role } = view.slotInfo!
        frameShot(view, { target: boosterId!, style: 'CHASE' }, role)
      }
    } else {
      const group = focusTarget === 'twin' ? groupFor(this.viewsForMode()[0].camera) : null
      const target = focusTarget === 'twin' ? sideLeft : boosters[focusTarget]
      const center = group?.center ?? target.position
      const pad = focusTarget === 'twin' ? this.scratchSide.copy(pads.sideLeft).lerp(pads.sideRight, 0.5) : pads[focusTarget]
      this.updateLandingPadAnchor(pad)
      this.update(dt, group ? { ...target, position: center, velocity: group.velocity } : target, group?.distance)
      for (const view of this.getActiveCameras()) {
        this.describeView(view, 'main', focusTarget, center, group ? twinAltitude : target.altitude)
      }
      return
    }

    if (this.transitionDurationS > 0) {
      const main = this.viewsForMode()[0]
      const id = main.slotInfo!.boosterId!
      this.update(dt, { ...boosters[id === 'twin' ? 'sideLeft' : id], position: main.focusPosition! })
      this.describeView(this.transitionView[0], 'main', id, main.focusPosition!, main.focusAltitudeM!)
    }
  }

  updateCompanion(dt: number, input: CompanionCameraUpdateInput): void {
    const previous = this.lastCompanionInput
    this.lastCompanionInput = input
    if (this.mode !== 'DIRECTOR') {
      const id = input.companionPhase === 'ATTACHED' ? 'booster' : input.focusTarget
      const target = input.targets[id]
      this.update(dt, target)
      for (const view of this.getActiveCameras()) {
        this.describeView(view, 'main', id, target.framingCenter ?? target.position, target.altitude)
      }
      return
    }

    const frameShot = (view: BroadcastView, shot: CompanionShot, role: 'main' | 'pip') => {
      const { camera } = view
      const target = input.targets[shot.target]
      const center = target.framingCenter ?? target.position
      const continuing = previous && input.simTimeS >= previous.simTimeS && view.slotInfo?.companionTarget === shot.target
      const fov = shot.style === 'PAD' ? PAD_TELEPHOTO_FOV : 50
      if (camera.fov !== fov || camera.zoom !== 1) {
        camera.fov = fov
        camera.zoom = 1
        camera.updateProjectionMatrix()
      }
      if (shot.style === 'PAD') {
        camera.position.copy(this.padPositionTarget)
      } else {
        const heading = computeChaseHeading(target.velocity, continuing ? view.heading : 0)
        view.heading = continuing ? dampAngleShortestPath(view.heading, heading, dt, CHASE_HEADING_TAU) : heading
        const halfAngle = Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * Math.min(1, camera.aspect))
        const distance = shot.target === 'capsule' ? Math.max(26, (target.framingRadius ?? 0) / Math.sin(halfAngle))
          : input.companionPhase === 'ATTACHED' ? 45 : 36
        const offset = chaseOrbitOffset(DEFAULT_CHASE_ORBIT, this.scratchOffset).setLength(distance)
        camera.position.copy(center).add(offsetAtHeading(view.heading, offset, offset))
      }
      this.keepAboveSurface(camera.position)
      camera.lookAt(center)
      updateNear(camera, camera.position.distanceTo(center))
      view.style = shot.style
      view.lightweight = role === 'pip'
      this.describeView(view, role, shot.target, center, target.altitude, role === 'pip')
    }

    const { main, pip } = selectCompanionDirectorShot({ ...input, manualMain: this.directorCompanionMain })
    frameShot(this.directorMain, main, 'main')
    const views = this.views.DIRECTOR
    views.length = 1
    if (pip && this.fullViewport.width >= 768) {
      frameShot(this.directorPip, pip, 'pip')
      views.push(this.directorPip)
    } else this.directorPip.slotInfo = undefined
    if (this.transitionDurationS > 0) {
      const target = input.targets[main.target]
      this.update(dt, target)
      this.describeView(this.transitionView[0], 'main', main.target, target.framingCenter ?? target.position, target.altitude)
    }
  }

  /** 每帧更新所有相机的姿态跟随，dt 单位秒。 */
  update(dt: number, target: CameraTarget, groupDistance = 0): void {
    const framingCenter = target.framingCenter ?? target.position
    const launchThrust = this.shakeEnabled && !this.reducedMotion ? target.launchThrust ?? 0 : 0
    this.shakeStrength = expDamp(this.shakeStrength, THREE.MathUtils.clamp((launchThrust - 0.45) / 0.55, 0, 1), dt, 0.12)
    if (this.impactShakeStrength > 0) {
      this.impactShakeStrength *= Math.exp(-dt / 0.22)
      if (this.impactShakeStrength < 1e-4) this.clearImpactShake()
    }
    this.shakeTimeS += dt

    // CHASE：位置刚性挂在箭体上（不阻尼世界坐标，避免追高速目标出现稳态滞后
    // ——旧实现的缺陷，见 CHASE_POSITION_TAU 注释），阻尼加在“偏移向量”上，
    // 用来平滑航向变化与拖拽/滚轮的跳变。瞄准点在箭体当前位置上叠加阻尼后的速度前瞻。
    if (!this.chaseHeadingInitialized) {
      const nose = this.scratchForward.copy(WORLD_UP).applyQuaternion(target.quaternion)
      this.chaseHeadingTarget = Math.atan2(nose.x, -nose.z)
      this.chaseHeading = this.chaseHeadingTarget
      this.chaseHeadingInitialized = true
    }
    // 航向分「目标值」与「平滑值」两个量：目标值直接由速度矢量算（低速时粘滞
    // 保持不变），平滑值沿最短角路径向它收敛。翻转必须在**角度**上做，不能靠
    // 下面那个笛卡尔阻尼代劳，否则 180° 反向时相机会走弦线冲向箭体（见
    // dampAngleShortestPath 注释里的实测数字）。
    this.chaseHeadingTarget = computeChaseHeading(target.velocity, this.chaseHeadingTarget)
    this.chaseHeading = dampAngleShortestPath(this.chaseHeading, this.chaseHeadingTarget, dt, CHASE_HEADING_TAU)
    const desiredOffset = chaseOrbitOffset(this.chaseOrbit, this.scratchOffset)
    offsetAtHeading(this.chaseHeading, desiredOffset, desiredOffset)
    if (!this.chaseOffsetInitialized) {
      this.chaseOffset.copy(desiredOffset)
      this.chaseOffsetInitialized = true
    } else {
      expDampVec3(this.chaseOffset, desiredOffset, dt, CHASE_POSITION_TAU)
    }
    const offset = this.scratchOffset.copy(this.chaseOffset)
    if (groupDistance > offset.length()) offset.setLength(groupDistance)
    this.chaseCamera.position.copy(framingCenter).add(offset)
    this.keepAboveSurface(this.chaseCamera.position)
    const chaseDistance = offset.length()
    this.scratchSide.copy(target.velocity).multiplyScalar(0.06).clampLength(0, Math.min(18, 0.12 * chaseDistance))
    expDampVec3(this.chaseLookAhead, this.scratchSide, dt, CHASE_LOOK_AHEAD_TAU)
    this.chaseCamera.lookAt(this.scratchForward.copy(framingCenter).add(this.chaseLookAhead))
    this.applyShake(this.chaseCamera, target.position, true)
    updateNear(this.chaseCamera, chaseDistance)

    // ENTRY：沿当地水平速度侧后方观察，up 随地球曲面转动。
    const entryUp = this.entryCamera.up.copy(target.localUp ?? WORLD_UP).normalize()
    const entryForward = this.scratchForward.copy(target.velocity).addScaledVector(entryUp, -target.velocity.dot(entryUp))
    if (entryForward.lengthSq() < 1e-8) {
      entryForward.set(0, 1, 0).applyQuaternion(target.quaternion)
      entryForward.addScaledVector(entryUp, -entryForward.dot(entryUp))
    }
    if (entryForward.lengthSq() < 1e-8) {
      if (Math.abs(entryUp.z) < 0.9) entryForward.set(0, 0, -1)
      else entryForward.set(1, 0, 0)
      entryForward.addScaledVector(entryUp, -entryForward.dot(entryUp))
    }
    entryForward.normalize()
    const entrySide = this.scratchSide.crossVectors(entryForward, entryUp).normalize()
    chaseOrbitOffset(this.entryOrbit, this.scratchOffset)
    expDampVec3(this.entryOffset, this.scratchOffset, dt, CHASE_POSITION_TAU)
    this.entryCamera.position.copy(target.position)
      .addScaledVector(entryForward, -this.entryOffset.z)
      .addScaledVector(entrySide, this.entryOffset.x)
      .addScaledVector(entryUp, this.entryOffset.y)
    this.keepAboveSurface(this.entryCamera.position)
    this.entryCamera.lookAt(target.position)
    this.applyShake(this.entryCamera, target.position, false)
    updateNear(this.entryCamera, this.entryOffset.length())

    // ONBOARD：箭顶外侧回望箭尾（见 rocket.ts getOnboardCameraOffset/Aim 注释），
    // 默认观察方向由“瞄准点 - 安装点”算出，onboardYaw/onboardPitch 叠加在其
    // 基础上，可拖拽转头。up 向量必须每帧用 onboardUpVector() 重算——直接照抄
    // 机头轴在 forward 与机头轴接近平行时会退化（见该函数注释）。
    const mountOffset = this.scratchOffset.copy(target.onboardLocalOffset).applyQuaternion(target.quaternion)
    if (groupDistance && this.mode === 'ONBOARD') mountOffset.setLength(groupDistance)
    this.onboardCamera.position.copy(target.position).add(mountOffset)
    this.keepAboveSurface(this.onboardCamera.position)
    const onboardForward = this.scratchForward.subVectors(target.onboardLocalAim, target.onboardLocalOffset)
    const aimDistance = onboardForward.length()
    onboardLookDirection(
      onboardForward.multiplyScalar(1 / (aimDistance || 1)),
      ONBOARD_UP_LOCAL,
      this.onboardYaw,
      this.onboardPitch,
      onboardForward,
      this.scratchSide,
    )
    onboardUpVector(ONBOARD_UP_LOCAL, onboardForward, this.onboardCamera.up).applyQuaternion(target.quaternion)
    this.onboardCamera.lookAt(onboardForward.applyQuaternion(target.quaternion).add(this.onboardCamera.position))
    updateNear(this.onboardCamera, groupDistance || aimDistance)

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
    if (groupDistance) {
      // SPLIT 的地面半屏使用长焦，按其实际视角重新计算安全退距。
      const distance = groupDistance * Math.tan(THREE.MathUtils.degToRad(this.viewsForMode()[0].camera.fov / 2))
        / Math.tan(THREE.MathUtils.degToRad(this.padCamera.fov / 2))
      const fromCenter = this.scratchOffset.subVectors(this.padCamera.position, framingCenter)
      if (fromCenter.length() < distance) {
        const horizontal = Math.sqrt(distance ** 2 - fromCenter.y ** 2)
        fromCenter.y = 0
        if (!fromCenter.lengthSq()) fromCenter.x = 1
        fromCenter.setLength(horizontal)
        this.padCamera.position.x = framingCenter.x + fromCenter.x
        this.padCamera.position.z = framingCenter.z + fromCenter.z
      }
    }
    this.keepAboveSurface(this.padCamera.position)
    this.padCamera.lookAt(framingCenter)
    this.applyShake(this.padCamera, target.position, this.mode !== 'TOWER')
    if (this.towerPosition) {
      this.towerCamera.position.copy(this.towerPosition)
      this.keepAboveSurface(this.towerCamera.position)
      this.towerCamera.lookAt(this.towerAim ?? target.position)
      this.applyShake(this.towerCamera, target.position, false)
    }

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
    // 在对数尺度上阻尼滚轮目标，近景和远景的距离变化保持相同的比例手感。
    this.orbitLogDistance = expDamp(this.orbitLogDistance, this.orbitLogDistanceTarget, dt, ORBIT_ZOOM_TAU)
    const orbitDistance = Math.max(groupDistance, Math.exp(this.orbitLogDistance))
    const orbitOffset = this.scratchOffset.subVectors(this.orbitCamera.position, this.controls.target).setLength(orbitDistance)
    if (!this.orbitTargetInitialized) {
      this.orbitTarget.copy(target.position)
      this.orbitTargetInitialized = true
    } else {
      expDampVec3(this.orbitTarget, target.position, dt, ORBIT_TARGET_TAU)
      // 把阻尼滞后限制为观察距离的一小部分，高速段在近距环绕时箭体也留在画面内。
      const lag = this.scratchForward.subVectors(this.orbitTarget, target.position)
      const maxLag = orbitDistance * 0.15 * Math.min(1, this.orbitCamera.aspect)
      if (lag.lengthSq() > maxLag * maxLag) this.orbitTarget.copy(target.position).add(lag.setLength(maxLag))
    }
    this.controls.target.copy(this.orbitTarget)
    this.orbitCamera.position.copy(this.controls.target).add(orbitOffset)
    this.controls.dampingFactor = dampedSlerpFactor(dt, ORBIT_TARGET_TAU)
    this.controls.update(dt)
    if (this.keepAboveSurface(this.orbitCamera.position)) this.orbitCamera.lookAt(this.controls.target)
    updateNear(this.orbitCamera, this.orbitCamera.position.distanceTo(this.orbitTarget))

    if (this.mode === 'SHOWCASE') {
      this.updateShowcase(dt, target)
    } else if (this.transitionDurationS > 0) {
      const destination = this.viewsForMode()[0].camera
      this.transitionElapsedS = Math.min(this.transitionDurationS, this.transitionElapsedS + dt)
      const progress = this.transitionElapsedS / this.transitionDurationS
      const t = progress * progress * (3 - 2 * progress)
      const camera = this.transitionCamera
      if (this.transitionGlobeCenterY !== undefined) {
        // 星舰由塔旁切到 EI，沿地球外侧抬升转场，避免横穿地表。
        const center = this.scratchSide.set(0, this.transitionGlobeCenterY, 0)
        const from = this.scratchOffset.subVectors(this.transitionFromPosition, center)
        const to = this.scratchForward.subVectors(destination.position, center)
        const sweep = t * (1 - t)
        const radius = THREE.MathUtils.lerp(from.length(), to.length(), t) + this.transitionFromPosition.distanceTo(destination.position) * sweep
        camera.position.copy(from.normalize()).lerp(to.normalize(), t).setLength(radius).add(center)
        camera.lookAt(center)
        this.transitionToQuaternion.copy(this.transitionFromQuaternion).slerp(destination.quaternion, t)
        camera.quaternion.slerp(this.transitionToQuaternion, 1 - 4 * sweep)
      } else {
        // 围绕箭体插值方位与距离，保留拖到对侧时的避让。
        const from = this.scratchOffset.subVectors(this.transitionFromPosition, target.position)
        const to = this.scratchForward.subVectors(destination.position, target.position)
        const fromAzimuth = Math.atan2(from.x, from.z)
        const yawDelta = Math.atan2(to.x, to.z) - fromAzimuth - this.transitionYaw
        this.transitionYaw += Math.atan2(Math.sin(yawDelta), Math.cos(yawDelta))
        const azimuth = fromAzimuth + this.transitionYaw * t
        const radius = THREE.MathUtils.lerp(Math.hypot(from.x, from.z), Math.hypot(to.x, to.z), t)
        camera.position.set(Math.sin(azimuth) * radius, THREE.MathUtils.lerp(from.y, to.y, t), Math.cos(azimuth) * radius)
          .add(target.position)
        this.transitionToQuaternion.setFromAxisAngle(WORLD_UP, this.transitionYaw * (t - 1)).multiply(destination.quaternion)
        camera.quaternion.setFromAxisAngle(WORLD_UP, this.transitionYaw * t).multiply(this.transitionFromQuaternion)
          .slerp(this.transitionToQuaternion, t)
      }
      this.keepAboveSurface(camera.position)
      camera.fov = THREE.MathUtils.lerp(this.transitionFromFov, destination.fov, t)
      camera.near = THREE.MathUtils.lerp(this.transitionFromNear, destination.near, t)
      camera.updateProjectionMatrix()
      if (progress === 1) this.transitionDurationS = 0
    }
  }

  private viewsForMode(): ActiveCamera[] {
    return this.views[this.mode === 'TOWER' && !this.towerPosition ? 'PAD' : this.mode]
  }

  getActiveCameras(): ActiveCamera[] {
    if (this.mode !== 'SHOWCASE' && this.transitionDurationS > 0) {
      return this.mode === 'SPLIT' ? this.splitTransitionView : this.transitionView
    }
    return this.viewsForMode()
  }

  dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
    this.domElement.removeEventListener('pointermove', this.onPointerMove)
    this.domElement.removeEventListener('pointerup', this.onPointerUp)
    this.domElement.removeEventListener('pointercancel', this.onPointerInterrupted)
    this.domElement.removeEventListener('lostpointercapture', this.onPointerInterrupted)
    this.domElement.removeEventListener('wheel', this.onWheel)
    this.domElement.removeEventListener('dblclick', this.onDoubleClick)
    this.domElement.removeEventListener('contextmenu', this.onContextMenu)
    this.resetPointerGesture()
    this.controls.dispose()
  }
}
