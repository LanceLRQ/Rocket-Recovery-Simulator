import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { LunarTerrainField } from '@/core/lunar/lunarTerrain'
import { createFlatPadTerrain } from '@/core/terrain'
import { createLunarSurface } from './lunarSurface'
import { createRegolithMaterial } from './lunarRegolith'

describe('冯·卡门月面材质与地貌', () => {
  it('月壤三张 512² 贴图在 Node 中逐字节可复现，颜色与数据分别使用正确的色彩空间', () => {
    const a = createRegolithMaterial(), b = createRegolithMaterial()
    for (const slot of ['map', 'normalMap', 'roughnessMap'] as const) {
      const map = a[slot] as THREE.DataTexture
      const reference = b[slot] as THREE.DataTexture
      expect(map.image.width).toBe(512)
      expect(map.image.height).toBe(512)
      expect(map.wrapS).toBe(THREE.RepeatWrapping)
      expect(map.wrapT).toBe(THREE.RepeatWrapping)
      expect(map.generateMipmaps).toBe(true)
      expect(map.colorSpace).toBe(slot === 'map' ? THREE.SRGBColorSpace : THREE.NoColorSpace)
      expect(Buffer.compare(Buffer.from(map.image.data!.buffer), Buffer.from(reference.image.data!.buffer))).toBe(0)
      expect(new Set(map.image.data!).size).toBeGreaterThan(30)
      map.dispose()
      reference.dispose()
    }
    a.dispose()
    b.dispose()
  })

  it('重叠人工巨石与预设巨石共用一张高程网格，细分区边界两侧边段逐一匹配', () => {
    const obstacle = { id: 'left', kind: 'BOULDER' as const, x: 39.95, y: 3.125, radiusM: 0.83, heightM: 1.13, azimuthRad: 0.86 }
    const field = new LunarTerrainField({
      terrainPreset: 'MARE_IMBRIUM_BOULDERS', seed: 123,
      customObstacles: [obstacle, { ...obstacle, id: 'right', x: 40.14, heightM: 0.84 }],
    })
    const material = new THREE.MeshStandardMaterial()
    const [ground, horizon] = createLunarSurface(field, material)
    const p = ground.geometry.getAttribute('position')
    const indices = ground.geometry.index!
    let peakError = 0
    for (let i = 0; i < p.count; i++) {
      peakError = Math.max(peakError, Math.abs(p.getY(i) - field.heightAt(p.getX(i), -p.getZ(i))))
    }
    expect(peakError).toBeLessThan(1e-5)
    for (const rock of [obstacle, field.obstacles.find(o => o.kind === 'BOULDER')!]) {
      const hit = new THREE.Raycaster(new THREE.Vector3(rock.x, 20, -rock.y), new THREE.Vector3(0, -1, 0)).intersectObject(ground)
      expect(hit[0].point.y).toBeCloseTo(field.heightAt(rock.x, rock.y), 5)
    }
    const edges = new Map<string, number>()
    for (let i = 0; i < indices.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = indices.getX(i + j), b = indices.getX(i + (j + 1) % 3)
        if (p.getX(a) !== 40 || p.getX(b) !== 40) continue
        const start = p.getZ(a), end = p.getZ(b)
        const key = [Math.min(start, end), Math.max(start, end)].join(',')
        edges.set(key, (edges.get(key) ?? 0) + 1)
      }
    }
    expect(edges.size).toBeGreaterThan(200)
    expect(new Set(edges.values())).toEqual(new Set([2]))
    ground.geometry.dispose()
    horizon.geometry.dispose()
    material.dispose()
  })

  it('非轴向窄石的冠顶、斜面、足缘及两石交线均与真实射线高程一致', () => {
    const rock = { id: 'narrow', kind: 'BOULDER' as const, x: 7.978, y: 9.742, radiusM: 0.18, heightM: 0.34, azimuthRad: 0.71 }
    const adjacent = { ...rock, id: 'overlap', x: 8.12, y: 9.78, heightM: 0.29, azimuthRad: 1.94 }
    const field = new LunarTerrainField({ terrainPreset: 'VON_KARMAN_NOMINAL', seed: 123, customObstacles: [rock, adjacent] })
    const material = new THREE.MeshStandardMaterial()
    const [ground, horizon] = createLunarSurface(field, material)
    const pos = ground.geometry.getAttribute('position'), all = ground.geometry.index!, local: number[] = []
    for (let i = 0; i < all.count; i += 3) {
      const ids = [all.getX(i), all.getX(i + 1), all.getX(i + 2)]
      if (ids.some(k => Math.abs(pos.getX(k) - 8) < 0.5 && Math.abs(pos.getZ(k) + rock.y) < 0.5)) local.push(...ids)
    }
    const geometry = new THREE.BufferGeometry().setAttribute('position', pos).setIndex(local)
    const probe = new THREE.Mesh(geometry, material), ray = new THREE.Raycaster()
    let maxError = 0, maxSpread = 0
    for (let j = 0; j < 23; j++) for (let i = 0; i < 29; i++) {
      const x = 7.77 + 0.0191 * i, y = 9.55 + 0.0175 * j
      ray.set(new THREE.Vector3(x, 20, -y), new THREE.Vector3(0, -1, 0))
      const hits = ray.intersectObject(probe)
      expect(hits.length).toBeGreaterThan(0)
      maxError = Math.max(maxError, Math.abs(hits[0].point.y - field.heightAt(x, y)))
      maxSpread = Math.max(maxSpread, hits[0].point.y - hits[hits.length - 1].point.y)
    }
    expect(maxError).toBeLessThan(0.001)
    expect(maxSpread).toBeLessThan(1e-6)
    geometry.dispose()
    ground.geometry.dispose()
    horizon.geometry.dispose()
    material.dispose()
  })

  it('远景盆壁位于物理区域之外，坑底碎屑权重独立于大尺度喷射毯', () => {
    const field = {
      ...createFlatPadTerrain(),
      obstacles: [{ id: 'test-crater', kind: 'CRATER' as const, x: 0, y: 0, radiusM: 8, heightM: 2, azimuthRad: 0 }],
    }
    const material = new THREE.MeshStandardMaterial()
    const [ground, horizon] = createLunarSurface(field, material)
    const p = ground.geometry.getAttribute('position'), rubble = ground.geometry.getAttribute('surfaceDetail'), color = ground.geometry.getAttribute('color')
    let floor = 0, plain = 0, rim = 0, exterior = 0
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getZ(i)
      if (y !== 0) continue
      if (x === 0) floor = rubble.getX(i)
      if (x === 16) { plain = rubble.getX(i); exterior = color.getY(i) }
      if (x === 8) rim = color.getY(i)
    }
    expect(floor).toBe(1)
    expect(plain).toBe(0)
    expect(rim).toBeGreaterThan(exterior + 0.02)
    horizon.geometry.computeBoundingBox()
    expect(horizon.geometry.boundingBox!.max.y).toBeGreaterThan(45)
    ground.geometry.dispose()
    horizon.geometry.dispose()
    material.dispose()
  })
})
