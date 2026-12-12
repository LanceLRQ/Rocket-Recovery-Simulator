import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { MOON_BODY } from '@/core/bodies'
import { LUNAR_FOOT_ANGLES, LUNAR_LANDER } from '@/core/lunar/lunarConstants'
import { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import type { LunarRenderFrame } from '@/core/lunar/types'
import { Q, V } from '@/core/math'
import { createFlatPadTerrain, type TerrainField } from '@/core/terrain'
import { ShadowRig } from '../shadowRig'
import { Change4Model, CHANGE4_GLB_NODES, HdaVisualizer, LunarPlume, LunarSceneController, LunarWorld } from './index'
import { LunarCameraRig } from './lunarCameras'

const loadModel = vi.hoisted(() => vi.fn())
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { loadAsync = loadModel } }))

const frame: LunarRenderFrame = {
  t: 0,
  phase: 'APPROACH_DESCENT',
  position: { x: 1, y: 2, z: 20 },
  attitude: Q.identity(),
  altitudeM: 20,
  legCompression: [0, 0, 0, 0],
  mainThrottle: 0,
  rcsThrottle: V.zero(),
  plannedPath: [],
}

describe('月球机位输入', () => {
  function setup() {
    const element = Object.assign(new EventTarget(), {
      setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 400 }),
    })
    const pose = { position: new THREE.Vector3(1, 19, -2), direction: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, -1) }
    const rig = new LunarCameraRig({ getLandingCameraPose: () => pose }, element as unknown as HTMLElement)
    rig.resize(800, 400)
    function pointer(type: string, clientX = 100, clientY = 90, button = 0) {
      element.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button, clientX, clientY }))
    }
    function wheel(deltaY: number, deltaMode = 0, clientX = 100, clientY = 90) {
      return !element.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY, deltaMode, clientX, clientY }))
    }
    return { rig, element, pointer, wheel }
  }

  const plane = createFlatPadTerrain()
  it.each(['FOLLOW', 'ORBIT', 'SURFACE', 'SPLIT'] as const)('%s 左键旋转、归一化缩放、复位和释放', mode => {
    const { rig, pointer, wheel, element } = setup()
    rig.setMode(mode)
    rig.update(frame, plane)
    const camera = rig.getActiveCameras()[0].camera
    const target = new THREE.Vector3(1, 20.42, -2)
    const initial = camera.position.clone()
    const distance = () => camera.position.distanceTo(target)
    const base = distance()
    pointer('pointerdown', 100, 90, 2)
    expect(element.setPointerCapture).not.toHaveBeenCalled()
    pointer('pointerdown')
    pointer('pointermove', 155, 110)
    pointer('pointerup')
    expect(element.releasePointerCapture).toHaveBeenCalledWith(1)
    rig.update(frame, plane)
    expect(camera.position.distanceTo(initial)).toBeGreaterThan(1)
    expect(camera.position.y).toBeGreaterThan(initial.y)
    expect(distance()).toBeCloseTo(base, 6)
    const rotated = camera.position.clone()
    pointer('pointermove', 250)
    expect(wheel(4, 1)).toBe(true)
    rig.update(frame, plane)
    expect(distance()).toBeGreaterThan(base)
    wheel(-64)
    rig.update(frame, plane)
    expect(camera.position.distanceTo(rotated)).toBeLessThan(1e-7)
    wheel(-1, 2)
    rig.update(frame, plane)
    expect(distance()).toBeLessThan(base)
    rig.reset()
    rig.update(frame, plane)
    expect(camera.position.distanceTo(initial)).toBeLessThan(1e-7)
    rig.dispose()
    expect(wheel(60)).toBe(false)
  })

  it('固定机位和横竖分屏的 LCAM 不接管指针，取消捕获后停止旋转', () => {
    const { rig, element, pointer, wheel } = setup()
    for (const mode of ['LCAM', 'HEATMAP', 'SPLIT'] as const) {
      rig.setMode(mode)
      pointer('pointerdown', 500)
      expect(wheel(50, 0, 500)).toBe(false)
    }
    rig.resize(400, 800)
    pointer('pointerdown', 100, 300)
    expect(wheel(50, 0, 100, 300)).toBe(false)
    expect(element.setPointerCapture).not.toHaveBeenCalled()
    rig.update(frame, plane)
    const [main, lcam] = rig.getActiveCameras().map(view => view.camera)
    const initial = main.position.clone(), fixed = lcam.quaternion.clone()
    for (const end of ['pointercancel', 'lostpointercapture']) {
      pointer('pointerdown')
      pointer(end)
      pointer('pointermove', 200)
    }
    rig.update(frame, plane)
    expect(main.position.equals(initial)).toBe(true)
    expect(wheel(50)).toBe(true)
    rig.update(frame, plane)
    expect(main.position.equals(initial)).toBe(false)
    expect(lcam.quaternion.equals(fixed)).toBe(true)
    rig.dispose()
  })

  it('下降广角构图下大幅俯仰仍在月面以上，跨过高低空切换边界保持连续', () => {
    const { rig, pointer, wheel } = setup()
    const camera = rig.getActiveCameras()[0].camera
    const update = (height: number) => {
      rig.update({ ...frame, profile: 'CE4_FULL_DESCENT', position: { x: 0, y: 0, z: height }, altitudeM: height }, plane)
      return camera.position.clone()
    }
    pointer('pointerdown')
    pointer('pointermove', 135, -40)
    wheel(160)
    for (const height of [5500, 2400, 1000, 450, 200, 110]) {
      const before = update(height + .001)
      expect(before.y).toBeGreaterThan(0)
      expect(update(height - .001).distanceTo(before)).toBeLessThan(.1)
    }
    rig.dispose()
  })

  it.each(['FOLLOW', 'ORBIT', 'SURFACE'] as const)('%s 对跖侧可拉远和旋转，变更原点不改变取景，低空不穿地', mode => {
    const { rig, pointer, wheel } = setup()
    const radius = MOON_BODY.equatorialRadius
    const high = { ...frame, profile: 'CE4_ORBITAL_DESCENT' as const, altitudeM: 100000,
      position: { x: 0, y: 0, z: -2 * radius - 100000 } }
    const anchor = new THREE.Vector3(0, high.position.z, 0)
    const focus = new THREE.Vector3(0, mode === 'ORBIT' ? -radius - anchor.y : .42, 0)
    rig.setMode(mode)
    rig.update(high, plane, anchor)
    const camera = rig.getActiveCameras()[0].camera
    const original = camera.position.clone()
    pointer('pointerdown')
    pointer('pointermove', 150, 115)
    pointer('pointerup')
    for (let i = 0; i < 9; i++) wheel(160)
    rig.update(high, plane, anchor)
    const distance = camera.position.distanceTo(focus)
    expect(distance).toBeGreaterThan(Math.max(120, original.distanceTo(focus)))
    expect(camera.far).toBeGreaterThan(distance + radius)
    expect(camera.position.x).not.toBeCloseTo(original.x)
    if (mode === 'FOLLOW') expect(camera.position.y).toBeLessThan(original.y)
    const absolute = camera.position.clone().add(anchor)
    rig.update(high, plane)
    expect(camera.position.distanceTo(absolute)).toBeLessThan(1e-6)
    rig.reset()
    rig.update(high, plane, anchor)
    expect(camera.position.distanceTo(original)).toBeLessThan(1e-6)
    pointer('pointerdown')
    pointer('pointermove', 100, -100)
    wheel(160)
    rig.update(frame, createFlatPadTerrain(3))
    expect(camera.position.y).toBeGreaterThan(3)
    rig.dispose()
  })
})

describe('月球域基础场景', () => {
  it('从同一个 ENU 地形场取高程，保留朝上的可见表面', () => {
    const terrain: TerrainField = {
      ...createFlatPadTerrain(), heightAt: (x, y) => 0.12 * x - 0.06 * y + 1,
    }
    const world = new LunarWorld()
    world.setTerrain(terrain)
    world.object.updateMatrixWorld(true)
    const hit = new THREE.Raycaster(new THREE.Vector3(2, 10, -4), new THREE.Vector3(0, -1, 0))
      .intersectObject(world.object, true).find(hit => hit.object instanceof THREE.Mesh)
    expect(hit?.point.y).toBeCloseTo(terrain.heightAt(2, 4), 6)
    expect(world.surfaceHeightAt(2, -4)).toBeCloseTo(terrain.heightAt(2, 4), 12)
    world.dispose()
    expect(world.object.children).toHaveLength(0)
  })

  it('细分网格能在格点之间保留窄巨石的真实顶部', () => {
    const obstacle = { id: 'small', kind: 'BOULDER' as const, x: 10.125, y: 3.125, radiusM: 0.11, heightM: 0.32, azimuthRad: 0 }
    const field = new LunarTerrainField({ terrainPreset: 'VON_KARMAN_NOMINAL', seed: 123, customObstacles: [obstacle] })
    const world = new LunarWorld()
    world.setTerrain(field)
    const hit = new THREE.Raycaster(new THREE.Vector3(obstacle.x, 10, -obstacle.y), new THREE.Vector3(0, -1, 0))
      .intersectObject(world.object, true).find(result => result.object instanceof THREE.Mesh)
    expect(hit?.point.y).toBeCloseTo(field.heightAt(obstacle.x, obstacle.y), 6)
    world.dispose()
  })

  it('完整下降的高空追踪画面同时取景米级着陆器与球面月表', () => {
    const position = { x: -400_000, y: 0, z: -31_265 }
    const highFrame: LunarRenderFrame = { ...frame, profile: 'CE4_FULL_DESCENT', phase: 'MAIN_BRAKING',
      position, altitudeM: 15_000, sphericalAltitudeM: 15_000 }
    const plane = createFlatPadTerrain()
    const model = new Change4Model()
    const rig = new LunarCameraRig(model)
    const world = new LunarWorld()
    model.update(highFrame)
    rig.update(highFrame, plane)
    const { camera } = rig.getActiveCameras()[0]
    expect(camera.position.distanceTo(model.object.position)).toBeLessThan(25)

    world.setCurvedHorizon(true)
    world.update(camera)
    world.object.updateMatrixWorld(true)
    camera.updateMatrixWorld(true)
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(0, -0.65), camera)
    const hit = ray.intersectObject(world.object, true).find(({ object }) => object.visible && object instanceof THREE.Mesh)
    expect(hit?.distance).toBeGreaterThan(15_000)
    expect(hit?.distance).toBeLessThan(camera.far)
    ray.setFromCamera(new THREE.Vector2(0, 0.9), camera)
    expect(ray.intersectObject(world.object, true).some(({ object }) => object.visible && object instanceof THREE.Mesh)).toBe(false)

    rig.update(frame, plane)
    world.setCurvedHorizon(false)
    world.update(camera)
    expect(camera.far).toBe(3400)
    expect(world.object.getObjectByName('lunar-horizon-shell')?.visible).toBe(false)
    world.dispose()
    rig.dispose()
    model.dispose()
  })

  it('完整剖面的地面网格在外环保留同一个高程场', () => {
    const plane = { ...createFlatPadTerrain(), halfExtentM: 400, heightAt: (x: number) => x / 20 }
    const world = new LunarWorld()
    world.setTerrain(plane)
    world.object.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(300, 50, -10), new THREE.Vector3(0, -1, 0))
    expect(ray.intersectObject(world.object, true).find(({ object }) => object instanceof THREE.Mesh)?.point.y).toBeCloseTo(15)
    world.dispose()
  })

  it('四足 ENU 足印随四元数转动，压缩时只有对应足垫沿载具体 +z 位移', async () => {
    const model = new Change4Model()
    const attitude = Q.fromEuler(Math.PI / 2, 0, 0)
    model.update({ ...frame, attitude, legCompression: [0.14, 0, 0.09, 0] })
    expect(model.object.position.toArray()).toEqual([1, 20, -2])
    for (const [index, angle] of LUNAR_FOOT_ANGLES.entries()) {
      const node = model.object.getObjectByName(CHANGE4_GLB_NODES.footpads[index])!
      const azimuth = angle + Math.PI / 2
      const compression = [0.14, 0, 0.09, 0][index]
      const world = node.getWorldPosition(new THREE.Vector3())
      expect(world.x).toBeCloseTo(frame.position.x + LUNAR_LANDER.footpadRadiusM * Math.cos(azimuth), 10)
      expect(world.y).toBeCloseTo(frame.position.z + LUNAR_LANDER.footpadZ + compression, 10)
      expect(world.z).toBeCloseTo(-frame.position.y - LUNAR_LANDER.footpadRadiusM * Math.sin(azimuth), 10)
    }
    expect(await model.loadGlb('/models/change4.glb')).toBe(false)
    expect(model.object.getObjectByName(CHANGE4_GLB_NODES.footpads[0])).toBeTruthy()
    model.dispose()
  })

  it('GLB 的嵌套足垫仍沿载具体轴压缩，LCAM 随模型姿态和挂点旋转', async () => {
    const scene = new THREE.Group()
    const exportedRoot = new THREE.Group()
    exportedRoot.rotation.z = Math.PI / 5
    scene.add(exportedRoot)
    const feet = CHANGE4_GLB_NODES.footpads.map(name => {
      const foot = new THREE.Object3D()
      foot.name = name
      foot.position.set(1.5, -1.1, 1.5)
      exportedRoot.add(foot)
      return foot
    })
    const lcam = new THREE.Object3D()
    lcam.name = CHANGE4_GLB_NODES.landingCamera
    lcam.position.set(0.65, -0.7, -0.6)
    lcam.rotation.x = 0.12
    exportedRoot.add(lcam)
    const nozzle = new THREE.Object3D()
    nozzle.name = 'CE4_RCS_X_A_POS_150'
    nozzle.position.set(-0.2, 0.1, 1.25)
    nozzle.rotation.y = 0.4
    exportedRoot.add(nozzle)
    const localNozzle = nozzle.getWorldPosition(new THREE.Vector3())
    loadModel.mockResolvedValueOnce({ scene })
    vi.stubGlobal('document', {})
    const model = new Change4Model()
    try {
      expect(await model.loadGlb('/models/change4.glb')).toBe(true)
      model.update(frame)
      const rested = feet[2].getWorldPosition(new THREE.Vector3())
      model.update({ ...frame, legCompression: [0, 0, 0.18, 0] })
      const displacement = feet[2].getWorldPosition(new THREE.Vector3()).sub(rested)
      expect(displacement.toArray()).toEqual([expect.closeTo(0), expect.closeTo(0.18), expect.closeTo(0)])
      expect(model.getLandingCameraPose().position.toArray()).toEqual(lcam.getWorldPosition(new THREE.Vector3()).toArray())
      expect(model.getLandingCameraPose().direction.y).toBeGreaterThan(-0.95)
      const plume = new LunarPlume(model)
      plume.update({ ...frame, rcsThrottle: { x: 0.7, y: 0, z: 0 } }, createFlatPadTerrain())
      const rcsExhaust = plume.object.getObjectByName('CE4_RCS_X_A_POS_150-exhaust')!
      expect(rcsExhaust.visible).toBe(true)
      expect(rcsExhaust.position.toArray()).toEqual(localNozzle.toArray())
      expect(plume.object.getObjectByName('CE4_RCS_X_A_POS_10-exhaust')?.visible).toBe(true)
      expect(plume.object.getObjectByName('CE4_RCS_X_A_NEG_150-exhaust')?.visible).toBe(false)
      plume.dispose()
    } finally {
      model.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('激光扫掠和靶心随重置及回放收起，月尘采样由仿真帧决定', () => {
    const plane = createFlatPadTerrain(2)
    const hda = new HdaVisualizer()
    hda.update({ ...frame, t: 4.1, scanStartedAt: 4 }, plane)
    expect(hda.object.getObjectByName('lunar-lidar-fan')?.visible).toBe(true)
    const target = { x: 5, y: 6, z: 2, yawRad: Math.PI / 3, cost: 0.2, fuelKg: 1, marginM: 1.8, safe: true, slopeRad: 0, roughnessM: 0 }
    hda.update({ ...frame, t: 4.3, scanStartedAt: 4, target }, plane)
    expect(hda.object.getObjectByName('lunar-lidar-fan')?.visible).toBe(false)
    expect(hda.object.getObjectByName('lunar-target')?.visible).toBe(true)
    hda.update(frame, plane)
    expect(hda.object.getObjectByName('lunar-target')?.visible).toBe(false)
    hda.dispose()

    const plume = new LunarPlume()
    const hover = { ...frame, t: 20, altitudeM: 4.5, mainThrottle: 0.32 }
    plume.update(hover, plane)
    const dust = plume.dust.geometry.getAttribute('position')
    const snapshot = Array.from(dust.array)
    plume.update({ ...hover, t: 19 }, plane)
    expect(Array.from(dust.array)).not.toEqual(snapshot)
    plume.update(hover, plane)
    expect(Array.from(dust.array)).toEqual(snapshot)
    expect(plume.dust.visible).toBe(true)
    plume.update(frame, plane)
    expect(plume.dust.visible).toBe(false)
    plume.dispose()
  })

  it('三维热力覆盖和网格线共享当前月面高程，LCAM 隐去这些导引层', () => {
    const hda = new HdaVisualizer()
    const plane = createFlatPadTerrain(3)
    hda.update({ ...frame, hazardMap: {
      width: 2, height: 2, originX: 1, originY: 2, spacingM: 1,
      elevation: Float64Array.of(2, 2, 2, 2), slopeRad: new Float64Array(4), roughnessM: new Float64Array(4),
      marginM: Float64Array.of(0.8, 1, 1.1, 0), occlusion: Float64Array.of(0, 0, 0, 0.7), safe: Uint8Array.of(1, 1, 1, 0),
    } }, plane)
    const mesh = hda.object.getObjectByName('lunar-hazard-overlay') as THREE.Mesh
    const grid = hda.object.getObjectByName('lunar-hazard-grid') as THREE.LineSegments
    expect(mesh.geometry.getAttribute('position').getY(0)).toBeCloseTo(3.11, 6)
    expect(grid.visible).toBe(true)
    expect(grid.geometry.getIndex()?.count).toBeGreaterThan(0)
    expect(grid.layers.mask).not.toBe(1)
    hda.dispose()
  })

  it('光学俯瞰投影对齐半像元边缘和粗选靶点，进入精避障后收起', () => {
    const plane = createFlatPadTerrain(3)
    const hda = new HdaVisualizer()
    const coarseFrame: LunarRenderFrame = { ...frame, profile: 'CE4_FULL_DESCENT', phase: 'COARSE_AVOIDANCE',
      opticalScan: { t: 0, position: { x: 16, y: 26, z: 2000 }, altitudeM: 2000, resolution: 2,
        originX: 11, originY: 21, spacingM: 10, grayscale: new Float32Array(4) },
      coarseTarget: { x: 15, y: 25 },
    }
    hda.update(coarseFrame, plane)
    const footprint = hda.object.getObjectByName('lunar-optical-footprint') as THREE.LineSegments
    const target = hda.object.getObjectByName('lunar-coarse-target')
    expect(footprint?.visible).toBe(true)
    expect(target?.visible).toBe(true)
    const position = footprint.geometry.getAttribute('position')
    expect(position.getX(0)).toBeCloseTo(6)
    expect(position.getZ(0)).toBeCloseTo(-16)
    expect(position.getY(0)).toBeGreaterThan(3)
    hda.update({ ...coarseFrame, phase: 'APPROACH_DESCENT' }, plane)
    expect(footprint.visible).toBe(false)
    expect(target?.visible).toBe(false)
    hda.update(coarseFrame, plane)
    expect(footprint.visible).toBe(true)
    hda.dispose()
  })

  it('以单独色段高亮二次改道，中间没有虚假的连接线', () => {
    const hda = new HdaVisualizer()
    hda.update({ ...frame, plannedPath: [{ x: 0, y: 0, z: 100 }, { x: 7, y: 8, z: 45 },
      { x: 6, y: 7, z: 44 }, { x: 1, y: 9, z: 30 }], plannedPathBreaks: [2] }, createFlatPadTerrain())
    const first = hda.object.getObjectByName('lunar-divert-0') as THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>
    const second = hda.object.getObjectByName('lunar-divert-1') as THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>
    expect(first.geometry.getAttribute('position').count).toBe(2)
    expect(second.geometry.getAttribute('position').count).toBe(2)
    expect(second.geometry.getAttribute('position').getX(0)).toBe(6)
    expect(first.material.color.getHex()).not.toBe(second.material.color.getHex())
    hda.dispose()
  })

  it('对跖侧使用相对坐标，参考轨道和实飞线与机位同步，复位不丢失轨迹', () => {
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
    const canvas = new EventTarget()
    const controller = new LunarSceneController({
      scene, sun, shadowRig: new ShadowRig(sun, new THREE.Vector3(1, 1, 0)),
      renderer: { shadowMap: {}, domElement: canvas } as THREE.WebGLRenderer,
      setNightMode: vi.fn(), setLightingProfile: vi.fn(), setQuality: vi.fn(),
      steelEnvironment: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
    }, { renderViewport: vi.fn(), releaseSlotsFrom: vi.fn(), setQuality: vi.fn(), dispose: vi.fn() })
    controller.resize(1280, 720)
    const radius = MOON_BODY.equatorialRadius
    const position = { x: 0, y: 0, z: -2 * radius - 100000.03125 }
    const previous = { ...position, x: -4, z: position.z + .0625 }
    const high: LunarRenderFrame = { ...frame, position, t: 10, altitudeM: 100000, profile: 'CE4_ORBITAL_DESCENT',
      phase: 'ORBIT_COAST', referenceOrbits: { circular: [previous, position], transfer: [position, V.create(0, 0, 15000)] } }
    const samples = [{ position: previous, t: 8, phase: high.phase }]
    controller.setCameraMode('SPLIT')
    controller.render(high, samples)
    const [follow, lcam] = controller.cameras.getActiveCameras().map(view => view.camera)
    expect(controller.model.object.position.length()).toBe(0)
    expect(controller.plume.object.parent).toBe(controller.model.object)
    for (const object of [controller.world.object, controller.plume.dust, controller.hda.object]) {
      expect(object.position.y).toBe(-position.z)
    }
    expect(follow.position.length()).toBeLessThan(25)
    expect(follow.up.y).toBeCloseTo(-1, 8)
    expect(lcam.position.length()).toBeLessThan(12)
    expect(lcam.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(1, 7)
    expect(follow.far).toBeGreaterThanOrEqual(6000000)
    expect(follow.near).toBeCloseTo(1.2)
    const lines = ['lunar-circular-orbit', 'lunar-transfer-orbit', 'lunar-descent-trail']
      .map(name => scene.getObjectByName(name) as THREE.Line)
    for (const line of [lines[0], lines[2]]) {
      const vertices = line.geometry.getAttribute('position')
      expect(vertices.getY(0)).toBe(.0625)
      expect(vertices.getY(1)).toBe(0)
    }
    controller.setCameraMode('ORBIT')
    controller.render(high, samples)
    const camera = controller.cameras.getActiveCameras()[0].camera
    const centre = new THREE.Vector3(0, -radius - position.z, 0)
    const distance = camera.position.distanceTo(centre)
    // Even the lowest part of the ellipse projects beyond the lunar silhouette.
    const limb = radius / Math.sqrt(1 - (radius / distance) ** 2)
    expect(limb).toBeLessThan(radius + 15000)
    expect(camera.far).toBeGreaterThan(distance + radius)
    expect(lines.every(line => line.visible)).toBe(true)
    const original = camera.position.clone()
    canvas.dispatchEvent(Object.assign(new Event('wheel'), { deltaMode: 0, deltaY: 80 }))
    controller.render(high, samples)
    expect(camera.position.distanceTo(centre)).toBeGreaterThan(distance)
    expect(camera.far).toBeGreaterThan(camera.position.distanceTo(centre) + radius)
    controller.resetView()
    controller.setTrajectoryVisible(false)
    controller.setHdaOverlayVisible(false)
    controller.render(high, samples)
    expect(camera.position.distanceTo(original)).toBeLessThan(1e-7)
    expect(lines.every(line => !line.visible)).toBe(true)
    expect(controller.hda.object.visible).toBe(false)
    controller.setTrajectoryVisible(true)
    controller.setHdaOverlayVisible(true)
    controller.render(high, samples)
    expect(lines.every(line => line.visible)).toBe(true)
    expect(lines[2].geometry.drawRange.count).toBe(2)
    controller.render(frame)
    expect(lines.every(line => !line.visible)).toBe(true)
    expect(controller.world.object.position.length()).toBe(0)
    expect(controller.hda.object.visible).toBe(true)
    controller.dispose()
    expect(scene.children).toHaveLength(0)
  })

  it('通过深空后处理管线同步渲染追踪和 LCAM 两路，切回单路释放分屏资源', () => {
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight()
    const context = {
      scene, sun, shadowRig: new ShadowRig(sun, new THREE.Vector3(1, 1, 0)),
      renderer: { shadowMap: {} } as THREE.WebGLRenderer,
      setNightMode: vi.fn(), setLightingProfile: vi.fn(), setQuality: vi.fn(),
      steelEnvironment: vi.fn(), resize: vi.fn(), dispose: vi.fn(),
    }
    const pipeline = { renderViewport: vi.fn(), releaseSlotsFrom: vi.fn(), setQuality: vi.fn(), dispose: vi.fn() }
    const controller = new LunarSceneController(context, pipeline)
    controller.resize(800, 400)
    controller.setCameraMode('SPLIT')
    controller.render(frame)
    expect(context.setLightingProfile.mock.calls[0][0]).toBe('DEEP_SPACE')
    expect(pipeline.renderViewport.mock.calls.map(([, , viewport]) => viewport)).toEqual([
      { x: 0, y: 0, width: 400, height: 400 },
      { x: 400, y: 0, width: 400, height: 400 },
    ])
    const lcam = pipeline.renderViewport.mock.calls[1][1] as THREE.Camera
    expect(lcam.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(-1, 10)
    expect(pipeline.releaseSlotsFrom).toHaveBeenLastCalledWith(2)
    controller.setCameraMode('HEATMAP')
    controller.render(frame)
    expect(pipeline.releaseSlotsFrom).toHaveBeenLastCalledWith(1)
    controller.setCameraMode('FOLLOW')
    const high: LunarRenderFrame = { ...frame, t: 2, phase: 'MAIN_BRAKING', profile: 'CE4_FULL_DESCENT',
      sphericalAltitudeM: 15000, altitudeM: 15000, mainThrottle: 1, position: { x: -410000, y: 5, z: -38000 } }
    controller.render(high)
    const trail = scene.getObjectByName('lunar-descent-trail') as THREE.Line
    const engine = controller.plume.object.getObjectByName('lunar-main-expansion')!
    const length = engine.scale.y
    expect(trail.visible).toBe(true)
    expect(sun.castShadow || controller.plume.dust.visible).toBe(false)
    controller.render({ ...high, t: 550, phase: 'COARSE_AVOIDANCE', position: { x: 86, y: 42, z: 2000 },
      altitudeM: 2000, sphericalAltitudeM: 2000 })
    const vertices = trail.geometry.getAttribute('position'), color = trail.geometry.getAttribute('color')
    expect(trail.geometry.drawRange.count).toBe(2)
    expect([vertices.getX(0), vertices.getY(1), vertices.getZ(1)]).toEqual([-410000, 2000, -42])
    expect(color.getX(0)).toBeGreaterThan(color.getX(1))
    expect(engine.scale.y).toBeLessThan(length)
    controller.render(high)
    expect(trail.geometry.drawRange.count).toBe(1)
    controller.render(frame)
    expect(sun.castShadow).toBe(true)
    expect(trail.visible).toBe(false)
    controller.dispose()
    expect(scene.children).toHaveLength(0)
    expect(context.dispose).toHaveBeenCalledOnce()
    expect(pipeline.dispose).toHaveBeenCalledOnce()
  })
})
