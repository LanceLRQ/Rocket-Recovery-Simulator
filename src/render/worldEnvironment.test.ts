import { Camera, Mesh, type BufferGeometry, type ShaderMaterial } from 'three'
import { expect, it } from 'vitest'
import { WorldScenery } from './world'
import { EarthWorldEnvironment, type WorldEnvironment } from './worldEnvironment'

it('地球环境组合布景、天空和云层，共用相机、高程与释放周期', () => {
  const scenery = new WorldScenery({ recoveryMode: 'RTLS', droneShipSite: null })
  const environment: WorldEnvironment = new EarthWorldEnvironment(scenery)
  expect(scenery.object.parent).toBe(environment.object)
  expect(environment.kind).toBe('EARTH')
  expect(environment.object.getObjectByName('earth')).toBeInstanceOf(Mesh)
  const cloud = environment.object.getObjectByName('cloud-layer') as Mesh<BufferGeometry, ShaderMaterial>
  const camera = new Camera()
  camera.position.y = 123
  environment.update(camera, undefined, 0.5)
  expect(cloud.material).toMatchObject({ uniforms: { uCameraAltitude: { value: expect.any(Number) } } })
  const before = cloud.material.uniforms.uCameraAltitude.value
  camera.position.y += 5
  environment.update(camera)
  expect(cloud.material.uniforms.uCameraAltitude.value - before).toBeCloseTo(5, 8)
  expect(environment.surfaceHeightAt(0, 0)).toBe(-3)
  let disposed = false
  cloud.geometry.addEventListener('dispose', () => { disposed = true })
  environment.dispose()
  expect(disposed).toBe(true)
  expect(environment.object.children).toHaveLength(0)
})
