import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ReentryPlasma, reentryAppearance, localReentryFlow } from './reentryPlasma'
import { shipHeatingLevel, shipRadiusAt, SHIP_LENGTH } from './starshipBody'
import { applyShadowFlags } from './shadowRig'

describe('星舰再入等离子', () => {
  it('按默认轨迹的采样从紫粉初辉过渡到橙白核心，并在腹落前消退', () => {
    const at = (heatFlux: number | undefined, altitude: number, dynamicPressure: number) =>
      reentryAppearance({ heatFlux, altitude, dynamicPressure }, shipHeatingLevel(heatFlux ?? 0))
    for (const flux of [undefined, -1, 0, 12_000]) {
      expect(at(flux, 70_000, 4000)).toEqual({ intensity: 0, warmth: 0, ablation: 0 })
    }
    expect(reentryAppearance({ heatFlux: 300_000, altitude: 55_000, dynamicPressure: 4500 }, 0).intensity).toBe(0)
    const early = at(62_190, 90_000, 90)
    const high = at(200_080, 75_000, 1060)
    const warm = at(168_980, 60_000, 3700)
    const peak = at(131_820, 55_000, 4700)
    const descent = at(19_610, 40_000, 4850)
    expect(early.intensity).toBeGreaterThan(0)
    expect(early.intensity).toBeLessThan(high.intensity)
    expect(high.intensity).toBeLessThan(warm.intensity)
    expect(early.warmth).toBeLessThan(high.warmth)
    expect(high.warmth).toBeLessThan(warm.warmth)
    expect(warm.warmth).toBeLessThanOrEqual(peak.warmth)
    expect(peak.warmth).toBeGreaterThan(0.8)
    expect(warm.ablation).toBeGreaterThan(0)
    expect(descent.intensity).toBeLessThan(early.intensity)
    expect(descent.ablation).toBe(0)
    expect(at(6850, 32_740, 5020).intensity).toBe(0)
    const levels = [12_000, 50_000, 100_000, 150_000, 200_000, 300_000]
      .map(flux => at(flux, 60_000, 3700))
    expect(levels.map(level => level.intensity)).toEqual(levels.map(level => level.intensity).sort((a, b) => a - b))
    expect(at(24_930, 100_000, 10).intensity).toBeGreaterThan(0)
  })

  it('将 ENU 前进速度旋转到机体坐标，低速时回退到鼻腹之间', () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)
    const out = new THREE.Vector3()
    localReentryFlow({ x: 70, y: 0, z: 0 }, q, out, new THREE.Quaternion())
    expect(out.distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(1e-10)
    localReentryFlow({ x: 0.001, y: 0, z: 0 }, q, out, new THREE.Quaternion())
    expect(out.distanceTo(new THREE.Vector3(0, 0.35, 0.94).normalize())).toBeLessThan(1e-10)
  })

  it('只在热态挂载各层，暂停定格，回拨与重置清理状态，释放几何、材质和噪声纹理', () => {
    const body = new THREE.Group()
    const plasma = new ReentryPlasma(body, SHIP_LENGTH, shipRadiusAt)
    const meshes = plasma.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[]
    const { uniforms } = meshes[0]!.material
    const texture = uniforms.uNoise!.value as THREE.Texture
    const released = vi.fn()
    for (const resource of new Set([texture, ...meshes.flatMap(mesh => [mesh.geometry, mesh.material])])) {
      resource.addEventListener('dispose', released)
    }
    expect(body.children).toHaveLength(0)
    expect(meshes).toHaveLength(3)
    expect(meshes.every(mesh => !mesh.visible)).toBe(true)
    const hot = { intensity: 0.9, warmth: 0.8, ablation: 0.6 }
    plasma.update(hot, 0.25)
    expect(body.children).toContain(plasma.group)
    expect(meshes.every(mesh => mesh.visible)).toBe(true)
    applyShadowFlags(body)
    for (const mesh of meshes) {
      expect(mesh.castShadow).toBe(false)
      expect(mesh.material.depthWrite).toBe(false)
      expect(mesh.material.vertexShader).toContain('#include <common>')
      expect(mesh.material.fragmentShader).toContain('#include <common>')
      expect(mesh.material.vertexShader).toContain('#include <logdepthbuf_pars_vertex>')
      expect(mesh.material.vertexShader).toContain('#include <logdepthbuf_vertex>')
      expect(mesh.material.fragmentShader).toContain('#include <logdepthbuf_pars_fragment>')
      expect(mesh.material.fragmentShader).toContain('#include <logdepthbuf_fragment>')
    }
    plasma.update(hot, 0)
    expect(uniforms.uTime!.value).toBe(0.25)
    plasma.reset(90)
    expect(uniforms.uTime!.value).toBe(90)
    expect(meshes.every(mesh => !mesh.visible)).toBe(true)
    plasma.update(hot, 0)
    expect(uniforms.uTime!.value).toBe(90)
    plasma.reset()
    expect(uniforms.uTime!.value).toBe(0)
    plasma.dispose()
    expect(released).toHaveBeenCalledTimes(7)
  })
})
