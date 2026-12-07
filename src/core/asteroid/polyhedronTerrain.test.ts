import { describe, expect, it } from 'vitest'
import { getHo3Mesh, getHo3Terrain, HO3_MESH_META, HO3_SAMPLING_SITE } from './index'

describe('2016 HO3 MIT 多面体网格与 BVH 地形查询', () => {
  it('解码出的顶点数、面数和三轴包络与 MIT 精简资产元信息一致', () => {
    const mesh = getHo3Mesh()
    expect(mesh.vertices).toBe(HO3_MESH_META.vertices)
    expect(mesh.triangles).toBe(HO3_MESH_META.triangles)
    expect(mesh.positions.length).toBe(mesh.vertices * 3)
    expect(mesh.normals.length).toBe(mesh.vertices * 3)
    expect(mesh.albedos.length).toBe(mesh.vertices)
    expect(mesh.indices.length).toBe(mesh.triangles * 3)

    const extX = mesh.boundsMax.x - mesh.boundsMin.x
    const extY = mesh.boundsMax.y - mesh.boundsMin.y
    const extZ = mesh.boundsMax.z - mesh.boundsMin.z
    expect(extX).toBeGreaterThan(29.0)
    expect(extX).toBeLessThan(30.5)
    expect(extY).toBeGreaterThan(19.0)
    expect(extY).toBeLessThan(20.2)
    expect(extZ).toBeGreaterThan(13.0)
    expect(extZ).toBeLessThan(14.0)
  })

  it('采样点从 3.63 m 演练最近点向质心投射射线精确命中采样面', () => {
    const terrain = getHo3Terrain()
    const site = HO3_SAMPLING_SITE.positionBody
    const n = HO3_SAMPLING_SITE.normalBody
    // 从采样点沿外法向退 10 m 再反向打回表面
    const origin = { x: site.x + n.x * 10, y: site.y + n.y * 10, z: site.z + n.z * 10 }
    const hit = terrain.raycast(origin, { x: -n.x, y: -n.y, z: -n.z }, 30)
    expect(hit).not.toBeNull()
    expect(hit!.distance).toBeCloseTo(10, 1)
    expect(Math.hypot(hit!.point.x - site.x, hit!.point.y - site.y, hit!.point.z - site.z)).toBeLessThan(0.15)
  })

  it('有符号距离正确区分外部点、表面邻近点与质心内部点', () => {
    const terrain = getHo3Terrain()
    const center = terrain.signedDistance({ x: 0, y: 0, z: 0 })
    expect(center.inside).toBe(true)
    expect(center.signedDistance).toBeLessThan(-3)

    const far = terrain.signedDistance({ x: 0, y: 0, z: 30 })
    expect(far.inside).toBe(false)
    expect(far.signedDistance).toBeGreaterThan(22)

    const site = HO3_SAMPLING_SITE.positionBody
    const n = HO3_SAMPLING_SITE.normalBody
    const hover = terrain.signedDistance({ x: site.x + n.x * 2, y: site.y + n.y * 2, z: site.z + n.z * 2 })
    expect(hover.inside).toBe(false)
    expect(hover.signedDistance).toBeGreaterThan(1.5)
    expect(hover.signedDistance).toBeLessThan(2.1)

    const embedded = terrain.signedDistance({ x: site.x - n.x * 1, y: site.y - n.y * 1, z: site.z - n.z * 1 })
    expect(embedded.inside).toBe(true)
    expect(embedded.signedDistance).toBeLessThan(0)
  })

  it('BVH 射线查询与有符号距离查询在高频仿真预算内完成', () => {
    const terrain = getHo3Terrain()
    const t0 = performance.now()
    for (let i = 0; i < 500; i++) {
      const angle = i * 0.013
      terrain.raycast({ x: Math.cos(angle) * 25, y: Math.sin(angle) * 25, z: 12 }, { x: -Math.cos(angle), y: -Math.sin(angle), z: -0.5 }, 60)
      terrain.signedDistance({ x: Math.cos(angle) * 16, y: Math.sin(angle) * 16, z: 8 })
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(500)
  })
})
