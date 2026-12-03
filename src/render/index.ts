/**
 * 渲染层统一出口。
 *
 * 组装 scene / rocket / plume / world / trajectory / cameras，实现
 * docs/04 第 6 节要求的 Renderer 接口。签名锁定，装配点在 src/main.ts（阶段 2）。
 */

import * as THREE from 'three'
import type { ActuatorState, CatchMechanismState, DerivedState, GeodeticSite, SimConfig, Vec3, VehicleState } from '@/types'
import { createSceneContext, setSunShadowForAltitude, type RenderQuality } from './scene'
import { RocketModel, TOTAL_LENGTH as FALCON9_LENGTH } from './rocket'
import { BOOSTER_LENGTH, SuperHeavyModel } from './superHeavy'
import { SHIP_LENGTH, StarshipModel } from './starship'
import type { VehicleModel } from './vehicleModel'
import { renderSetupEquals, renderSetupFor, type RenderSetup, type RenderVehicle } from './renderSetup'
import { PlumeSystem } from './plume'
import { WorldScenery, launchPadWorldPosition } from './world'
import { TrajectoryTrail, toThreePoints } from './trajectory'
import { CameraRig } from './cameras'
import type { CameraMode, CameraTarget } from './cameras'
import { enuToThreeVector3, threeToEnuVector3 } from './adapters'
import { SkyAtmosphere } from './sky'
import { CloudLayer } from './clouds'
import { ParticleSystem, type ParticleContext } from './particles'
import { SITES, STARBASE_SITES, TIMING, TOWER } from '@/core/constants'
import { PostProcessingPipeline } from './postprocessing'
import { applyShadowFlags } from './shadowRig'
import { FloatingOrigin } from './floatingOrigin'

export type { CameraMode } from './cameras'
export type { RenderQuality } from './scene'
export type { RenderSetup } from './renderSetup'

export interface Renderer {
  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, countdownRemainingS?: number): void
  setCameraMode(mode: CameraMode): void
  setShowcaseParallax(nx: number, ny: number): void
  setReducedMotion(reduced: boolean): void
  transitionFromShowcaseTo(mode: CameraMode): void
  setCameraShakeEnabled(enabled: boolean): void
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
  resetTrajectory(): void
  /**
   * 布景随配置重建：`recoveryMode` 或 `droneShipSite` 变化时，`WorldScenery`
   * 必须整体换掉——否则 ASDS 下画面仍是构造时那一份 RTLS 布景（陆地色块/
   * LC-39A 建筑群/RTLS 着陆坪），而箭体 ENU 原点已经切到驳船，两者对不上。
   * 两个字段都没变时直接返回，避免重建场站网格和 GPU 贴图。
   */
  applyConfig(config: SimConfig): void
  /** 夜间模式（docs/12 S9b）：关掉太阳、天空转夜空，场景靠发动机光与场站灯照明。 */
  setNightMode(night: boolean): void
  /** 星舰基地发射塔机构状态（滑车、夹臂、加注臂）；其他场站下为空操作。 */
  setCatchMechanism(state: CatchMechanismState): void
}

export interface RendererOptions {
  /** 强制指定箭型与场站（演示页面用）；缺省按 `config` 映射，见 renderSetup.ts */
  setup?: RenderSetup
}

const SHOWCASE_SPANS: Record<RenderVehicle, number> = {
  FALCON9: FALCON9_LENGTH,
  SUPER_HEAVY: BOOSTER_LENGTH + SHIP_LENGTH,
  STARSHIP: SHIP_LENGTH,
}

function createVehicleModel(vehicle: RenderVehicle): VehicleModel {
  switch (vehicle) {
    case 'FALCON9':
      return new RocketModel()
    case 'SUPER_HEAVY':
      return new SuperHeavyModel()
    case 'STARSHIP':
      return new StarshipModel()
  }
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
  const sceneContext = createSceneContext(container)
  const setupFor = (c: SimConfig): RenderSetup => options.setup ?? renderSetupFor(c)
  let setup = setupFor(config)
  // 箭体与尾焰随箭型重建（见 applyConfig），布景随场站 / 回收剖面重建，故都不用 const
  let rocket = createVehicleModel(setup.vehicle)
  let plume = new PlumeSystem(rocket)
  let world = new WorldScenery({ recoveryMode: config.recoveryMode, droneShipSite: config.droneShipSite, site: setup.site })
  const trail = new TrajectoryTrail()
  const sky = new SkyAtmosphere()
  const clouds = new CloudLayer()
  const particles = new ParticleSystem()
  const postprocessing = new PostProcessingPipeline(sceneContext.renderer, sceneContext.scene)
  // 尾焰网格挂在箭体的发动机挂点下，必须在 PlumeSystem 构造之后再设阴影标志
  // ——applyShadowFlags 按"半透明不参与"把它们排除（见该函数注释）。
  applyShadowFlags(rocket.object)
  applyShadowFlags(world.object)

  // 记录当前布景的配置，applyConfig 据此判断是否需要重建。
  let nightMode = false
  let appliedRecoveryMode = config.recoveryMode
  let appliedDroneShipSite = config.droneShipSite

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
  const initialPad = launchPadWorldPosition(config.recoveryMode, config.droneShipSite, setup.site)
  const cameraRig = new CameraRig(
    sceneContext.renderer.domElement, initialPad, new THREE.Vector3(),
    (x, z) => world.surfaceHeightAt(x, z),
  )
  cameraRig.setTowerCameraPosition(towerCameraPosition(setup, initialPad))
  const cameraLocalUp = new THREE.Vector3()
  const showcaseCenter = new THREE.Vector3()
  const cameraTarget: CameraTarget = {
    position: rocket.getBodyPosition(),
    quaternion: rocket.getBodyQuaternion(),
    velocity: new THREE.Vector3(),
    onboardLocalOffset: rocket.getOnboardCameraOffset(),
    onboardLocalAim: rocket.getOnboardCameraAim(),
  }

  let lastT: number | null = null
  let lastEffectsTimeS: number | null = null
  /**
   * 相机阻尼用的**墙钟**上一帧时刻，与仿真时间分开记。
   *
   * 箭体动作（着陆腿展开插值）该跟仿真时间走——暂停时它本就不该继续动。
   * 但相机是界面行为：`expDamp` 在 `dt <= 0` 时原样返回，若也喂仿真时间，
   * 暂停时 dt 恒为 0，用户拖拽改了目标偏移却永远追不过去，表现为"相机完全
   * 不响应鼠标"。即便在运行中，仿真时间还会被 timeScale 缩放，0.25 倍速下
   * 相机跟手速度也跟着慢 4 倍。两个时钟必须分开。
   */
  let lastFrameMs: number | null = null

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
    launchPad: launchPadWorldPosition(config.recoveryMode, config.droneShipSite, setup.site),
    targetGroundY: touchdownGroundY(config.recoveryMode, config.droneShipSite, setup),
    seaLanding: setup.site === 'CAPE' && config.recoveryMode === 'ASDS',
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
    sky.update(camera, setup.vehicle === 'STARSHIP', world.earthCenterY)
    camera.getWorldPosition(cameraWorldPosition)
    clouds.updateForCamera(cameraWorldPosition, world.earthCenterY)
  }

  function warmupScene(): void {
    const { renderer, scene } = sceneContext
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
      if (particles.liveCount === 0) geometry.instanceCount = 1
      updateAtmosphere(active.camera)
      renderer.compile(scene, active.camera)
      postprocessing.renderViewport(0, active.camera, active.viewport)
    } finally {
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

  function render(): void {
    const active = cameraRig.getActiveCameras()
    // 箭体几何中心：阴影窗口的焦点。返回的是 RocketModel 内部复用的暂存向量，只读。
    const focus = rocket.getBodyPosition()
    active.forEach(({ camera, viewport }, index) => {
      updateAtmosphere(camera)
      // 阴影窗口同理按当前相机的观察距离各摆一次：three 每次 render 都会重画
      // 阴影贴图（shadowMap.autoUpdate），分屏两个视口各自得到匹配自己距离的窗口，
      // 不多花一次阴影绘制。
      if (sceneContext.sun.castShadow) {
        sceneContext.shadowRig.update(focus, cameraWorldPosition.distanceTo(focus))
      }
      floatingOrigin.render(camera, setup.vehicle === 'STARSHIP', () => {
        postprocessing.renderViewport(index, camera, viewport)
      })
    })
    postprocessing.releaseSlotsFrom(active.length)
  }

  function update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, countdownRemainingS?: number): void {
    const showcase = cameraRig.getMode() === 'SHOWCASE'
    if (showcase && setup.vehicle === 'STARSHIP') {
      // 星舰的运行起点在 EI，大厅只把模型摆到 Starbase 台面。
      derived = {
        ...derived, targetEnuFrame: undefined, heatFlux: 0, altitude: STARBASE_SITES.mount.elevation,
        pitch: Math.PI / 2, yaw: 0, roll: 0, enuVelocity: { x: 0, y: 0, z: 0 },
        enuPosition: { ...threeToEnuVector3(particleContext.launchPad), z: particleContext.launchPad.y + TOWER.mountTopHeight },
      }
    }
    setSunShadowForAltitude(sceneContext.sun, derived.altitude)
    const dt = lastT === null ? 0 : Math.max(0, state.t - lastT)
    lastT = state.t
    // 建压时箭体和仿真时钟静止，尾焰与水汽仍随倒计时推进。归零后两套时间自然接续。
    const effectsTimeS = countdownRemainingS === undefined ? state.t : -countdownRemainingS
    const effectsDt = lastEffectsTimeS === null ? 0 : Math.max(0, effectsTimeS - lastEffectsTimeS)
    lastEffectsTimeS = effectsTimeS

    rocket.update(state, derived, actuator, dt)
    plume.update(derived, actuator, effectsTimeS)
    world.update(state.t)
    clouds.update(state.t)

    if (!showcase) trail.recordSample(enuToThreeVector3(derived.enuPosition), state.phase)

    particleContext.phase = state.phase
    particleContext.dt = countdownRemainingS === undefined ? dt : Math.min(effectsDt, TIMING.maxFrameTime)
    particleContext.rocketBase.copy(rocket.getBasePosition())
    particleContext.rocketAxis.set(0, 1, 0).applyQuaternion(rocket.getBodyQuaternion())
    particleContext.enginesFiring = actuator.enginesFiring
    particleContext.throttle = actuator.throttleActual
    particleContext.altitude = derived.altitude
    particleContext.rcsFiring = actuator.rcsFiring
    if (actuator.rcsFiring) {
      rocket.object.updateMatrixWorld()
      rocket.getRcsMounts().forEach((mount, k) => {
        const nozzle = rcsNozzles[k]!
        mount.getWorldPosition(nozzle.position)
        // 挂载点局部 +X 是径向朝外（rocket.ts 的约定）
        nozzle.direction.set(1, 0, 0).applyQuaternion(mount.getWorldQuaternion(rcsWorldQuaternion))
      })
    }
    particles.update(particleContext)

    // 上限 0.1 s：切走标签页再切回来时两帧间隔可能是几秒，不限幅会让相机瞬移。
    const nowMs = performance.now()
    const cameraDt = lastFrameMs === null ? 0 : Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000))
    lastFrameMs = nowMs

    cameraTarget.position = rocket.getBodyPosition()
    cameraTarget.quaternion = rocket.getBodyQuaternion()
    if (showcase) {
      const span = SHOWCASE_SPANS[setup.vehicle]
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

    render()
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
    trail.reset()
    rocket.reset()
    particles.reset()
    lastT = null
    lastEffectsTimeS = null
    if (cameraRig.getMode() !== 'SHOWCASE') cameraRig.resetTracking()
  }

  /** 箭型变了：箭体模型与挂在它挂点上的尾焰整体换掉。 */
  function rebuildVehicle(vehicle: RenderVehicle): void {
    floatingOrigin.root.remove(rocket.object)
    plume.dispose()
    rocket.dispose()
    rocket = createVehicleModel(vehicle)
    plume = new PlumeSystem(rocket)
    cameraTarget.onboardLocalOffset = rocket.getOnboardCameraOffset()
    cameraTarget.onboardLocalAim = rocket.getOnboardCameraAim()
    applyShadowFlags(rocket.object)
    floatingOrigin.root.add(rocket.object)
    rcsNozzles = rocket.getRcsMounts().map(() => ({ position: new THREE.Vector3(), direction: new THREE.Vector3() }))
    particleContext.rcsNozzles = rcsNozzles
    trail.reset()
    lastT = null
    lastEffectsTimeS = null
  }

  function applyConfig(newConfig: SimConfig): void {
    const newSetup = setupFor(newConfig)
    if (
      renderSetupEquals(newSetup, setup) &&
      newConfig.recoveryMode === appliedRecoveryMode &&
      geodeticSiteEquals(newConfig.droneShipSite, appliedDroneShipSite)
    ) {
      return
    }
    if (newSetup.vehicle !== setup.vehicle) rebuildVehicle(newSetup.vehicle)
    setup = newSetup
    appliedRecoveryMode = newConfig.recoveryMode
    appliedDroneShipSite = newConfig.droneShipSite

    floatingOrigin.root.remove(world.object)
    world.dispose()
    world = new WorldScenery({ recoveryMode: appliedRecoveryMode, droneShipSite: appliedDroneShipSite, site: setup.site })
    applyShadowFlags(world.object)
    world.setNightMode(nightMode)
    floatingOrigin.root.add(world.object)

    // PAD 机位的发射台锚点绑死在构造时那次 launchPadWorldPosition，布景重建后
    // 必须同步告诉 CameraRig，否则镜头继续盯着旧坐标（见该方法注释）。
    const padPosition = launchPadWorldPosition(appliedRecoveryMode, appliedDroneShipSite, setup.site)
    cameraRig.updateLaunchPadAnchor(padPosition)
    cameraRig.setTowerCameraPosition(towerCameraPosition(setup, padPosition))
    cameraRig.resetTracking()
    particleContext.launchPad.copy(padPosition)
    particleContext.targetGroundY = touchdownGroundY(appliedRecoveryMode, appliedDroneShipSite, setup)
    particleContext.seaLanding = setup.site === 'CAPE' && appliedRecoveryMode === 'ASDS'
    particles.reset()
    // rebuildVehicle 也从此入口调用；等场站和箭体都就绪后只预热一帧。
    warmupScene()
  }

  function setCatchMechanism(state: CatchMechanismState): void {
    world.setCatchMechanism(state)
  }

  /** 夜间粒子的环境照度系数：只剩月光与场站灯，白汽应是暗灰而不是自己发亮。 */
  const NIGHT_PARTICLE_AMBIENT = 0.12

  function setNightMode(night: boolean): void {
    nightMode = night
    sceneContext.setNightMode(night)
    sky.setNightMode(night)
    clouds.setNightMode(night)
    world.setNightMode(night)
    particles.setAmbientLevel(night ? NIGHT_PARTICLE_AMBIENT : 1)
  }

  function dispose(): void {
    rocket.dispose()
    plume.dispose()
    world.dispose()
    trail.dispose()
    particles.dispose()
    sky.dispose()
    clouds.dispose()
    cameraRig.dispose()
    postprocessing.dispose()
    sceneContext.dispose()
  }

  warmupScene()
  return {
    update,
    setCameraMode,
    transitionFromShowcaseTo,
    setShowcaseParallax(nx, ny) { cameraRig.setShowcaseParallax(nx, ny) },
    setReducedMotion(reduced) { cameraRig.setReducedMotion(reduced) },
    setCameraShakeEnabled(enabled) { cameraRig.setShakeEnabled(enabled) },
    setQuality(quality) {
      sceneContext.setQuality(quality)
      postprocessing.setQuality(quality)
    },
    resize,
    dispose,
    setPredictedPath,
    setImpactError,
    resetTrajectory,
    applyConfig,
    setNightMode,
    setCatchMechanism,
  }
}

/**
 * `GeodeticSite | null` 的值相等比较——`SimConfig.droneShipSite` 每次
 * `onSolveDroneShipPlacement` 解算都会产出一个新对象，即使坐标相同，引用
 * 相等判断（`===`）也永远为假，会导致布景每次面板互动都误判"变了"而重建。
 */
function geodeticSiteEquals(a: GeodeticSite | null, b: GeodeticSite | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return a.latitude === b.latitude && a.longitude === b.longitude && a.elevation === b.elevation
}

/**
 * 回收目标处触地面的世界 y（场景原点）：仿真把触地判据钉在海平面，场景原点锚在
 * 目标点名义地表，所以触地面在 y = −站点海拔（E56，与 world.ts buildTargetSite 同口径）。
 * 星舰基地不在地面触地（发射台起飞、夹臂捕获），地面就是名义地表 y = 0。
 */
function touchdownGroundY(
  recoveryMode: SimConfig['recoveryMode'],
  droneShipSite: GeodeticSite | null,
  setup: RenderSetup,
): number {
  // 星舰基地的发射台台面是捕获失败后的接触面。
  if (setup.site === 'STARBASE') return launchPadWorldPosition(recoveryMode, droneShipSite, 'STARBASE').y + TOWER.mountTopHeight
  const site = recoveryMode === 'RTLS' ? SITES.landingZone : (droneShipSite ?? SITES.droneShip)
  return -site.elevation
}
