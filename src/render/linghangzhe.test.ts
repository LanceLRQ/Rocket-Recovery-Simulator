import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { NET_GANTRY } from '@/core/netGeometry'
import type { NetCatchMechanismState } from '@/types'
import { Linghangzhe } from './linghangzhe'

const deckTop = 3
const mechanism: NetCatchMechanismState = {
  stage: 'SUSPENDED', cinchRatio: 1, netCenterOffset: { x: 2, y: 3 },
  netHeight: 49.5, hookDrop: 6.5, carriageDrop: 1.7, tensionRatio: 1,
  pendulumPitch: 0, pendulumRoll: 0, hookEngaged: true, settleElapsed: NET_GANTRY.settleDurationS,
}

describe('领航者', () => {
  it('甲板与龙门主结构分别对齐 ENU 船宽、船长和净空', () => {
    const ship = new Linghangzhe(deckTop)
    ship.object.updateMatrixWorld(true)
    const bounds = (name: string) => new THREE.Box3().setFromObject(ship.object.getObjectByName(name)!, true)
    const size = bounds('linghangzhe-deck').getSize(new THREE.Vector3())
    expect([size.x, size.z]).toEqual([50, 144])
    expect(bounds('linghangzhe-underwater-hull').getSize(new THREE.Vector3()).x).toBeCloseTo(37.8)
    expect(size.y).toBeCloseTo(NET_GANTRY.freeboard)
    expect(bounds('linghangzhe-deck').max.y).toBeCloseTo(deckTop)
    expect(bounds('linghangzhe-heat-deck').max.y).toBeCloseTo(deckTop)
    expect(bounds('linghangzhe-gantry-ring').max.y).toBe(deckTop + 70)
    expect(bounds('linghangzhe-gantry-top-deck').max.y).toBeCloseTo(deckTop + 70)
    expect(bounds('linghangzhe-lower-frame').getSize(new THREE.Vector3()).y).toBeGreaterThan(8)
    const columns = ship.object.getObjectsByProperty('name', 'linghangzhe-pillar')
    expect(columns).toHaveLength(4)
    const east = columns.find(column => column.position.x > 0)!
    expect(new THREE.Box3().setFromObject(east, true).min.x).toBeCloseTo(23)
    ship.dispose()
  })

  it('井字节点按 ENU 居中收紧，索端、滑车与交点分别采用物理位移', () => {
    const ship = new Linghangzhe(deckTop)
    const nodes = ship.object.getObjectsByProperty('name', 'net-crossing')
    const carriages = ship.object.getObjectsByProperty('name', 'net-carriage')
    const ropes = ship.object.getObjectsByProperty('name', 'net-main-rope') as THREE.Mesh[]
    const auxiliary = ship.object.getObjectByName('net-auxiliary-ropes') as THREE.InstancedMesh
    expect(nodes).toHaveLength(4)
    expect(carriages).toHaveLength(8)
    expect(ropes).toHaveLength(4)
    expect(auxiliary.count).toBe(8)
    const positions = () => nodes.map(node => node.getWorldPosition(new THREE.Vector3()))
    const opening = () => {
      const points = positions()
      const bounds = new THREE.Box3().setFromPoints(points)
      return bounds.getSize(new THREE.Vector3())
    }
    ship.update({ ...mechanism, stage: 'TRACKING', cinchRatio: 0, hookDrop: 0, carriageDrop: 0 })
    expect(opening().toArray()).toEqual([44.6, 0, 44.6])
    expect(positions().every(node => node.y === deckTop + 56)).toBe(true)
    const ropeBuffers = ropes.map(rope => rope.geometry.getAttribute('position') as THREE.BufferAttribute)
    const ropeBounds = () => ropeBuffers.map(buffer => new THREE.Box3().setFromBufferAttribute(buffer))
    const ropeCenters = () => ropeBounds().map((box, i) => box.getCenter(new THREE.Vector3())[i < 2 ? 'x' : 'z'])
    for (const [i, center] of ropeCenters().entries()) expect(center).toBeCloseTo(i % 2 === 0 ? -22.3 : 22.3)
    const railCoordinates = () => carriages.map((carriage, i) => carriage.position[i < 4 ? 'z' : 'x'])
    const rails = railCoordinates()
    const instance = new THREE.Matrix4()
    for (let i = 0; i < auxiliary.count; i++) {
      auxiliary.getMatrixAt(i, instance)
      expect(instance.determinant()).toBe(0)
    }
    ship.update({ ...mechanism, stage: 'CINCHING', cinchRatio: 0.5, hookDrop: 0, carriageDrop: 0 })
    expect(opening().x).toBeCloseTo(25.1)
    expect(opening().z).toBeCloseTo(25.1)
    expect(railCoordinates()).toEqual(rails)

    ship.update(mechanism)
    expect(opening().x).toBeCloseTo(5.6)
    expect(opening().z).toBeCloseTo(5.6)
    expect(positions().reduce((p, q) => p.addScaledVector(q, 0.25), new THREE.Vector3()).toArray())
      .toEqual([2, deckTop + 49.5, -3])
    expect(carriages.every(carriage => carriage.getWorldPosition(new THREE.Vector3()).y === deckTop + 56 - 1.7)).toBe(true)
    expect(railCoordinates()).toEqual(rails)
    for (const [i, box] of ropeBounds().entries()) {
      expect(ropes[i]!.geometry.getAttribute('position')).toBe(ropeBuffers[i])
      const transverse = i < 2 ? 'x' : 'z'
      expect(box.getSize(new THREE.Vector3())[transverse]).toBeCloseTo(0.4)
      expect(box.min.y).toBeCloseTo(49.5 - 0.20, 1)
      expect(box.max.y).toBeCloseTo(54.3 + 0.20, 1)
    }
    const centers = ropeCenters()
    expect(centers[1]! - centers[0]!).toBeCloseTo(5.6)
    expect(centers[3]! - centers[2]!).toBeCloseTo(5.6)
    for (let i = 0; i < auxiliary.count; i++) {
      auxiliary.getMatrixAt(i, instance)
      expect(instance.determinant()).toBeGreaterThan(0)
    }
    ship.update(null)
    expect(opening().toArray()).toEqual([44.6, 0, 44.6])
    ship.dispose()
  })

  it('释放每个独立的网格、材质、贴图与实例缓冲', () => {
    const ship = new Linghangzhe(0)
    const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture | THREE.InstancedMesh>()
    ship.object.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return
      resources.add(object.geometry)
      if (object instanceof THREE.InstancedMesh) resources.add(object)
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        resources.add(material)
        if (material instanceof THREE.MeshStandardMaterial && material.map) resources.add(material.map)
      }
    })
    const spies = [...resources].map(resource => vi.spyOn(resource, 'dispose'))
    ship.dispose()
    ship.dispose()
    expect(spies.every(spy => spy.mock.calls.length === 1)).toBe(true)
  })
})
