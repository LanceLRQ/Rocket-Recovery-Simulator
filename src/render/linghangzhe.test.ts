import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { NET_GANTRY } from '@/core/netGeometry'
import type { NetCatchMechanismState } from '@/types'
import { Linghangzhe } from './linghangzhe'

const deckTop = 3
const mechanism: NetCatchMechanismState = {
  stage: 'SUSPENDED', cinchRatio: 1, netCenterOffset: { x: 2, y: 3 },
  netHeight: 45.5, hookDrop: 6.5, carriageDrop: 1.7, tensionRatio: 1,
  pendulumPitch: 0, pendulumRoll: 0, hookEngaged: true, settleElapsed: 4.8,
}

describe('领航者', () => {
  it('甲板与龙门主结构分别对齐 ENU 船宽、船长和净空', () => {
    const ship = new Linghangzhe(deckTop)
    ship.object.updateMatrixWorld(true)
    const bounds = (name: string) => new THREE.Box3().setFromObject(ship.object.getObjectByName(name)!, true)
    const size = bounds('linghangzhe-deck').getSize(new THREE.Vector3())
    expect([size.x, size.z]).toEqual([NET_GANTRY.deckWidth, NET_GANTRY.deckLength])
    expect(size.y).toBeCloseTo(NET_GANTRY.freeboard)
    expect(bounds('linghangzhe-deck').max.y).toBeCloseTo(deckTop)
    expect(bounds('linghangzhe-heat-deck').max.y).toBeCloseTo(deckTop)
    expect(bounds('linghangzhe-gantry-ring').max.y).toBe(deckTop + NET_GANTRY.gantryHeight)
    const columns = ship.object.getObjectsByProperty('name', 'linghangzhe-pillar')
    expect(columns).toHaveLength(4)
    const east = columns.find(column => column.position.x > 0)!
    expect(new THREE.Box3().setFromObject(east, true).min.x).toBeCloseTo(NET_GANTRY.innerSpan / 2)
    ship.dispose()
  })

  it('井字节点按 ENU 居中收紧，索端、滑车与交点分别采用物理位移', () => {
    const ship = new Linghangzhe(deckTop)
    const nodes = ship.object.getObjectsByProperty('name', 'net-crossing')
    const carriages = ship.object.getObjectsByProperty('name', 'net-carriage')
    const ropes = ship.object.getObjectsByProperty('name', 'net-main-rope') as THREE.Mesh[]
    expect(nodes).toHaveLength(4)
    expect(carriages).toHaveLength(4)
    expect(ropes).toHaveLength(4)
    const positions = () => nodes.map(node => node.getWorldPosition(new THREE.Vector3()))
    const opening = () => {
      const points = positions()
      const bounds = new THREE.Box3().setFromPoints(points)
      return bounds.getSize(new THREE.Vector3())
    }
    expect(opening().toArray()).toEqual([18, 0, 18])
    const ropeBuffer = ropes[0]!.geometry.getAttribute('position')
    ship.update(mechanism)
    expect(opening().x).toBeCloseTo(5.6)
    expect(opening().z).toBeCloseTo(5.6)
    expect(positions().reduce((p, q) => p.addScaledVector(q, 0.25), new THREE.Vector3()).toArray())
      .toEqual([2, deckTop + NET_GANTRY.netPlaneHeight - 6.5, -3])
    expect(carriages.every(carriage => carriage.getWorldPosition(new THREE.Vector3()).y === deckTop + 52 - 1.7)).toBe(true)
    expect(ropes[0]!.geometry.getAttribute('position')).toBe(ropeBuffer)
    const ropeBounds = new THREE.Box3().setFromBufferAttribute(ropeBuffer as THREE.BufferAttribute)
    expect(ropeBounds.min.y).toBeCloseTo(52 - 6.5 - 0.18, 1)
    expect(ropeBounds.max.y).toBeCloseTo(52 - 1.7 + 0.18, 1)
    ship.update(null)
    expect(opening().toArray()).toEqual([18, 0, 18])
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
    expect(spies.every(spy => spy.mock.calls.length === 1)).toBe(true)
  })
})
