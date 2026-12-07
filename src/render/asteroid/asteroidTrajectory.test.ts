import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { Q } from '@/core/math'
import { AsteroidTrajectoryTrail } from './asteroidTrajectory'
import { aciToThreeVec3 } from './coords'

describe('小行星降落轨迹', () => {
  it('共转下降在固连系保持径向直线，惯性历史保留各时刻的位置，切帧后可回退续写', () => {
    const trail = new AsteroidTrajectoryTrail()
    const body = trail.object.getObjectByName('body-trail') as THREE.Line
    const inertial = trail.object.getObjectByName('inertial-trail') as THREE.Line
    const q = Q.fromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 2)
    const r0 = { x: 10, y: 0, z: 0 }
    const r1 = Q.rotate(q, { x: 9, y: 0, z: 0 })
    trail.update(0, r0, Q.identity())
    trail.setVisible(false)
    trail.update(1, r1, q)
    trail.setVisible(true)
    trail.setFrame('BODY')
    expect(body.visible && !inertial.visible).toBe(true)
    const p = (line: THREE.Line, i: number) => line.localToWorld(
      new THREE.Vector3().fromBufferAttribute(line.geometry.attributes.position, i))
    expect(p(body, 0).distanceTo(aciToThreeVec3(Q.rotate(q, r0)))).toBeLessThan(1e-6)
    expect(p(body, 1).distanceTo(aciToThreeVec3(r1))).toBeLessThan(1e-6)
    expect(p(inertial, 0).distanceTo(aciToThreeVec3(r0))).toBe(0)
    trail.rewindTo(0)
    expect(body.geometry.drawRange.count).toBe(1)
    expect(p(body, 0).distanceTo(aciToThreeVec3(r0))).toBeLessThan(1e-6)
    trail.update(0, r0, Q.identity())
    trail.update(0.1, r1, q)
    expect(inertial.geometry.drawRange.count).toBe(2)
    trail.setFrame('INERTIAL')
    expect(!body.visible && inertial.visible).toBe(true)
    trail.reset()
    expect(body.geometry.drawRange.count + inertial.geometry.drawRange.count).toBe(0)
    trail.dispose()
    expect(trail.object.children).toHaveLength(0)
  })

  it('长时间运行继续追加，两个参考系的顶点缓冲保持固定容量', () => {
    const trail = new AsteroidTrajectoryTrail()
    const line = trail.object.children[0] as THREE.Line
    const buffer = line.geometry.attributes.position
    const end = buffer.count * 2 + 10
    const q = Q.identity()
    for (let i = 0; i <= end; i++) trail.update(i, { x: i, y: 2, z: 3 }, q)
    const count = line.geometry.drawRange.count
    expect(count).toBeLessThanOrEqual(buffer.count)
    expect(buffer.getX(count - 1)).toBe(end)
    expect(buffer.getX(0)).toBeGreaterThan(0)
    trail.rewindTo(-1)
    expect(line.geometry.drawRange.count).toBe(0)
    trail.dispose()
  })
})
