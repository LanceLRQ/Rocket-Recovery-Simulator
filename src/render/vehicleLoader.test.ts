// @vitest-environment jsdom
import * as THREE from 'three'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { missionConfig } from '@/vehicle/missions'
import { createRenderer } from './index'
import { PlumeSystem } from './plume'
import { RocketModel } from './rocket'
import { ShadowRig } from './shadowRig'
import { SUN_DIRECTION } from './sky'
import { Zhuque3Model } from './zhuque3'
import { getCachedVehicleFactory, loadVehicleFactory } from './vehicleLoader'
import { WorldScenery } from './world'

const context = vi.hoisted(() => ({ compileAsync: vi.fn(), scene: undefined as THREE.Scene | undefined }))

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
        renderer: { domElement: document.createElement('canvas'), shadowMap: {}, compileAsync: context.compileAsync },
        resize: vi.fn(), dispose: vi.fn(), steelEnvironment: vi.fn(),
      }
    },
  }
})

vi.mock('./postprocessing', () => ({
  PostProcessingPipeline: class {
    compileSceneAsync = context.compileAsync
    dispose() {}
  },
}))

afterEach(() => {
  vi.restoreAllMocks()
  context.compileAsync.mockReset()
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
  context.compileAsync.mockReturnValueOnce(new Promise<void>(resolve => { finishCompile = resolve }))
  const controller = new AbortController()
  const switching = renderer.applyConfigAsync(missionConfig('ZQ3_DOWNRANGE'), { signal: controller.signal })
  await vi.waitFor(() => expect(context.compileAsync).toHaveBeenCalledOnce(), { interval: 5 })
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
