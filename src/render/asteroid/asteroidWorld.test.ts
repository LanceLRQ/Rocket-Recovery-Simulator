import { afterAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { getHo3Mesh, getHo3Terrain, HO3_SAMPLING_SITE } from '@/core/asteroid'
import { Q } from '@/core/math'
import { AsteroidWorldEnvironment } from './asteroidWorld'
import { aciToThreeVec3 } from './coords'

describe('2016 HO3 世界', () => {
  const world = new AsteroidWorldEnvironment()
  const surface = world.object.getObjectByName('ho3-surface') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  afterAll(() => world.dispose())

  it('渲染三角形与 BVH 各角点的米坐标完全相同，法线、颜色和盒投影 UV 齐全', () => {
    const source = getHo3Mesh()
    const { position, normal, color, uv } = surface.geometry.attributes
    expect(position.count).toBe(source.triangles * 3)
    expect([normal.count, color.count, uv.count]).toEqual(Array(3).fill(position.count))
    let maxError = 0
    for (let i = 0; i < position.count; i++) {
      const offset = source.indices[i] * 3
      maxError = Math.max(maxError, Math.abs(position.getX(i) - source.positions[offset]),
        Math.abs(position.getY(i) - source.positions[offset + 2]),
        Math.abs(position.getZ(i) + source.positions[offset + 1]))
    }
    expect(maxError).toBe(0)
    expect(surface.castShadow && surface.receiveShadow).toBe(true)
    expect(surface.material).toMatchObject({ roughness: 0.92, metalness: 0.03, vertexColors: true })
    expect(surface.material.normalMap).toBeInstanceOf(THREE.DataTexture)
  })

  it('高度射线命中当前翻滚后的渲染三角面，靶区与表面共转，角动量轴固定', () => {
    const q = Q.fromAxisAngle({ x: 2, y: 4, z: 1 }, 1.08)
    world.syncAsteroid(q)
    world.object.updateMatrixWorld(true)
    const ray = new THREE.Raycaster(new THREE.Vector3(2, 30, 3), new THREE.Vector3(0, -1, 0))
    expect(world.surfaceHeightAt(2, 3)).toBeCloseTo(ray.intersectObject(surface)[0].point.y, 5)
    expect(world.surfaceHeightAt(50, 0)).toBe(-Infinity)
    const arrow = world.object.getObjectByName('sampling-site-normal') as THREE.Line
    const base = new THREE.Vector3().fromBufferAttribute(arrow.geometry.attributes.position, 0)
    expect(arrow.localToWorld(base).distanceTo(aciToThreeVec3(Q.rotate(q, HO3_SAMPLING_SITE.positionBody)))).toBeLessThan(1e-6)
    const axis = world.object.getObjectByName('angular-momentum') as THREE.Line
    expect(axis.getWorldQuaternion(new THREE.Quaternion()).angleTo(new THREE.Quaternion())).toBe(0)
    expect(world.object.getObjectByName('principal-axis-z')).toBeDefined()
    world.setGuidesVisible(false)
    expect(axis.visible || arrow.parent!.visible).toBe(false)
    world.setGuidesVisible(true)
    world.syncAsteroid(Q.identity())
    expect(world.surfaceHeightAt(1, 2)).toBeCloseTo(getHo3Terrain().heightAt(1, -2), 7)
  })

  it('两次构造的 2200 颗星亮度、颜色及位置一致，深空球紧随每个视口相机', () => {
    const second = new AsteroidWorldEnvironment()
    const stars = world.object.getObjectByName('deep-space-stars') as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    const other = second.object.getObjectByName(stars.name) as THREE.Points
    const { position, color } = stars.geometry.attributes
    expect(position.count).toBe(2200)
    expect(Buffer.from(position.array.buffer)).toEqual(Buffer.from(other.geometry.attributes.position.array.buffer))
    expect(Buffer.from(color.array.buffer)).toEqual(Buffer.from(other.geometry.attributes.color.array.buffer))
    expect(new THREE.Vector3().fromBufferAttribute(position, 9).length()).toBeCloseTo(15000, 2)
    expect(stars.material.fog || stars.castShadow || stars.receiveShadow).toBe(false)
    const camera = new THREE.Camera()
    const mount = new THREE.Group()
    mount.position.set(-20, 40, 13)
    mount.add(camera)
    camera.position.set(1, 3, 5)
    world.update(camera)
    expect(stars.position.toArray()).toEqual([-19, 43, 18])

    const secondSurface = second.object.getObjectByName('ho3-surface') as typeof surface
    const disposeMap = vi.spyOn(secondSurface.material.map!, 'dispose')
    const disposeNormal = vi.spyOn(secondSurface.material.normalMap!, 'dispose')
    const disposeStars = vi.spyOn(other.geometry, 'dispose')
    second.dispose()
    expect([disposeMap, disposeNormal, disposeStars].map(spy => spy.mock.calls.length)).toEqual([1, 1, 1])
    expect(second.object.children).toHaveLength(0)
  })
})
