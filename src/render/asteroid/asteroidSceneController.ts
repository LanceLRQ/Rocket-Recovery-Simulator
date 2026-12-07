import { Quaternion, Vector3, MathUtils } from 'three'
import { Q, V } from '@/core/math'
import { HO3_INITIAL_STATES, HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import type { AsteroidActuatorState, ProbeDerivedState, ProbeState } from '@/core/asteroid/types'
import { createSceneContext, type SceneContext, type SceneOptions } from '../scene'
import type { RenderQuality } from '../quality'
import { PostProcessingPipeline } from '../postprocessing'
import { aciToThreeVec3 } from './coords'
import { AsteroidCameraRig, type AsteroidCameraMode } from './asteroidCameras'
import { AsteroidTrajectoryTrail, type AsteroidTrajectoryFrame } from './asteroidTrajectory'
import { AsteroidWorldEnvironment } from './asteroidWorld'
import { Tianwen2Model } from './tianwen2Model'

/** 导航相机模拟读数。25 Hz 帧号由仿真时钟驱动，暂停与回放得到相同读数。 */
export function getNavCameraHudTelemetry(state: Pick<ProbeState, 't'>,
  derived: Pick<ProbeDerivedState, 'surfaceAltitudeM' | 'rangeToComM' | 'solarPhaseDeg' | 'asteroid'>) {
  const { surfaceAltitudeM, rangeToComM } = derived
  const focusSetting = surfaceAltitudeM < 12 ? 'F3' : surfaceAltitudeM < 35 ? 'F4' : surfaceAltitudeM < 100 ? 'F5' : 'F6'
  const illumination = (1 + Math.cos(MathUtils.degToRad(derived.solarPhaseDeg))) / 2
  return {
    frameNumber: Math.floor(state.t * 25), focusSetting,
    exposureMs: Math.round((2 + 8 * (1 - illumination)) * 10) / 10,
    rangeToComM, surfaceAltitudeM, spinRateDegMin: derived.asteroid.spinRateDegMin,
    nearDefocus: surfaceAltitudeM < 12,
  }
}

const PREVIEW_POSITION = { x: 0, y: -52, z: 0 }
const PREVIEW_ATTITUDE = Q.fromAxisAngle(V.create(0, 0, 1), -Math.PI / 3)
const previewSun = Q.rotateInverse(PREVIEW_ATTITUDE, HO3_PHYSICAL.sunDirectionInertial)
const PREVIEW_GIMBAL = Math.atan2(previewSun.x, previewSun.z)
const IDLE_ACTUATOR = { thrusterDuty: Array<number>(16).fill(0) }
const PRECESSION_AXIS = new Vector3(0, 0, 1)
const BODY_SPIN_AXIS = new Vector3(1, 0, 0)

/** 独占一个场景上下文，包括画布和后处理资源。 */
export class AsteroidSceneController {
  readonly world = new AsteroidWorldEnvironment()
  readonly model = new Tianwen2Model()
  readonly cameras: AsteroidCameraRig
  readonly trajectory = new AsteroidTrajectoryTrail()
  readonly getNavCameraHudTelemetry = getNavCameraHudTelemetry
  private readonly focus = new Vector3()
  private readonly tip = new Vector3()
  private readonly previewQ = new Quaternion()
  private readonly spin = new Quaternion()
  private readonly previewBase = new Quaternion().copy(HO3_INITIAL_STATES.sampling34m.asteroidQ).normalize()
  private showcaseTime = 0
  private trajectoryVisible = true
  private mode: AsteroidCameraMode = 'ASTEROID_CHASE'

  constructor(private readonly context: SceneContext,
    private readonly pipeline: Pick<PostProcessingPipeline, 'renderViewport' | 'releaseSlotsFrom' | 'setQuality' | 'dispose'> =
      new PostProcessingPipeline(context.renderer, context.scene)) {
    this.cameras = new AsteroidCameraRig(this.model, context.renderer.domElement)
    context.setLightingProfile('DEEP_SPACE', {
      sunDirection: aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial),
      sunIntensity: 3.8, fillIntensity: 0.025, environmentIntensity: 0.035,
    })
    context.shadowRig.setConfig({
      halfExtentMinM: 4, halfExtentMaxM: 45, lightDistanceM: 120, cameraNearM: 0.5, cameraFarM: 320,
      normalBiasTexels: 1.0, depthBias: -0.0001, pcfRadius: 1.25,
    })
    context.scene.add(this.world.object, this.model.object, this.trajectory.object)
  }

  render(state: ProbeState, derived: ProbeDerivedState, actuator: AsteroidActuatorState, _wallDt: number): void {
    this.world.syncAsteroid(state.asteroidQ)
    this.model.update(state, derived, actuator)
    this.trajectory.setVisible(this.trajectoryVisible)
    this.trajectory.update(state.t, state.r, state.asteroidQ)
    this.cameras.update(state.asteroidQ)
    this.model.getSamplerTipWorld(this.tip)
    aciToThreeVec3(derived.sitePosInertial, this.focus)
    const close = this.tip.distanceTo(this.focus) <= 6
    if (close) this.focus.lerp(this.tip, 0.5)
    this.draw(close)
  }

  renderShowcase(wallDt: number): void {
    this.showcaseTime += Math.max(0, wallDt)
    const t = this.showcaseTime
    this.previewQ.setFromAxisAngle(PRECESSION_AXIS, t * 0.042).multiply(this.previewBase)
      .multiply(this.spin.setFromAxisAngle(BODY_SPIN_AXIS, t * 0.068))
    this.world.syncAsteroid(this.previewQ)
    this.model.update({ t, r: PREVIEW_POSITION, q: PREVIEW_ATTITUDE },
      { solarArrayGimbalRad: PREVIEW_GIMBAL,
        boomCompressionM: 0, contactForceN: 0 }, IDLE_ACTUATOR)
    this.trajectory.setVisible(false)
    this.cameras.updateShowcase(wallDt)
    this.draw(false)
  }

  private draw(nearSite: boolean): void {
    const views = this.cameras.getActiveCameras()
    views.forEach(({ camera, viewport }, slot) => {
      this.world.update(camera)
      const samplingShadow = nearSite && (this.mode === 'ASTEROID_CHASE' || this.mode === 'SAMPLER_CAM'
        || this.mode === 'ASTEROID_SPLIT')
      const focus = samplingShadow ? this.focus : this.model.object.position
      this.context.shadowRig.update(focus, samplingShadow ? 0 : camera.position.distanceTo(focus))
      this.context.renderer.shadowMap.needsUpdate = true
      this.pipeline.renderViewport(slot, camera, viewport)
    })
    this.pipeline.releaseSlotsFrom(views.length)
  }

  setQuality(quality: RenderQuality): void {
    this.context.setQuality(quality)
    this.pipeline.setQuality(quality)
    this.context.shadowRig.invalidate()
  }

  setCameraMode(mode: AsteroidCameraMode): void {
    this.mode = mode
    this.cameras.setCameraMode(mode)
  }
  applyViewInput(yaw: number, pitch: number, zoom: number): void { this.cameras.applyViewInput(yaw, pitch, zoom) }
  resetView(): void { this.cameras.resetView() }
  getActiveCameras() { return this.cameras.getActiveCameras() }
  setGuidesVisible(visible: boolean): void { this.world.setGuidesVisible(visible) }
  setTrajectoryFrame(frame: AsteroidTrajectoryFrame): void { this.trajectory.setFrame(frame) }
  setTrajectoryVisible(visible: boolean): void {
    this.trajectoryVisible = visible
    this.trajectory.setVisible(visible)
  }
  rewindTo(t: number): void { this.trajectory.rewindTo(t) }
  reset(): void {
    this.trajectory.reset()
    this.showcaseTime = 0
    this.resetView()
    this.context.shadowRig.invalidate()
  }
  resize(w: number, h: number): void {
    this.context.resize(w, h)
    this.cameras.resize(w, h)
  }
  dispose(): void {
    this.cameras.dispose()
    this.pipeline.dispose()
    this.world.dispose()
    this.model.dispose()
    this.trajectory.dispose()
    this.context.dispose()
  }
}

export function createAsteroidSceneController(container: HTMLElement, options?: SceneOptions) {
  const context = createSceneContext(container, options)
  let pipeline: PostProcessingPipeline | undefined
  let controller: AsteroidSceneController | undefined
  try {
    pipeline = new PostProcessingPipeline(context.renderer, context.scene)
    if (options?.initialQuality) pipeline.setQuality(options.initialQuality)
    controller = new AsteroidSceneController(context, pipeline)
    controller.resize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight))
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
