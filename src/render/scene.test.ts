// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { Camera, Color, DirectionalLight, HemisphereLight, Vector3, Group, Mesh, MeshBasicMaterial, Scene, type WebGLRenderer } from 'three'
import { WebGLProperties } from 'three/src/renderers/webgl/WebGLProperties.js'
import { WebGLRenderLists } from 'three/src/renderers/webgl/WebGLRenderLists.js'
import { createSceneContext, ENVIRONMENT_INTENSITY, SUN_INTENSITY, TONE_MAPPING_EXPOSURE, defaultRenderQuality, orderSurfacePatches, renderPixelRatio, setSunShadowForAltitude } from './scene'

it('晴天降低直射与曝光，并用天光照亮阴影', () => {
  expect(SUN_INTENSITY).toBe(3.3)
  expect(TONE_MAPPING_EXPOSURE).toBe(1.12)
  expect(ENVIRONMENT_INTENSITY).toBe(0.8)
})

it('太阳阴影在 600 m 以上关闭，回到边界及以下时恢复', () => {
  const sun = new DirectionalLight()
  setSunShadowForAltitude(sun, 0)
  expect(sun.castShadow).toBe(true)
  setSunShadowForAltitude(sun, 600.01)
  expect(sun.castShadow).toBe(false)
  setSunShadowForAltitude(sun, 600)
  expect(sun.castShadow).toBe(true)
})

it('各画质档位限制 DPR 上限，缺省时使用 1', () => {
  expect(renderPixelRatio(0, 'high')).toBe(1)
  expect(renderPixelRatio(1.5, 'high')).toBe(1.5)
  expect(renderPixelRatio(3, 'high')).toBe(2)
  expect(renderPixelRatio(3, 'balanced')).toBe(1.25)
  expect(renderPixelRatio(1, 'balanced')).toBe(1)
})

it('粗指针设备在短边不超过 844 像素时默认流畅优先', () => {
  expect(defaultRenderQuality({ innerWidth: 390, innerHeight: 844, coarsePointer: true })).toBe('balanced')
  expect(defaultRenderQuality({ innerWidth: 844, innerHeight: 390, coarsePointer: true })).toBe('balanced')
  expect(defaultRenderQuality({ innerWidth: 1200, innerHeight: 844, coarsePointer: true })).toBe('balanced')
  expect(defaultRenderQuality({ innerWidth: 1200, innerHeight: 845, coarsePointer: true })).toBe('high')
  expect(defaultRenderQuality({ innerWidth: 390, innerHeight: 844, coarsePointer: false })).toBe('high')
  expect(defaultRenderQuality({ innerWidth: 390, innerHeight: 844 })).toBe('high')
  expect(defaultRenderQuality()).toBe('high')
})

it('地球和透明地表先于火箭、建筑、云和尾焰绘制', () => {
  const scene = new Scene()
  const renderLists = new WebGLRenderLists(new WebGLProperties())
  const renderer = { renderLists } as WebGLRenderer
  const camera = new Camera()
  const group = new Group()
  const solid = new MeshBasicMaterial()
  const blended = new MeshBasicMaterial({ transparent: true, depthWrite: true })
  const layers = [
    ['cloud', -10, blended],
    ['rocket', 0, solid],
    ['earth', -2_000, solid],
    ['land-patch', -1_000, blended],
    ['sea-surface', -1_000, blended],
    ['building', 0, solid],
    ['plume', 10, blended],
  ] as const
  const byOrder = (a: { renderOrder: number }, b: { renderOrder: number }) => a.renderOrder - b.renderOrder

  orderSurfacePatches(scene)
  for (const restoreContext of [false, true]) {
    if (restoreContext) renderLists.dispose()
    const list = renderLists.get(scene, 0)
    const geometry = new Mesh().geometry
    scene.onBeforeRender(renderer, scene, camera, geometry, solid, group)
    list.init()
    for (const [name, order, material] of layers) {
      const mesh = new Mesh(geometry, material)
      mesh.name = name
      mesh.renderOrder = order
      list.push(mesh, geometry, material, 0, 0, null)
    }
    list.sort(byOrder, byOrder, false)
    const opaqueNames = list.opaque.map(item => item.object.name)
    expect(opaqueNames[0]).toBe('earth')
    expect(opaqueNames.slice(1, 3).sort()).toEqual(['land-patch', 'sea-surface'])
    expect(opaqueNames.slice(3)).toEqual(['rocket', 'building'])
    expect(list.opaque[1]?.material).toMatchObject({ transparent: true, depthWrite: true })
    expect(list.opaque[2]?.material).toBe(blended)
    expect(list.transparent.map(item => item.object.name)).toEqual(['cloud', 'plume'])
    geometry.dispose()
  }
  solid.dispose()
  blended.dispose()
})

// Node 中只替换 GPU 渲染与 PMREM 生成，保留真实的灯光、场景和阴影相机。
vi.mock('three', async importOriginal => {
  const three = await importOriginal<typeof import('three')>()
  return {
    ...three,
    WebGLRenderer: class {
      domElement = document.createElement('canvas')
      forceContextLoss = vi.fn()
      shadowMap = {}
      setPixelRatio() {}
      dispose() {}
    },
    PMREMGenerator: class {
      fromScene() { return new three.WebGLRenderTarget() }
      dispose() {}
    },
  }
})

it('深空使用黑背景和定向白光，返回地球时恢复原有环境和日夜照明', () => {
  const ctx = createSceneContext(document.createElement('div'))
  const { scene, sun, shadowRig } = ctx
  const fill = scene.children.find((object): object is HemisphereLight => object instanceof HemisphereLight)!
  const fog = scene.fog
  const environment = scene.environment
  const dayColor = sun.color.clone()
  const focus = new Vector3()
  shadowRig.update(focus, 100)
  const dayPosition = sun.position.clone()

  ctx.setLightingProfile('DEEP_SPACE')
  expect(scene.fog).toBeNull()
  expect(scene.background).toEqual(new Color(0))
  expect(scene.environment).toBeNull()
  expect(sun.color.getHex()).toBe(0xffffff)
  expect(sun.intensity).toBe(3.6)
  expect(scene.environmentIntensity).toBe(0.04)
  expect(fill.intensity).toBe(0.03)
  ctx.setLightingProfile('DEEP_SPACE', { sunDirection: new Vector3(-1, 0, 0), sunIntensity: 2, environmentIntensity: 0, fillIntensity: 0 })
  shadowRig.update(focus, 100)
  expect(sun.position.clone().normalize().x).toBe(-1)
  expect(sun.intensity).toBe(2)
  expect(fill.intensity).toBe(0)
  expect(scene.environmentIntensity).toBe(0)

  ctx.setLightingProfile('EARTH_NIGHT')
  expect(scene.fog).toBe(fog)
  expect(sun.intensity).toBe(0.35)
  ctx.setLightingProfile('EARTH_DAY')
  shadowRig.update(focus, 100)
  expect(sun.position).toEqual(dayPosition)
  expect(sun.color).toEqual(dayColor)
  expect(sun.intensity).toBe(SUN_INTENSITY)
  expect(scene.background).toBeNull()
  expect(scene.environment).toBe(environment)
  expect(scene.environmentIntensity).toBe(ENVIRONMENT_INTENSITY)
  expect(fill.intensity).toBe(0.15)
  shadowRig.setSunDirection(new Vector3(0, 0, 1))
  ctx.setLightingProfile('EARTH_NIGHT')
  shadowRig.update(focus, 100)
  expect(sun.position).toEqual(dayPosition)
  ctx.setNightMode(true)
  expect(scene.environmentIntensity).toBe(0.05)
  ctx.dispose()
  expect(ctx.renderer.forceContextLoss).toHaveBeenCalledOnce()
})
