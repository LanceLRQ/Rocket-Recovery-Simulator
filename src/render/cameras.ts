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
// 相机行为参数
// ============================================================

/** 跟随偏移，定义在“箭体朝北（heading = 0）”时的参考系：+Y 上方，+Z 箭体后方。 */
const CHASE_OFFSET_AT_HEADING_ZERO = new THREE.Vector3(25, 40, 100)
const CHASE_POSITION_TAU = 0.35
const CHASE_LOOKAT_TAU = 0.2

const PAD_HEIGHT = 8
const PAD_TELEPHOTO_FOV = 18

const NEAR_DEFAULT = 0.1
const FAR_DEFAULT = 5_000_000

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

  private readonly chasePosition = new THREE.Vector3(0, 40, 120)
  private readonly chaseLookAt = new THREE.Vector3()
  private readonly padPosition: THREE.Vector3

  private width = 1
  private height = 1

  constructor(domElement: HTMLElement, padWorldPosition: THREE.Vector3) {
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
  }

  setMode(mode: CameraMode): void {
    this.mode = mode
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
    // CHASE：跟随箭体当前航向的后上方固定偏移 + 阻尼平滑
    const offset = headingRelativeOffset(target.quaternion, CHASE_OFFSET_AT_HEADING_ZERO)
    const desiredChasePos = target.position.clone().add(offset)
    expDampVec3(this.chasePosition, desiredChasePos, dt, CHASE_POSITION_TAU)
    expDampVec3(this.chaseLookAt, target.position, dt, CHASE_LOOKAT_TAU)
    this.chaseCamera.position.copy(this.chasePosition)
    this.chaseCamera.up.set(0, 1, 0)
    this.chaseCamera.lookAt(this.chaseLookAt)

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

    // ORBIT：用户控制，仅推进阻尼积分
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
    this.controls.dispose()
  }
}
