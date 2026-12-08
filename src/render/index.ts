/**
 * 渲染层统一出口。
 *
 * 组装 scene / rocket / plume / world / trajectory / cameras，实现
 * docs/04 第 6 节要求的 Renderer 接口。签名锁定，装配点在 src/main.ts（阶段 2）。
 */

import * as THREE from 'three'
import type { BoosterId, BoosterWorldPose, CompanionFocusTarget, CompanionSnapshot, FocusTarget, TriSplitLayout, ViewportSlotInfo, ActuatorState, AudioListenerPose, CatchMechanismState, DerivedState, NetCatchMechanismState, RenderInterpolation, SimConfig, Vec3, VehicleState } from '@/types'
import { createSceneContext, setSunShadowForAltitude, type SceneOptions } from './scene'
import type { RenderQuality } from './quality'
import { vehicleSpec } from '@/vehicle/spec'
import type { VehicleModel } from './vehicleModel'
import { getCachedVehicleFactory, loadVehicleFactory, loadVehicleModel } from './vehicleLoader'
import { yieldToNextFrame } from './nextFrame'
import { renderSetupFor, type RenderSetup, type RenderVehicle } from './renderSetup'
import type { FalconHeavyModel } from './falconHeavy'
import { PlumeSystem } from './plume'
import { WorldScenery } from './world'
import { TrajectoryTrail, toThreePoints } from './trajectory'
import { CameraRig, isTriSplitAvailable, netCatchTowerView, resolveSupportedCameraMode } from './cameras'
import type { CameraMode, CameraTarget, MultiCameraUpdateInput, ShowcaseStage } from './cameras'
import { enuToThreeVector3 } from './adapters'
import { RenderPose } from './interpolation'
import { SkyAtmosphere } from './sky'
import { CloudLayer, CLOUD_UNIFORMS } from './clouds'
import { ParticleSystem, type ImpactBurstKind, type ParticleContext } from './particles'
import { TIMING, TOWER } from '@/core/constants'
import { siteDatumEquals } from '@/core/sites'
import { PostProcessingPipeline } from './postprocessing'
import { applyShadowFlags } from './shadowRig'
import { FloatingOrigin } from './floatingOrigin'

export type { CameraMode, ShowcaseStage } from './cameras'
export type { AudioListenerPose } from '@/types'
export type { ImpactBurstKind } from './particles'
export { defaultRenderQuality, type RenderQuality } from './quality'
export type { RenderSetup } from './renderSetup'

export interface CompanionRenderInput {
  companion: CompanionSnapshot
  cameraFocus: CompanionFocusTarget
  boosterTouchdownTimeS: number | null
}

export interface MultiBoosterRenderInput extends BoosterWorldPose {
  readonly state: VehicleState
  readonly derived: DerivedState
  readonly touchdownTimeS?: number | null
  readonly actuator: ActuatorState
  /** 上一物理步的位置、速度与姿态均已转换到公共 ENU。 */
  readonly previous?: RenderInterpolation | null
}

const sideIds = ['sideLeft', 'sideRight'] as const
const boosterIds = ['core', ...sideIds] as const

// 保留按箭型动态加载的边界，首页加载单箭时无需导入三芯几何。
function isFalconHeavy(model: VehicleModel): model is FalconHeavyModel {
  return 'updateMulti' in model
}

export interface Renderer {
  renderMulti(boosters: Readonly<Record<BoosterId, MultiBoosterRenderInput>>, coupled: boolean, focusTarget: FocusTarget, countdownRemainingS?: number, wallDt?: number, separationTimeS?: number | null): void
  /** 预测点使用公共世界 ENU。 */
  setPredictedPathFor(id: BoosterId, pointsEnu: readonly Vec3[]): void
  render(state: VehicleState, derived: DerivedState, actuator: ActuatorState, countdownRemainingS?: number, netCatchMechanism?: NetCatchMechanismState | null, wallDt?: number, previous?: RenderInterpolation | null, companion?: CompanionRenderInput): void
  /** 最近一帧的场景世界坐标。数据由渲染器复用，只在当前帧内读取。 */
  getAudioListenerPose(boosterId?: BoosterId): AudioListenerPose | null
  triggerImpact(kind: ImpactBurstKind, shakeIntensity?: number): void
  /** 兼容既有演示页。 */
  update: Renderer['render']
  setCameraMode(mode: CameraMode): void
  setTriSplitLayout(layout: TriSplitLayout): void
  getTriSplitLayout(): TriSplitLayout
  swapDirectorPip(): void
  resetDirectorOverride(): void
  setDirectorManualMain(target: FocusTarget | null): void
  setDirectorCompanionMain(target: CompanionFocusTarget | null): void
  isTriSplitSupported(): boolean
  getActiveViewportSlots(): readonly ViewportSlotInfo[]
  setOnCameraModeFallback?(cb: ((mode: CameraMode) => void) | null): void
  applyViewInput(yawDeltaRad: number, pitchDeltaRad: number, zoomDelta: number): void
  resetView(): void
  setShowcaseStage(stage: ShowcaseStage): void
  setShowcaseParallax(nx: number, ny: number): void
  setReducedMotion(reduced: boolean): void
  transitionFromShowcaseTo(mode: CameraMode): void
  setCameraShakeEnabled(enabled: boolean): void
  setSootEnabled(enabled: boolean): void
  setQuality(quality: RenderQuality): void
  resize(): void
  dispose(): void
  /**
   * 以下为契约最小接口之外的扩展方法（结构化类型允许扩展，不破坏 Renderer 形状）。
   * update() 的锁定签名不含制导层数据（predictor 输出、落点误差），渲染层又不得
   * 依赖 guidance/*（docs/04 §8 依赖矩阵），因此预测轨迹与落点误差圈由外部
   * （阶段 2 main.ts）在拿到 guidance 输出后主动调用注入。见交付报告「契约问题」。
   */
  setPredictedPath(pointsEnu: readonly Vec3[]): void
  setImpactError(radiusM: number | null): void
  setTrajectoryVisible(visible: boolean): void
  resetTrajectory(): void
  rewindTo(timeS: number): void
  /**
   * 布景随配置重建：`recoveryMode` 或 `droneShipSite` 变化时，`WorldScenery`
   * 必须整体换掉——否则 ASDS 下画面仍是构造时那一份 RTLS 布景（陆地色块/
   * LC-39A 建筑群/RTLS 着陆坪），而箭体 ENU 原点已经切到驳船，两者对不上。
   * 两个字段都没变时直接返回，避免重建场站网格和 GPU 贴图。
   */
  applyConfig(config: SimConfig): void
  applyConfigAsync(config: SimConfig, options?: ApplyConfigOptions): Promise<{ applied: boolean }>
  /** 夜间模式（docs/12 S9b）：关掉太阳、天空转夜空，场景靠发动机光与场站灯照明。 */
  setNightMode(night: boolean): void
  /** 星舰基地发射塔机构状态（滑车、夹臂、加注臂）；其他场站下为空操作。 */
  setCatchMechanism(state: CatchMechanismState): void
}

export interface RendererOptions extends SceneOptions {
  onCameraModeFallback?(mode: CameraMode, reason: 'single-vehicle' | 'quality' | 'viewport-width'): void
  /** 强制指定箭型与场站（演示页面用）；缺省按 `config` 映射，见 renderSetup.ts */
  setup?: RenderSetup
}

export type RenderLoadStage = 'engine' | 'models' | 'shaders'

interface LoadProgress {
  onProgress?(stage: RenderLoadStage): void
}

interface ApplyConfigOptions extends LoadProgress {
  signal?: AbortSignal
}

/** Synchronous path for callers that have already loaded the vehicle module. */
export function createVehicleModel(vehicle: RenderVehicle, steelEnvironment?: THREE.Texture, variantId?: string): VehicleModel {
  const factory = getCachedVehicleFactory(vehicle)
  if (!factory) throw new Error(`Vehicle module is not loaded: ${vehicle}`)
  return factory(steelEnvironment, variantId)
}

/**
 * 塔顶机位：塔顶高度、塔面前方右侧，斜向下看夹臂与箭体（星舰基地专用）。机位在塔身
 * 正上方会被绞车房屋顶挡住；离箭体轴线太近又会在着陆前与箭体同高、被箭身占满。
 */
function towerCameraPosition(setup: RenderSetup, padPosition: THREE.Vector3): THREE.Vector3 | null {
  if (setup.site !== 'STARBASE') return null
  // 发射台地面在场景原点（捕获面）下方，机位高度从地面量起
  return new THREE.Vector3(TOWER.width / 2 + 4, padPosition.y + TOWER.height + 10, -TOWER.faceToAxis + 4)
}

export function createRenderer(container: HTMLElement, config: SimConfig, options: RendererOptions = {}): Renderer {
  const { renderer, warmupScene } = buildRenderer(container, config, options)
  warmupScene()
  return renderer
}

export async function createRendererAsync(
  container: HTMLElement, config: SimConfig, options: RendererOptions & LoadProgress = {},
): Promise<Renderer> {
  options.onProgress?.('engine')
  await loadVehicleFactory((options.setup ?? renderSetupFor(config)).vehicle)
  options.onProgress?.('models')
  await yieldToNextFrame()
  const { renderer, warmupScene, drawFirstFrame } = buildRenderer(container, config, options)
  try {
    options.onProgress?.('shaders')
    await yieldToNextFrame()
    warmupScene()
    drawFirstFrame()
    return renderer
  } catch (error) {
    renderer.dispose()
    throw error
  }
}

function buildRenderer(container: HTMLElement, config: SimConfig, options: RendererOptions) {
  const setupFor = (config: SimConfig): RenderSetup => options.setup ?? renderSetupFor(config)
  let setup = setupFor(config)
  if (!getCachedVehicleFactory(setup.vehicle)) throw new Error(`Vehicle module is not loaded: ${setup.vehicle}`)
  let shadowSceneDirty = true
  const sceneContext = createSceneContext(container, {
    ...options,
    onContextLostChange(lost) {
      if (!lost) invalidateShadows()
      options.onContextLostChange?.(lost)
    },
  })
  sceneContext.renderer.shadowMap.autoUpdate = false
  function invalidateShadows(): void {
    shadowSceneDirty = true
    sceneContext.shadowRig.invalidate()
  }
  const steelEnvironment = (vehicle: RenderVehicle) => vehicle === 'zhuque3' ? sceneContext.steelEnvironment() : undefined
  let rocket = createVehicleModel(setup.vehicle, steelEnvironment(setup.vehicle), config.variantId)
  function syncCoreHardware(config: SimConfig): boolean {
    const expendable = config.heavyCoreMode === 'EXPENDABLE'
    if (!isFalconHeavy(rocket) || rocket.isCoreExpendable() === expendable) return false
    rocket.setCoreExpendable(expendable)
    invalidateShadows()
    return true
  }
  syncCoreHardware(config)
  const corePlume = (model: VehicleModel) => new PlumeSystem(isFalconHeavy(model) ? model.boosters.core : model)
  let plume = corePlume(rocket)
  const makeWorld = (config: SimConfig, { site, vehicle }: RenderSetup) =>
    new WorldScenery({ ...config, site, vehicle })
  let world = makeWorld(config, setup)
  const trail = new TrajectoryTrail((x, z) => world.surfaceHeightAt(x, z))
  let trajectoryVisible = true
  trail.setTargetSurfaceY(world.targetSurfaceY, config.recoveryMode !== 'NET_CATCH' && config.recoveryMode !== 'TOWER_CATCH')
  const sky = new SkyAtmosphere()
  const clouds = new CloudLayer()
  clouds.randomize()
  let particles = new ParticleSystem(isFalconHeavy(rocket) ? 7000 : undefined)
  particles.setPropellant(rocket.plumeProfile.propellant)
  const postprocessing = new PostProcessingPipeline(sceneContext.renderer, sceneContext.scene)
  let renderQuality = options.initialQuality ?? 'high'
  if (options.initialQuality) postprocessing.setQuality(renderQuality)
  // 尾焰网格挂在箭体的发动机挂点下，必须在 PlumeSystem 构造之后再设阴影标志
  // ——applyShadowFlags 按"半透明不参与"把它们排除（见该函数注释）。
  applyShadowFlags(rocket.object)
  applyShadowFlags(world.object)

  // 记录当前布景的配置，applyConfig 据此判断是否需要重建。
  let nightMode = false
  let sootEnabled = false
  let appliedConfig = config

  sceneContext.scene.add(sky.object)
  sceneContext.scene.add(world.object)
  sceneContext.scene.add(rocket.object)
  sceneContext.scene.add(trail.object)
  sceneContext.scene.add(clouds.object)
  sceneContext.scene.add(particles.object)

  const floatingOrigin = new FloatingOrigin(sceneContext.scene)

  // PAD 机位在发射台与着陆区两个候选点间按距火箭远近硬切（见 cameras.ts
  // selectPadSite）。着陆区就是 ENU 原点——场景以当前回收任务的目标着陆点
  // 为坐标原点（world.ts 顶部注释），不需要额外查表。
  const initialPad = world.launchPadPosition
  const cameraRig = new CameraRig(
    sceneContext.renderer.domElement, initialPad, new THREE.Vector3(),
    (x, z) => world.surfaceHeightAt(x, z),
  )
  function configureSiteCameras(recoveryMode: SimConfig['recoveryMode']): void {
    const wenchang = setup.site === 'WENCHANG'
    const cape = setup.site === 'CAPE'
    // 文昌从东北侧取景避开避雷塔；卡角 LC-39A 从北偏东取景，使左侧 FSS/起竖架与箭体清晰错开无遮挡。
    let viewDirection = wenchang
      ? new THREE.Vector3(1, 0, -0.35)
      : cape
        ? new THREE.Vector3(0.18, 0, -0.98)
        : undefined
    // 横看沿 Z 排列的三芯，避开东侧起竖架。
    if (setup.vehicle === 'FALCON_HEAVY') viewDirection = new THREE.Vector3(-0.98, 0, -0.18)
    cameraRig.updateLaunchPadAnchor(
      world.launchPadPosition, viewDirection, wenchang ? 24 : undefined,
      // LC-39A 的 FSS 与起竖架在东侧，自动运镜限制在北偏东安全正面扇区内。
      cape ? THREE.MathUtils.degToRad(14) : undefined,
    )
    if (setup.site === 'WENCHANG' && recoveryMode === 'NET_CATCH') {
      const view = netCatchTowerView(world.targetSurfaceY)
      cameraRig.setTowerCameraPosition(view.position, view.aim, view.fov)
    } else {
      cameraRig.setTowerCameraPosition(towerCameraPosition(setup, world.launchPadPosition))
    }
  }
  configureSiteCameras(config.recoveryMode)
  const pose = new RenderPose()
  const trailPosition = new THREE.Vector3()
  let showcaseSource: DerivedState | undefined
  let showcaseDerived: DerivedState
  const cameraLocalUp = new THREE.Vector3()
  const showcaseCenter = new THREE.Vector3()
  const cameraTarget: CameraTarget = {
    position: rocket.getBodyPosition(),
    quaternion: rocket.getBodyQuaternion(),
    velocity: new THREE.Vector3(),
    onboardLocalOffset: rocket.getOnboardCameraOffset(),
    onboardLocalAim: rocket.getOnboardCameraAim(),
  }
  const capsuleCamera = {
    position: new THREE.Vector3(), framingCenter: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(), velocity: new THREE.Vector3(), localUp: new THREE.Vector3(),
    onboardLocalOffset: new THREE.Vector3(1.5, 2, 0), onboardLocalAim: new THREE.Vector3(4, -8, 0),
    altitude: 0, framingRadius: 0,
  }
  const capsuleBounds = new THREE.Box3(), partBounds = new THREE.Box3()
  const capsuleSphere = new THREE.Sphere()
  const includeCapsuleMesh = (node: THREE.Object3D) => {
    if (!(node instanceof THREE.Mesh)) return
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox()
    capsuleBounds.union(partBounds.copy(node.geometry.boundingBox!).applyMatrix4(node.matrixWorld))
  }
  function createMultiCameraTargets(model: VehicleModel) {
    if (!isFalconHeavy(model)) return null
    const target = (id: BoosterId): MultiCameraUpdateInput['boosters'][BoosterId] => ({
      position: model.getBoosterBodyPosition(id), quaternion: model.getBoosterQuaternion(id),
      velocity: new THREE.Vector3(), localUp: new THREE.Vector3(),
      onboardLocalOffset: model.getBoosterOnboardOffset(id), onboardLocalAim: model.getBoosterOnboardAim(id),
      phase: 'PRELAUNCH', altitude: 0, touchdownTimeS: null,
    })
    return { core: target('core'), sideLeft: target('sideLeft'), sideRight: target('sideRight') }
  }
  let multiTargets = createMultiCameraTargets(rocket)
  const audioListener = {
    cameraMode: 'SHOWCASE' as CameraMode,
    cameraPosition: new THREE.Vector3(),
    cameraRight: new THREE.Vector3(),
    cameraVelocity: new THREE.Vector3(),
    nozzlePosition: new THREE.Vector3(),
    exhaustDirection: new THREE.Vector3(),
    rocketVelocity: new THREE.Vector3(),
    groundClearanceM: 0,
  } satisfies AudioListenerPose
  const cameraDisplacement = new THREE.Vector3()
  let lastListenerCamera: THREE.Camera | null = null

  let lastT: number | null = null
  let lastEffectsTimeS: number | null = null
  let lastShadowPose: (number | boolean | VehicleState['phase'] | undefined)[] = []
  let lastCatchMechanism: CatchMechanismState | undefined
  // 兼容未传墙钟增量的旧演示调用。主应用与内置演示直接消费各自的 RAF 增量。
  let previousLegacyMs: number | undefined
  function legacyWallDt(): number {
    const now = performance.now()
    const dt = previousLegacyMs === undefined ? 0 : (now - previousLegacyMs) / 1000
    previousLegacyMs = now
    return dt
  }

  /**
   * 粒子系统每帧的输入。向量一次分配、每帧原地改写（60 fps 热路径）；与布景相关的
   * 三项（发射台位置、着陆面高度、海/陆）随 applyConfig 一起更新。
   */
  function createParticleContext(model: VehicleModel): ParticleContext {
    return {
      phase: 'PRELAUNCH',
      dt: 0,
      rocketBase: new THREE.Vector3(),
      rocketAxis: new THREE.Vector3(),
      enginesFiring: 0,
      throttle: 0,
      altitude: 0,
      rcsFiring: false,
      rcsNozzles: model.getRcsMounts().map(() => ({ position: new THREE.Vector3(), direction: new THREE.Vector3() })),
      launchPad: initialPad.clone(),
      targetGroundY: world.touchdownGroundY,
      seaLanding: world.seaLanding,
    }
  }
  let particleContext = createParticleContext(rocket)
  function createSideEffects(model: VehicleModel) {
    if (!isFalconHeavy(model)) return null
    const side = (id: typeof sideIds[number]) => ({
      plume: new PlumeSystem(model.boosters[id]),
      trail: new TrajectoryTrail((x, z) => world.surfaceHeightAt(x, z)),
      context: createParticleContext(model.boosters[id]),
    })
    return { sideLeft: side('sideLeft'), sideRight: side('sideRight') }
  }
  let sides = createSideEffects(rocket)
  let focusId: BoosterId = 'core'
  let onFallback = options.onCameraModeFallback
  const contexts: ParticleContext[] = []
  function configureTrails(): void {
    for (const id of boosterIds) {
      const line = id === 'core' ? trail : sides?.[id].trail
      if (!line) continue
      const pad = world.landingPadPositions[id]
      line.setTargetSurfaceY(world.surfaceHeightAt(pad.x, pad.z), true, pad.x, pad.z)
      line.setResolution(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight))
      line.object.visible = false
      if (id !== 'core') floatingOrigin.root.add(line.object)
    }
  }
  if (sides) {
    configureTrails()
    applyShadowFlags(rocket.object)
  }
  const rcsWorldQuaternion = new THREE.Quaternion()

  function resize(): void {
    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    sceneContext.resize(width, height)
    cameraRig.resize(width, height)
    setCameraMode(cameraRig.getMode())
    // Line2 的像素线宽由 resolution uniform 换算，不同步这里的话窗口一改
    // 线宽就会连带错掉（这是 Line2 相对 LineBasicMaterial 多出来的一条约束）。
    trail.setResolution(width, height)
    if (sides) for (const id of sideIds) sides[id].trail.setResolution(width, height)
  }
  resize()

  /** render() 热路径复用的相机世界坐标暂存。 */
  const cameraWorldPosition = new THREE.Vector3()

  function updateAtmosphere(camera: THREE.Camera): void {
    // 分屏视口的海拔可以差几十公里，天空和云场必须在当前视口绘制前同步。
    sky.update(camera, setup.vehicle === 'STARSHIP' || setup.vehicle === 'FALCON_HEAVY' || world.gobiLanding || world.westTexasDesert, world.earthCenterY)
    camera.getWorldPosition(cameraWorldPosition)
    clouds.updateForCamera(cameraWorldPosition, world.earthCenterY)
  }

  function warmupScene(): void {
    const { renderer, scene, sun } = sceneContext
    const active = cameraRig.getActiveCameras()[0]
    const gl = renderer.getContext?.()
    if (!active || !gl || gl.isContextLost()) return

    const hidden: THREE.Object3D[] = []
    const culled: THREE.Mesh[] = []
    const geometry = particles.object.geometry
    const instanceCount = geometry.instanceCount
    const target = renderer.getRenderTarget()
    const viewport = renderer.getViewport(new THREE.Vector4())
    const scissor = renderer.getScissor(new THREE.Vector4())
    const scissorTest = renderer.getScissorTest()
    const originalCastShadow = sun.castShadow
    const weatherBlend = CLOUD_UNIFORMS.uCloudWeatherBlend
    const originalWeatherBlend = weatherBlend.value
    const warmupLine = trail.createWarmupLine()
    const historyCount = warmupLine.geometry.instanceCount
    try {
      // scene 包含 floatingOrigin.root 及其子树。阴影深度材质也需要一次实际绘制。
      scene.traverse(object => {
        if (!object.visible) {
          hidden.push(object)
          object.visible = true
        }
        if (object instanceof THREE.Mesh && object.frustumCulled) {
          culled.push(object)
          object.frustumCulled = false
        }
      })
      active.camera.getWorldPosition(warmupLine.position)
      active.camera.getWorldQuaternion(warmupLine.quaternion)
      warmupLine.geometry.instanceCount = Math.max(1, historyCount)
      scene.add(warmupLine)
      if (particles.liveCount === 0) geometry.instanceCount = 1
      updateAtmosphere(active.camera)
      // 实绘覆盖 HDR 路径，以及由云混合系数控制的两个采样分支。
      weatherBlend.value = 0.5
      for (const castShadow of [true, false]) {
        sun.castShadow = castShadow
        renderer.compile(scene, active.camera)
        renderer.shadowMap.needsUpdate = castShadow
        postprocessing.renderViewport(0, active.camera, active.viewport)
      }
    } finally {
      sun.castShadow = originalCastShadow
      weatherBlend.value = originalWeatherBlend
      scene.remove(warmupLine)
      warmupLine.geometry.instanceCount = historyCount
      geometry.instanceCount = instanceCount
      for (const object of hidden) object.visible = false
      for (const mesh of culled) mesh.frustumCulled = true

      renderer.setRenderTarget(null)
      const { x, y, width, height } = active.viewport
      renderer.setScissor(x, y, width, height)
      renderer.setScissorTest(true)
      renderer.clear()
      renderer.setViewport(viewport)
      renderer.setScissor(scissor)
      renderer.setScissorTest(scissorTest)
      renderer.setRenderTarget(target)
    }
  }

  function draw(sceneMoving = false): void {
    const { renderer, sun, shadowRig } = sceneContext
    if (renderer.getContext().isContextLost()) return
    const active = cameraRig.getActiveCameras()
    const split = active.length > 1
    const rebase = setup.vehicle === 'STARSHIP' || setup.vehicle === 'FALCON_HEAVY' || world.gobiLanding || world.westTexasDesert
    // 箭体几何中心：阴影窗口的焦点。返回的是 RocketModel 内部复用的暂存向量，只读。
    active.forEach(({ camera, viewport, focusPosition, focusAltitudeM, lightweight }, index) => {
      updateAtmosphere(camera)
      const focus = focusPosition ?? rocket.getBodyPosition()
      if (focusAltitudeM !== undefined) {
        const castShadow = focusAltitudeM <= 6000
        if (castShadow && !sun.castShadow) invalidateShadows()
        sun.castShadow = castShadow
      }
      const rigChanged = sun.castShadow && shadowRig.update(focus, cameraWorldPosition.distanceTo(focus), !split && !sceneMoving)
      renderer.shadowMap.needsUpdate = sun.castShadow && (split || rigChanged || shadowSceneDirty)
      floatingOrigin.render(camera, rebase, () => {
        // 浮动原点只平移坐标系。复用贴图时，用当前视口的相对坐标更新采样矩阵。
        if (rebase && sun.castShadow && !renderer.shadowMap.needsUpdate) sun.shadow.updateMatrices(sun)
        postprocessing.renderViewport(index, camera, viewport, { lightweight })
      })
    })
    if (sun.castShadow) shadowSceneDirty = false
    postprocessing.releaseSlotsFrom(active.length)
  }

  function updateParticlePose(context: ParticleContext, model: VehicleModel, state: VehicleState, derived: DerivedState, actuator: ActuatorState, groundY: number): void {
    context.phase = state.phase
    context.rocketBase.copy(model.getBasePosition())
    context.rocketAxis.set(0, 1, 0).applyQuaternion(model.getBodyQuaternion())
    context.enginesFiring = actuator.enginesFiring
    context.throttle = actuator.throttleActual
    context.altitude = derived.altitude
    context.targetGroundY = groundY
    context.rcsFiring = actuator.rcsFiring
    context.rcsScale = setup.vehicle === 'NEW_SHEPARD' ? 0.28 : 1
    context.reentry = setup.vehicle === 'STARSHIP' ? model.getReentryParticles?.() : undefined
    if (actuator.rcsFiring) {
      model.object.updateMatrixWorld()
      const mounts = model.getRcsMounts()
      for (let k = 0; k < mounts.length; k++) {
        const mount = mounts[k]!
        const nozzle = context.rcsNozzles[k]!
        mount.getWorldPosition(nozzle.position)
        // 挂载点局部 +X 是径向朝外（rocket.ts 的约定）
        nozzle.direction.set(1, 0, 0).applyQuaternion(mount.getWorldQuaternion(rcsWorldQuaternion))
      }
    }
  }

  function render(
    state: VehicleState, derived: DerivedState, actuator: ActuatorState,
    countdownRemainingS?: number, netCatchMechanism: NetCatchMechanismState | null = null,
    wallDt = legacyWallDt(), previous: RenderInterpolation | null = null, companionInput?: CompanionRenderInput,
  ): void {
    const mode = cameraRig.getMode()
    const showcase = mode === 'SHOWCASE'
    const simTimeS = state.t
    trail.object.visible = trajectoryVisible && !(sides && showcase)
    // 历史轨迹只记录物理步，亚步长绘制不会产生额外轨迹点。
    if (!showcase) trail.recordSample(enuToThreeVector3(derived.enuPosition, trailPosition), state.phase, state.t)
    pose.sample(state, derived, previous)
    state = pose.state
    derived = pose.derived
    if (showcase && (setup.vehicle === 'STARSHIP' || setup.vehicle === 'FALCON_HEAVY')) {
      // 大厅以布景的发射台定位整箭。
      if (derived !== showcaseSource) {
        const pad = particleContext.launchPad
        showcaseSource = derived
        showcaseDerived = {
          ...derived, localEnuFrame: undefined, targetEnuFrame: undefined, heatFlux: 0, altitude: world.launchElevation,
          pitch: Math.PI / 2, yaw: 0, roll: 0, enuVelocity: { x: 0, y: 0, z: 0 },
          enuPosition: { x: pad.x, y: -pad.z, z: pad.y + (setup.vehicle === 'STARSHIP' ? TOWER.mountTopHeight : 0) },
        }
      }
      derived = showcaseDerived
    }
    const localGroundY = world.gobiLanding || world.westTexasDesert
      ? world.surfaceHeightAt(derived.enuPosition.x, -derived.enuPosition.y) : undefined
    const { sun } = sceneContext
    const wasCastingShadow = sun.castShadow
    setSunShadowForAltitude(sun, localGroundY === undefined ? derived.altitude : derived.enuPosition.z - localGroundY)
    if (!wasCastingShadow && sun.castShadow) invalidateShadows()
    const dt = lastT === null ? 0 : Math.max(0, state.t - lastT)
    lastT = state.t
    // 建压时箭体和仿真时钟静止，尾焰与水汽仍随倒计时推进。归零后两套时间自然接续。
    const effectsTimeS = countdownRemainingS === undefined ? state.t : -countdownRemainingS
    const effectsDt = lastEffectsTimeS === null ? 0 : Math.max(0, effectsTimeS - lastEffectsTimeS)
    lastEffectsTimeS = effectsTimeS

    // 双体均触地后仿真时钟冻结，沿用粒子尾效的帧步长让舱底扬尘散去。
    const sampledCompanion = companionInput ? pose.sampleCompanion(companionInput.companion, previous) : null
    const modelDt = dt === 0 && sampledCompanion?.phase === 'TOUCHDOWN'
      ? THREE.MathUtils.clamp(wallDt, 0, TIMING.maxFrameTime) : dt
    rocket.update(state, derived, actuator, modelDt, netCatchMechanism)
    rocket.setDragBrakeDeploy?.(actuator.dragBrakeDeploy ?? 0)
    const capsule = rocket.setCompanionState?.(sampledCompanion)
    if (sides) {
      const perBooster = { ...actuator, enginesFiring: Math.min(9, actuator.enginesFiring) }
      plume.update(derived, perBooster, effectsTimeS)
      for (const id of sideIds) {
        sides[id].plume.update(derived, perBooster, effectsTimeS)
        sides[id].trail.object.visible = false
      }
    } else {
      plume.update(derived, actuator, effectsTimeS)
    }
    world.update(state.t, state.phase)
    world.updateNetCatch(netCatchMechanism)
    clouds.update(state.t)

    // 停机时用墙钟推进现有粒子，冻结的箭体状态不再连续发射粒子。
    const impactTailOnly = countdownRemainingS === undefined && dt === 0 && wallDt > 0 && particles.hasTransientEffects()
    particleContext.dt = countdownRemainingS !== undefined ? Math.min(effectsDt, TIMING.maxFrameTime)
      : impactTailOnly ? Math.min(wallDt, TIMING.maxFrameTime) : dt
    updateParticlePose(particleContext, rocket, state, derived, actuator, localGroundY ?? world.touchdownGroundY)
    particles.update(particleContext, impactTailOnly)

    // 上限 0.1 s：切走标签页再切回来时两帧间隔可能是几秒，不限幅会让相机瞬移。
    const cameraDt = Math.min(TIMING.maxFrameTime, Math.max(0, wallDt))

    cameraTarget.position = rocket.getBodyPosition()
    cameraTarget.framingCenter = rocket.getFramingPosition?.()
    cameraTarget.quaternion = rocket.getBodyQuaternion()
    if (showcase) {
      const span = rocket.stackLength ?? vehicleSpec(setup.vehicle).totalLength
      cameraTarget.showcaseSpanM = span
      cameraTarget.showcaseCenter = showcaseCenter.set(0, span / 2, 0)
        .applyQuaternion(cameraTarget.quaternion).add(particleContext.rocketBase)
    }
    const onLaunch = state.phase === 'PRELAUNCH' || state.phase === 'LIFTOFF' || state.phase === 'PITCH_KICK'
    cameraTarget.launchThrust = onLaunch && actuator.enginesFiring > 0
      ? actuator.throttleActual * (actuator.enginesFiring / rocket.plumeProfile.exitRadii.length) *
        Math.max(0, 1 - particleContext.rocketBase.distanceTo(particleContext.launchPad) / 300)
      : 0
    enuToThreeVector3(derived.enuVelocity, cameraTarget.velocity)
    if (derived.targetEnuFrame) {
      cameraTarget.localUp = enuToThreeVector3(derived.targetEnuFrame.up, cameraLocalUp)
    } else if (setup.vehicle === 'STARSHIP') {
      const { x, y, z } = cameraTarget.position
      cameraTarget.localUp = cameraLocalUp.set(x, y - world.earthCenterY, z)
    } else {
      cameraTarget.localUp = undefined
    }
    if (!showcase && companionInput && sampledCompanion && capsule) {
      const { cameraFocus, boosterTouchdownTimeS } = companionInput
      const companion = sampledCompanion
      capsuleCamera.position.set(0, 2, 0).applyQuaternion(capsule.quaternion).add(capsule.position)
      capsuleCamera.framingCenter.copy(capsuleCamera.position)
      capsuleCamera.framingRadius = 0
      if (companion.phase !== 'TOUCHDOWN' && companion.chuteState.some(stage => stage.inflation > 0)) {
        capsule.updateWorldMatrix(true, true)
        capsuleBounds.makeEmpty()
        capsule.traverseVisible(includeCapsuleMesh)
        capsuleBounds.getBoundingSphere(capsuleSphere)
        capsuleCamera.framingCenter.copy(capsuleSphere.center)
        capsuleCamera.framingRadius = capsuleSphere.radius
      }
      capsuleCamera.quaternion.copy(capsule.quaternion)
      enuToThreeVector3(companion.enuFrame.up, capsuleCamera.localUp)
      enuToThreeVector3(companion.enuVelocity, capsuleCamera.velocity)
      capsuleCamera.altitude = companion.altitudeM
      cameraRig.updateCompanion(cameraDt, {
        targets: { booster: { ...cameraTarget, altitude: derived.altitude }, capsule: capsuleCamera },
        companionPhase: companion.phase, boosterPhase: state.phase, simTimeS,
        boosterDistanceFromPadM: Math.hypot(derived.enuPosition.x, derived.enuPosition.y, derived.enuPosition.z - world.targetSurfaceY),
        boosterTouchdownTimeS, focusTarget: cameraFocus,
      })
    } else cameraRig.update(cameraDt, cameraTarget)

    // 分屏读取首个视口，并在绘制临时移动浮动原点前采集世界坐标。
    updateListener(mode, wallDt, particleContext, onLaunch)

    if (!sun.castShadow) {
      draw()
      return
    }
    const base = particleContext.rocketBase
    const orientation = cameraTarget.quaternion
    const contact = derived.groundContact
    // 倒计时只切换状态。静止期间推进的尾焰和粒子不参与阴影贴图。
    const shadowPose = [
      base.x, base.y, base.z, orientation.x, orientation.y, orientation.z, orientation.w,
      state.phase, countdownRemainingS !== undefined, contact?.surfaceY, contact?.compression, contact?.upright,
      actuator.gimbalPitch, actuator.gimbalYaw, actuator.legDeployRatio, actuator.gridfinDeployRatio, actuator.hookDeployRatio,
      ...actuator.gridfinActual, actuator.flapActual?.[0], actuator.flapActual?.[1], actuator.flapActual?.[2], actuator.flapActual?.[3],
      netCatchMechanism?.cinchRatio, netCatchMechanism?.netCenterOffset.x, netCatchMechanism?.netCenterOffset.y,
      netCatchMechanism?.netHeight, netCatchMechanism?.carriageDrop,
      netCatchMechanism?.hookEngaged ? netCatchMechanism.settleElapsed : 0,
    ]
    const sceneMoving = dt > 0 || shadowPose.some((value, index) => value !== lastShadowPose[index])
    lastShadowPose = shadowPose
    shadowSceneDirty ||= sceneMoving
    draw(sceneMoving)
  }

  function updateListener(mode: CameraMode, wallDt: number, source: ParticleContext, onLaunch: boolean): void {
    const camera = cameraRig.getActiveCameras()[0]!.camera
    cameraDisplacement.copy(audioListener.cameraPosition).negate()
    camera.getWorldPosition(audioListener.cameraPosition)
    cameraDisplacement.add(audioListener.cameraPosition)
    if (camera === lastListenerCamera && mode === audioListener.cameraMode
      && wallDt > 0 && wallDt <= TIMING.maxFrameTime && cameraDisplacement.lengthSq() < 150 ** 2) {
      cameraDisplacement.multiplyScalar(1 / wallDt).clampLength(0, 340)
      audioListener.cameraVelocity.lerp(cameraDisplacement, 1 - Math.exp(-wallDt / 0.14))
    } else {
      // 换机位、地面机位跳转或切回标签页时，位移不代表听者速度。
      audioListener.cameraVelocity.set(0, 0, 0)
    }
    lastListenerCamera = camera
    audioListener.cameraMode = mode
    audioListener.cameraRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
    audioListener.nozzlePosition.copy(source.rocketBase)
    audioListener.exhaustDirection.copy(source.rocketAxis).negate().normalize()
    audioListener.rocketVelocity.copy(cameraTarget.velocity)
    audioListener.groundClearanceM = sourceGroundClearance(source, onLaunch)
  }

  function sourceGroundClearance(source: ParticleContext, onLaunch: boolean): number {
    const { x, y, z } = source.rocketBase
    const pad = source.launchPad
    const aboveLaunchPad = onLaunch && Math.hypot(x - pad.x, z - pad.z) < 50
    const groundY = aboveLaunchPad
      ? pad.y + (setup.site === 'STARBASE' ? TOWER.mountTopHeight : 0)
      : world.surfaceHeightAt(x, z)
    return Math.max(0, y - groundY)
  }

  function getAudioListenerPose(id?: BoosterId): AudioListenerPose | null {
    if (!lastListenerCamera) return null
    if (!id || !sides || !multiTargets) return audioListener
    const source = id === 'core' ? particleContext : sides[id].context
    const target = multiTargets[id]
    const onboardOther = audioListener.cameraMode === 'ONBOARD'
      && id !== cameraRig.getActiveCameras()[0].slotInfo?.boosterId
    return {
      ...audioListener, cameraMode: onboardOther ? 'CHASE' : audioListener.cameraMode,
      nozzlePosition: source.rocketBase, exhaustDirection: source.rocketAxis.clone().negate(),
      rocketVelocity: target.velocity, groundClearanceM: sourceGroundClearance(source,
        target.phase === 'PRELAUNCH' || target.phase === 'LIFTOFF' || target.phase === 'PITCH_KICK'),
    }
  }

  function renderMulti(inputs: Readonly<Record<BoosterId, MultiBoosterRenderInput>>, coupled: boolean, focus: FocusTarget,
    countdownRemainingS?: number, wallDt = legacyWallDt(), separationTimeS: number | null = null): void {
    if (!sides || !multiTargets || !isFalconHeavy(rocket)) return
    const mode = cameraRig.getMode()
    if (mode === 'SHOWCASE') {
      const { state, derived, actuator } = inputs.core
      render(state, derived, actuator, countdownRemainingS, null, wallDt)
      return
    }
    const t = Math.max(inputs.core.state.t, inputs.sideLeft.state.t, inputs.sideRight.state.t)
    const dt = lastT === null ? 0 : Math.max(0, t - lastT)
    lastT = t
    const clock = countdownRemainingS === undefined ? t : -countdownRemainingS
    const effectsDt = lastEffectsTimeS === null ? 0 : Math.max(0, clock - lastEffectsTimeS)
    lastEffectsTimeS = clock
    const tail = countdownRemainingS === undefined && dt === 0 && wallDt > 0 && particles.hasTransientEffects()
    rocket.updateMulti(inputs, coupled, dt)
    contexts.length = 0
    for (const id of boosterIds) {
      const input = inputs[id]
      const line = id === 'core' ? trail : sides[id].trail
      const engine = id === 'core' ? plume : sides[id].plume
      const context = id === 'core' ? particleContext : sides[id].context
      const base = rocket.getBoosterBasePosition(id)
      engine.update(input.derived, input.actuator, clock)
      line.object.visible = trajectoryVisible && (!coupled || id === 'core')
      if (!coupled || id === 'core') {
        line.recordSample(enuToThreeVector3(input.worldEnuPosition, trailPosition), input.state.phase, input.state.t)
      }
      line.setDimmed(!coupled && (focus === 'twin' ? id === 'core' : id !== focus))
      context.dt = tail ? Math.min(wallDt, TIMING.maxFrameTime) : effectsDt
      context.launchPad.copy(world.launchPadPosition)
      context.landingPad = world.landingPadPositions[id]
      context.seaLanding = id === 'core' ? world.seaLanding : appliedConfig.heavySideMode === 'ASDS'
      updateParticlePose(context, rocket.boosters[id], input.state, input.derived, input.actuator, world.surfaceHeightAt(base.x, base.z))
      contexts.push(context)
      const target = multiTargets[id]
      target.position = rocket.getBoosterBodyPosition(id)
      target.quaternion = rocket.getBoosterQuaternion(id)
      enuToThreeVector3(input.worldEnuVelocity, target.velocity)
      enuToThreeVector3(input.worldEnuFrame.up, target.localUp)
      target.phase = input.state.phase
      target.altitude = input.derived.altitude
      target.touchdownTimeS = input.touchdownTimeS ?? null
      const onLaunch = target.phase === 'PRELAUNCH' || target.phase === 'LIFTOFF' || target.phase === 'PITCH_KICK'
      target.launchThrust = onLaunch ? input.actuator.throttleActual * input.actuator.enginesFiring / 9 *
        Math.max(0, 1 - base.distanceTo(world.launchPadPosition) / 300) : 0
    }
    particles.updateMulti(contexts, tail)
    world.update(t, inputs.core.state.phase)
    clouds.update(t)

    focusId = focus === 'twin' ? 'sideLeft' : focus
    cameraRig.updateMulti(Math.min(TIMING.maxFrameTime, Math.max(0, wallDt)), {
      coreExpendable: appliedConfig.heavyCoreMode === 'EXPENDABLE',
      sideOffshore: appliedConfig.heavySideMode === 'ASDS',
      coupled, focusTarget: focus, simTimeS: t, separationTimeS, landingPadPositions: world.landingPadPositions, boosters: multiTargets,
    })
    const main = cameraRig.getActiveCameras()[0].slotInfo?.boosterId ?? focus
    const listenerId = main === 'twin' ? 'sideLeft' : main
    const source = listenerId === 'core' ? particleContext : sides[listenerId].context
    cameraTarget.velocity.copy(multiTargets[listenerId].velocity)
    updateListener(mode, wallDt, source, ['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK'].includes(multiTargets[listenerId].phase))
    shadowSceneDirty ||= dt > 0
    draw(dt > 0)
  }

  function setCameraMode(mode: CameraMode): void {
    const isMultiVehicle = setup.vehicle === 'FALCON_HEAVY'
    const resolved = resolveSupportedCameraMode(mode, { isMultiVehicle, hasCompanion: setup.vehicle === 'NEW_SHEPARD',
      quality: renderQuality, viewportWidth: container.clientWidth })
    cameraRig.setMode(resolved)
    if (resolved !== mode) onFallback?.(resolved, !isMultiVehicle ? 'single-vehicle' : renderQuality !== 'high' ? 'quality' : 'viewport-width')
  }

  function transitionFromShowcaseTo(mode: CameraMode): void {
    if (mode !== 'SHOWCASE') cameraRig.startLaunchTransition(0.9, setup.vehicle === 'STARSHIP' ? world.earthCenterY : undefined)
    setCameraMode(mode)
  }

  function setPredictedPath(pointsEnu: readonly Vec3[]): void {
    setPredictedPathFor(focusId, pointsEnu)
  }

  function setPredictedPathFor(id: BoosterId, pointsEnu: readonly Vec3[]): void {
    const line = id === 'core' ? trail : sides?.[id].trail
    line?.setPredictedPath(toThreePoints(pointsEnu))
  }

  function setImpactError(radiusM: number | null): void {
    const line = focusId === 'core' ? trail : sides?.[focusId].trail
    line?.setImpactError(radiusM)
  }

  function resetTrajectory(): void {
    invalidateShadows()
    trail.reset()
    if (sides) for (const id of sideIds) {
      sides[id].trail.reset()
      sides[id].plume.reset()
    }
    rocket.reset()
    plume.reset()
    world.updateNetCatch(null)
    particles.reset()
    clouds.randomize()
    lastT = null
    lastEffectsTimeS = null
    lastListenerCamera = null
    if (cameraRig.getMode() !== 'SHOWCASE') cameraRig.resetTracking()
    else cameraRig.clearImpactShake()
  }

  function rewindTo(timeS: number): void {
    invalidateShadows()
    trail.truncateAfter(timeS)
    if (sides) for (const id of sideIds) {
      sides[id].trail.truncateAfter(timeS)
      sides[id].trail.setPredictedPath([])
      sides[id].trail.setImpactError(null)
      sides[id].plume.reset()
    }
    trail.setPredictedPath([])
    trail.setImpactError(null)
    rocket.rewindTo?.(timeS)
    plume.reset()
    particles.reset()
    lastT = null
    lastEffectsTimeS = null
    lastListenerCamera = null
    cameraRig.resetTracking()
  }

  function configChanges(next: SimConfig, nextSetup: RenderSetup) {
    const modelChanged = nextSetup.vehicle !== setup.vehicle
      || ((nextSetup.vehicle === 'CZ10B' || nextSetup.vehicle === 'zhuque3') && next.variantId !== appliedConfig.variantId)
    const worldChanged = nextSetup.site !== setup.site
      || (nextSetup.site !== 'STARBASE' && nextSetup.vehicle !== setup.vehicle)
      || next.recoveryMode !== appliedConfig.recoveryMode
      || (nextSetup.vehicle === 'FALCON_HEAVY' && (
        next.heavySideMode !== appliedConfig.heavySideMode || next.heavyCoreMode !== appliedConfig.heavyCoreMode
        || !siteDatumEquals(next.sideDroneShipLeftSite, appliedConfig.sideDroneShipLeftSite)
        || !siteDatumEquals(next.sideDroneShipRightSite, appliedConfig.sideDroneShipRightSite)
      ))
      || !siteDatumEquals(next.droneShipSite, appliedConfig.droneShipSite)
      || !siteDatumEquals(next.launchSite, appliedConfig.launchSite)
      || !siteDatumEquals(next.targetSite, appliedConfig.targetSite)
      || next.launchSite?.biome !== appliedConfig.launchSite?.biome
      || next.targetSite?.biome !== appliedConfig.targetSite?.biome
      || next.targetSite?.padShape !== appliedConfig.targetSite?.padShape
      || next.targetSite?.padHalfSize !== appliedConfig.targetSite?.padHalfSize
    return { modelChanged, worldChanged }
  }

  interface PendingScene {
    rocket?: VehicleModel
    sides?: ReturnType<typeof createSideEffects>
    plume?: PlumeSystem
    world?: WorldScenery
  }

  function disposeScene(scene: PendingScene): void {
    if (scene.sides) for (const id of sideIds) {
      scene.sides[id].trail.object.removeFromParent()
      scene.sides[id].trail.dispose()
      scene.sides[id].plume.dispose()
    }
    scene.plume?.dispose()
    scene.rocket?.dispose()
    scene.world?.dispose()
  }

  function commitScene(nextConfig: SimConfig, nextSetup: RenderSetup, next: PendingScene): void {
    invalidateShadows()
    const old: PendingScene = {}
    const root = floatingOrigin.root
    if (next.rocket && next.plume) {
      old.sides = sides
      sides = next.sides ?? null
      if (Boolean(old.sides) !== Boolean(sides)) {
        root.remove(particles.object)
        particles.dispose()
        particles = new ParticleSystem(sides ? 7000 : undefined)
        particles.setAmbientLevel(nightMode ? NIGHT_PARTICLE_AMBIENT : 1)
        root.add(particles.object)
      }
      old.rocket = rocket
      old.plume = plume
      root.remove(rocket.object)
      rocket = next.rocket
      multiTargets = createMultiCameraTargets(rocket)
      rocket.setSootEnabled?.(sootEnabled)
      plume = next.plume
      particles.setPropellant(rocket.plumeProfile.propellant)
      root.add(rocket.object)
      cameraTarget.position = rocket.getBodyPosition()
      cameraTarget.quaternion = rocket.getBodyQuaternion()
      cameraTarget.framingCenter = rocket.getFramingPosition?.()
      cameraTarget.onboardLocalOffset = rocket.getOnboardCameraOffset()
      cameraTarget.onboardLocalAim = rocket.getOnboardCameraAim()
      particleContext = createParticleContext(rocket)
    }
    if (next.world) {
      old.world = world
      root.remove(world.object)
      world = next.world
      world.setNightMode(nightMode)
      root.add(world.object)
    }
    focusId = 'core'
    cameraRig.updateLandingPadAnchor(new THREE.Vector3())
    syncCoreHardware(nextConfig)
    setup = nextSetup
    appliedConfig = nextConfig
    configureSiteCameras(nextConfig.recoveryMode)
    cameraRig.resetTracking()
    cameraRig.resetDirectorOverride()
    setCameraMode(cameraRig.getMode())
    showcaseSource = undefined
    particleContext.launchPad.copy(world.launchPadPosition)
    particleContext.targetGroundY = world.touchdownGroundY
    particleContext.seaLanding = world.seaLanding
    particles.reset()
    trail.setTargetSurfaceY(world.targetSurfaceY, nextConfig.recoveryMode !== 'NET_CATCH' && nextConfig.recoveryMode !== 'TOWER_CATCH')
    trail.setDimmed(false)
    trail.reset()
    if (sides) {
      plume.reset()
      configureTrails()
      for (const id of sideIds) {
        sides[id].trail.reset()
        sides[id].plume.reset()
      }
    }
    lastT = null
    lastEffectsTimeS = null
    lastListenerCamera = null
    disposeScene(old)
  }

  function applyConfig(nextConfig: SimConfig): void {
    const nextSetup = setupFor(nextConfig)
    const { modelChanged, worldChanged } = configChanges(nextConfig, nextSetup)
    if (!modelChanged && !worldChanged) {
      syncCoreHardware(nextConfig)
      setCameraMode(cameraRig.getMode())
      return
    }
    const next: PendingScene = {}
    try {
      if (modelChanged) {
        next.rocket = createVehicleModel(nextSetup.vehicle, steelEnvironment(nextSetup.vehicle), nextConfig.variantId)
        next.plume = corePlume(next.rocket)
        next.sides = createSideEffects(next.rocket)
        applyShadowFlags(next.rocket.object)
      }
      if (worldChanged) {
        next.world = makeWorld(nextConfig, nextSetup)
        applyShadowFlags(next.world.object)
      }
    } catch (error) {
      disposeScene(next)
      throw error
    }
    commitScene(nextConfig, nextSetup, next)
    warmupScene()
  }

  async function applyConfigAsync(nextConfig: SimConfig, { signal, onProgress }: ApplyConfigOptions = {}): Promise<{ applied: boolean }> {
    const nextSetup = setupFor(nextConfig)
    const { modelChanged, worldChanged } = configChanges(nextConfig, nextSetup)
    if (signal?.aborted) return { applied: false }
    if (!modelChanged && !worldChanged) {
      const applied = syncCoreHardware(nextConfig)
      setCameraMode(cameraRig.getMode())
      return { applied }
    }

    const next: PendingScene = {}
    let committed = false
    try {
      if (modelChanged) {
        onProgress?.('engine')
        await loadVehicleFactory(nextSetup.vehicle)
        if (signal?.aborted) return { applied: false }
        onProgress?.('models')
        await yieldToNextFrame()
        if (signal?.aborted) return { applied: false }
        next.rocket = await loadVehicleModel(nextSetup.vehicle, steelEnvironment(nextSetup.vehicle), nextConfig.variantId)
        if (signal?.aborted) return { applied: false }
        next.plume = corePlume(next.rocket)
        next.sides = createSideEffects(next.rocket)
        applyShadowFlags(next.rocket.object)
      }
      if (worldChanged) {
        if (!modelChanged) onProgress?.('models')
        await yieldToNextFrame()
        if (signal?.aborted) return { applied: false }
        next.world = makeWorld(nextConfig, nextSetup)
        applyShadowFlags(next.world.object)
        next.world.setNightMode(nightMode)
      }

      const { scene, renderer } = sceneContext
      const camera = cameraRig.getActiveCameras()[0]?.camera
      if (camera && typeof renderer.compileAsync === 'function') {
        onProgress?.('shaders')
        await yieldToNextFrame()
        if (signal?.aborted) return { applied: false }
        const staging = new THREE.Scene()
        const lighting = new THREE.Scene()
        lighting.environment = scene.environment
        lighting.environmentIntensity = scene.environmentIntensity
        lighting.fog = scene.fog
        // Match the final light set without moving anything out of the live scene.
        for (const root of floatingOrigin.root.children) {
          if ((root === rocket.object && next.rocket) || (root === world.object && next.world)) continue
          root.traverseVisible(object => { if (object instanceof THREE.Light) lighting.add(object.clone()) })
        }
        if (next.rocket) staging.add(next.rocket.object)
        if (next.world) staging.add(next.world.object)
        await postprocessing.compileSceneAsync(staging, camera, lighting)
      }
      if (signal?.aborted) return { applied: false }
      commitScene(nextConfig, nextSetup, next)
      committed = true
      return { applied: true }
    } finally {
      if (!committed) disposeScene(next)
    }
  }

  function setCatchMechanism(state: CatchMechanismState): void {
    if (state.armOpenAngle !== lastCatchMechanism?.armOpenAngle
      || state.carriageHeight !== lastCatchMechanism?.carriageHeight
      || state.quickDisconnectAngle !== lastCatchMechanism?.quickDisconnectAngle) {
      lastCatchMechanism = { ...state }
      shadowSceneDirty = true
    }
    world.setCatchMechanism(state)
  }

  /** 夜间粒子的环境照度系数：只剩月光与场站灯，白汽应是暗灰而不是自己发亮。 */
  const NIGHT_PARTICLE_AMBIENT = 0.12

  function setNightMode(night: boolean): void {
    if (nightMode !== night) invalidateShadows()
    nightMode = night
    sceneContext.setNightMode(night)
    sky.setNightMode(night)
    clouds.setNightMode(night)
    world.setNightMode(night)
    particles.setAmbientLevel(night ? NIGHT_PARTICLE_AMBIENT : 1)
  }

  function dispose(): void {
    lastListenerCamera = null
    disposeScene({ rocket, plume, world, sides })
    trail.dispose()
    particles.dispose()
    sky.dispose()
    clouds.dispose()
    cameraRig.dispose()
    postprocessing.dispose()
    sceneContext.dispose()
  }

  const renderer: Renderer = {
    render,
    renderMulti,
    update: render,
    getAudioListenerPose,
    triggerImpact(kind, shakeIntensity = 0) {
      particles.triggerImpactBurst(isFalconHeavy(rocket) ? rocket.getBoosterBasePosition(focusId) : rocket.getBasePosition(), kind)
      if (shakeIntensity > 0) cameraRig.triggerImpactShake(shakeIntensity)
    },
    setCameraMode,
    setTriSplitLayout(layout) { cameraRig.setTriSplitLayout(layout) },
    getTriSplitLayout: () => cameraRig.getTriSplitLayout(),
    swapDirectorPip() { cameraRig.swapDirectorPip() },
    resetDirectorOverride() { cameraRig.resetDirectorOverride() },
    setDirectorManualMain(target) { cameraRig.setDirectorManualMain(target) },
    setDirectorCompanionMain(target) { cameraRig.setDirectorCompanionMain(target) },
    isTriSplitSupported: () => isTriSplitAvailable(renderQuality, container.clientWidth, setup.vehicle === 'FALCON_HEAVY'),
    getActiveViewportSlots: () => cameraRig.getActiveCameras().map(({ slotInfo, viewport }) => slotInfo ?? {
      role: 'main', boosterId: focusId, left: viewport.x, top: Math.max(1, container.clientHeight) - viewport.y - viewport.height,
      width: viewport.width, height: viewport.height,
    }),
    setOnCameraModeFallback(cb) { onFallback = cb ? mode => cb(mode) : undefined },
    applyViewInput(yawDeltaRad, pitchDeltaRad, zoomDelta) { cameraRig.applyViewInput(yawDeltaRad, pitchDeltaRad, zoomDelta) },
    resetView() { cameraRig.resetView() },
    transitionFromShowcaseTo,
    setShowcaseStage(stage) { cameraRig.setShowcaseStage(stage) },
    setShowcaseParallax(nx, ny) { cameraRig.setShowcaseParallax(nx, ny) },
    setReducedMotion(reduced) { cameraRig.setReducedMotion(reduced) },
    setCameraShakeEnabled(enabled) { cameraRig.setShakeEnabled(enabled) },
    setSootEnabled(enabled) {
      sootEnabled = enabled
      rocket.setSootEnabled?.(enabled)
    },
    setQuality(quality) {
      if (renderQuality !== quality) invalidateShadows()
      renderQuality = quality
      sceneContext.setQuality(quality)
      postprocessing.setQuality(quality)
      setCameraMode(cameraRig.getMode())
    },
    resize,
    dispose,
    setPredictedPath,
    setPredictedPathFor,
    setImpactError,
    setTrajectoryVisible(visible) { trajectoryVisible = visible },
    resetTrajectory,
    rewindTo,
    applyConfig,
    applyConfigAsync,
    setNightMode,
    setCatchMechanism,
  }
  return { renderer, warmupScene, drawFirstFrame: draw }
}
