import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { MOON_BODY } from '@/core/bodies'
import { LUNAR_COARSE_CAMERA } from '@/core/lunar/lunarConstants'
import type { LunarRenderFrame } from '@/core/lunar/types'
import { Q, V } from '@/core/math'
import { createFlatPadTerrain } from '@/core/terrain'
import { HdaVisualizer } from './hdaVisualizer'
import { LunarCameraRig } from './lunarCameras'
import { createHighlandMaterial, createImpactAtlas } from './lunarHighlands'
import { LunarWorld } from './lunarWorld'

const plane = createFlatPadTerrain()
const frame: LunarRenderFrame = {
  profile: 'CE4_FULL_DESCENT', t: 10, phase: 'COARSE_AVOIDANCE', position: { x: 86, y: 42, z: 2000 },
  altitudeM: 2000, attitude: Q.identity(), rcsThrottle: V.zero(), mainThrottle: 1, legCompression: [], plannedPath: [],
}

describe('完整下降远景与光学成像', () => {
  it('撞击图集在 Node 中逐字节复现，地形坡度和反照率均有变化', () => {
    const a = createImpactAtlas(), b = createImpactAtlas()
    const pixels = a.image.data as Uint8Array
    expect(Buffer.compare(Buffer.from(pixels), Buffer.from(b.image.data as Uint8Array))).toBe(0)
    for (let channel = 0; channel < 3; channel++) {
      const values = new Set<number>()
      for (let i = channel; i < pixels.length; i += 4 * 101) values.add(pixels[i])
      expect(values.size).toBeGreaterThan(40)
    }
    expect(a.generateMipmaps).toBe(true)
    a.dispose(); b.dispose()
  })

  it('三平面采样使用月心径向和三轴梯度，局部 DEM 过渡不会在对跖点重复', () => {
    const atlas = new THREE.DataTexture()
    const base = new THREE.MeshStandardMaterial()
    const material = createHighlandMaterial(base, atlas)
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.impactAtlas.value).toBe(atlas)
    const near = shader.uniforms.nearSide.value as THREE.Vector3
    expect(near.length()).toBeCloseTo(1, 8)
    expect(near.y).toBeLessThan(-0.65)
    expect(shader.vertexShader).toContain('lunarVertex = vec4(position, 1.) / clipScale')
    expect(shader.fragmentShader).toContain('vFragDepth / lunarVertex.w')
    expect(shader.fragmentShader).toContain('lunarVertex.xyz / lunarVertex.w')
    for (const projection of ['yz', 'xz', 'xy']) expect(shader.fragmentShader).toContain('impactAtlas, p.' + projection)
    expect(shader.fragmentShader).toContain('normalize(lunarPosition - vec3(0., -lunarRadius, 0.))')
    expect(shader.fragmentShader).toContain('length(lunarPosition)')
    expect(shader.fragmentShader).toContain('smoothstep(1400., 10000., distanceM)')
    expect(shader.fragmentShader).toContain('mat3(viewMatrix) * reliefNormal')
    expect(shader.fragmentShader).toContain('dot(radial, nearSide)')
    base.dispose(); material.dispose(); atlas.dispose()
  })

  it('球壳在核心网格外围逐点闭合，在上游 650 km 保持月球曲率', () => {
    const world = new LunarWorld()
    world.setTerrain({ ...plane, halfExtentM: 400 })
    const local = world.object.getObjectByName('von-karman-horizon') as THREE.Mesh
    const localMaterial = local.material
    world.setCurvedHorizon(true)
    const shell = world.object.getObjectByName('lunar-horizon-shell') as THREE.Mesh
    const rim = local.geometry.getAttribute('position'), p = shell.geometry.getAttribute('position')
    const perimeter = new Set<string>()
    for (let i = 0; i < rim.count; i++) {
      if (Math.max(Math.abs(rim.getX(i)), Math.abs(rim.getZ(i))) === 1400) {
        perimeter.add([rim.getX(i), rim.getY(i), rim.getZ(i)].join(','))
      }
    }
    const count = perimeter.size
    expect(count).toBeGreaterThan(100)
    for (let i = 0; i < count; i++) expect(perimeter.delete([p.getX(i), p.getY(i), p.getZ(i)].join(','))).toBe(true)
    expect(local.material).toBe(shell.material)
    const radius = MOON_BODY.equatorialRadius
    const normal = new THREE.Vector3(-Math.sin(650000 / radius), Math.cos(650000 / radius), 0)
    const ray = new THREE.Raycaster(normal.clone().multiplyScalar(radius + 15000).add(new THREE.Vector3(0, -radius, 0)), normal.negate())
    const hits = ray.intersectObject(shell)
    expect(hits[0].distance).toBeGreaterThanOrEqual(14999)
    expect(hits[0].distance).toBeLessThan(15050)
    world.setCurvedHorizon(false)
    expect(shell.visible).toBe(false)
    expect(local.material).toBe(localMaterial)
    world.dispose()
  })

  it('20° 方锥先曝光，再把危险图投到原 DEM，直至激光接棒', () => {
    const hda = new HdaVisualizer()
    const ground = new THREE.PlaneGeometry(600, 600).rotateX(-Math.PI / 2)
    hda.setGroundGeometry(ground)
    const coarse = { ...frame, opticalScanStartedAt: frame.t }
    hda.update(coarse, plane)
    const cone = hda.object.getObjectByName('lunar-optical-cone') as THREE.Mesh
    const points = cone.geometry.getAttribute('position')
    expect(cone.visible).toBe(true)
    expect(cone.geometry.index?.count).toBe(12)
    const span = 2 * frame.altitudeM * Math.tan(LUNAR_COARSE_CAMERA.fovRad / 2)
    expect(points.getX(2) - points.getX(1)).toBeCloseTo(span, 3)
    expect(points.getZ(1) - points.getZ(4)).toBeCloseTo(span, 3)
    expect(points.getY(0)).toBeCloseTo(1999.2, 3)
    const data = { width: 2, height: 2, resolution: 2, spacingM: span / 2, originX: 86 - span / 4, originY: 42 - span / 4 }
    const observed = { ...coarse, opticalScan: { ...data, t: 10, position: frame.position, altitudeM: 2000,
      grayscale: Float32Array.of(.5, .03, .7, .6) }, coarseHazardMap: { ...data, risk: Float32Array.of(0, 1, .8, 0),
      safe: Uint8Array.of(1, 0, 0, 1), marginM: Float64Array.of(20, 0, 0, 30) } }
    hda.update(observed, plane)
    const grid = hda.object.getObjectByName('lunar-coarse-hazard-grid') as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
    const uniforms = grid.material.uniforms
    const texture = uniforms.hazard.value
    expect(grid.geometry).toBe(ground)
    expect(uniforms.halfSpanM.value * 2).toBe(600)
    const pixels = texture.image.data
    expect(new Set([0, 4, 8].map(i => pixels.slice(i, i + 3).join(','))).size).toBe(3)
    const opacity = uniforms.opacity.value
    hda.update({ ...observed, t: 16, altitudeM: 160, phase: 'APPROACH_DESCENT' }, plane)
    expect(cone.visible).toBe(false)
    expect(grid.visible).toBe(true)
    expect(uniforms.opacity.value).toBeLessThan(opacity)
    expect(uniforms.hazard.value).toBe(texture)
    hda.update({ ...observed, t: 40, altitudeM: 100, phase: 'HOVER_SCAN', scanStartedAt: 40 }, plane)
    expect(grid.visible).toBe(false)
    expect(hda.object.getObjectByName('lunar-lidar-cone')?.visible).toBe(true)
    hda.update(frame, plane)
    expect(cone.visible || grid.visible).toBe(false)
    hda.dispose(); ground.dispose()
  })

  it('高空双机位覆盖 450 km 并沿当地天底俯拍，200 m 专项恢复原始裁剪', () => {
    const mount = { position: new THREE.Vector3(-400000, -31000, 0), direction: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 0, -1) }
    const rig = new LunarCameraRig({ getLandingCameraPose: () => mount })
    rig.setMode('SPLIT')
    rig.resize(1200, 700)
    rig.update({ ...frame, phase: 'MAIN_BRAKING', position: { x: -400000, y: 0, z: -31000 }, sphericalAltitudeM: 15000 }, plane)
    for (const { camera } of rig.getActiveCameras()) {
      expect(camera.far).toBeGreaterThan(450000)
      expect(camera.near).toBeGreaterThan(.04)
    }
    const lcam = rig.getActiveCameras()[1].camera
    const down = new THREE.Vector3(400000, 31000 - MOON_BODY.equatorialRadius, 0).normalize()
    expect(lcam.getWorldDirection(new THREE.Vector3()).dot(down)).toBeCloseTo(1, 7)
    rig.update({ ...frame, profile: 'CE4_HOVER_HDA', altitudeM: 200 }, plane)
    expect(lcam.position.toArray()).toEqual(mount.position.toArray())
    expect([lcam.near, lcam.far]).toEqual([.04, 3400])
    rig.dispose()
  })
})
