import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { HO3_INITIAL_STATES, HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid/ho3Constants'
import { getHo3Terrain } from '@/core/asteroid/polyhedronTerrain'
import { Q } from '@/core/math'
import { AsteroidCameraRig } from './asteroidCameras'
import { aciQuatToThree, aciToThreeVec3, threeToAciVec3 } from './coords'

function fixture(element?: HTMLElement) {
  const object = new THREE.Group()
  object.position.set(0, 0, 52)
  const mount = (x: number, y: number) => ({
    position: new THREE.Vector3(x, y, 2),
    target: new THREE.Vector3(0, -1, 4),
    up: new THREE.Vector3(0, 0, 1),
  })
  const model = {
    object,
    getNavCameraPose: () => mount(0, 1),
    getSamplerCameraPose: () => mount(3, 2),
    getSelfieCameraPose: () => mount(-4, 3),
  }
  const rig = new AsteroidCameraRig(model, element)
  rig.resize(1080, 720)
  return { model, rig, camera: rig.getActiveCameras()[0].camera }
}

describe('AsteroidCameraRig', () => {
  it.each(Object.entries(HO3_INITIAL_STATES))('%s 初始斜视跟拍同时框入探测器中心和小行星', (_, initial) => {
    const { rig, model, camera } = fixture()
    aciToThreeVec3(initial.probePosInertial, model.object.position)
    rig.update(initial.asteroidQ)
    const asteroid = new THREE.Vector3().project(camera)
    expect(Math.abs(asteroid.x)).toBeLessThan(1)
    expect(Math.abs(asteroid.y)).toBeLessThan(1)
    expect(asteroid.z).toBeLessThan(1)
    expect(model.object.position.clone().project(camera).x).toBeCloseTo(0)
  })

  it.each(['ASTEROID_CHASE', 'ASTEROID_FIXED'] as const)('%s 在所属参考系中保持观察方向', mode => {
    const { rig, model, camera } = fixture()
    const q = Q.fromAxisAngle({ x: 0.8, y: 0.6, z: 0 }, 1.0)
    const rotation = aciQuatToThree(q)
    rig.setCameraMode(mode)
    rig.update(Q.identity())
    const offset = camera.position.clone().sub(model.object.position)
    const up = camera.up.clone()
    model.object.position.applyQuaternion(rotation)
    rig.update(q)
    if (mode === 'ASTEROID_FIXED') {
      up.applyQuaternion(rotation)
      offset.applyQuaternion(rotation)
    }
    expect(camera.position.distanceTo(offset.add(model.object.position))).toBeLessThan(1e-10)
    expect(camera.up.distanceTo(up)).toBeLessThan(1e-10)
  })

  it('绕飞、指数缩放、距离限制与复位', () => {
    const { rig, model, camera } = fixture()
    const position = model.object.position
    rig.update(Q.identity())
    const start = camera.position.clone()
    const initialRadius = camera.position.distanceTo(position)
    rig.applyViewInput(0.4, 0.1, Math.log(2))
    rig.update(Q.identity())
    expect(camera.position.distanceTo(position)).toBeCloseTo(initialRadius * 2)
    expect(camera.position.clone().sub(position).angleTo(start.clone().sub(position))).toBeGreaterThan(0.2)
    for (const [zoom, expected] of [[1000, 600], [-1000, 3.5]]) {
      rig.applyViewInput(0, 0, zoom)
      rig.update(Q.identity())
      expect(camera.position.distanceTo(position)).toBeCloseTo(expected)
    }
    rig.resetView()
    rig.update(Q.identity())
    expect(camera.position.distanceTo(start)).toBeLessThan(1e-10)
  })

  it('采样点上方逐度跨过岩面轮廓：视线连续且无遮挡，移出轮廓后恢复用户距离', () => {
    const { rig, model, camera } = fixture()
    const focus = aciToThreeVec3(HO3_SAMPLING_SITE.positionBody, model.object.position)
      .addScaledVector(aciToThreeVec3(HO3_SAMPLING_SITE.normalBody), 2.4)
    const terrain = getHo3Terrain()
    const origin = threeToAciVec3(focus)
    rig.update(Q.identity())
    const distance = camera.position.distanceTo(focus)
    const previous = camera.position.clone().sub(focus).normalize()
    const step = Math.PI / 180
    let closest = distance
    for (const pitch of [-step, step]) {
      for (let i = 0; i < 180; i++) {
        rig.applyViewInput(0, pitch, 0)
        rig.update(Q.identity())
        const direction = camera.position.clone().sub(focus)
        const actual = direction.length()
        closest = Math.min(closest, actual)
        direction.normalize()
        expect(previous.angleTo(direction)).toBeLessThanOrEqual(step + 1e-10)
        expect(terrain.raycast(origin, threeToAciVec3(direction), actual + camera.near)).toBeNull()
        previous.copy(direction)
      }
    }
    expect(closest).toBeLessThan(3.5)
    expect(camera.position.distanceTo(focus)).toBeCloseTo(distance)
  })

  it.each([
    ['NAV_CAMERA', 'getNavCameraPose', HO3_PHYSICAL.navCameraFovRad * 180 / Math.PI],
    ['SAMPLER_CAM', 'getSamplerCameraPose', 52],
    ['SELFIE_CAM', 'getSelfieCameraPose', 65],
  ] as const)('%s 使用挂点世界姿态并锁定视场', (mode, method, fov) => {
    const { rig, model, camera } = fixture()
    rig.setCameraMode(mode)
    rig.applyViewInput(2, 1, 10)
    rig.update(Q.identity())
    const pose = model[method]()
    expect(camera.fov).toBe(fov)
    expect(camera.position.distanceTo(pose.position)).toBe(0)
    expect(camera.getWorldDirection(new THREE.Vector3()).dot(pose.target.sub(pose.position).normalize())).toBeCloseTo(1, 12)
    expect(camera.up.equals(pose.up)).toBe(true)
  })

  it('分屏横向左右、纵向上下，奇数像素全覆盖，临时展台后恢复分屏', () => {
    const { rig, model } = fixture()
    rig.setCameraMode('ASTEROID_SPLIT')
    rig.resize(801, 400)
    rig.update(Q.identity())
    const [main, monitor] = rig.getActiveCameras()
    expect(main.viewport).toEqual({ x: 0, y: 0, width: 400, height: 400 })
    expect(monitor.viewport).toEqual({ x: 400, y: 0, width: 401, height: 400 })
    expect(monitor.camera.position.equals(model.getSamplerCameraPose().position)).toBe(true)
    rig.resize(400, 801)
    expect(main.viewport).toEqual({ x: 0, y: 400, width: 400, height: 401 })
    expect(monitor.viewport).toEqual({ x: 0, y: 0, width: 400, height: 400 })
    expect(main.camera.aspect).toBe(400 / 401)
    rig.updateShowcase(0)
    expect(rig.getActiveCameras()).toHaveLength(1)
    expect(main.camera.aspect).toBe(400 / 801)
    const first = main.camera.position.clone()
    rig.updateShowcase(2)
    expect(main.camera.position.distanceTo(first)).toBeGreaterThan(0.2)
    rig.update(Q.identity())
    expect(rig.getActiveCameras()).toHaveLength(2)
    expect(main.camera.aspect).toBe(400 / 401)
  })

  it('鼠标拖拽和滚轮驱动相机，dispose 后停止响应', () => {
    class InputSurface extends EventTarget {
      setPointerCapture() {}
      hasPointerCapture() { return false }
    }
    const element = new InputSurface()
    const { rig, camera, model } = fixture(element as unknown as HTMLElement)
    rig.update(Q.identity())
    const first = camera.position.clone()
    element.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, pointerId: 1, clientX: 100, clientY: 90 }))
    element.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 1, clientX: 180, clientY: 95 }))
    element.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 1 }))
    rig.update(Q.identity())
    expect(camera.position.distanceTo(first)).toBeGreaterThan(1)
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), { deltaY: 50, deltaMode: 0 })
    element.dispatchEvent(wheel)
    rig.update(Q.identity())
    expect(camera.position.distanceTo(model.object.position)).toBeGreaterThan(first.distanceTo(model.object.position))
    const last = camera.position.clone()
    rig.dispose()
    element.dispatchEvent(wheel)
    rig.update(Q.identity())
    expect(camera.position.equals(last)).toBe(true)
  })

  it.each([[800, 400], [360, 720]])('展台 %i×%i 框入全翼展和背景小行星', (width, height) => {
    const { rig, camera, model } = fixture()
    rig.resize(width, height)
    for (const dt of [0, 10, 30]) {
      rig.updateShowcase(dt)
      for (const point of [new THREE.Vector3(), ...[-7.5, 7.5].map(x => model.object.position.clone().add(new THREE.Vector3(x, 0, 0)))]) {
        point.project(camera)
        expect(Math.abs(point.x)).toBeLessThan(1)
        expect(Math.abs(point.y)).toBeLessThan(1)
        expect(Math.abs(point.z)).toBeLessThan(1)
      }
    }
  })
})
