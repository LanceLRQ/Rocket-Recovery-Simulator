import { expect, it } from 'vitest'
import * as THREE from 'three'
import { EARTH } from '@/core/constants'
import { FloatingOrigin, WORLD_OFFSET_UNIFORM } from './floatingOrigin'
import { CloudLayer, CLOUD_UNIFORMS } from './clouds'
import { StarshipModel } from './starship'

it('5000 km 外实际飞船几何经 GPU float32 modelView 链误差小于 1 mm', () => {
  const scene = new THREE.Scene()
  const ship = new StarshipModel()
  scene.add(ship.object)
  const origin = new FloatingOrigin(scene)
  const camera = new THREE.PerspectiveCamera()
  const translation = new THREE.Vector3(5e6, 2e6, -3e6)
  ship.object.position.copy(translation)
  camera.position.copy(translation).add(new THREE.Vector3(100, 70, 90))
  camera.lookAt(translation)
  let count = 0
  const previousVertices: THREE.Vector3[] = []
  for (let frame = 0; frame < 3; frame++) {
    ship.object.position.x = translation.x + frame * 0.0001
    camera.position.x = ship.object.position.x + 100
    let vertexIndex = 0
    origin.render(camera, true, () => {
      ship.object.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return
        const positions = object.geometry.getAttribute('position')
        const mv = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld)
        const gpu = Array.from(mv.elements, Math.fround)
        for (let i = 0; i < positions.count; i++) {
          const vertex = new THREE.Vector3().fromBufferAttribute(positions, i)
          const expected = vertex.clone().applyMatrix4(mv)
          const values = [vertex.x, vertex.y, vertex.z, 1]
          const actual = [0, 1, 2].map((row) => values.reduce((sum, value, col) => Math.fround(sum + Math.fround(gpu[col * 4 + row]! * value)), 0))
          const gpuVertex = new THREE.Vector3(...actual)
          expect(gpuVertex.distanceTo(expected)).toBeLessThan(0.001)
          if (frame > 0) expect(gpuVertex.distanceTo(previousVertices[vertexIndex]!)).toBeLessThan(0.001)
          previousVertices[vertexIndex++] = gpuVertex
          count++
        }
      })
    })
  }
  expect(count).toBeGreaterThan(100)
  ship.dispose()
})

it('逐视口独立偏移，退出或异常时恢复全局坐标与 uniform', () => {
  const scene = new THREE.Scene()
  const object = new THREE.Object3D()
  object.position.set(5e6 + 0.123, 30, 2)
  scene.add(object)
  const origin = new FloatingOrigin(scene)
  for (const x of [5e6, -2e6]) {
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(x, 10, 1)
    const global = camera.position.clone()
    expect(() => origin.render(camera, true, () => {
      expect(camera.position.length()).toBe(0)
      expect(object.getWorldPosition(new THREE.Vector3()).add(WORLD_OFFSET_UNIFORM.value).distanceTo(object.position)).toBeLessThan(1e-8)
      throw new Error('render')
    })).toThrow('render')
    expect(camera.position).toEqual(global)
    expect(object.getWorldPosition(new THREE.Vector3())).toEqual(object.position)
    expect(WORLD_OFFSET_UNIFORM.value.length()).toBe(0)
  }
})


it('云壳使用球心相对的相机位置，视口浮动原点不改变交点坐标', () => {
  const clouds = new CloudLayer()
  const scene = new THREE.Scene()
  scene.add(clouds.object)
  const origin = new FloatingOrigin(scene)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(550_000, 180_000, -12_000)
  const earthCenterY = -EARTH.equatorialRadius - 37
  clouds.updateForCamera(camera.position, earthCenterY)

  const material = (clouds.object.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material
  expect(CLOUD_UNIFORMS.uWorldOffset).toBe(WORLD_OFFSET_UNIFORM)
  const expected = new THREE.Vector3(550, (180_000 - earthCenterY) / 1000, -12)
  const eye = material.uniforms.uCameraRelativeToEarth!.value as THREE.Vector3
  expect(eye.distanceTo(expected)).toBeLessThan(1e-9)
  origin.render(camera, true, () => {
    expect(camera.position.length()).toBe(0)
    expect(eye.distanceTo(expected)).toBeLessThan(1e-9)
  })
  clouds.dispose()
})

it('关闭浮动原点时相机与场景矩阵保持原值', () => {
  const scene = new THREE.Scene()
  const object = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3))
  object.position.set(1234.12345, 60.45678, -890.1234)
  scene.add(object)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(75, 66, -300)
  camera.lookAt(object.position)
  scene.updateMatrixWorld(true)
  camera.updateMatrixWorld(true)
  const before = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld)
  const origin = new FloatingOrigin(scene)
  origin.render(camera, false, () => {
    scene.updateMatrixWorld(true)
    const after = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld)
    expect(after.elements).toEqual(before.elements)
    expect(WORLD_OFFSET_UNIFORM.value.length()).toBe(0)
  })
  object.geometry.dispose()
})
