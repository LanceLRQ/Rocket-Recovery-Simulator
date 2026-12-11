import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import type { LunarCandidate, LunarRenderFrame } from '@/core/lunar/types'
import { createFlatPadTerrain } from '@/core/terrain'
import { HdaVisualizer } from './hdaVisualizer'
import { LunarPlume } from './lunarPlume'

const terrain = { ...createFlatPadTerrain(), heightAt: (x: number, y: number) => 0.14 * x + 0.07 * y }
const frame: LunarRenderFrame = {
  t: 4, phase: 'HOVER_SCAN', position: { x: 0, y: 0, z: 100 }, attitude: { x: 0, y: 0, z: 0, w: 1 },
  altitudeM: 100, mainThrottle: 0.32, rcsThrottle: { x: 0, y: 0, z: 0 }, legCompression: [0, 0, 0, 0], plannedPath: [],
}
const target: LunarCandidate = {
  x: 2, y: -2, z: 0.14, yawRad: Math.PI / 4, cost: 0, slopeRad: 0.1, roughnessM: 0.1, marginM: 2.7, fuelKg: 2, safe: true,
}

describe('月球三维扫描与真空羽流', () => {
  it('两次扫描按视场投射到斜坡，扫线推进且回波脉冲按仿真时间衰减', () => {
    const hda = new HdaVisualizer()
    const band = hda.object.getObjectByName('lunar-lidar-sweep-band') as THREE.Mesh
    const cone = hda.object.getObjectByName('lunar-lidar-cone') as THREE.Mesh
    const echo = hda.object.getObjectByName('lunar-lidar-echoes') as THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
    const ground = band.geometry.getAttribute('position')
    for (const height of [100, 45]) {
      const scanning = { ...frame, position: { x: 0, y: 0, z: height }, altitudeM: height, scanStartedAt: 4 }
      hda.update({ ...scanning, t: 4.10 }, terrain)
      const first = ground.getZ(1), x = ground.getX(1), y = -first
      expect(cone.visible).toBe(true)
      expect(ground.getY(1)).toBeCloseTo(terrain.heightAt(x, y) + 0.16, 4)
      expect(-x).toBeCloseTo((height - terrain.heightAt(x, y)) * Math.tan(Math.PI / 12), 2)
      hda.update({ ...scanning, t: 4.20 }, terrain)
      expect(ground.getZ(1)).toBeLessThan(first)
    }
    const scan = { t: 4, position: frame.position, attitude: frame.attitude, altitudeM: 45,
      resolution: 2, spacingM: 0.25, durationS: 0.25, returns: [{ flag: 'VALID' as const, point: target }] }
    hda.update({ ...frame, t: 4.3, scan }, terrain)
    const opacity = echo.material.opacity
    expect(band.visible).toBe(false)
    expect(echo.visible).toBe(true)
    hda.update({ ...frame, t: 4.9, scan }, terrain)
    expect(echo.material.opacity).toBeLessThan(opacity)
    hda.update({ ...frame, t: 6, scan }, terrain)
    expect(echo.visible).toBe(false)
    hda.dispose()
  })

  it('四级危险颜色互异，二次改道与四足预览随所选目标和回放切换', () => {
    const hda = new HdaVisualizer()
    const planned = { ...frame, target, hazardMap: { width: 2, height: 2, originX: 0, originY: 0, spacingM: 0.5,
      elevation: Float64Array.of(0, 0, 0, NaN), slopeRad: new Float64Array(4), roughnessM: new Float64Array(4),
      occlusion: Float64Array.of(0, 0, 0, 0.5), marginM: Float64Array.of(3, 0.5, 0, 0), safe: Uint8Array.of(1, 1, 0, 0) } }
    hda.update(planned, terrain)
    const mesh = hda.object.getObjectByName('lunar-hazard-overlay') as THREE.Mesh
    const colors = mesh.geometry.getAttribute('color')
    expect([0, 1, 2, 3].map(i => new THREE.Color().fromBufferAttribute(colors, i).getHex()))
      .toEqual([0x38e6aa, 0xf2ad44, 0xf94b46, 0x573974])
    const margin = hda.object.getObjectByName('lunar-safety-margin') as THREE.LineSegments
    const verts = margin.geometry.getAttribute('position')
    expect(verts.getX(0)).toBeCloseTo(target.x + target.marginM)
    expect(verts.getY(0)).toBeCloseTo(terrain.heightAt(verts.getX(0), -verts.getZ(0)) + 0.21)
    const pads = hda.object.getObjectByName('lunar-footpad-preview')!
    const old = hda.object.getObjectByName('lunar-superseded-target')!
    expect(pads.visible).toBe(false)
    hda.update({ ...planned, target: { ...target, padResidualM: 0.01 },
      plannedPath: [frame.position, { x: 0, y: 3, z: 45 }, { x: 0, y: 3, z: 45 }, target], plannedPathBreaks: [2] }, terrain)
    expect(old.visible).toBe(true)
    expect(pads.visible).toBe(true)
    hda.update(planned, terrain)
    expect(old.visible).toBe(false)
    expect(pads.visible).toBe(false)
    hda.dispose()
  })

  it('热图与刻度直接使用月面岩棱三角形，调节透明度与重复帧共用同一张危险图', () => {
    const hda = new HdaVisualizer()
    const ground = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(
      [0, 0, 0, 1, 0, 0, 0, 0, -1, 0.3, 0.7, -0.4], 3,
    )).setIndex([0, 1, 3, 1, 2, 3, 2, 0, 3])
    hda.setGroundGeometry(ground)
    const data = { ...frame, hazardMap: { width: 2, height: 2, originX: -3, originY: 1, spacingM: 0.25,
      elevation: Float64Array.of(0, 0, 0, NaN), slopeRad: new Float64Array(4), roughnessM: new Float64Array(4),
      marginM: Float64Array.of(3, 0.6, 0, 0), safe: Uint8Array.of(1, 1, 0, 0), occlusion: new Float64Array(4) } }
    hda.update(data, terrain)
    const overlay = hda.object.getObjectByName('lunar-projected-hazard-grid') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    const uniforms = overlay.material.uniforms
    const texture = uniforms.hazard.value as THREE.DataTexture
    expect(overlay.visible).toBe(true)
    expect(overlay.geometry).toBe(ground)
    expect(overlay.material.polygonOffset).toBe(true)
    expect(hda.object.getObjectByName('lunar-hazard-grid')?.visible).toBe(false)
    expect(hda.object.getObjectByName('lunar-hazard-overlay')?.visible).toBe(false)
    expect(uniforms.origin.value.toArray()).toEqual([-3, 1])
    expect([uniforms.mapSize.value.x, uniforms.mapSize.value.y, uniforms.spacing.value]).toEqual([2, 2, 0.25])
    const expected = [0x38e6aa, 0xf2ad44, 0xf94b46, 0x573974].flatMap(hex =>
      [...new THREE.Color(hex).toArray().map(channel => Math.round(channel * 255)), 255])
    expect(Array.from(texture.image.data!)).toEqual(expected)
    const releaseTexture = vi.spyOn(texture, 'dispose'), releaseGround = vi.spyOn(ground, 'dispose')
    hda.setGroundOpacity(0.09)
    hda.setGroundGeometry(ground)
    hda.update({ ...data, t: 5 }, terrain)
    expect(uniforms.hazard.value).toBe(texture)
    expect(uniforms.opacity.value).toBe(0.09)
    hda.update(frame, terrain)
    expect(overlay.visible).toBe(false)
    hda.update({ ...data, hazardMap: { ...data.hazardMap, spacingM: 0.55 } }, terrain)
    expect(releaseTexture).toHaveBeenCalledOnce()
    expect(uniforms.hazard.value).not.toBe(texture)
    hda.dispose()
    expect(releaseGround).not.toHaveBeenCalled()
    ground.dispose()
  })

  it('40 m 内颗粒贴地、残尘从关机位置向外扩散且直接跳帧可重现', () => {
    const plume = new LunarPlume()
    const main = plume.object.getObjectByName('lunar-main-expansion')!
    const layer = plume.dust.getObjectByName('lunar-diffuse-dust') as THREE.Mesh
    const fly = { ...frame, altitudeM: 39, position: { x: 0, y: 0, z: 39 } }
    plume.update({ ...fly, altitudeM: 40 }, terrain)
    expect(plume.dust.visible).toBe(false)
    plume.update(fly, terrain)
    expect(plume.dust.visible).toBe(true)
    expect(layer.material).toBeInstanceOf(THREE.MeshLambertMaterial)
    const highSpread = main.scale.x
    plume.update({ ...fly, altitudeM: 5 }, terrain)
    expect(main.scale.x).toBeGreaterThan(highSpread)
    const off = { ...frame, phase: 'FREE_FALL_TOUCHDOWN' as const, position: { x: 0.5, y: 2, z: 3.8 },
      gammaCutoff: { t: 4, position: { x: 0, y: 0, z: 4 }, throttle: 0.32 } }
    plume.update(off, terrain)
    expect(main.visible).toBe(false)
    const points = plume.dust.geometry.getAttribute('position')
    const atCutoff = Math.hypot(points.getX(0), points.getZ(0)), opacity = plume.dust.material.opacity
    plume.update({ ...off, t: 4.4 }, terrain)
    expect(plume.dust.material.opacity).toBeLessThan(opacity)
    expect(Math.hypot(points.getX(0), points.getZ(0))).toBeGreaterThan(atCutoff)
    expect(points.getY(0) - terrain.heightAt(points.getX(0), -points.getZ(0))).toBeLessThan(0.35)
    const snapshot = Array.from(points.array)
    plume.update({ ...off, t: 5.2 }, terrain)
    expect(plume.dust.visible).toBe(false)
    plume.update({ ...off, t: 4.4 }, terrain)
    expect(Array.from(points.array)).toEqual(snapshot)
    plume.dispose()
  })

  it('姿控脉冲按力矩符号、推力级和通电占空比选喷口', () => {
    const plume = new LunarPlume()
    const jets = (label: string) => plume.object.getObjectByName('CE4_RCS_X_A_' + label + '-exhaust')!.visible
    const rcs = (t: number, x: number) => plume.update({ ...frame, t, rcsThrottle: { x, y: 0, z: 0 } }, terrain)
    rcs(0, -0.12)
    expect([jets('NEG_10'), jets('NEG_150'), jets('POS_10')]).toEqual([true, false, false])
    rcs(0.06, -0.12)
    expect(jets('NEG_10')).toBe(false)
    rcs(0, 0.55)
    expect([jets('POS_150'), jets('NEG_150')]).toEqual([true, false])
    rcs(0.10, 0.55)
    expect(jets('POS_150')).toBe(false)
    plume.dispose()
  })
})
