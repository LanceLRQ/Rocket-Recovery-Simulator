import * as THREE from 'three'
import { lunarRandom } from '@/core/lunar/lunarTerrain'
import type { TerrainField } from '@/core/terrain'
import type { WorldEnvironment } from '../worldEnvironment'
import { createRegolithMaterial } from './lunarRegolith'
import { createLunarSurface, type LunarWorldTerrain } from './lunarSurface'
import { createHighlandMaterial, createHorizonGeometry, createImpactAtlas } from './lunarHighlands'

export class LunarWorld implements WorldEnvironment {
  readonly kind = 'LUNAR'
  readonly object = new THREE.Group()
  private readonly surface = new THREE.Group()
  private readonly regolith = createRegolithMaterial()
  private readonly stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
  private shell?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  private atlas?: THREE.DataTexture
  private terrain?: TerrainField

  constructor() {
    this.object.name = 'lunar-world'
    this.surface.name = 'lunar-surface'
    const count = 1700
    const position = new Float32Array(count * 3)
    const color = new Float32Array(count * 3)
    const unit = lunarRandom(0x434534)
    for (let i = 0; i < count; i++) {
      const up = 2 * unit() - 1
      const azimuth = unit() * 2 * Math.PI
      const radius = 2800 * Math.sqrt(1 - up * up)
      position.set([radius * Math.cos(azimuth), 2800 * up, radius * Math.sin(azimuth)], i * 3)
      const brightness = 0.09 + 0.68 * unit() ** 3
      color.set([brightness, 0.96 * brightness, brightness], i * 3)
    }
    this.stars = new THREE.Points(new THREE.BufferGeometry()
      .setAttribute('position', new THREE.BufferAttribute(position, 3))
      .setAttribute('color', new THREE.BufferAttribute(color, 3)),
    new THREE.PointsMaterial({ size: 1.1, sizeAttenuation: false, vertexColors: true, toneMapped: false, depthWrite: false }))
    this.stars.name = 'lunar-stars'
    this.stars.frustumCulled = false
    this.object.add(this.stars, this.surface)
  }

  /** Core tiles resolve the target area and rocks from the same field used for contact. */
  setTerrain(terrain: LunarWorldTerrain): THREE.BufferGeometry {
    if (this.terrain !== terrain) {
      for (const tile of this.surface.children) (tile as THREE.Mesh).geometry.dispose()
      this.surface.clear()
      this.terrain = terrain
      const [dem, horizon] = createLunarSurface(terrain, this.regolith)
      this.surface.add(dem, horizon)
      if (this.shell) {
        if (this.shell.visible) horizon.material = this.shell.material
        this.shell.geometry.dispose()
        this.shell.geometry = createHorizonGeometry(horizon.geometry)
      }
    }
    // HDA uses the identical triangles and indices, including each exposed rock face.
    return (this.surface.children[0] as THREE.Mesh).geometry
  }

  setCurvedHorizon(enabled: boolean): void {
    if (enabled && !this.shell) {
      this.atlas = createImpactAtlas()
      const horizon = this.surface.children[1] as THREE.Mesh | undefined
      this.shell = new THREE.Mesh(createHorizonGeometry(horizon?.geometry), createHighlandMaterial(this.regolith, this.atlas))
      this.shell.name = 'lunar-horizon-shell'
      this.object.add(this.shell)
    }
    if (this.shell) {
      this.shell.visible = enabled
      const horizon = this.surface.children[1] as THREE.Mesh | undefined
      if (horizon) horizon.material = enabled ? this.shell.material : this.regolith
    }
  }

  update(camera: THREE.Camera): void {
    camera.getWorldPosition(this.stars.position).sub(this.object.position)
    // Keep the stars behind the curved horizon when opening the perspective far plane.
    this.stars.scale.setScalar(this.shell?.visible && camera instanceof THREE.PerspectiveCamera ? camera.far / 3400 : 1)
  }

  surfaceHeightAt(x: number, z: number): number {
    return this.terrain?.heightAt(x, -z) ?? 0
  }

  dispose(): void {
    for (const tile of this.surface.children) (tile as THREE.Mesh).geometry.dispose()
    this.surface.clear()
    this.regolith.map?.dispose()
    this.regolith.normalMap?.dispose()
    this.regolith.roughnessMap?.dispose()
    this.regolith.dispose()
    this.stars.geometry.dispose()
    this.stars.material.dispose()
    this.shell?.geometry.dispose()
    this.shell?.material.dispose()
    this.atlas?.dispose()
    this.object.clear()
    this.object.removeFromParent()
  }
}
