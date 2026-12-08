import * as THREE from 'three'
import type { TrackResource } from './launchComplex'
import { featherScanline } from './blueOriginMark'
import { nightLampMaterial } from './siteLighting'
import { beamGeometry, latticeTowerGeometry, mergeAll, worldScaledBoxGeometry } from './structureGeometry'
import { concreteTextures, hash2 } from './textures'
import { CORN_RANCH_APRON_DROP, CORN_RANCH_TRENCH_HALF_EXTENT } from './cornRanchLayout'
export { CORN_RANCH_APRON_DROP, CORN_RANCH_TRENCH_HALF_EXTENT } from './cornRanchLayout'

// 以承力裙接触面为局部 y=0。沟口外轮廓同时用于地形内圈，沟壁和沙地在此接合。
export const CORN_RANCH_SHOULDER_DROP = 0.45
const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y, z)

/** 在带板缝的混凝土像素上印两色漆，顶盖 UV 覆盖整块场坪。 */
function landingMarkings(base: THREE.DataTexture, radius: number): THREE.DataTexture {
  const { width, height, data } = base.image as { width: number; height: number; data: Uint8Array }
  const pixels = new Uint8Array(data)
  for (let j = 0; j < height; j++) {
    const y = ((j + 0.5) / height - 0.5) * radius * 2
    const featherY = y / (radius * 1.64)
    const crossings = featherScanline(featherY).map(x => x * radius * 1.64)
    let edge = 0
    for (let i = 0; i < width; i++) {
      const x = ((i + 0.5) / width - 0.5) * radius * 2
      while (edge < crossings.length && x > crossings[edge]) edge++
      const r = Math.hypot(x, y)
      const toAxis = Math.min(Math.abs(x), Math.abs(y), Math.abs(Math.abs(x) - Math.abs(y)) * Math.SQRT1_2)
      const warning = r > radius - 2 && r < radius - 1.45 || r > radius - 3.22 && r <= radius - 2 && toAxis < 0.16
      if (!(edge % 2) && !warning) continue
      const p = (j * width + i) * 4
      // 保留基材分缝与颗粒在漆层上的少量明暗起伏。
      const shade = 0.83 + 0.17 * data[p] / 185
      const color = warning ? 0xf0ebd7 : 0x28588d
      pixels[p] = Math.round((color >> 16) * shade)
      pixels[p + 1] = Math.round(((color >> 8) & 255) * shade)
      pixels[p + 2] = Math.round((color & 255) * shade)
    }
  }
  const map = new THREE.DataTexture(pixels, width, height)
  map.name = 'corn-ranch-landing-markings'
  map.colorSpace = THREE.SRGBColorSpace
  map.generateMipmaps = true
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.magFilter = THREE.LinearFilter
  map.anisotropy = base.anisotropy
  map.needsUpdate = true
  return map
}

export function buildCornRanch(
  launchPad: THREE.Vector3, landingPad: THREE.Vector3, radius: number, groundAt: (x: number, z: number) => number,
  track: TrackResource,
): THREE.Group {
  const site = new THREE.Group()
  site.name = 'corn-ranch'
  const launch = new THREE.Group(), landing = new THREE.Group()
  launch.name = 'corn-ranch-launch'
  landing.name = 'corn-ranch-landing'
  launch.position.copy(launchPad)
  landing.position.copy(landingPad)
  site.add(launch, landing)

  const maps = concreteTextures({ baseColor: 0xb9b3a4, slabs: 6, stains: 0.4, seed: 188 })
  const concrete = new THREE.MeshStandardMaterial({ ...maps, roughness: 0.94, normalScale: new THREE.Vector2(0.48, 0.48) })
  const steel = new THREE.MeshStandardMaterial({ color: 0x626968, metalness: 0.43, roughness: 0.66 })
  const liner = new THREE.MeshStandardMaterial({ color: 0x53453c, roughness: 0.98 })
  const white = new THREE.MeshStandardMaterial({ color: 0xe6e4db, roughness: 0.55, metalness: 0.15 })
  const soil = new THREE.MeshStandardMaterial({ color: 0xa77a56, roughness: 1, flatShading: true })
  const add = (group: THREE.Group, name: string, geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial | THREE.MeshStandardMaterial[]) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
    for (const m of Array.isArray(material) ? material : [material]) {
      track(geometry, m, m === concrete ? Object.values(maps) : m.map ? [m.map] : undefined)
    }
    return mesh
  }

  const grade = -CORN_RANCH_APRON_DROP
  const { x: halfWidth, y: halfLength } = CORN_RANCH_TRENCH_HALF_EXTENT
  const rise = 2.25
  const floor = worldScaledBoxGeometry(2 * halfWidth, 0.22, Math.hypot(halfLength, rise), 5)
  for (const side of [-1, 1]) {
    const bed = add(launch, 'corn-ranch-trench-floor', floor, liner)
    bed.position.set(0, grade - 0.24 - rise / 2, side * halfLength / 2)
    bed.rotation.x = -side * Math.atan2(rise, halfLength)
  }
  const wall = worldScaledBoxGeometry(0.32, 2.56, 2 * halfLength, 4)
  const bank = worldScaledBoxGeometry(7.8, 0.32, 2 * halfLength + 5, 8)
  const foot = worldScaledBoxGeometry(2.1, 0.66, 6.4, 5)
  for (const side of [-1, 1]) {
    add(launch, 'corn-ranch-trench-wall', wall, concrete).position.set(side * (halfWidth - 0.16), grade - 1.24, 0)
    add(launch, 'corn-ranch-apron', bank, concrete).position.set(side * (halfWidth + 3.9), grade - 0.08, 0)
    add(launch, 'corn-ranch-foundation', foot, concrete).position.set(side * 2.8, grade + 0.40, 0)
  }

  const support: THREE.BufferGeometry[] = [], mount: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    mount.push(box(0.55, 0.30, 5.8, side * 2.625, -0.15, 0), box(4.7, 0.30, 0.55, 0, -0.15, side * 2.625),
      box(1.05, 0.20, 0.64, side * 1.98, -0.10, 0), box(0.64, 0.20, 1.05, 0, -0.10, side * 1.98))
    for (const z of [-2.62, 2.62]) {
      const low = new THREE.Vector3(side * 2.8, grade + 0.72, z)
      support.push(beamGeometry(low, new THREE.Vector3(side * 2.62, -0.25, z), 0.36),
        beamGeometry(low, new THREE.Vector3(side * 2.62, -0.26, 0), 0.17))
    }
  }
  add(launch, 'corn-ranch-steel-frame', mergeAll(support), steel)
  add(launch, 'launch-mount-top', mergeAll(mount), steel)
  const towerX = -8.3, towerZ = -2.8
  add(launch, 'corn-ranch-process-tower', latticeTowerGeometry({
    width: 2.65, depth: 2.8, height: 17.8, taper: 0.81, bayHeight: 3, columnSize: 0.18, braceSize: 0.09, platformEvery: 2,
  }), steel).position.set(towerX, grade + 0.07, towerZ)
  const service = [box(3.05, 0.19, 3.2, towerX, grade + 17.8, towerZ),
    box(1.05, 2.15, 1.2, towerX - 0.45, grade + 15.7, towerZ),
    box(4.65, 0.24, 0.82, towerX + 2.5, grade + 13, towerZ)]
  add(launch, 'corn-ranch-service-platform', mergeAll(service), steel)

  const tank = new THREE.LatheGeometry([
    [0, -6.2], [0.9, -5.94], [1.56, -5.37], [1.8, -4.6], [1.8, 4.6], [1.56, 5.37], [0.9, 5.94], [0, 6.2],
  ].map(([r, y]) => new THREE.Vector2(r, y)), 32).rotateZ(Math.PI / 2)
  const saddles: THREE.BufferGeometry[] = []
  for (const z of [18, 24, 30]) {
    add(launch, 'corn-ranch-white-tank', tank, white).position.set(-39, grade + 2.16, z)
    for (const x of [-42.4, -35.6]) saddles.push(box(0.7, 0.9, 2, x, grade + 0.45, z))
  }
  add(launch, 'corn-ranch-tank-saddles', mergeAll(saddles), concrete)
  const berm = new THREE.LatheGeometry([[16.5, -0.08], [14.2, 1.85], [13.0, 2.05], [10.6, -0.08]]
    .map(([r, y]) => new THREE.Vector2(r, y)), 28).scale(1.13, 1, 1)
  add(launch, 'corn-ranch-earth-berm', berm, soil).position.set(-39, grade, 24)

  const shoulder = new THREE.LatheGeometry([
    new THREE.Vector2(radius + 4, -CORN_RANCH_SHOULDER_DROP - 0.08), new THREE.Vector2(radius + 1, -0.14),
    new THREE.Vector2(radius - 0.15, -0.10),
  ], 96)
  // 碎石层每个纹素约 4 cm，远处由 mip 合成为灰褐色砾带。
  const grains = new Uint8Array(64 * 64 * 4)
  for (let i = 0; i < 64 * 64; i++) {
    const shade = 0.78 + 0.38 * hash2(i % 64, i >> 6, 172)
    grains.set([171 * shade, 152 * shade, 128 * shade, 255], i * 4)
  }
  const aggregate = new THREE.DataTexture(grains, 64, 64)
  aggregate.colorSpace = THREE.SRGBColorSpace
  aggregate.wrapS = aggregate.wrapT = THREE.RepeatWrapping
  aggregate.repeat.set(56, 1.5)
  aggregate.generateMipmaps = true
  aggregate.minFilter = THREE.LinearMipmapLinearFilter
  aggregate.magFilter = THREE.LinearFilter
  aggregate.needsUpdate = true
  const gravel = new THREE.MeshStandardMaterial({ map: aggregate, roughness: 1 })
  add(landing, 'corn-ranch-gravel-shoulder', shoulder, gravel)
  const top = concrete.clone()
  top.map = landingMarkings(maps.map, radius)
  add(landing, 'landing-pad', new THREE.CylinderGeometry(radius, radius, 0.28, 96).translate(0, -0.14, 0), [concrete, top, concrete])
  const lights: THREE.BufferGeometry[] = [], posts: THREE.BufferGeometry[] = []
  for (let i = 0; i < 12; i++) {
    const angle = (i + 0.5) * Math.PI / 6
    const x = Math.sin(angle) * (radius + 1.45), z = Math.cos(angle) * (radius + 1.45)
    posts.push(new THREE.CylinderGeometry(0.11, 0.19, 0.46, 8).translate(x, 0.02, z))
    lights.push(new THREE.SphereGeometry(0.13, 8, 6).translate(x, 0.27, z))
  }
  add(landing, 'corn-ranch-beacon-posts', mergeAll(posts), steel)
  add(landing, 'corn-ranch-perimeter-beacons', mergeAll(lights), nightLampMaterial(0xffcd75, 0.48, 6))

  const brush = new THREE.MeshStandardMaterial({ color: 0x536044, roughness: 1, flatShading: true })
  for (const group of [launch, landing]) {
    const clumps: THREE.BufferGeometry[] = []
    const seed = group === launch ? 55 : 94
    for (let i = 0; i < 230; i++) {
      const angle = 2 * Math.PI * hash2(i, 1, seed)
      const distance = Math.sqrt(hash2(i, 2, seed)) * 240 + (group === launch ? 28 : radius + 8)
      const x = Math.sin(angle) * distance, z = Math.cos(angle) * distance
      if (group === launch && Math.hypot(x + 39, z - 24) < 21) continue
      const y = groundAt(x + group.position.x, z + group.position.z) - group.position.y
      const size = 0.36 + 0.85 * hash2(i, 3, seed)
      for (let j = 0; j < 3; j++) {
        const theta = angle + j * 2.1, spread = size * 0.48
        clumps.push(new THREE.IcosahedronGeometry(1, 0).scale(size * 0.71, size * 0.42, size * 0.56)
          .rotateY(theta).translate(x + spread * Math.cos(theta), y + size * 0.26, z + spread * Math.sin(theta)))
      }
    }
    add(group, 'corn-ranch-creosote-scrub', mergeAll(clumps), brush)
  }
  return site
}
