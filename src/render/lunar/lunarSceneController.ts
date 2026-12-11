import * as THREE from 'three'
import { LUNAR_COARSE_CAMERA } from '@/core/lunar/lunarConstants'
import type { LunarRenderFrame } from '@/core/lunar/types'
import { createFlatPadTerrain, type TerrainField } from '@/core/terrain'
import { PostProcessingPipeline } from '../postprocessing'
import type { RenderQuality } from '../quality'
import { createSceneContext, setSunShadowForAltitude, type SceneContext, type SceneOptions } from '../scene'
import { Change4Model } from './change4Model'
import { HdaVisualizer } from './hdaVisualizer'
import { LunarCameraRig, type LunarCameraMode } from './lunarCameras'
import { LunarPlume } from './lunarPlume'
import { LunarWorld } from './lunarWorld'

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
  private readonly trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.64, depthWrite: false,
  }))
  private readonly trailPositions = new THREE.Float32BufferAttribute(new Float32Array(2048 * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private readonly trailColors = new THREE.Float32BufferAttribute(new Float32Array(2048 * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private trailCount = 0
  private sampleTime = -Infinity
  private lastTime = -Infinity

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
    this.trail.name = 'lunar-descent-trail'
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

  render(frame: LunarRenderFrame): void {
    const fullDescent = frame.profile === 'CE4_FULL_DESCENT'
    if (fullDescent !== this.fullDescent) {
      this.fullDescent = fullDescent
      this.world.setCurvedHorizon(fullDescent)
      this.context.shadowRig.setSunDirection(fullDescent ? opticalSun : localSun)
    }
    this.model.update(frame)
    this.plume.update(frame, this.terrain)
    this.hda.update(frame, this.terrain)
    this.cameras.update(frame, this.terrain)
    const { x, y, z } = frame.position
    this.updateTrail(frame)
    const shadowAltitude = fullDescent ? frame.sphericalAltitudeM ?? frame.altitudeM : frame.altitudeM
    setSunShadowForAltitude(this.context.sun, fullDescent ? shadowAltitude : 0)
    const views = this.cameras.getActiveCameras()
    for (const [slot, view] of views.entries()) {
      const { camera, viewport, mode } = view
      this.trail.visible = fullDescent && (mode === 'FOLLOW' || mode === 'SURFACE' || mode === 'ORBIT')
      this.world.update(camera)
      this.model.object.visible = mode !== 'HEATMAP'
      this.hda.setGroundOpacity(mode === 'HEATMAP' ? 0.53 : 0.085 + 0.39 * THREE.MathUtils.smoothstep(frame.altitudeM, 4, 32))
      if (this.context.sun.castShadow) {
        const groundView = mode === 'LCAM' || mode === 'HEATMAP'
        this.focus.set(x, groundView ? this.terrain.heightAt(x, y) : z - Math.min(frame.altitudeM * 0.45, 3), -y)
        this.context.shadowRig.update(this.focus, camera.position.distanceTo(this.focus))
        this.context.renderer.shadowMap.needsUpdate = true
      }
      this.pipeline.renderViewport(slot, camera, viewport, { lightweight: mode === 'LCAM' })
    }
    this.model.object.visible = true
    this.pipeline.releaseSlotsFrom(views.length)
  }

  private updateTrail(frame: LunarRenderFrame): void {
    if (frame.profile !== 'CE4_FULL_DESCENT' || frame.t < this.lastTime) {
      this.trailCount = 0
      this.sampleTime = -Infinity
    }
    this.lastTime = frame.t
    if (frame.profile !== 'CE4_FULL_DESCENT') return
    // Freeze one sample every half-second, and overwrite the live endpoint between samples.
    const { x, y, z } = frame.position
    const braking = frame.phase === 'MAIN_BRAKING' || frame.phase === 'PITCH_UP'
    const i = this.trailCount
    this.trailPositions.setXYZ(i, x, z, -y)
    this.trailColors.setXYZ(i, braking ? 0.78 : 0.12, braking ? 0.48 : 0.67, braking ? 0.20 : 0.71)
    this.trailPositions.needsUpdate = this.trailColors.needsUpdate = true
    this.trail.geometry.setDrawRange(0, i + 1)
    if (frame.t - this.sampleTime >= 0.5 && i < this.trailPositions.count - 1) {
      this.sampleTime = frame.t
      this.trailCount++
    }
  }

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
    this.cameras.reset()
    this.trailCount = 0
    this.lastTime = this.sampleTime = -Infinity
    this.trail.geometry.setDrawRange(0, 0)
    this.context.shadowRig.invalidate()
  }

  dispose(): void {
    this.trail.geometry.dispose()
    this.trail.material.dispose()
    this.trail.removeFromParent()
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
