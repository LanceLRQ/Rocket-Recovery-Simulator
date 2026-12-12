import * as THREE from 'three'
import { MOON_BODY } from '@/core/bodies'
import { isOrbitalLunarProfile, type LunarRenderFrame } from '@/core/lunar/types'
import type { TerrainField } from '@/core/terrain'
import type { Viewport } from '../cameras'
import type { Change4Model } from './change4Model'
import { LUNAR_HDA_LAYER, LUNAR_OPTICAL_VOLUME_LAYER } from './hdaVisualizer'
import { horizonHeight, LUNAR_HORIZON_EDGE_M } from './lunarSurface'

export type LunarCameraMode = 'FOLLOW' | 'LCAM' | 'HEATMAP' | 'SURFACE' | 'ORBIT' | 'SPLIT'
type SingleMode = Exclude<LunarCameraMode, 'SPLIT'>
type View = { camera: THREE.PerspectiveCamera | THREE.OrthographicCamera; viewport: Viewport; mode: SingleMode }

function perspective(fov: number, showHda = true) {
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.04, 3400)
  if (showHda) {
    camera.layers.enable(LUNAR_HDA_LAYER)
    camera.layers.enable(LUNAR_OPTICAL_VOLUME_LAYER)
  }
  return camera
}

export class LunarCameraRig {
  private readonly follow = perspective(43)
  private readonly lcam = perspective(56, false)
  private readonly surface = perspective(39, false)
  private readonly orbit = perspective(43)
  private readonly heatmap = new THREE.OrthographicCamera(-32, 32, 32, -32, 0.1, 300)
  private readonly listeners = new AbortController()
  private pointer?: { id: number; x: number; y: number }
  private readonly offsets = {
    FOLLOW: { yaw: 0, pitch: 0, zoom: 1 },
    SURFACE: { yaw: 0, pitch: 0, zoom: 1 },
    ORBIT: { yaw: 0, pitch: 0, zoom: 1 },
  }
  private readonly target = new THREE.Vector3()
  private readonly radialUp = new THREE.Vector3()
  private readonly highFollow = new THREE.Vector3()
  private readonly lcamLook = new THREE.Vector3()
  private readonly cameras = {
    FOLLOW: this.follow, LCAM: this.lcam, HEATMAP: this.heatmap, SURFACE: this.surface, ORBIT: this.orbit,
  }
  private readonly full: Viewport = { x: 0, y: 0, width: 1, height: 1 }
  private readonly left: Viewport = { ...this.full }
  private readonly right: Viewport = { ...this.full }
  private readonly single: View[] = [{ camera: this.follow, viewport: this.full, mode: 'FOLLOW' }]
  private readonly split: View[] = [
    { camera: this.follow, viewport: this.left, mode: 'FOLLOW' },
    { camera: this.lcam, viewport: this.right, mode: 'LCAM' },
  ]
  private mode: LunarCameraMode = 'FOLLOW'

  constructor(private readonly model: Pick<Change4Model, 'getLandingCameraPose'>, private readonly element?: HTMLElement) {
    this.heatmap.up.set(0, 0, -1)
    this.heatmap.layers.enable(LUNAR_HDA_LAYER)
    if (!element) return
    const { signal } = this.listeners
    element.addEventListener('pointerdown', event => {
      if (event.button !== 0 || this.pointer || !this.acceptsInput(event)) return
      this.pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
      element.setPointerCapture(event.pointerId)
    }, { signal })
    element.addEventListener('pointermove', event => {
      const drag = this.pointer, offset = this.offset
      if (!drag || drag.id !== event.pointerId || !offset) return
      const scale = 2 * Math.PI / this.getActiveCameras()[0].viewport.height
      offset.yaw -= (event.clientX - drag.x) * scale
      offset.pitch += (event.clientY - drag.y) * scale
      drag.x = event.clientX
      drag.y = event.clientY
    }, { signal })
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      element.addEventListener(type, event => {
        if (event.pointerId === this.pointer?.id) this.endDrag()
      }, { signal })
    }
    element.addEventListener('wheel', event => {
      const offset = this.offset
      if (!offset || !this.acceptsInput(event)) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.full.height : 1
      offset.zoom *= Math.exp(THREE.MathUtils.clamp(event.deltaY * unit, -160, 160) * .0035)
    }, { signal, passive: false })
  }

  private get offset() {
    if (this.mode === 'LCAM' || this.mode === 'HEATMAP') return
    return this.offsets[this.mode === 'SPLIT' ? 'FOLLOW' : this.mode]
  }

  private acceptsInput(event: MouseEvent): boolean {
    if (this.mode !== 'SPLIT') return !!this.offset
    const rect = this.element!.getBoundingClientRect()
    return event.clientX - rect.left < (rect.width || this.full.width) * this.left.width / this.full.width
      && event.clientY - rect.top < (rect.height || this.full.height) * this.left.height / this.full.height
  }

  private endDrag(): void {
    const drag = this.pointer
    this.pointer = undefined
    if (drag && this.element?.hasPointerCapture(drag.id)) this.element.releasePointerCapture(drag.id)
  }

  setMode(mode: LunarCameraMode): void {
    this.endDrag()
    this.mode = mode
    if (mode !== 'SPLIT') {
      this.single[0].camera = this.cameras[mode]
      this.single[0].mode = mode
    }
    this.resize(this.full.width, this.full.height)
  }

  resize(width: number, height: number): void {
    width = Math.max(1, width)
    height = Math.max(1, height)
    Object.assign(this.full, { width, height })
    if (width >= height) {
      const leftWidth = Math.floor(width / 2)
      Object.assign(this.left, { x: 0, y: 0, width: leftWidth, height })
      Object.assign(this.right, { x: leftWidth, y: 0, width: width - leftWidth, height })
    } else {
      const bottomHeight = Math.floor(height / 2)
      Object.assign(this.left, { x: 0, y: bottomHeight, width, height: height - bottomHeight })
      Object.assign(this.right, { x: 0, y: 0, width, height: bottomHeight })
    }
    for (const { camera, viewport } of this.getActiveCameras()) {
      if (!(camera instanceof THREE.PerspectiveCamera)) continue
      camera.aspect = Math.max(1, viewport.width) / Math.max(1, viewport.height)
      camera.updateProjectionMatrix()
    }
  }

  getActiveCameras(): readonly View[] {
    return this.mode === 'SPLIT' && this.left.width > 0 && this.right.height > 0 ? this.split : this.single
  }

  update(frame: LunarRenderFrame, terrain: Pick<TerrainField, 'heightAt'>, anchor = new THREE.Vector3()): void {
    const { x, y, z } = frame.position
    const radius = MOON_BODY.equatorialRadius
    const fullDescent = isOrbitalLunarProfile(frame.profile)
    const altitude = Math.max(0, fullDescent ? frame.sphericalAltitudeM ?? frame.altitudeM : frame.altitudeM)
    const high = fullDescent ? THREE.MathUtils.smoothstep(altitude, 200, 1000) : 0
    const orbital = THREE.MathUtils.smoothstep(altitude, 6000, 15000)
    const near = 0.04 + 0.46 * high + 0.7 * orbital
    const far = fullDescent ? Math.max(3400, 3 * Math.sqrt(altitude * (2 * radius + altitude)), 6_000_000 * orbital) : 3400
    const globe = this.mode === 'ORBIT' && fullDescent && altitude > 6000
    let focusHeight = altitude
    this.target.set(x, z + 0.42, -y).sub(anchor)
    this.radialUp.set(x, z + radius, -y).normalize()
    if (this.mode === 'FOLLOW' || this.mode === 'SPLIT') {
      const h = fullDescent ? Math.min(altitude, 200) : altitude
      this.follow.position.set(x - 7.6 - h * 0.014, z + 2.15 + h * 0.012, -y - 6.5 - h * 0.012).sub(anchor)
      this.follow.up.set(0, 1, 0)
      if (high > 0) {
        this.highFollow.set(-7 * this.radialUp.y, 7 * this.radialUp.x, -14)
        this.highFollow.addScaledVector(this.radialUp, 3.6 - this.highFollow.dot(this.radialUp)).add(this.target)
        this.follow.position.lerp(this.highFollow, high)
        this.follow.up.lerp(this.radialUp, high).normalize()
      }
      // Pull away continuously during pitch-up to frame both the exposure and its ground footprint.
      const wide = fullDescent ? (1 - THREE.MathUtils.smoothstep(altitude, 2400, 5500))
        * THREE.MathUtils.smoothstep(altitude, 110, 450) : 0
      this.follow.position.x -= 0.66 * altitude * wide
      this.follow.position.y += 0.44 * altitude * wide
      this.follow.position.z -= 1.42 * altitude * wide
      const drop = 0.49 * altitude * wide
      this.target.y -= drop
      focusHeight -= drop
    }
    if (this.mode === 'SURFACE') {
      const east = (frame.target?.x ?? 0) - 6.1
      const north = (frame.target?.y ?? 0) + 7.1
      this.surface.position.set(east, terrain.heightAt(east, north) + 1.65, -north).sub(anchor)
      this.surface.up.set(0, 1, 0).lerp(this.radialUp, high).normalize()
      // 高空在星下点附近仰拍，避免从着陆场隔着月球看探测器。
      this.highFollow.set(-this.radialUp.y, this.radialUp.x, -1).setLength(altitude * .25)
        .addScaledVector(this.radialUp, 4 - altitude).add(this.target)
      this.surface.position.lerp(this.highFollow, high)
    }
    if (this.mode === 'ORBIT') {
      if (globe) {
        // A long lens normal to the orbit keeps the 15 km perilune outside the apparent lunar limb.
        this.target.set(0, -radius, 0).sub(anchor)
        this.orbit.position.set(0, 0, -20_000_000)
      } else this.orbit.position.set(-5.7, 1.8, -6.2)
      this.orbit.position.add(this.target)
    }
    const offset = this.offset
    if (offset) {
      const camera = this.mode === 'ORBIT' ? this.orbit : this.mode === 'SURFACE' ? this.surface : this.follow
      // 每帧在默认取景的切平面上叠加用户输入，锚点平移不会累积到视角。
      const arm = camera.position.sub(this.target)
      const base = arm.length(), vertical = arm.dot(camera.up)
      const elevation = Math.asin(THREE.MathUtils.clamp(vertical / base, -1, 1))
      const limit = Math.PI / 2 - .005
      offset.pitch = THREE.MathUtils.clamp(offset.pitch, -limit - elevation, limit - elevation)
      const max = globe ? 45_000_000 : Math.max(120, 4 * base, 15 * altitude * orbital)
      offset.zoom = THREE.MathUtils.clamp(offset.zoom, (globe ? radius + 150_000 : 3.8) / base, max / base)
      const distance = base * offset.zoom
      // 广角时焦点已下移，沿当地法线最多下降到焦点下方的月面切平面。
      const floor = globe ? -distance : Math.min(3, focusHeight * .003) - focusHeight
      const lift = Math.max(distance * Math.sin(elevation + offset.pitch), floor)
      arm.addScaledVector(camera.up, -vertical).applyAxisAngle(camera.up, offset.yaw)
        .setLength(Math.sqrt(distance ** 2 - lift ** 2)).addScaledVector(camera.up, lift).add(this.target)
      const east = arm.x + anchor.x, north = -arm.z - anchor.z
      if (!globe && arm.y + anchor.y > -radius && Math.max(Math.abs(east), Math.abs(north)) <= LUNAR_HORIZON_EDGE_M) {
        arm.y = Math.max(arm.y, horizonHeight(terrain, east, north) + .5 - anchor.y)
      }
      camera.lookAt(this.target)
    }
    if (this.mode === 'LCAM' || this.mode === 'SPLIT') {
      const pose = this.model.getLandingCameraPose()
      this.lcam.position.copy(pose.position)
      this.lcam.up.copy(pose.up)
      this.lcamLook.copy(pose.direction)
      if (fullDescent) {
        // Rectified nadir framing above the optical gate; recover the body-mounted view on approach.
        const nadir = THREE.MathUtils.smoothstep(altitude, 250, 2000)
        this.radialUp.set(-x, -z - radius, y).normalize()
        this.lcam.position.addScaledVector(this.radialUp, 9 * nadir)
        this.lcamLook.lerp(this.radialUp, nadir).normalize()
        this.lcam.up.lerp(this.highFollow.set(0, 0, -1), nadir).normalize()
      }
      this.lcam.lookAt(this.lcamLook.add(this.lcam.position))
    }
    if (this.mode === 'HEATMAP') {
      const coarse = frame.phase === 'COARSE_AVOIDANCE'
      const optical = coarse ? frame.opticalScan : undefined
      const grid = coarse ? frame.coarseHazardMap : frame.hazardMap
      const source = grid ?? optical
      const spacing = source?.spacingM ?? 1
      const width = grid?.width ?? optical?.resolution ?? 59
      const height = grid?.height ?? optical?.resolution ?? 59
      const east = source ? source.originX + (width - 1) * spacing / 2 : 0
      const north = source ? source.originY + (height - 1) * spacing / 2 : 0
      const spanX = (width - (source && coarse ? 0 : 1)) * spacing
      const spanY = (height - (source && coarse ? 0 : 1)) * spacing
      const ground = terrain.heightAt(east, north)
      const aspect = this.full.width / this.full.height
      const halfH = Math.max(spanX / aspect, spanY) * 0.59
      this.heatmap.left = -(this.heatmap.right = aspect * halfH)
      this.heatmap.bottom = -(this.heatmap.top = halfH)
      this.heatmap.position.set(east, ground + 150, -north).sub(anchor)
      this.heatmap.lookAt(east - anchor.x, ground - anchor.y, -north - anchor.z)
      this.heatmap.updateProjectionMatrix()
    }
    for (const { camera } of this.getActiveCameras()) {
      if (!(camera instanceof THREE.PerspectiveCamera)) continue
      const fov = globe ? THREE.MathUtils.radToDeg(2 * Math.atan(.11 / Math.min(1, camera.aspect)))
        : camera === this.follow ? 43 + 9 * high : camera === this.lcam ? 56 - 12 * high : camera === this.orbit ? 43 : camera.fov
      const clipNear = globe ? 1000 : near
      const clipFar = globe ? this.orbit.position.distanceTo(this.target) + 2_100_000 : far
      if (camera.near === clipNear && camera.far === clipFar && camera.fov === fov) continue
      camera.fov = fov
      camera.near = clipNear
      camera.far = clipFar
      camera.updateProjectionMatrix()
    }
  }

  reset(): void {
    this.endDrag()
    for (const offset of Object.values(this.offsets)) {
      offset.yaw = offset.pitch = 0
      offset.zoom = 1
    }
  }

  dispose(): void {
    this.endDrag()
    this.listeners.abort()
  }
}
