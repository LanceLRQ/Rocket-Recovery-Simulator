import * as THREE from 'three'
import { LUNAR_COARSE_CAMERA } from '@/core/lunar/lunarConstants'
import { isOrbitalLunarProfile, type LunarRenderFrame, type LunarTelemetrySample } from '@/core/lunar/types'
import { createFlatPadTerrain, type TerrainField } from '@/core/terrain'
import { PostProcessingPipeline } from '../postprocessing'
import type { RenderQuality } from '../quality'
import { createSceneContext, setSunShadowForAltitude, type SceneContext, type SceneOptions } from '../scene'
import { Change4Model } from './change4Model'
import { HdaVisualizer } from './hdaVisualizer'
import { LunarCameraRig, type LunarCameraMode } from './lunarCameras'
import { LunarPlume } from './lunarPlume'
import { LunarWorld } from './lunarWorld'

type TrailPoint = Pick<LunarTelemetrySample, 'position' | 'phase' | 't'>
const TRAIL_CAPACITY = 8192

type LunarPipeline = Pick<PostProcessingPipeline, 'renderViewport' | 'releaseSlotsFrom' | 'setQuality' | 'dispose'>
const localSun = new THREE.Vector3(-0.70, 0.34, -0.58).normalize()
const { x: sunEast, y: sunNorth, z: sunUp } = LUNAR_COARSE_CAMERA.sunDirection
const opticalSun = new THREE.Vector3(sunEast, sunUp, -sunNorth).normalize()

export interface LunarSceneOptions extends SceneOptions {
  modelUrl?: string
}

export class LunarSceneController {
  readonly model = new Change4Model()
  readonly world = new LunarWorld()
  readonly plume = new LunarPlume(this.model)
  readonly hda = new HdaVisualizer()
  readonly cameras: LunarCameraRig
  // Neutral light reflected by the regolith gives the foil a horizon to reflect.
  // The sky stays black. This linear radiance map is used only for material lighting.
  private readonly reflections: THREE.DataTexture
  private readonly focus = new THREE.Vector3()
  private terrain: TerrainField = createFlatPadTerrain()
  private fullDescent = false
  private readonly anchor = new THREE.Vector3()
  private trajectoryVisible = true
  private readonly circular = new THREE.LineLoop(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0x82cfff, transparent: true, opacity: .62, depthWrite: false, toneMapped: false }))
  private readonly transfer = new THREE.LineLoop(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0xffb24e, transparent: true, opacity: .81, depthWrite: false, toneMapped: false }))
  private readonly marker = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
    new THREE.PointsMaterial({ color: 0xffffff, size: 6, sizeAttenuation: false, toneMapped: false }))
  private readonly trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.64, depthWrite: false,
  }))
  private readonly trailPositions = new THREE.Float32BufferAttribute(new Float32Array(TRAIL_CAPACITY * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private readonly trailColors = new THREE.Float32BufferAttribute(new Float32Array(TRAIL_CAPACITY * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private readonly trailSamples: TrailPoint[] = []

  constructor(private readonly context: SceneContext,
    private readonly pipeline: LunarPipeline = new PostProcessingPipeline(context.renderer, context.scene)) {
    this.cameras = new LunarCameraRig(this.model, context.renderer.domElement)
    const radiance = new Uint8Array(64 * 32 * 4)
    for (let y = 0; y < 32; y++) {
      const belowHorizon = (15.5 - y) / 16
      for (let x = 0; x < 64; x++) {
        const azimuth = (x / 64 - 0.5) * 2 * Math.PI
        const sunward = 0.5 + 0.5 * (localSun.x * Math.cos(azimuth) + localSun.z * Math.sin(azimuth))
        const value = belowHorizon > 0 ? (26 + 22 * sunward) * (0.68 + 0.32 * belowHorizon) : 0
        radiance.set([value, value * 0.97, value * 0.90, 255], (y * 64 + x) * 4)
      }
    }
    this.reflections = new THREE.DataTexture(radiance, 64, 32)
    this.reflections.mapping = THREE.EquirectangularReflectionMapping
    this.reflections.magFilter = this.reflections.minFilter = THREE.LinearFilter
    this.reflections.needsUpdate = true
    context.setLightingProfile('DEEP_SPACE', {
      sunDirection: localSun,
      sunIntensity: 3.45, fillIntensity: 0.045, environmentIntensity: 0.025,
    })
    context.scene.environment = this.reflections
    context.scene.environmentIntensity = 0.62
    context.shadowRig.setConfig({
      halfExtentMinM: 8, halfExtentMaxM: 55, lightDistanceM: 240,
      cameraNearM: 1, cameraFarM: 480, normalBiasTexels: 0.8, depthBias: -0.00012, pcfRadius: 0.80,
    })
    this.model.object.add(this.plume.object)
    this.circular.name = 'lunar-circular-orbit'
    this.transfer.name = 'lunar-transfer-orbit'
    this.marker.name = 'lunar-lander-marker'
    this.circular.frustumCulled = this.transfer.frustumCulled = false
    context.scene.add(this.circular, this.transfer, this.marker)
    this.trail.name = 'lunar-descent-trail'
    this.trail.renderOrder = 1
    this.trail.frustumCulled = false
    this.trail.geometry.setAttribute('position', this.trailPositions).setAttribute('color', this.trailColors).setDrawRange(0, 0)
    context.scene.add(this.trail, this.world.object, this.model.object, this.hda.object, this.plume.dust)
  }

  setTerrain(terrain: TerrainField): void {
    if (this.terrain === terrain) return
    this.terrain = terrain
    this.hda.setGroundGeometry(this.world.setTerrain(terrain))
    this.hda.reset()
    this.context.shadowRig.invalidate()
  }

  render(frame: LunarRenderFrame, telemetry?: readonly TrailPoint[]): void {
    const fullDescent = isOrbitalLunarProfile(frame.profile)
    if (fullDescent !== this.fullDescent) {
      this.fullDescent = fullDescent
      this.world.setCurvedHorizon(fullDescent)
      this.context.shadowRig.setSunDirection(fullDescent ? opticalSun : localSun)
    }
    const { x, y, z } = frame.position
    const anchor = this.anchor.set(x, z, -y)
    if (anchor.lengthSq() <= 20_000 ** 2) anchor.set(0, 0, 0)
    this.world.object.position.copy(anchor).negate()
    this.hda.object.position.copy(this.world.object.position)
    this.plume.dust.position.copy(this.world.object.position)
    this.model.update(frame)
    this.model.object.position.sub(anchor)
    this.marker.position.copy(this.model.object.position)
    this.plume.update(frame, this.terrain)
    this.hda.update(frame, this.terrain)
    this.cameras.update(frame, this.terrain, anchor)
    if (fullDescent) this.updateTrajectory(frame, telemetry)
    const shadowAltitude = fullDescent ? frame.sphericalAltitudeM ?? frame.altitudeM : frame.altitudeM
    setSunShadowForAltitude(this.context.sun, fullDescent ? shadowAltitude : 0)
    const views = this.cameras.getActiveCameras()
    for (const [slot, view] of views.entries()) {
      const { camera, viewport, mode } = view
      this.trail.visible = fullDescent && this.trajectoryVisible && (mode === 'FOLLOW' || mode === 'SURFACE' || mode === 'ORBIT')
      this.circular.visible = this.transfer.visible = this.trail.visible && !!frame.referenceOrbits
      this.marker.visible = this.trail.visible && mode === 'ORBIT' && camera.near >= 1000
      this.world.update(camera)
      this.model.object.visible = mode !== 'HEATMAP'
      this.hda.setGroundOpacity(mode === 'HEATMAP' ? 0.53 : 0.085 + 0.39 * THREE.MathUtils.smoothstep(frame.altitudeM, 4, 32))
      if (this.context.sun.castShadow) {
        const groundView = mode === 'LCAM' || mode === 'HEATMAP'
        this.focus.set(x, groundView ? this.terrain.heightAt(x, y) : z - Math.min(frame.altitudeM * 0.45, 3), -y).sub(anchor)
        this.context.shadowRig.update(this.focus, camera.position.distanceTo(this.focus))
        this.context.renderer.shadowMap.needsUpdate = true
      }
      this.pipeline.renderViewport(slot, camera, viewport, { lightweight: mode === 'LCAM' })
    }
    this.model.object.visible = true
    this.pipeline.releaseSlotsFrom(views.length)
  }

  private updateTrajectory(frame: LunarRenderFrame, telemetry?: readonly TrailPoint[]): void {
    // Subtract in double precision, before converting the line vertices to GPU floats.
    const anchor = this.anchor
    if (frame.referenceOrbits) {
      for (const key of ['circular', 'transfer'] as const) {
        const points = frame.referenceOrbits[key], geometry = this[key].geometry
        if (geometry.getAttribute('position')?.count !== points.length) {
          geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points.length * 3), 3).setUsage(THREE.DynamicDrawUsage))
        }
        const vertices = geometry.getAttribute('position')
        for (let i = 0; i < points.length; i++) {
          const { x, y, z } = points[i]
          vertices.setXYZ(i, x - anchor.x, z - anchor.y, -y - anchor.z)
        }
        vertices.needsUpdate = true
      }
    }
    const samples = telemetry ?? this.trailSamples
    if (!telemetry) {
      const previous = samples.at(-1)
      if (previous && frame.t < previous.t) this.trailSamples.length = 0
      if (!previous || frame.t < previous.t || frame.t - previous.t >= 0.5) {
        this.trailSamples.push({ t: frame.t, phase: frame.phase, position: frame.position })
      }
    }
    const history = samples.length - Number(samples.at(-1)?.t === frame.t)
    const stride = Math.max(1, Math.ceil(history / (TRAIL_CAPACITY - 1)))
    let count = 0
    for (let i = 0; ; i += stride) {
      const { phase, position: { x, y, z } } = i < history ? samples[i] : frame
      const braking = phase === 'MAIN_BRAKING' || phase === 'PITCH_UP'
      this.trailPositions.setXYZ(count, x - anchor.x, z - anchor.y, -y - anchor.z)
      this.trailColors.setXYZ(count, braking ? 0.78 : 0.12, braking ? 0.48 : 0.67, braking ? 0.20 : 0.71)
      count++
      if (i >= history) break
    }
    this.trailPositions.needsUpdate = this.trailColors.needsUpdate = true
    this.trail.geometry.setDrawRange(0, count)
  }

  setTrajectoryVisible(visible: boolean): void {
    this.trajectoryVisible = visible
    if (!visible) this.trail.visible = this.circular.visible = this.transfer.visible = this.marker.visible = false
  }

  setHdaOverlayVisible(visible: boolean): void { this.hda.object.visible = visible }

  resetView(): void { this.cameras.reset() }

  setCameraMode(mode: LunarCameraMode): void { this.cameras.setMode(mode) }

  resize(width: number, height: number): void {
    this.context.resize(width, height)
    this.cameras.resize(width, height)
  }

  setQuality(quality: RenderQuality): void {
    this.context.setQuality(quality)
    this.pipeline.setQuality(quality)
  }

  reset(): void {
    this.hda.reset()
    this.resetView()
    this.trailSamples.length = 0
    this.trail.geometry.setDrawRange(0, 0)
    this.context.shadowRig.invalidate()
  }

  dispose(): void {
    for (const line of [this.trail, this.circular, this.transfer, this.marker]) {
      line.geometry.dispose()
      line.material.dispose()
      line.removeFromParent()
    }
    this.cameras.dispose()
    this.pipeline.dispose()
    this.plume.dispose()
    this.model.dispose()
    this.world.dispose()
    this.hda.dispose()
    this.context.scene.environment = null
    this.reflections.dispose()
    this.context.dispose()
  }
}

export function createLunarSceneController(container: HTMLElement, options?: LunarSceneOptions): LunarSceneController {
  const context = createSceneContext(container, options)
  let controller: LunarSceneController | undefined
  let pipeline: PostProcessingPipeline | undefined
  try {
    pipeline = new PostProcessingPipeline(context.renderer, context.scene)
    if (options?.initialQuality) pipeline.setQuality(options.initialQuality)
    controller = new LunarSceneController(context, pipeline)
    controller.resize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight))
    if (options?.modelUrl) void controller.model.loadGlb(options.modelUrl)
    return controller
  } catch (error) {
    if (controller) controller.dispose()
    else {
      pipeline?.dispose()
      context.dispose()
    }
    throw error
  }
}
