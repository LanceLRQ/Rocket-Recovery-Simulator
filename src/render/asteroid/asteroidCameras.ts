import * as THREE from 'three'
import { HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import { getHo3Terrain } from '@/core/asteroid/polyhedronTerrain'
import type { Ho3RehearsalFrame } from '@/core/asteroid/ho3Rehearsal'
import { Q, V } from '@/core/math'
import type { Quat } from '@/types'
import { TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import type { ActiveCamera } from '../cameras'
import { aciQuatToThree, aciToThreeVec3, threeToAciVec3 } from './coords'
import type { ProbeCameraPose, Tianwen2Model } from './tianwen2Model'

export type AsteroidCameraMode = 'ASTEROID_CHASE' | 'ASTEROID_FIXED' | 'NAV_CAMERA'
  | 'SAMPLER_CAM' | 'SELFIE_CAM' | 'ASTEROID_SPLIT'

type CameraMounts = Pick<Tianwen2Model, 'object' | 'getNavCameraPose' | 'getSamplerCameraPose' | 'getSelfieCameraPose'>

function cameraView(fov: number): ActiveCamera {
  return { camera: new THREE.PerspectiveCamera(fov, 1, 0.018, 20000), viewport: { x: 0, y: 0, width: 1, height: 1 } }
}

const fullFov = 46
const samplerFov = 52
const navFov = HO3_PHYSICAL.navCameraFovRad * 180 / Math.PI

export function getRehearsalCameraPose(frame: Ho3RehearsalFrame): ProbeCameraPose {
  const camera = Q.normalize(frame.cameraQBody), asteroid = Q.normalize(frame.asteroidQ)
  // 逆旋转相机 +Z / −Y 等价于读取旋转矩阵第 3 行和第 2 行的负向。
  const forward = Q.rotateInverse(camera, V.create(0, 0, 1))
  const up = Q.rotateInverse(camera, V.create(0, -1, 0))
  const position = aciToThreeVec3(Q.rotate(asteroid, frame.probeBody))
  return { position, target: aciToThreeVec3(Q.rotate(asteroid, forward)).add(position), up: aciToThreeVec3(Q.rotate(asteroid, up)) }
}

export class AsteroidCameraRig {
  private readonly main = cameraView(fullFov)
  private readonly sampler = cameraView(samplerFov)
  private readonly single = [this.main]
  private readonly split = [this.main, this.sampler]
  private mode: AsteroidCameraMode = 'ASTEROID_CHASE'
  private showcase = false
  private showcaseTime = 0
  private width = 1
  private height = 1
  private pointer: { id: number, x: number, y: number } | null = null

  // 各自保存 ACI / 固连系初始观察方向；翻滚不会改变惯性系观察角。
  private readonly chase = { azimuth: 0, elevation: 0, distance: 23, initialized: false }
  private readonly fixed = { ...this.chase }
  private readonly bodyRotation = new THREE.Quaternion()
  private readonly inverseBody = new THREE.Quaternion()
  private readonly focus = new THREE.Vector3()
  private readonly offset = new THREE.Vector3()
  private readonly bodyPosition = new THREE.Vector3()
  private readonly bodyDirection = new THREE.Vector3()

  constructor(private readonly model: CameraMounts, private readonly element?: HTMLElement) {
    element?.addEventListener('pointerdown', this.pointerDown)
    element?.addEventListener('pointermove', this.pointerMove)
    element?.addEventListener('pointerup', this.pointerEnd)
    element?.addEventListener('pointercancel', this.pointerEnd)
    element?.addEventListener('lostpointercapture', this.pointerEnd)
    element?.addEventListener('wheel', this.wheel, { passive: false })
  }

  private get canOrbit(): boolean {
    return !this.showcase && (this.mode === 'ASTEROID_CHASE' || this.mode === 'ASTEROID_FIXED' || this.mode === 'ASTEROID_SPLIT')
  }

  private readonly pointerDown = (event: PointerEvent) => {
    if (!this.canOrbit || event.button !== 0 || this.pointer) return
    this.pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
    this.element?.setPointerCapture(event.pointerId)
  }

  private readonly pointerMove = (event: PointerEvent) => {
    if (this.pointer?.id !== event.pointerId) return
    const scale = 2 * Math.PI / Math.max(1, this.main.viewport.height)
    this.applyViewInput((event.clientX - this.pointer.x) * scale, (event.clientY - this.pointer.y) * scale, 0)
    this.pointer.x = event.clientX
    this.pointer.y = event.clientY
  }

  private readonly pointerEnd = (event: PointerEvent) => {
    if (this.pointer?.id !== event.pointerId) return
    this.pointer = null
    if (this.element?.hasPointerCapture(event.pointerId)) this.element.releasePointerCapture(event.pointerId)
  }

  private readonly wheel = (event: WheelEvent) => {
    if (!this.canOrbit) return
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1
    this.applyViewInput(0, 0, THREE.MathUtils.clamp(event.deltaY * unit, -160, 160) * 0.0035)
  }

  /** 与地球机位一致，输入单位是弧度、弧度、对数距离增量。 */
  applyViewInput(yaw: number, pitch: number, zoom: number): void {
    if (!this.canOrbit) return
    const orbit = this.mode === 'ASTEROID_FIXED' ? this.fixed : this.chase
    orbit.azimuth -= yaw
    orbit.elevation = THREE.MathUtils.clamp(orbit.elevation + pitch, -1.54, 1.54)
    orbit.distance = THREE.MathUtils.clamp(orbit.distance * Math.exp(zoom), 3.5, 600)
  }

  resetView(): void {
    for (const orbit of [this.chase, this.fixed]) {
      orbit.initialized = false
      orbit.azimuth = orbit.elevation = 0
      orbit.distance = 23
    }
    this.showcaseTime = 0
  }

  setCameraMode(mode: AsteroidCameraMode): void {
    this.mode = mode
    this.showcase = false
    this.resize(this.width, this.height)
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    const main = this.main.viewport
    Object.assign(main, { x: 0, y: 0, width: this.width, height: this.height })
    if (!this.showcase && this.mode === 'ASTEROID_SPLIT') {
      const sub = this.sampler.viewport
      Object.assign(sub, main)
      if (width >= height) {
        main.width = Math.floor(this.width / 2)
        sub.x = main.width
        sub.width -= main.width
      } else {
        sub.height = Math.floor(this.height / 2)
        main.y = sub.height
        main.height -= sub.height
      }
    }
    const fov = { NAV_CAMERA: navFov, SAMPLER_CAM: samplerFov, SELFIE_CAM: 65 } as const
    const mode = this.mode
    this.main.camera.fov = !this.showcase && (mode === 'NAV_CAMERA' || mode === 'SAMPLER_CAM' || mode === 'SELFIE_CAM')
      ? fov[mode] : fullFov
    for (const { camera, viewport } of this.getActiveCameras()) {
      camera.aspect = Math.max(1, viewport.width) / Math.max(1, viewport.height)
      camera.updateProjectionMatrix()
    }
  }

  getActiveCameras(): ActiveCamera[] {
    return !this.showcase && this.mode === 'ASTEROID_SPLIT' ? this.split : this.single
  }

  private pointAtMount(camera: THREE.PerspectiveCamera, pose: ReturnType<CameraMounts['getNavCameraPose']>): void {
    camera.position.copy(pose.position)
    camera.up.copy(pose.up)
    camera.lookAt(pose.target)
    camera.updateMatrixWorld()
  }

  update(asteroidQ: Quat): void {
    if (this.showcase) this.setCameraMode(this.mode)
    const camera = this.main.camera
    switch (this.mode) {
      case 'NAV_CAMERA': return this.pointAtMount(camera, this.model.getNavCameraPose())
      case 'SAMPLER_CAM': return this.pointAtMount(camera, this.model.getSamplerCameraPose())
      case 'SELFIE_CAM': return this.pointAtMount(camera, this.model.getSelfieCameraPose())
      case 'ASTEROID_SPLIT': this.pointAtMount(this.sampler.camera, this.model.getSamplerCameraPose())
    }

    this.model.object.getWorldPosition(this.focus)
    aciQuatToThree(asteroidQ, this.bodyRotation)
    this.inverseBody.copy(this.bodyRotation).invert()
    const fixed = this.mode === 'ASTEROID_FIXED'
    const orbit = fixed ? this.fixed : this.chase
    if (!orbit.initialized) {
      this.offset.copy(this.focus).normalize()
      if (fixed) this.offset.applyQuaternion(this.inverseBody)
      orbit.azimuth += Math.atan2(this.offset.x, this.offset.z) + 0.42
      orbit.elevation = THREE.MathUtils.clamp(orbit.elevation + Math.asin(THREE.MathUtils.clamp(this.offset.y, -1, 1)) - 0.16, -1.54, 1.54)
      orbit.initialized = true
    }
    this.offset.setFromSphericalCoords(orbit.distance, Math.PI / 2 - orbit.elevation, orbit.azimuth)
    camera.up.set(0, 1, 0)
    if (fixed) {
      this.offset.applyQuaternion(this.bodyRotation)
      camera.up.applyQuaternion(this.bodyRotation)
    }
    // 相机沿原视线停在第一个岩面之前；离开遮挡后自然恢复用户的轨道半径。
    this.bodyPosition.copy(this.focus).applyQuaternion(this.inverseBody)
    this.bodyDirection.copy(this.offset).normalize().applyQuaternion(this.inverseBody)
    const margin = 2 * camera.near
    const hit = getHo3Terrain().raycast(threeToAciVec3(this.bodyPosition), threeToAciVec3(this.bodyDirection), orbit.distance + margin)
    if (hit) this.offset.setLength(Math.max(hit.distance / 2, hit.distance - margin))
    camera.position.copy(this.focus).add(this.offset)
    camera.lookAt(this.focus)
    camera.updateMatrixWorld()
  }

  updateShowcase(wallDt: number): void {
    if (!this.showcase) {
      this.showcase = true
      this.resize(this.width, this.height)
    }
    this.showcaseTime += wallDt
    this.model.object.getWorldPosition(this.focus)
    const camera = this.main.camera
    // 竖屏卡片的水平视场更窄，留出完整翼展，并让小行星留在背后的视锥中。
    // 宽屏下略拉远并将构图中心微向左移，避免左侧大厅档案卡遮挡太阳翼，同时给小行星右缘留白。
    const aspect = Math.min(1, camera.aspect)
    const wide = camera.aspect > 1.05
    const distance = Math.max(wide ? 26 : 20, 0.56 * TIANWEN2_SPEC.solarArraySpanM / (aspect * Math.tan(fullFov * Math.PI / 360)))
    const azimuth = (wide ? 0.30 : 0.38) * aspect + 0.10 * Math.sin(this.showcaseTime * 0.16) * aspect
    this.offset.setFromSphericalCoords(distance, Math.PI / 2 - 0.20, azimuth)
    camera.position.copy(this.focus).add(this.offset)
    camera.up.set(0, 1, 0)
    if (wide) {
      // 沿视图左向微偏观察目标，使航天器与小行星整体落于大厅右侧开阔画幅。
      this.focus.x -= 4.2
      this.focus.y -= 0.4
    }
    camera.lookAt(this.focus)
    camera.updateMatrixWorld()
  }

  dispose(): void {
    this.element?.removeEventListener('pointerdown', this.pointerDown)
    this.element?.removeEventListener('pointermove', this.pointerMove)
    this.element?.removeEventListener('pointerup', this.pointerEnd)
    this.element?.removeEventListener('pointercancel', this.pointerEnd)
    this.element?.removeEventListener('lostpointercapture', this.pointerEnd)
    this.element?.removeEventListener('wheel', this.wheel)
    if (this.pointer && this.element?.hasPointerCapture(this.pointer.id)) this.element.releasePointerCapture(this.pointer.id)
    this.pointer = null
  }
}
