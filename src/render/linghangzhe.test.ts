import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { NET_GANTRY, netBoxSizeFor } from '@/core/netGeometry'
import type { NetCatchMechanismState } from '@/types'
import { Linghangzhe } from './linghangzhe'

const deckTop = 3
const mechanism: NetCatchMechanismState = {
  stage: 'SUSPENDED', cinchRatio: 1, netCenterOffset: { x: 2, y: 3 },
  netHeight: 43.2, hookDrop: 12.8, carriageDrop: 7.04, tensionRatio: 1,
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
    const ringBounds = bounds('linghangzhe-gantry-ring')
    const topDeckBounds = bounds('linghangzhe-gantry-top-deck')
    expect(ringBounds.max.y).toBeCloseTo(deckTop + 70 - 0.24)
    expect(topDeckBounds.min.y).toBeCloseTo(ringBounds.max.y)
    expect(topDeckBounds.max.y).toBeCloseTo(deckTop + 70)
    expect(bounds('linghangzhe-lower-frame').getSize(new THREE.Vector3()).y).toBeGreaterThan(8)
    const columns = ship.object.getObjectsByProperty('name', 'linghangzhe-pillar')
    expect(columns).toHaveLength(4)
    const east = columns.find(column => column.position.x > 0)!
    const eastBounds = new THREE.Box3().setFromObject(east, true)
    expect(eastBounds.min.x).toBeCloseTo(23)
    expect(eastBounds.max.y).toBeLessThanOrEqual(ringBounds.min.y)
    expect(eastBounds.max.y).toBeGreaterThan(ringBounds.min.y - 0.05)
    ship.dispose()
  })

  it('井字节点按 ENU 居中收紧，索端、滑车与交点分别采用物理位移', () => {
    const ship = new Linghangzhe(deckTop)
    const nodes = ship.object.getObjectsByProperty('name', 'net-crossing')
    const carriages = ship.object.getObjectsByProperty('name', 'net-carriage')
    const ropes = ship.object.getObjectsByProperty('name', 'net-main-rope') as THREE.Mesh[]
    const rail = ship.object.getObjectByName('linghangzhe-rail-frame')!
    const pistons = ship.object.getObjectsByProperty('name', 'net-carriage-piston')
    const shoes = ship.object.getObjectsByProperty('name', 'net-carriage-piston-shoe')
    const auxiliary = ship.object.getObjectByName('net-auxiliary-ropes') as THREE.InstancedMesh
    expect(nodes).toHaveLength(4)
    expect(carriages).toHaveLength(8)
    expect(ropes).toHaveLength(4)
    expect(pistons).toHaveLength(4)
    expect(shoes).toHaveLength(4)
    expect(auxiliary.count).toBe(8)
    const ropeBuffers = ropes.map(rope => rope.geometry.getAttribute('position') as THREE.BufferAttribute)
    const terminals = [[0, 0, 2, 2], [1, 1, 3, 3], [4, 0, 1, 6], [5, 2, 3, 7]] as const
    const instance = new THREE.Matrix4()
    const level = { ...mechanism, netHeight: 56, hookDrop: 0, carriageDrop: 0, hookEngaged: false }
    for (const snapshot of [
      { ...level, stage: 'TRACKING', cinchRatio: 0 },
      { ...level, stage: 'CINCHING', cinchRatio: 0.5 },
      { ...level, stage: 'TENSIONED' },
      mechanism,
    ] as const) {
      ship.update(snapshot)
      ship.object.updateMatrixWorld(true)
      const bounds = new THREE.Box3().setFromPoints(nodes.map(node => node.position))
      const { x, z } = bounds.getSize(new THREE.Vector3())
      expect(x).toBeCloseTo(netBoxSizeFor(snapshot.cinchRatio), 8)
      expect(z).toBeCloseTo(x, 8)
      const center = bounds.getCenter(new THREE.Vector3())
      expect(center.x).toBeCloseTo(snapshot.cinchRatio === 0 ? 0 : 2, 8)
      expect(center.z).toBeCloseTo(snapshot.cinchRatio === 0 ? 0 : -3, 8)
      expect(center.y).toBeCloseTo(snapshot.netHeight, 8)

      const railY = 56 - snapshot.carriageDrop
      expect(rail.position.y).toBeCloseTo(railY, 8)
      const carriageBoxes = carriages.map(carriage => new THREE.Box3().setFromObject(carriage, true))
      for (const [i, carriage] of carriages.entries()) {
        expect(carriage.position.y).toBeCloseTo(railY, 8)
        expect(Math.abs(carriage.position[i < 4 ? 'z' : 'x'])).toBeCloseTo(22.65, 8)
        expect(carriageBoxes.slice(i + 1).some(box => box.intersectsBox(carriageBoxes[i]!))).toBe(false)
      }
      for (const [i, piston] of pistons.entries()) {
        expect(piston.scale.y).toBeGreaterThan(0)
        const top = piston.position.y + piston.scale.y / 2
        expect(top).toBeCloseTo(railY - 0.85, 8)
        expect(piston.position.y - piston.scale.y / 2).toBeCloseTo(45.6, 8)
        expect(new THREE.Box3().setFromObject(shoes[i]!, true).min.y).toBeCloseTo(deckTop + top, 6)
      }

      for (const [i, [a, b, c, d]] of terminals.entries()) {
        const buffer = ropeBuffers[i]!
        expect(ropes[i]!.geometry.getAttribute('position')).toBe(buffer)
        const ringSize = buffer.count / 4
        for (const [ring, object] of [carriages[a]!, nodes[b]!, nodes[c]!, carriages[d]!].entries()) {
          const point = new THREE.Vector3().fromBufferAttribute(buffer, ring * ringSize)
          expect(point.distanceTo(object.position)).toBeCloseTo(NET_GANTRY.mainRopeRadius, 5)
        }
      }
      for (let i = 0; i < auxiliary.count; i++) {
        auxiliary.getMatrixAt(i, instance)
        if (snapshot.cinchRatio === 0) expect(instance.determinant()).toBe(0)
        else expect(instance.determinant()).toBeGreaterThan(0)
      }
    }
    expect(rail.position.y).toBeCloseTo(48.96)
    expect(rail.position.y - nodes[0]!.position.y).toBeCloseTo(5.76)
    ship.update(null)
    expect(nodes[0]!.position.toArray()).toEqual([-22.3, 56, -22.3])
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
