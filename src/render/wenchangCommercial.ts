import * as THREE from 'three'
import type { TrackResource } from './launchComplex'
import { annularCollarGeometry } from './rocketGeometry'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { beamGeometry, latticeTowerGeometry, mergeAll, pipeGeometry } from './structureGeometry'
import { canvasColorMap, concreteTextures, hash2 } from './textures'

export const LC2_APRON_DROP = 3.8

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z)
}

export function buildWenchangCommercial(pad: THREE.Vector3, track: TrackResource) {
  const group = new THREE.Group()
  group.name = 'launch-pad-complex'
  group.position.copy(pad)
  const surface = (color: number, metalness = 0.2, roughness = 0.68) => new THREE.MeshStandardMaterial({ color, metalness, roughness })
  const blue = surface(0x1266a1, 0.26, 0.53)
  const white = surface(0xe7eced, 0.13)
  const silver = surface(0x8f9ca6, 0.56, 0.54)
  const steel = surface(0x48575f, 0.51)
  const glass = surface(0x374e63, 0.32, 0.27)
  const orange = surface(0xe5671e, 0.26, 0.51)
  const hotOrange = surface(0xd34d2b, 0.30, 0.45)
  const beacon = nightLampMaterial(0xff3029, 1.3, 5.2)
  const flood = nightLampMaterial(0xffedce, 0.56, 6.3)
  const trench = surface(0x554d46, 0.12, 0.95)
  const concreteMaps = concreteTextures({ baseColor: 0xa6a4a0, seed: 73, stains: 0.46 })
  concreteMaps.map.repeat.set(3, 3)
  concreteMaps.roughnessMap.repeat.set(3, 3)
  concreteMaps.normalMap?.repeat.set(3, 3)
  const concrete = new THREE.MeshStandardMaterial({
    map: concreteMaps.map, roughnessMap: concreteMaps.roughnessMap, normalMap: concreteMaps.normalMap,
    normalScale: new THREE.Vector2(0.32, 0.32), roughness: 0.96,
  })
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name = '', parent: THREE.Object3D = group) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    parent.add(mesh)
    const firstMaterialUse = !materials.has(material)
    // 同一塔段或贴图只登记一次，由世界布景统一释放。
    if (!geometries.has(geometry) || firstMaterialUse) {
      const maps: THREE.Texture[] = []
      if (firstMaterialUse) for (const texture of [material.map, material.normalMap, material.roughnessMap]) if (texture) maps.push(texture)
      track(geometry, material, maps)
    }
    geometries.add(geometry)
    materials.add(material)
    return mesh
  }

  const grade = -LC2_APRON_DROP
  const apronY = grade + 0.31
  add(mergeAll([
    box(124, 0.66, 81, 0, apronY - 0.33, 28.5),
    box(52, 0.66, 45, -32, apronY - 0.33, -34.5),
    box(52, 0.66, 45, 32, apronY - 0.33, -34.5),
  ]), concrete, 'lc2-concrete-apron')
  add(mergeAll([
    box(12, 0.22, 56, 0, grade + 0.12, -24),
    box(0.75, 2.56, 30, -6.05, grade + 1.13, -9.5),
    box(0.75, 2.56, 30, 6.05, grade + 1.13, -9.5),
  ]), trench, 'flame-trench')
  const roadMap = canvasColorMap(256, 2048, 0x272c31, (ctx, w, h) => {
    ctx.fillStyle = '#2e3235'
    ctx.fillRect(0, 0, w, h)
    for (let i = 0; i < 3900; i++) {
      ctx.fillStyle = i % 2 ? '#9e9c961f' : '#060b1322'
      ctx.fillRect(hash2(i, 20, 17) * w, hash2(i, 45, 17) * h, 2, 3)
    }
    ctx.fillStyle = '#c0c7c5'
    ctx.fillRect(11, 0, 3, h)
    ctx.fillRect(w - 14, 0, 3, h)
    ctx.fillStyle = '#d8b356'
    for (let y = 22; y < h; y += 145) ctx.fillRect(w / 2 - 2, y, 4, 65)
  })
  const road = add(new THREE.PlaneGeometry(10.8, 126), new THREE.MeshStandardMaterial({ map: roadMap, roughness: 0.99 }), 'lc2-asphalt-access')
  road.rotation.x = -Math.PI / 2
  road.position.set(37, grade + 0.055, -119.8)

  const support = annularCollarGeometry(3.08, 6.25, -0.82, 0, 8)
  add(support, steel, 'launch-mount-top')
  const waterDeluge: THREE.BufferGeometry[] = [new THREE.TorusGeometry(4.32, 0.14, 10, 64).rotateX(Math.PI / 2).translate(0, -0.24, 0)]
  const mounts: THREE.BufferGeometry[] = []
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4
    mounts.push(box(1.4, -grade - 0.80, 1.37, 4.87, (grade - 0.80) / 2, 0).rotateY(a))
    waterDeluge.push(new THREE.CylinderGeometry(0.09, 0.13, 0.31, 10).rotateZ(0.42).translate(3.95, -0.20, 0).rotateY(a))
  }
  add(mergeAll(mounts), concrete, 'lc2-mount-supports')
  add(mergeAll(waterDeluge), silver, 'lc2-deluge-pipe')

  const towerX = -26
  const towerZ = 17
  const fixed = new THREE.Group()
  fixed.name = 'lc2-fixed-service-tower'
  fixed.position.set(towerX, apronY, towerZ)
  group.add(fixed)
  add(latticeTowerGeometry({ width: 12.6, depth: 12.2, height: 78, bayHeight: 7.3, columnSize: 0.65, braceSize: 0.32 }),
    blue, 'lc2-blue-lattice', fixed)
  add(mergeAll([
    box(7.1, 72.5, 6.4, 0, 36.25, 0),
    box(11.5, 1.37, 10.7, 0, 75.91, 0),
    box(10.3, 2.43, 10.1, 0, 1.21, 0),
    ...Array.from({ length: 10 }, (_, i) => box(11.8, 0.23, 11.5, 0, 4.1 + i * 7.18, 0)),
  ]), white, 'lc2-enclosed-service-core', fixed)
  const rails: THREE.BufferGeometry[] = []
  const windowBands: THREE.BufferGeometry[] = []
  for (let floor = 0; floor < 10; floor++) {
    const y = 4.1 + floor * 7.18
    for (const s of [-1, 1]) {
      for (const dy of [0.56, 1.04]) {
        rails.push(box(11.75, 0.065, 0.06, 0, y + dy, s * 5.65))
        rails.push(box(0.06, 0.065, 11.3, s * 5.79, y + dy, 0))
      }
      for (const t of [-4.35, -2.15, 0, 2.15, 4.35]) {
        rails.push(box(0.07, 1.02, 0.07, t, y + 0.57, s * 5.65), box(0.07, 1.02, 0.07, s * 5.79, y + 0.57, t))
      }
      for (const offset of [-2.2, 0, 2.2]) {
        windowBands.push(box(1.27, 1.03, 0.067, offset, y + 1.7, s * 3.22))
        windowBands.push(box(0.067, 1.03, 1.27, s * 3.57, y + 1.7, offset))
      }
    }
  }
  add(mergeAll(rails), silver, 'lc2-service-walkway-rails', fixed)
  add(mergeAll(windowBands), glass, 'lc2-service-windows', fixed)
  const mark = canvasColorMap(512, 512, 0x1266a1, (ctx, w, h) => {
    ctx.fillStyle = '#1266a1'
    ctx.fillRect(0, 0, w, h)
    ctx.translate(w / 2, h * 0.40)
    ctx.strokeStyle = '#f6f7f4'
    ctx.lineWidth = 17
    ctx.rotate(Math.PI / 4)
    ctx.strokeRect(-96, -96, 192, 192)
    ctx.strokeRect(-53, -53, 106, 106)
    ctx.resetTransform()
    ctx.fillStyle = '#f6f7f4'
    ctx.font = '800 92px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('LC-2', w / 2, h * 0.88)
  })
  const markMaterial = new THREE.MeshStandardMaterial({ map: mark, roughness: 0.63 })
  const sign = new THREE.PlaneGeometry(6.0, 6.0)
  add(sign, markMaterial, 'lc2-tower-mark', fixed).position.set(0, 72.31, 6.39)
  const eastMark = add(sign, markMaterial, 'lc2-tower-mark', fixed)
  eastMark.position.set(6.38, 72.31, 0)
  eastMark.rotation.y = Math.PI / 2
  const northMark = add(sign, markMaterial, 'lc2-tower-mark', fixed)
  northMark.position.set(0, 72.31, -6.39)
  northMark.rotation.y = Math.PI

  const erectorX = -8.7
  const erectorZ = 12
  add(latticeTowerGeometry({ width: 5.7, depth: 6.1, height: 64, taper: 0.72, bayHeight: 5.8,
    columnSize: 0.39, braceSize: 0.21, platformEvery: 3 }),
  silver, 'lc2-umbilical-erector').position.set(erectorX, apronY, erectorZ)
  add(mergeAll([
    pipeGeometry(new THREE.Vector3(erectorX, apronY, erectorZ), new THREE.Vector3(erectorX, apronY + 62, erectorZ), 0.45, 20),
    ...Array.from({ length: 11 }, (_, i) =>
      new THREE.TorusGeometry(0.49, 0.065, 8, 20).rotateX(Math.PI / 2).translate(erectorX, apronY + 2.2 + i * 5.4, erectorZ)),
  ]), hotOrange, 'lc2-main-fueling-riser')
  const arms: THREE.Group[] = []
  const armLength = 9.3
  const armFrame = mergeAll([
    ...[-0.43, 0.43].flatMap(z => [-0.28, 0.28].map(y => box(armLength, 0.16, 0.16, armLength / 2, y, z))),
    ...Array.from({ length: 6 }, (_, i) => {
      const step = armLength / 6
      return beamGeometry(new THREE.Vector3(i * step, -0.28, -0.43), new THREE.Vector3((i + 1) * step, 0.28, 0.43), 0.12)
    }),
    box(0.47, 0.67, 0.96, armLength, 0, 0),
  ])
  const armHose = pipeGeometry(new THREE.Vector3(0.14, 0.06, 0), new THREE.Vector3(armLength + 0.24, 0.06, 0), 0.12, 12)
  const armCrown = new THREE.CylinderGeometry(0.54, 0.54, 0.86, 20)
  for (const y of [47, 58.5]) {
    for (const dx of [-0.82, 0.82]) {
      const arm = new THREE.Group()
      arm.name = 'lc2-umbilical-arm'
      arm.position.set(erectorX + 1.5 + dx, y, erectorZ - 2.3)
      add(armFrame, silver, '', arm)
      add(armHose, hotOrange, '', arm)
      add(armCrown, steel, '', arm)
      group.add(arm)
      arms.push(arm)
    }
  }
  const restAngles = arms.map(arm => Math.atan2(arm.position.z, -arm.position.x))

  for (const s of [-1, 1]) {
    const x = s * 15.1
    const z = -4.2
    const lift = 8.2
    add(latticeTowerGeometry({ width: 9.6, depth: 10.4, height: lift, bayHeight: lift / 2,
      columnSize: 0.32, braceSize: 0.20 }), orange, 'lc2-orange-platform').position.set(x, apronY, z)
    const steelwork: THREE.BufferGeometry[] = []
    const ladderX = x + s * 4.85
    for (let i = 0; i < 21; i++) steelwork.push(box(0.07, 0.075, 0.67, ladderX, apronY + i * 0.39, z))
    for (const dz of [-0.31, 0.31]) steelwork.push(box(0.11, lift, 0.08, ladderX, apronY + lift / 2, z + dz))
    for (const y of [apronY + lift / 2, apronY + lift]) {
      steelwork.push(box(9.38, 0.21, 10.2, x, y, z))
      for (const t of [-1, 1]) {
        for (const dy of [0.64, 1.15]) {
          steelwork.push(box(9.3, 0.07, 0.07, x, y + dy, z + t * 5))
          steelwork.push(box(0.07, 0.07, 10.0, x + t * 4.65, y + dy, z))
        }
        for (let offset = -4.0; offset <= 4.0; offset += 2) {
          steelwork.push(box(0.10, 1.15, 0.10, x + offset, y + 0.6, z + t * 5))
          steelwork.push(box(0.10, 1.15, 0.10, x + t * 4.65, y + 0.6, z + offset))
        }
      }
    }
    add(mergeAll(steelwork), orange, 'lc2-platform-rails')
    const tankY = apronY + lift + 2.77
    add(new THREE.SphereGeometry(2.63, 28, 18), orange, 'lc2-accumulator').position.set(x, tankY, z)
    add(mergeAll([
      new THREE.TorusGeometry(2.63, 0.038, 6, 32).rotateX(Math.PI / 2).translate(x, tankY, z),
      pipeGeometry(new THREE.Vector3(x, tankY - 1.49, z - 1.9), new THREE.Vector3(x, apronY + 3, z - 4.5), 0.23),
      box(3.9, 0.28, 3.4, x, apronY + lift + 0.22, z),
    ]), hotOrange, 'lc2-accumulator-feed')
  }
  const storage = new THREE.CapsuleGeometry(1.8, 28.2, 8, 24).rotateZ(Math.PI / 2).translate(0, apronY + 2.98, -16.2)
  add(storage, orange, 'lc2-horizontal-tank')
  add(mergeAll([-12, -6, 6, 12].flatMap(x => [
    box(0.67, 2.1, 4.2, x, apronY + 1.05, -16.2),
    new THREE.TorusGeometry(1.81, 0.081, 8, 24).rotateY(Math.PI / 2).translate(x, apronY + 2.98, -16.2),
  ])), steel, 'lc2-tank-saddles')

  const mastHeight = 101
  const lightning = latticeTowerGeometry({ width: 5.8, depth: 5.8, height: mastHeight,
    taper: 0.055, bayHeight: 6.4, columnSize: 0.24, braceSize: 0.13 })
  const warning = new THREE.SphereGeometry(0.28, 12, 8)
  for (const x of [-61, 61]) {
    for (const z of [-47, 57]) {
      add(lightning, silver, 'lc2-lightning-tower').position.set(x, grade, z)
      add(warning, beacon, 'lc2-obstruction-light').position.set(x, grade + mastHeight + 0.27, z)
    }
  }
  add(warning, beacon, 'lc2-obstruction-light').position.set(towerX, apronY + 78.27, towerZ)
  for (const x of [-31, 30]) {
    const light = new THREE.Vector3(x, 11.4, -23.1)
    add(pipeGeometry(new THREE.Vector3(x, apronY, light.z), light, 0.16), steel, 'lc2-floodlight-pole')
    add(box(1.15, 0.53, 0.46, light.x, light.y, light.z), flood, 'lc2-floodlight-head')
    addFloodlight(group, light, new THREE.Vector3(0, 6, 0), 145_000, Math.PI / 5)
  }

  function setUmbilicalDeployment(ratio: number): void {
    for (let i = 0; i < arms.length; i++) arms[i]!.rotation.y = restAngles[i]! - 1.56 * ratio
  }
  setUmbilicalDeployment(0)
  return { group, setUmbilicalDeployment }
}
