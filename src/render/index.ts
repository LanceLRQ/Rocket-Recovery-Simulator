/**
 * 渲染层统一出口。
 *
 * 组装 scene / rocket / plume / world / trajectory / cameras，实现
 * docs/04 第 6 节要求的 Renderer 接口。签名锁定，装配点在 src/main.ts（阶段 2）。
 */

import * as THREE from 'three'
import type { ActuatorState, AudioListenerPose, CatchMechanismState, DerivedState, NetCatchMechanismState, RenderInterpolation, SimConfig, Vec3, VehicleState } from '@/types'
import { createSceneContext, setSunShadowForAltitude, type SceneOptions } from './scene'
import type { RenderQuality } from './quality'
import { vehicleSpec } from '@/vehicle/spec'
import type { PlumePropellant, VehicleModel } from './vehicleModel'
import { getCachedVehicleFactory, loadVehicleFactory, loadVehicleModel } from './vehicleLoader'
import { yieldToNextFrame } from './nextFrame'
import { renderSetupFor, type RenderSetup, type RenderVehicle } from './renderSetup'
import { PlumeSystem } from './plume'
import { WorldScenery } from './world'
import { TrajectoryTrail, toThreePoints } from './trajectory'
import { CameraRig, netCatchTowerView } from './cameras'
import type { CameraMode, CameraTarget, ShowcaseStage } from './cameras'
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

const PARTICLE_GLOW_COLORS: Record<PlumePropellant, readonly [number, number, number]> = {
  KEROSENE: [1.0, 0.55, 0.20],
  METHANE: [0.36, 0.68, 1.0],
}

export interface Renderer {
  render(state: VehicleState, derived: DerivedState, actuator: ActuatorState, countdownRemainingS?: number, netCatchMechanism?: NetCatchMechanismState | null, wallDt?: number, previous?: RenderInterpolation | null): void
  /** 最近一帧的场景世界坐标。数据由渲染器复用，只在当前帧内读取。 */
  getAudioListenerPose(): AudioListenerPose | null
  triggerImpact(kind: ImpactBurstKind, shakeIntensity?: number): void
  /** 兼容既有演示页。 */
  update: Renderer['render']
  setCameraMode(mode: CameraMode): void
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
  let plume = new PlumeSystem(rocket)
  const makeWorld = (config: SimConfig, { site, vehicle }: RenderSetup) =>
    new WorldScenery({ ...config, site, vehicle })
  let world = makeWorld(config, setup)
  const trail = new TrajectoryTrail((x, z) => world.surfaceHeightAt(x, z))
  let trajectoryVisible = true
  trail.setTargetSurfaceY(world.targetSurfaceY, config.recoveryMode !== 'NET_CATCH' && config.recoveryMode !== 'TOWER_CATCH')
  const sky = new SkyAtmosphere()
  const clouds = new CloudLayer()
  clouds.randomize()
  const particles = new ParticleSystem()
  particles.setGlowColor(...PARTICLE_GLOW_COLORS[rocket.plumeProfile.propellant])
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
    const viewDirection = wenchang
      ? new THREE.Vector3(1, 0, -0.35)
      : cape
        ? new THREE.Vector3(0.18, 0, -0.98)
        : undefined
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
  let rcsNozzles = rocket.getRcsMounts().map(() => ({ position: new THREE.Vector3(), direction: new THREE.Vector3() }))
  const particleContext: ParticleContext = {
    phase: 'PRELAUNCH',
    dt: 0,
    rocketBase: new THREE.Vector3(),
    rocketAxis: new THREE.Vector3(),
    enginesFiring: 0,
    throttle: 0,
    altitude: 0,
    rcsFiring: false,
    rcsNozzles,
    launchPad: initialPad.clone(),
    targetGroundY: world.touchdownGroundY,
    seaLanding: world.seaLanding,
  }
  const rcsWorldQuaternion = new THREE.Quaternion()

  function resize(): void {
    const width = Math.max(1, container.clientWidth)
    const height = Math.max(1, container.clientHeight)
    sceneContext.resize(width, height)
    cameraRig.resize(width, height)
    // Line2 的像素线宽由 resolution uniform 换算，不同步这里的话窗口一改
    // 线宽就会连带错掉（这是 Line2 相对 LineBasicMaterial 多出来的一条约束）。
    trail.setResolution(width, height)
  }
  resize()

  /** render() 热路径复用的相机世界坐标暂存。 */
  const cameraWorldPosition = new THREE.Vector3()

  function updateAtmosphere(camera: THREE.Camera): void {
    // 分屏视口的海拔可以差几十公里，天空和云场必须在当前视口绘制前同步。
    sky.update(camera, setup.vehicle === 'STARSHIP' || world.gobiLanding, world.earthCenterY)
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
    const rebase = setup.vehicle === 'STARSHIP' || world.gobiLanding
    // 箭体几何中心：阴影窗口的焦点。返回的是 RocketModel 内部复用的暂存向量，只读。
    const focus = rocket.getBodyPosition()
    active.forEach(({ camera, viewport }, index) => {
      updateAtmosphere(camera)
      const rigChanged = sun.castShadow && shadowRig.update(focus, cameraWorldPosition.distanceTo(focus), !split && !sceneMoving)
      renderer.shadowMap.needsUpdate = sun.castShadow && (split || rigChanged || shadowSceneDirty)
      floatingOrigin.render(camera, rebase, () => {
        // 浮动原点只平移坐标系。复用贴图时，用当前视口的相对坐标更新采样矩阵。
        if (rebase && sun.castShadow && !renderer.shadowMap.needsUpdate) sun.shadow.updateMatrices(sun)
        postprocessing.renderViewport(index, camera, viewport)
      })
    })
    if (sun.castShadow) shadowSceneDirty = false
    postprocessing.releaseSlotsFrom(active.length)
  }

  function render(
    state: VehicleState, derived: DerivedState, actuator: ActuatorState,
    countdownRemainingS?: number, netCatchMechanism: NetCatchMechanismState | null = null,
    wallDt = legacyWallDt(), previous: RenderInterpolation | null = null,
  ): void {
    const mode = cameraRig.getMode()
    const showcase = mode === 'SHOWCASE'
    trail.object.visible = trajectoryVisible
    // 历史轨迹只记录物理步，亚步长绘制不会产生额外轨迹点。
    if (!showcase) trail.recordSample(enuToThreeVector3(derived.enuPosition, trailPosition), state.phase, state.t)
    pose.sample(state, derived, previous)
    state = pose.state
    derived = pose.derived
    if (showcase && setup.vehicle === 'STARSHIP') {
      // 星舰的运行起点在 EI，大厅只把模型摆到 Starbase 台面。
      if (derived !== showcaseSource) {
        const pad = particleContext.launchPad
        showcaseSource = derived
        showcaseDerived = {
          ...derived, localEnuFrame: undefined, targetEnuFrame: undefined, heatFlux: 0, altitude: world.launchElevation,
          pitch: Math.PI / 2, yaw: 0, roll: 0, enuVelocity: { x: 0, y: 0, z: 0 },
          enuPosition: { x: pad.x, y: -pad.z, z: pad.y + TOWER.mountTopHeight },
        }
      }
      derived = showcaseDerived
    }
    const localGroundY = world.gobiLanding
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

    rocket.update(state, derived, actuator, dt, netCatchMechanism)
    plume.update(derived, actuator, effectsTimeS)
    world.update(state.t, state.phase)
    world.updateNetCatch(netCatchMechanism)
    clouds.update(state.t)

    // 停机时用墙钟推进现有粒子，冻结的箭体状态不再连续发射粒子。
    const impactTailOnly = countdownRemainingS === undefined && dt === 0 && wallDt > 0 && particles.hasTransientEffects()
    particleContext.phase = state.phase
    particleContext.dt = countdownRemainingS !== undefined ? Math.min(effectsDt, TIMING.maxFrameTime)
      : impactTailOnly ? Math.min(wallDt, TIMING.maxFrameTime) : dt
    particleContext.rocketBase.copy(rocket.getBasePosition())
    particleContext.rocketAxis.set(0, 1, 0).applyQuaternion(rocket.getBodyQuaternion())
    particleContext.enginesFiring = actuator.enginesFiring
    particleContext.throttle = actuator.throttleActual
    particleContext.altitude = derived.altitude
    particleContext.targetGroundY = localGroundY ?? world.touchdownGroundY
    particleContext.rcsFiring = actuator.rcsFiring
    particleContext.reentry = setup.vehicle === 'STARSHIP' ? rocket.getReentryParticles?.() : undefined
    if (actuator.rcsFiring) {
      rocket.object.updateMatrixWorld()
      const mounts = rocket.getRcsMounts()
      for (let k = 0; k < mounts.length; k++) {
        const mount = mounts[k]!
        const nozzle = rcsNozzles[k]!
        mount.getWorldPosition(nozzle.position)
        // 挂载点局部 +X 是径向朝外（rocket.ts 的约定）
        nozzle.direction.set(1, 0, 0).applyQuaternion(mount.getWorldQuaternion(rcsWorldQuaternion))
      }
    }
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
    cameraRig.update(cameraDt, cameraTarget)

    // 分屏读取首个视口，并在绘制临时移动浮动原点前采集世界坐标。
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
    audioListener.nozzlePosition.copy(particleContext.rocketBase)
    audioListener.exhaustDirection.copy(particleContext.rocketAxis).negate().normalize()
    audioListener.rocketVelocity.copy(cameraTarget.velocity)
    const { x, y, z } = audioListener.nozzlePosition
    const pad = particleContext.launchPad
    const aboveLaunchPad = onLaunch && Math.hypot(x - pad.x, z - pad.z) < 50
    const groundY = aboveLaunchPad
      ? pad.y + (setup.site === 'STARBASE' ? TOWER.mountTopHeight : 0)
      : world.surfaceHeightAt(x, z)
    audioListener.groundClearanceM = Math.max(0, y - groundY)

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

  function setCameraMode(mode: CameraMode): void {
    cameraRig.setMode(mode)
  }

  function transitionFromShowcaseTo(mode: CameraMode): void {
    if (mode !== 'SHOWCASE') cameraRig.startLaunchTransition(0.9, setup.vehicle === 'STARSHIP' ? world.earthCenterY : undefined)
    setCameraMode(mode)
  }

  function setPredictedPath(pointsEnu: readonly Vec3[]): void {
    trail.setPredictedPath(toThreePoints(pointsEnu))
  }

  function setImpactError(radiusM: number | null): void {
    trail.setImpactError(radiusM)
  }

  function resetTrajectory(): void {
    invalidateShadows()
    trail.reset()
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
    rocket.rewindTo?.(timeS)
    plume.reset()
    particles.reset()
    lastT = null
    lastEffectsTimeS = null
    lastListenerCamera = null
    setPredictedPath([])
    setImpactError(null)
    cameraRig.resetTracking()
  }

  function configChanges(next: SimConfig, nextSetup: RenderSetup) {
    const modelChanged = nextSetup.vehicle !== setup.vehicle
      || ((nextSetup.vehicle === 'CZ10B' || nextSetup.vehicle === 'zhuque3') && next.variantId !== appliedConfig.variantId)
    const worldChanged = nextSetup.site !== setup.site
      || (nextSetup.site !== 'STARBASE' && nextSetup.vehicle !== setup.vehicle)
      || next.recoveryMode !== appliedConfig.recoveryMode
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
    plume?: PlumeSystem
    world?: WorldScenery
  }

  function disposeScene(scene: PendingScene): void {
    scene.plume?.dispose()
    scene.rocket?.dispose()
    scene.world?.dispose()
  }

  function commitScene(nextConfig: SimConfig, nextSetup: RenderSetup, next: PendingScene): void {
    invalidateShadows()
    const old: PendingScene = {}
    const root = floatingOrigin.root
    if (next.rocket && next.plume) {
      old.rocket = rocket
      old.plume = plume
      root.remove(rocket.object)
      rocket = next.rocket
      rocket.setSootEnabled?.(sootEnabled)
      plume = next.plume
      particles.setGlowColor(...PARTICLE_GLOW_COLORS[rocket.plumeProfile.propellant])
      root.add(rocket.object)
      cameraTarget.position = rocket.getBodyPosition()
      cameraTarget.quaternion = rocket.getBodyQuaternion()
      cameraTarget.framingCenter = rocket.getFramingPosition?.()
      cameraTarget.onboardLocalOffset = rocket.getOnboardCameraOffset()
      cameraTarget.onboardLocalAim = rocket.getOnboardCameraAim()
      rcsNozzles = rocket.getRcsMounts().map(() => ({ position: new THREE.Vector3(), direction: new THREE.Vector3() }))
      particleContext.rcsNozzles = rcsNozzles
    }
    if (next.world) {
      old.world = world
      root.remove(world.object)
      world = next.world
      world.setNightMode(nightMode)
      root.add(world.object)
    }
    setup = nextSetup
    appliedConfig = nextConfig
    configureSiteCameras(nextConfig.recoveryMode)
    cameraRig.resetTracking()
    showcaseSource = undefined
    particleContext.launchPad.copy(world.launchPadPosition)
    particleContext.targetGroundY = world.touchdownGroundY
    particleContext.seaLanding = world.seaLanding
    particles.reset()
    trail.setTargetSurfaceY(world.targetSurfaceY, nextConfig.recoveryMode !== 'NET_CATCH' && nextConfig.recoveryMode !== 'TOWER_CATCH')
    trail.reset()
    lastT = null
    lastEffectsTimeS = null
    lastListenerCamera = null
    disposeScene(old)
  }

  function applyConfig(nextConfig: SimConfig): void {
    const nextSetup = setupFor(nextConfig)
    const { modelChanged, worldChanged } = configChanges(nextConfig, nextSetup)
    if (!modelChanged && !worldChanged) return
    const next: PendingScene = {}
    try {
      if (modelChanged) {
        next.rocket = createVehicleModel(nextSetup.vehicle, steelEnvironment(nextSetup.vehicle), nextConfig.variantId)
        next.plume = new PlumeSystem(next.rocket)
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
    if (signal?.aborted || (!modelChanged && !worldChanged)) return { applied: false }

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
        next.plume = new PlumeSystem(next.rocket)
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
    disposeScene({ rocket, plume, world })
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
    update: render,
    getAudioListenerPose: () => lastListenerCamera ? audioListener : null,
    triggerImpact(kind, shakeIntensity = 0) {
      particles.triggerImpactBurst(rocket.getBasePosition(), kind)
      if (shakeIntensity > 0) cameraRig.triggerImpactShake(shakeIntensity)
    },
    setCameraMode,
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
    },
    resize,
    dispose,
    setPredictedPath,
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
