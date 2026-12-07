import { Camera, MathUtils, OrthographicCamera, PerspectiveCamera, Quaternion, SRGBColorSpace, Vector3, WebGLRenderTarget } from 'three'
import { Q, V } from '@/core/math'
import { HO3_INITIAL_STATES, HO3_PHYSICAL } from '@/core/asteroid/ho3Constants'
import type { Ho3RehearsalFrame } from '@/core/asteroid/ho3Rehearsal'
import type { AsteroidActuatorState, ProbeDerivedState, ProbeState } from '@/core/asteroid/types'
import type { Quat, Vec3 } from '@/types'
import { createSceneContext, type SceneContext, type SceneOptions } from '../scene'
import type { RenderQuality } from '../quality'
import { PostProcessingPipeline } from '../postprocessing'
import { aciToThreeVec3 } from './coords'
import { AsteroidCameraRig, getRehearsalCameraPose, type AsteroidCameraMode } from './asteroidCameras'
import { AsteroidTrajectoryTrail, type AsteroidTrajectoryFrame } from './asteroidTrajectory'
import { AsteroidWorldEnvironment, type AsteroidGuideVisibility } from './asteroidWorld'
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
const MODEL_SIZE = 256, TUMBLE_SIZE = 160, MODEL_INTERVAL_MS = 85, TUMBLE_INTERVAL_MS = 100

interface OffscreenView {
  target: WebGLRenderTarget
  pixels: Uint8Array
  image?: ImageData
}

const ORIGIN = new Vector3()
const WORLD_UP = new Vector3(0, 1, 0)
const FALLBACK_UP = new Vector3(1, 0, 0)

function createOffscreenView(size: number): OffscreenView {
  return { target: new WebGLRenderTarget(size, size, { colorSpace: SRGBColorSpace }), pixels: new Uint8Array(size * size * 4) }
}

function attitudeChanged(a: Quat, b: Quat): boolean {
  const dot = a.w * b.w + a.x * b.x + a.y * b.y + a.z * b.z
  return Math.abs(dot) < Math.cos(MathUtils.degToRad(0.05) / 2)
}

export interface AsteroidTumbleViewAngles { azimuth: number; elevation: number }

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
  private readonly modelCamera = new PerspectiveCamera(MathUtils.radToDeg(HO3_PHYSICAL.navCameraFovRad), 1, 0.018, 2000)
  private readonly tumbleCamera = new OrthographicCamera(-20, 20, 20, -20, 0.1, 160)
  private modelView?: OffscreenView
  private tumbleView?: OffscreenView
  private modelPose?: { canvas: HTMLCanvasElement; frame?: Ho3RehearsalFrame; state: ProbeState; time: number }
  private tumblePose?: { canvas: HTMLCanvasElement; q: Quat; angles: AsteroidTumbleViewAngles; time: number }
  private offscreenTick = 0
  private lastModelReadTick = -1
  private tumbleDeferredTick = -2

  constructor(private readonly context: SceneContext,
    private readonly pipeline: Pick<PostProcessingPipeline, 'renderViewport' | 'releaseSlotsFrom' | 'setQuality' | 'dispose'> =
      new PostProcessingPipeline(context.renderer, context.scene)) {
    this.cameras = new AsteroidCameraRig(this.model, context.renderer.domElement)
    context.setLightingProfile('DEEP_SPACE', {
      sunDirection: aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial),
      sunIntensity: 3.8, fillIntensity: 0.11, environmentIntensity: 0.08,
    })
    context.shadowRig.setConfig({
      halfExtentMinM: 4, halfExtentMaxM: 45, lightDistanceM: 120, cameraNearM: 0.5, cameraFarM: 320,
      normalBiasTexels: 1.0, depthBias: -0.0001, pcfRadius: 1.25,
    })
    context.scene.add(this.world.object, this.model.object, this.trajectory.object)
  }

  render(state: ProbeState, derived: ProbeDerivedState, actuator: AsteroidActuatorState, _wallDt: number, replayPassedCount?: number): void {
    this.world.syncAsteroid(state.asteroidQ)
    this.world.syncProbe(state.r)
    this.model.update(state, derived, actuator)
    this.trajectory.setVisible(this.trajectoryVisible)
    this.trajectory.update(state.t, state.r, state.asteroidQ, replayPassedCount)
    this.cameras.update(state.asteroidQ)
    this.model.getSamplerTipWorld(this.tip)
    aciToThreeVec3(derived.sitePosInertial, this.focus)
    const close = this.tip.distanceTo(this.focus) <= 6
    if (close) this.focus.lerp(this.tip, 0.5)
    this.offscreenTick++
    this.draw(close)
  }

  renderShowcase(wallDt: number): void {
    this.showcaseTime += Math.max(0, wallDt)
    const t = this.showcaseTime
    this.previewQ.setFromAxisAngle(PRECESSION_AXIS, t * 0.042).multiply(this.previewBase)
      .multiply(this.spin.setFromAxisAngle(BODY_SPIN_AXIS, t * 0.068))
    this.world.syncAsteroid(this.previewQ)
    this.world.syncProbe(PREVIEW_POSITION)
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

  renderModelView(canvas: HTMLCanvasElement, options: { frame?: Ho3RehearsalFrame; state: ProbeState; useReconstructedPose: boolean }): void {
    const { state } = options
    const frame = options.useReconstructedPose ? options.frame : undefined
    const time = performance.now()
    const previous = this.modelPose
    if (previous?.canvas === canvas && Boolean(previous.frame) === Boolean(frame)) {
      if (time - previous.time < MODEL_INTERVAL_MS || this.tumbleDeferredTick === this.offscreenTick - 1) return
      if (frame ? previous.frame === frame :
          V.lengthSq(V.sub(previous.state.r, state.r)) < Math.max(0.002, V.length(state.r) * 0.00025) ** 2 &&
          !attitudeChanged(previous.state.q, state.q) && !attitudeChanged(previous.state.asteroidQ, state.asteroidQ)) return
    }
    if (!canvas.isConnected || !canvas.getClientRects().length) return
    const drawing = canvas.getContext('2d')
    if (!drawing) return
    let position: Vector3, target: Vector3, up: Vector3
    if (frame) {
      ({ position, target, up } = getRehearsalCameraPose(frame))
    } else {
      // 物理仿真远近场中星体按采样法向调姿，窄视场对照小窗保持光学跟踪指向小行星质心。
      this.model.object.updateMatrixWorld()
      const nav = this.model.getNavCameraPose()
      position = nav.position
      target = ORIGIN
      const los = target.clone().sub(position)
      if (los.lengthSq() > 1e-8) {
        los.normalize()
        up = nav.up.clone().addScaledVector(los, -nav.up.dot(los))
        if (up.lengthSq() < 1e-6) up.copy(WORLD_UP).addScaledVector(los, -WORLD_UP.dot(los))
        if (up.lengthSq() < 1e-6) up.copy(FALLBACK_UP).addScaledVector(los, -FALLBACK_UP.dot(los))
        up.normalize()
      } else {
        target = nav.target
        up = nav.up
      }
    }
    this.modelCamera.position.copy(position)
    this.modelCamera.up.copy(up)
    this.modelCamera.lookAt(target)
    this.modelCamera.updateMatrixWorld()
    this.drawOffscreen(this.modelView ??= createOffscreenView(MODEL_SIZE), canvas, drawing, this.modelCamera,
      frame ? Q.normalize(frame.asteroidQ) : state.asteroidQ, false)
    this.lastModelReadTick = this.offscreenTick
    this.modelPose = { canvas, frame, state, time }
  }

  renderTumbleInset(canvas: HTMLCanvasElement, asteroidQ: Quat, viewAngles: AsteroidTumbleViewAngles): void {
    const { azimuth, elevation } = viewAngles
    const time = performance.now()
    const previous = this.tumblePose
    const dragged = previous !== undefined && (azimuth !== previous.angles.azimuth || elevation !== previous.angles.elevation)
    if (previous?.canvas === canvas && !dragged && (time - previous.time < TUMBLE_INTERVAL_MS || !attitudeChanged(previous.q, asteroidQ))) return
    if (!canvas.isConnected || !canvas.getClientRects().length) return
    const drawing = canvas.getContext('2d')
    if (!drawing) return
    if (previous?.canvas === canvas && !dragged && this.lastModelReadTick === this.offscreenTick) {
      // 本帧已完成模型读回，下一帧留给已经到期的翻滚小窗。
      this.tumbleDeferredTick = this.offscreenTick
      return
    }
    const horizontal = 62 * Math.cos(elevation)
    this.tumbleCamera.position.set(horizontal * Math.sin(azimuth), 62 * Math.sin(elevation), horizontal * Math.cos(azimuth))
    this.tumbleCamera.lookAt(0, 0, 0)
    this.drawOffscreen(this.tumbleView ??= createOffscreenView(TUMBLE_SIZE), canvas, drawing, this.tumbleCamera, asteroidQ, true)
    this.tumblePose = { canvas, q: Q.normalize(asteroidQ), angles: { ...viewAngles }, time }
  }

  private drawOffscreen(view: OffscreenView, canvas: HTMLCanvasElement, drawing: CanvasRenderingContext2D,
    camera: Camera, asteroidQ: Quat, showRulers: boolean): void {
    const { renderer, scene } = this.context
    const { target, pixels } = view
    const previousTarget = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel()
    const autoClear = renderer.autoClear, shadows = renderer.shadowMap.enabled
    const modelVisible = this.model.object.visible, trailVisible = this.trajectory.object.visible
    const restoreRock = this.world.isolateRock(asteroidQ, showRulers)
    this.model.object.visible = this.trajectory.object.visible = false
    renderer.autoClear = true
    // 小窗沿用深空光源，主视口已有的阴影贴图与小窗姿态不同。
    renderer.shadowMap.enabled = false
    try {
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels)
    } finally {
      renderer.setRenderTarget(previousTarget, face, mip)
      renderer.autoClear = autoClear
      renderer.shadowMap.enabled = shadows
      this.model.object.visible = modelVisible
      this.trajectory.object.visible = trailVisible
      restoreRock()
    }
    const { width, height } = target
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    const image = view.image ??= drawing.createImageData(width, height)
    const stride = width * 4
    for (let row = 0; row < height; row++) {
      image.data.set(pixels.subarray(row * stride, (row + 1) * stride), (height - 1 - row) * stride)
    }
    drawing.putImageData(image, 0, 0)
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
  setGuideVisibility(guides: Partial<AsteroidGuideVisibility>): void {
    if (guides.trajectory !== undefined) this.setTrajectoryVisible(guides.trajectory)
    this.world.setGuideVisibility(guides)
  }
  setReplayPath(pointsInertial: readonly Vec3[], pointsBody: readonly Vec3[]): void { this.trajectory.setReplayPath(pointsInertial, pointsBody) }
  setTrajectoryFrame(frame: AsteroidTrajectoryFrame): void { this.trajectory.setFrame(frame) }
  setTrajectoryVisible(visible: boolean): void {
    this.trajectoryVisible = visible
    this.trajectory.setVisible(visible)
  }
  rewindTo(t: number): void { this.trajectory.rewindTo(t) }
  reset(): void {
    this.trajectory.reset()
    this.modelPose = this.tumblePose = undefined
    this.showcaseTime = 0
    this.resetView()
    this.context.shadowRig.invalidate()
  }
  resize(w: number, h: number): void {
    this.context.resize(w, h)
    this.cameras.resize(w, h)
  }
  dispose(): void {
    this.modelView?.target.dispose()
    this.tumbleView?.target.dispose()
    this.modelView = this.tumbleView = this.modelPose = this.tumblePose = undefined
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
