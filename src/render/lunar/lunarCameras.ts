import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { MOON_BODY } from '@/core/bodies'
import type { LunarRenderFrame } from '@/core/lunar/types'
import type { TerrainField } from '@/core/terrain'
import type { Viewport } from '../cameras'
import type { Change4Model } from './change4Model'
import { LUNAR_HDA_LAYER, LUNAR_OPTICAL_VOLUME_LAYER } from './hdaVisualizer'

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
  private readonly controls?: OrbitControls
  private readonly target = new THREE.Vector3()
  private readonly radialUp = new THREE.Vector3()
  private readonly highFollow = new THREE.Vector3()
  private readonly orbitFocus = new THREE.Vector3()
  private readonly orbitOffset = new THREE.Vector3(-5.7, 1.8, -6.2)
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

  constructor(private readonly model: Pick<Change4Model, 'getLandingCameraPose'>, element?: HTMLElement) {
    this.heatmap.up.set(0, 0, -1)
    this.heatmap.layers.enable(LUNAR_HDA_LAYER)
    this.orbit.position.copy(this.orbitOffset)
    if (element) {
      this.controls = new OrbitControls(this.orbit, element)
      this.controls.enabled = false
      this.controls.enablePan = false
      this.controls.minDistance = 3.8
      this.controls.maxDistance = 120
      this.controls.maxPolarAngle = Math.PI * 0.48
    }
  }

  setMode(mode: LunarCameraMode): void {
    this.mode = mode
    if (mode !== 'SPLIT') {
      this.single[0].camera = this.cameras[mode]
      this.single[0].mode = mode
    }
    if (this.controls) this.controls.enabled = mode === 'ORBIT'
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

  update(frame: LunarRenderFrame, terrain: Pick<TerrainField, 'heightAt'>): void {
    const { x, y, z } = frame.position
    const radius = MOON_BODY.equatorialRadius
    const fullDescent = frame.profile === 'CE4_FULL_DESCENT'
    const altitude = Math.max(0, fullDescent ? frame.sphericalAltitudeM ?? frame.altitudeM : frame.altitudeM)
    const high = fullDescent ? THREE.MathUtils.smoothstep(altitude, 200, 1000) : 0
    const near = 0.04 + 0.46 * high
    const far = fullDescent ? Math.max(3400, 3 * Math.sqrt(altitude * (2 * radius + altitude))) : 3400
    for (const { camera } of this.getActiveCameras()) {
      if (!(camera instanceof THREE.PerspectiveCamera)) continue
      const fov = camera === this.follow ? 43 + 9 * high : camera === this.lcam ? 56 - 12 * high : camera.fov
      if (camera.near === near && camera.far === far && camera.fov === fov) continue
      camera.fov = fov
      camera.near = near
      camera.far = far
      camera.updateProjectionMatrix()
    }
    this.target.set(x, z + 0.42, -y)
    if (this.mode === 'FOLLOW' || this.mode === 'SPLIT') {
      const h = fullDescent ? Math.min(altitude, 200) : altitude
      this.follow.position.set(x - 7.6 - h * 0.014, z + 2.15 + h * 0.012, -y - 6.5 - h * 0.012)
      this.follow.up.set(0, 1, 0)
      if (high > 0) {
        this.radialUp.set(x, z + radius, -y).normalize()
        this.highFollow.set(-7, 0, -14)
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
      this.follow.lookAt(x, this.target.y - 0.49 * altitude * wide, -y)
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
      this.heatmap.position.set(east, ground + 150, -north)
      this.heatmap.lookAt(east, ground, -north)
      this.heatmap.updateProjectionMatrix()
    }
    if (this.mode === 'SURFACE') {
      const east = (frame.target?.x ?? 0) - 6.1
      const north = (frame.target?.y ?? 0) + 7.1
      this.surface.position.set(east, terrain.heightAt(east, north) + 1.65, -north)
      this.surface.lookAt(this.target)
    }
    if (this.mode === 'ORBIT') {
      this.orbit.position.sub(this.orbitFocus).add(this.target)
      this.orbitFocus.copy(this.target)
      if (this.controls) {
        this.controls.target.copy(this.target)
        this.controls.update()
      } else this.orbit.lookAt(this.target)
    }
  }

  reset(): void {
    this.orbitFocus.set(0, 0, 0)
    this.orbit.position.copy(this.orbitOffset)
    this.controls?.target.set(0, 0, 0)
  }

  dispose(): void {
    this.controls?.dispose()
  }
}
