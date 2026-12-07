import * as THREE from 'three'
import { getHo3Mesh, getHo3Terrain, HO3_PHYSICAL, HO3_SAMPLING_SITE } from '@/core/asteroid'
import type { Quat, Vec3 } from '@/types'
import { hash2 } from '../textures'
import type { WorldEnvironment } from '../worldEnvironment'
import { createRegolithDetailTextures } from './asteroidTextures'
import { aciQuatToThree, aciToThreeVec3, threeToAciVec3 } from './coords'

export interface AsteroidGuideVisibility {
  trajectory: boolean
  los: boolean
  sun: boolean
  momentum: boolean
  axes: boolean
  site: boolean
}

function createSurface() {
  const source = getHo3Mesh()
  const count = source.indices.length
  const positions = new Float32Array(count * 3)
  const normals = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const uv = new Float32Array(count * 2)
  const point = new THREE.Vector3()
  const ab = new THREE.Vector3()
  const ac = new THREE.Vector3()
  for (let face = 0; face < count; face += 3) {
    // 每个三角形单独选择盒投影面，防止一条边两端选择不同投影，把微法线拉成条纹。
    point.fromArray(source.positions, source.indices[face] * 3)
    ab.fromArray(source.positions, source.indices[face + 1] * 3).sub(point)
    ac.fromArray(source.positions, source.indices[face + 2] * 3).sub(point)
    const n = ab.cross(ac)
    const nx = Math.abs(n.x), ny = Math.abs(n.y), nz = Math.abs(n.z)
    for (let i = face; i < face + 3; i++) {
      const vertex = source.indices[i]
      point.fromArray(source.positions, vertex * 3)
      // 微表面每 0.8 m 重复一次。投影以固连系的米为单位，随多面体一起翻滚。
      uv[i * 2] = (nx >= ny && nx >= nz ? point.y : point.x) / 0.8
      uv[i * 2 + 1] = (nz > nx && nz > ny ? point.y : point.z) / 0.8
      aciToThreeVec3(point, point).toArray(positions, i * 3)
      point.fromArray(source.normals, vertex * 3)
      aciToThreeVec3(point, point).toArray(normals, i * 3)
      const gray = 0.085 + 0.43 * source.albedos[vertex]
      colors[i * 3] = gray * 1.04
      colors[i * 3 + 1] = gray
      colors[i * 3 + 2] = gray * 0.95
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.92, metalness: 0.03,
    ...createRegolithDetailTextures(),
  })
  const surface = new THREE.Mesh(geometry, material)
  surface.name = 'ho3-surface'
  surface.castShadow = surface.receiveShadow = true
  return surface
}

function createStars() {
  const count = 2200
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const y = 2 * hash2(i, 0, 73) - 1
    const azimuth = 2 * Math.PI * hash2(i, 1, 73)
    const radial = 15000 * Math.sqrt(1 - y * y)
    positions[i * 3] = radial * Math.cos(azimuth)
    positions[i * 3 + 1] = 15000 * y
    positions[i * 3 + 2] = radial * Math.sin(azimuth)
    const intensity = 0.045 + 0.92 * hash2(i, 2, 73) ** 3
    const warmth = hash2(i, 3, 73) - 0.5
    colors[i * 3] = intensity * (1 + warmth * 0.36)
    colors[i * 3 + 1] = intensity
    colors[i * 3 + 2] = intensity * (1 - warmth * 0.36)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  const stars = new THREE.Points(geometry, new THREE.PointsMaterial({
    size: 1.15, sizeAttenuation: false, vertexColors: true, fog: false,
    depthWrite: false, toneMapped: false,
  }))
  stars.name = 'deep-space-stars'
  stars.frustumCulled = false
  return stars
}

function guideLine(name: string, points: THREE.Vector3[], color: number) {
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.52, depthWrite: false, toneMapped: false }))
  line.name = name
  return line
}

function guideVector(name: string, tip: THREE.Vector3, color: number) {
  const direction = tip.clone().normalize()
  const side = new THREE.Vector3(0, 0, 1).cross(direction).normalize()
  const base = tip.clone().addScaledVector(direction, -1.5)
  return guideLine(name, [new THREE.Vector3(), tip, base.clone().addScaledVector(side, 0.75),
    tip, base.addScaledVector(side, -0.75)], color)
}

function createLos() {
  const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()])
  geometry.setAttribute('lineDistance', new THREE.Float32BufferAttribute([0, 0], 1))
  const line = new THREE.Line(geometry, new THREE.LineDashedMaterial({ color: 0xff5e82,
    dashSize: 1.2, gapSize: 0.9, transparent: true, opacity: 0.82, depthWrite: false, toneMapped: false }))
  line.name = 'probe-los'
  line.frustumCulled = false
  return line
}

export class AsteroidWorldEnvironment implements WorldEnvironment {
  readonly kind = 'ASTEROID'
  readonly object = new THREE.Group()
  readonly asteroid = new THREE.Group()
  private readonly surface = createSurface()
  private readonly stars = createStars()
  private readonly bodyGuides = new THREE.Group()
  private readonly guides = {
    los: createLos(),
    sun: guideVector('sun-direction', aciToThreeVec3(HO3_PHYSICAL.sunDirectionInertial).multiplyScalar(43), 0xffb84d),
    momentum: guideVector('angular-momentum', new THREE.Vector3(0, 25, 0), 0x7f8cff),
    axes: new THREE.Group(),
    site: new THREE.Group(),
  }
  private readonly tumbleAxes = new THREE.Group()
  private readonly tumbleMomentum = guideLine('tumble-angular-momentum', [new THREE.Vector3(0, -18, 0),
    new THREE.Vector3(0, 18, 0), new THREE.Vector3(-0.8, 16.3, 0), new THREE.Vector3(0, 18, 0),
    new THREE.Vector3(0.8, 16.3, 0)], 0x7f8cff)

  constructor() {
    this.asteroid.name = 'ho3-body'
    this.bodyGuides.name = 'ho3-guides'
    const terrain = getHo3Terrain()
    const normal = aciToThreeVec3(HO3_SAMPLING_SITE.normalBody).normalize()
    const site = aciToThreeVec3(HO3_SAMPLING_SITE.positionBody)
    const tangent = new THREE.Vector3(1, 0, 0).cross(normal).normalize()
    const bitangent = new THREE.Vector3().crossVectors(normal, tangent)
    const down = threeToAciVec3(normal.clone().negate())
    const ring = []
    for (let i = 0; i <= 64; i++) {
      const angle = i * Math.PI / 32
      const p = site.clone().addScaledVector(tangent, 0.38 * Math.cos(angle))
        .addScaledVector(bitangent, 0.38 * Math.sin(angle))
      const hit = terrain.raycast(threeToAciVec3(p.clone().addScaledVector(normal, 1)), down, 2)
      if (hit) aciToThreeVec3(hit.point, p)
      ring.push(p.addScaledVector(normal, 0.012))
    }
    const tip = site.clone().addScaledVector(normal, 0.65)
    const base = tip.clone().addScaledVector(normal, -0.12)
    const { axes, site: siteGuides, momentum, sun, los } = this.guides
    siteGuides.add(guideLine('sampling-site-ring', ring, 0xf4b96e),
      guideLine('sampling-site-normal', [site, tip, base.clone().addScaledVector(tangent, 0.05),
        tip, base.addScaledVector(tangent, -0.05)], 0xf4b96e))
    const axisColors = [0xffa65a, 0x86ba8f, 0x8fa9d7]
    for (let i = 0; i < 3; i++) {
      const axis = aciToThreeVec3(new THREE.Vector3().setComponent(i, 1))
      const tick = aciToThreeVec3(new THREE.Vector3().setComponent((i + 1) % 3, 0.65))
      const start = axis.clone().multiplyScalar(HO3_PHYSICAL.boundsMinM[i]!)
      const end = axis.clone().multiplyScalar(HO3_PHYSICAL.boundsMaxM[i]!)
      const name = 'principal-axis-' + 'xyz'[i]
      axes.add(guideLine(name, [start.clone().addScaledVector(axis, -2), end.clone().addScaledVector(axis, 2)], axisColors[i]!))
      const ruler = guideLine('tumble-' + name, [start.clone().sub(tick), start.clone().add(tick), start, end,
        end.clone().sub(tick), end.clone().add(tick)], i === 0 ? 0xffa65a : 0xe2e7f3)
      ruler.material.depthTest = false
      ruler.material.opacity = i === 0 ? 0.96 : 0.72
      ruler.renderOrder = 1
      this.tumbleAxes.add(ruler)
    }
    this.bodyGuides.add(axes, siteGuides)
    this.tumbleAxes.visible = this.tumbleMomentum.visible = false
    this.asteroid.add(this.surface, this.bodyGuides, this.tumbleAxes)
    this.object.add(this.stars, this.asteroid, momentum, sun, los, this.tumbleMomentum)
  }

  syncAsteroid(q: Quat): void {
    aciQuatToThree(q, this.asteroid.quaternion)
  }

  update(camera: THREE.Camera): void {
    camera.getWorldPosition(this.stars.position)
  }

  syncProbe(r: Vec3): void {
    const { los } = this.guides
    if (!los.visible) return
    const { position, lineDistance } = los.geometry.attributes
    position!.setXYZ(0, r.x, r.z, -r.y)
    lineDistance!.setX(1, Math.hypot(r.x, r.y, r.z))
    position!.needsUpdate = lineDistance!.needsUpdate = true
  }

  setGuidesVisible(visible: boolean): void {
    for (const guide of Object.values(this.guides)) guide.visible = visible
  }

  setGuideVisibility(guides: Partial<AsteroidGuideVisibility>): void {
    for (const key of Object.keys(this.guides) as (keyof typeof this.guides)[]) {
      if (guides[key] !== undefined) this.guides[key].visible = guides[key]
    }
  }

  isolateRock(q: Quat, showRulers: boolean): () => void {
    const orientation = this.asteroid.quaternion.clone()
    const hidden = [this.stars, this.bodyGuides, this.guides.los, this.guides.sun, this.guides.momentum]
    const visibility = hidden.map(object => object.visible)
    hidden.forEach(object => { object.visible = false })
    this.tumbleAxes.visible = this.tumbleMomentum.visible = showRulers
    this.syncAsteroid(q)
    return () => {
      this.asteroid.quaternion.copy(orientation)
      this.tumbleAxes.visible = this.tumbleMomentum.visible = false
      hidden.forEach((object, i) => { object.visible = visibility[i]! })
    }
  }

  /** 世界 +Y 方向看到的最上层岩面；射线错过整个小行星时，此列没有地表。 */
  surfaceHeightAt(x: number, z: number): number {
    const terrain = getHo3Terrain()
    const top = terrain.mesh.maxRadiusM + 1
    const inverse = this.asteroid.quaternion.clone().invert()
    const origin = threeToAciVec3(new THREE.Vector3(x, top, z).applyQuaternion(inverse))
    const direction = threeToAciVec3(new THREE.Vector3(0, -1, 0).applyQuaternion(inverse))
    const hit = terrain.raycast(origin, direction)
    return hit ? top - hit.distance : -Infinity
  }

  dispose(): void {
    this.surface.material.map?.dispose()
    this.surface.material.normalMap?.dispose()
    this.object.traverse(node => {
      if (node instanceof THREE.Mesh || node instanceof THREE.Points || node instanceof THREE.Line) {
        node.geometry.dispose()
        node.material.dispose()
      }
    })
    this.object.removeFromParent()
    this.object.clear()
  }
}
