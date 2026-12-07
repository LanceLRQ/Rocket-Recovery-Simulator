// @vitest-environment jsdom
import * as THREE from 'three'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { missionConfig } from '@/vehicle/missions'
import { createRenderer } from './index'
import { superHeavyDemo } from './demoStarship'
import { FloatingOrigin } from './floatingOrigin'
import { ParticleSystem } from './particles'
import { TrajectoryTrail } from './trajectory'
import { PlumeSystem } from './plume'
import { RocketModel } from './rocket'
import { ShadowRig } from './shadowRig'
import { SUN_DIRECTION } from './sky'
import { Zhuque3Model } from './zhuque3'
import { getCachedVehicleFactory, loadVehicleFactory } from './vehicleLoader'
import { WorldScenery } from './world'

const context = vi.hoisted(() => ({ compileAsync: vi.fn(), getContext: vi.fn(), renderViewport: vi.fn(), scene: undefined as THREE.Scene | undefined }))

vi.mock('./scene', async importOriginal => {
  const actual = await importOriginal<typeof import('./scene')>()
  return {
    ...actual,
    createSceneContext: () => {
      const scene = new THREE.Scene()
      const sun = new THREE.DirectionalLight()
      scene.add(sun, sun.target)
      context.scene = scene
      return {
        scene, sun,
        shadowRig: new ShadowRig(sun, SUN_DIRECTION),
        renderer: { domElement: document.createElement('canvas'), shadowMap: {}, getContext: context.getContext, compileAsync: context.compileAsync },
        resize: vi.fn(), dispose: vi.fn(), steelEnvironment: vi.fn(), setQuality: vi.fn(),
      }
    },
  }
})

vi.mock('./postprocessing', () => ({
  PostProcessingPipeline: class {
    compileSceneAsync = context.compileAsync
    renderViewport = context.renderViewport
    setQuality() {}
    releaseSlotsFrom() {}
    dispose() {}
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
  context.compileAsync.mockReset()
  context.getContext.mockReset()
  context.renderViewport.mockReset()
})

it('同一箭型复用在途模块 Promise 和已加载的模型工厂', async () => {
  const pending = loadVehicleFactory('CZ10B')
  expect(loadVehicleFactory('CZ10B')).toBe(pending)
  const factory = await pending
  expect(getCachedVehicleFactory('CZ10B')).toBe(factory)
  expect(loadVehicleFactory('CZ10B')).toBe(pending)
})

it('着色器准备中取消切箭时保留挂载对象，释放离屏箭体、尾焰和场站', async () => {
  await loadVehicleFactory('FALCON9')
  const rocketDispose = vi.spyOn(RocketModel.prototype, 'dispose')
  const nextRocketDispose = vi.spyOn(Zhuque3Model.prototype, 'dispose')
  const worldDispose = vi.spyOn(WorldScenery.prototype, 'dispose')
  const plumeDispose = vi.spyOn(PlumeSystem.prototype, 'dispose')
  const renderer = createRenderer(document.createElement('div'), missionConfig('F9_RTLS'))
  onTestFinished(() => renderer.dispose())
  renderer.setCameraMode('SHOWCASE')
  const root = context.scene!.children[0]!
  const liveObjects = [...root.children]
  let finishCompile!: () => void
  const compilation = new Promise<void>(resolve => { finishCompile = resolve })
  const compileStarted = new Promise<void>(resolve => {
    context.compileAsync.mockImplementationOnce(() => {
      resolve()
      return compilation
    })
  })
  const controller = new AbortController()
  const switching = renderer.applyConfigAsync(missionConfig('ZQ3_DOWNRANGE'), { signal: controller.signal })
  await compileStarted
  expect(context.compileAsync).toHaveBeenCalledOnce()
  expect(root.children).toEqual(liveObjects)
  const staging = context.compileAsync.mock.lastCall![0] as THREE.Scene
  expect(staging.children).toHaveLength(2)
  expect(staging.parent).toBeNull()
  const [nextRocket, nextWorld] = staging.children
  controller.abort()
  finishCompile()
  await expect(switching).resolves.toEqual({ applied: false })

  expect(root.children).toEqual(liveObjects)
  expect(rocketDispose).not.toHaveBeenCalled()
  expect(nextRocketDispose.mock.contexts).toEqual([expect.objectContaining({ object: nextRocket })])
  expect(worldDispose.mock.contexts).toEqual([expect.objectContaining({ object: nextWorld })])
  expect(plumeDispose).toHaveBeenCalledOnce()
})

it('展示中切换重型猎鹰任务会同步芯级硬件，重新布放单艘侧船会更新船位', async () => {
  await loadVehicleFactory('FALCON_HEAVY')
  const expendable = missionConfig('FH_EXPENDABLE_CORE')
  const renderer = createRenderer(document.createElement('div'), expendable)
  onTestFinished(() => renderer.dispose())
  renderer.setCameraMode('SHOWCASE')
  const scene = context.scene!
  const core = scene.getObjectByName('falcon-heavy')!.getObjectByName('core')!
  const housing = core.getObjectByName('gridfin-housings')!
  expect(housing.visible).toBe(false)
  const sea = missionConfig('FH_TRIPLE_ASDS')
  await expect(renderer.applyConfigAsync(sea)).resolves.toEqual({ applied: true })
  expect(housing.visible).toBe(true)
  const right = sea.sideDroneShipRightSite!
  const original = scene.getObjectByName('jrti-complex')!
  await expect(renderer.applyConfigAsync({ ...sea, sideDroneShipRightSite: { ...right } })).resolves.toEqual({ applied: false })
  renderer.applyConfig({ ...sea, sideDroneShipRightSite: { ...right, latitude: right.latitude + 1 } })
  expect(scene.getObjectByName('jrti-complex')!.position.z).not.toBeCloseTo(original.position.z)
  renderer.applyConfig(expendable)
  expect(scene.getObjectByName('falcon-heavy')!.getObjectByName('core')).toBe(core)
  expect(housing.visible).toBe(false)
  expect(scene.getObjectByName('ocisly-complex')).toBeUndefined()
})

it('超重和星舰共用 Starbase，且非场景参数改动立即返回', async () => {
  await loadVehicleFactory('SUPER_HEAVY')
  const worldDispose = vi.spyOn(WorldScenery.prototype, 'dispose')
  const config = missionConfig('SH_CATCH')
  const renderer = createRenderer(document.createElement('div'), config)
  onTestFinished(() => renderer.dispose())
  renderer.setCameraMode('SHOWCASE')
  const root = context.scene!.children[0]!
  const world = root.children.find(object => object.getObjectByName('starbase'))!
  const liveObjects = [...root.children]

  await expect(renderer.applyConfigAsync({ ...config, windSpeed: 14 })).resolves.toEqual({ applied: false })
  expect(context.compileAsync).not.toHaveBeenCalled()
  await expect(renderer.applyConfigAsync(missionConfig('SHIP_CATCH'))).resolves.toEqual({ applied: true })
  expect(worldDispose).not.toHaveBeenCalled()
  expect(root.children).toContain(world)
  expect(liveObjects.filter(object => !root.children.includes(object))).toHaveLength(1)
  expect((context.compileAsync.mock.lastCall![0] as THREE.Scene).children).toHaveLength(0)
  await expect(renderer.applyConfigAsync(missionConfig('SH_CATCH'))).resolves.toEqual({ applied: true })
  expect(worldDispose).not.toHaveBeenCalled()
  expect(root.children).toContain(world)
})

it('三芯按焦点绘制、回退，切回单箭时释放全部重型猎鹰特效', async () => {
  await loadVehicleFactory('FALCON9')
  const config = missionConfig('F9_RTLS')
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientWidth', { value: 1200 })
  Object.defineProperty(container, 'clientHeight', { value: 800 })
  const renderer = createRenderer(container, config)
  onTestFinished(() => renderer.dispose())
  renderer.setCameraMode('CHASE')
  await renderer.applyConfigAsync(missionConfig('FH_TRIPLE'))
  const scene = context.scene!
  const trails = scene.getObjectsByProperty('name', 'trajectory-history-chunks').map(group => group.parent!)
  expect(trails).toHaveLength(3)
  expect(scene.getObjectsByProperty('name', 'engine-plume')).toHaveLength(27)
  const particles = scene.getObjectByName('particles') as THREE.Mesh
  expect(particles.geometry.getAttribute('iSpin').count).toBe(7000)
  context.getContext.mockReturnValue({ isContextLost: () => false })
  const rebase = vi.spyOn(FloatingOrigin.prototype, 'render')
  const shadow = vi.spyOn(ShadowRig.prototype, 'update')
  const dim = vi.spyOn(TrajectoryTrail.prototype, 'setDimmed')
  const truncate = vi.spyOn(TrajectoryTrail.prototype, 'truncateAfter')
  const resize = vi.spyOn(TrajectoryTrail.prototype, 'setResolution')
  const sample = superHeavyDemo.sample(0)
  const input = (x: number, t: number, altitude: number) => ({
    ...sample,
    state: { ...sample.state, t, phase: 'GRAVITY_TURN' as const },
    derived: { ...sample.derived, altitude },
    actuator: { ...sample.actuator, enginesFiring: 9, throttleActual: 1 },
    worldEnuPosition: { x, y: 22, z: 50 },
    worldEnuVelocity: { x: 0, y: 0, z: 30 },
    worldEnuFrame: { nose: { x: 0, y: 0, z: 1 }, belly: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 } },
  })
  const coupled = { core: input(101, 0, 50), sideLeft: input(101, 0, 50), sideRight: input(101, 0, 50) }
  renderer.renderMulti(coupled, true, 'core', undefined, 0.05)
  expect(trails.filter(trail => trail.visible)).toHaveLength(1)
  const separated = { core: input(1e6, 1, 6100), sideLeft: input(200, 1, 50), sideRight: input(400, 1, 50) }
  renderer.renderMulti(separated, false, 'twin', undefined, 0.05)
  expect(scene.getObjectsByProperty('name', 'engine-plume').filter(mesh => mesh.visible)).toHaveLength(27)
  expect(trails.every(trail => trail.visible)).toBe(true)
  expect(dim.mock.calls.slice(-3)).toEqual([[true], [false], [false]])
  expect(shadow.mock.lastCall![0].x).toBe(300)
  shadow.mockClear()
  renderer.renderMulti(separated, false, 'core', undefined, 0.05)
  expect(shadow).not.toHaveBeenCalled()
  renderer.setCameraMode('DIRECTOR')
  const sun = scene.getObjectByProperty('type', 'DirectionalLight') as THREE.DirectionalLight
  const shadowAtDraw: boolean[] = []
  context.renderViewport.mockImplementation(() => shadowAtDraw.push(sun.castShadow))
  renderer.renderMulti(separated, false, 'core', undefined, 0.05, 1)
  expect(shadowAtDraw).toEqual([true, false])
  expect(shadow.mock.calls.map(([focus]) => focus.x)).toEqual([300])
  expect(context.renderViewport.mock.calls.slice(-2).map(call => call[3].lightweight)).toEqual([false, true])
  expect(renderer.getActiveViewportSlots().map(slot => slot.boosterId)).toEqual(['twin', 'core'])
  renderer.swapDirectorPip()
  expect(renderer.getActiveViewportSlots().map(slot => slot.boosterId)).toEqual(['core', 'twin'])
  renderer.setCameraMode('CHASE')
  expect(rebase.mock.calls.every(call => call[1])).toBe(true)
  renderer.resize()
  expect(resize).toHaveBeenCalledTimes(3)
  renderer.rewindTo(0)
  expect(truncate.mock.calls).toEqual([[0], [0], [0]])
  renderer.renderMulti(coupled, true, 'core', undefined, 0.05)
  expect(scene.getObjectByName('attach-struts')?.visible).toBe(true)
  const reset = vi.spyOn(TrajectoryTrail.prototype, 'reset')
  renderer.resetTrajectory()
  expect(reset).toHaveBeenCalledTimes(3)

  const plumeDispose = vi.spyOn(PlumeSystem.prototype, 'dispose')
  const particleDispose = vi.spyOn(ParticleSystem.prototype, 'dispose')
  const trailDispose = vi.spyOn(TrajectoryTrail.prototype, 'dispose')
  context.getContext.mockReturnValue(undefined)
  renderer.applyConfig(config)
  expect(plumeDispose).toHaveBeenCalledTimes(3)
  expect(particleDispose).toHaveBeenCalledOnce()
  expect(trailDispose).toHaveBeenCalledTimes(2) // 主轨迹清空后供单箭复用。
  expect(scene.getObjectsByProperty('name', 'engine-plume')).toHaveLength(9)
  expect(scene.getObjectsByProperty('name', 'trajectory-history-chunks')).toHaveLength(1)
  expect((scene.getObjectByName('particles') as THREE.Mesh).geometry.getAttribute('iSpin').count).toBe(4000)
})

it('渲染器在改画质、缩窗及同步或异步换载具时立即回退并通知实际机位', async () => {
  await Promise.all([loadVehicleFactory('FALCON_HEAVY'), loadVehicleFactory('FALCON9')])
  const container = document.createElement('div')
  let width = 1024
  Object.defineProperty(container, 'clientWidth', { get: () => width })
  Object.defineProperty(container, 'clientHeight', { value: 720 })
  const fallback = vi.fn()
  const heavy = missionConfig('FH_TRIPLE')
  const single = missionConfig('F9_RTLS')
  const renderer = createRenderer(container, heavy, { onCameraModeFallback: fallback })
  onTestFinished(() => renderer.dispose())
  expect(renderer.isTriSplitSupported()).toBe(true)
  renderer.setCameraMode('TRI_SPLIT')
  expect(renderer.getActiveViewportSlots().map(slot => slot.role)).toEqual(['tri-hero', 'tri-left', 'tri-right'])
  renderer.setQuality('balanced')
  expect(fallback.mock.calls).toEqual([['DIRECTOR', 'quality']])
  expect(renderer.isTriSplitSupported()).toBe(false)
  renderer.setQuality('high')
  expect(renderer.getActiveViewportSlots()).toHaveLength(1)
  renderer.setCameraMode('TRI_SPLIT')
  width = 1023
  renderer.resize()
  renderer.resize()
  expect(fallback.mock.calls.slice(1)).toEqual([['DIRECTOR', 'viewport-width']])
  width = 1024
  renderer.resize()
  renderer.setCameraMode('TRI_SPLIT')
  renderer.applyConfig(single)
  expect(fallback).toHaveBeenLastCalledWith('CHASE', 'single-vehicle')
  expect(renderer.isTriSplitSupported()).toBe(false)
  renderer.setCameraMode('TWIN_PAD')
  expect(fallback).toHaveBeenCalledTimes(4)
  await renderer.applyConfigAsync(heavy)
  renderer.setCameraMode('TRI_SPLIT')
  width = 1000
  await renderer.applyConfigAsync(heavy)
  expect(fallback).toHaveBeenLastCalledWith('DIRECTOR', 'viewport-width')
  await renderer.applyConfigAsync(single)
  expect(fallback).toHaveBeenLastCalledWith('CHASE', 'single-vehicle')
  const listener = vi.fn()
  renderer.setOnCameraModeFallback?.(listener)
  renderer.setCameraMode('DIRECTOR')
  expect(listener).toHaveBeenCalledExactlyOnceWith('CHASE')
  renderer.setOnCameraModeFallback?.(null)
  renderer.setCameraMode('DIRECTOR')
  expect(listener).toHaveBeenCalledTimes(1)
})
