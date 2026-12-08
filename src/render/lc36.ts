import * as THREE from 'three'
import type { TrackResource } from './launchComplex'
import { annularCollarGeometry } from './rocketGeometry'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { beamGeometry, latticeTowerGeometry, mergeAll, pipeGeometry, triangularMastGeometry, worldScaledBoxGeometry } from './structureGeometry'
import { concreteTextures } from './textures'

export const LC36_APRON_DROP = 3

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)
const tankShell = (profile: number[][]) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 40)

export function buildLc36(pad: THREE.Vector3, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'lc36-complex'
  group.position.copy(pad)
  const grade = -LC36_APRON_DROP
  const maps = concreteTextures({ baseColor: 0xbab6ac, seed: 36, stains: 0.64 })
  const concrete = new THREE.MeshStandardMaterial({ ...maps, normalScale: new THREE.Vector2(0.38, 0.38), roughness: 0.95 })
  const steel = new THREE.MeshStandardMaterial({ color: 0x84939c, metalness: 0.53, roughness: 0.57 })
  const white = new THREE.MeshStandardMaterial({ color: 0xdce3e3, metalness: 0.18, roughness: 0.56 })
  const blue = new THREE.MeshStandardMaterial({ color: 0x245c83, metalness: 0.28, roughness: 0.55 })
  const graphite = new THREE.MeshStandardMaterial({ color: 0x38434a, metalness: 0.54, roughness: 0.67 })
  const refractory = new THREE.MeshStandardMaterial({ color: 0x63554c, roughness: 0.96 })
  const beacon = nightLampMaterial(0xff3831, 0.2, 4.4)
  const flood = nightLampMaterial(0xffefd8, 0.35, 5.4)
  const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name: string, parent = group) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    parent.add(mesh)
    track(geometry, material, material === concrete ? Object.values(maps) : undefined)
    return mesh
  }

  // 场坪分成两岸；中心孔和两端槽口都露出耐热衬板。槽底在场坪基准上方，地形不会穿出坡面。
  const apron = worldScaledBoxGeometry(49, 0.22, 81, 13)
  const abutment = worldScaledBoxGeometry(10.5, 2.48, 25, 10)
  const fireWall = worldScaledBoxGeometry(0.95, 2.55, 16, 8)
  const channelLength = 26, drop = 1.25
  const channel = new THREE.BoxGeometry(9.4, 0.25, Math.hypot(channelLength, drop))
  for (const sign of [-1, 1]) {
    add(apron, concrete, 'lc36-apron').position.set(sign * 29.2, grade + 0.065, 0)
    add(abutment, concrete, 'lc36-pad-abutment').position.set(sign * 9.95, grade + 1.24, 0)
    const floor = add(channel, refractory, 'lc36-flame-channel')
    floor.position.set(0, grade + 0.75, sign * channelLength / 2)
    floor.rotation.x = sign * Math.atan2(drop, channelLength)
    for (const side of [-1, 1]) {
      add(fireWall, concrete, 'lc36-flame-wall').position.set(side * 5.18, grade + 1.275, sign * 20.5)
    }
  }
  add(annularCollarGeometry(4.46, 7.65, -1.61, -0.52, 48), concrete, 'lc36-mount-foundation')
  add(annularCollarGeometry(3.96, 7.24, -0.52, 0, 48), graphite, 'lc36-launch-mount')
  const clamp = mergeAll([
    box(1.8, 0.33, 1.14, 5.51, 0.165, 0),
    ...[-0.41, 0.41].map(z => beamGeometry(v(5.6, 0.23, z), v(4.52, 2.18, z), 0.28)),
    pipeGeometry(v(5.95, 0.31, 0), v(4.62, 1.98, 0), 0.25),
    pipeGeometry(v(4.95, 1.55, 0), v(4.4, 2.31, 0), 0.14),
    new THREE.CylinderGeometry(0.29, 0.29, 1.18, 12).rotateX(Math.PI / 2).translate(4.54, 2.13, 0),
    box(1.0, 0.3, 0.88, 4.29, 2.35, 0),
  ])
  for (let i = 0; i < 6; i++) add(clamp, steel, 'lc36-hold-down-clamp').rotation.y = i * Math.PI / 3

  // 起竖架向箭体倾斜，两个弧形抱箍停在松开位，给上升经过的边条翼、前舵留净空。
  const strongback = add(latticeTowerGeometry({
    width: 4.4, depth: 5.3, height: 69, taper: 0.79, bayHeight: 6.2, columnSize: 0.51, braceSize: 0.28,
  }).rotateZ(-0.15), blue, 'lc36-strongback')
  strongback.position.set(-21.5, grade + 1.45, 0)
  const feet: THREE.BufferGeometry[] = []
  for (const z of [-2.3, 2.3]) {
    feet.push(box(8.5, 0.7, 1.6, -23.5, grade + 0.52, z),
      pipeGeometry(v(-26.9, grade + 0.75, z), v(-20.7, 8.2, z), 0.48),
      pipeGeometry(v(-21.5, 7, z), v(-19.35, 12.8, z), 0.31))
  }
  feet.push(pipeGeometry(v(-21.5, grade + 1.54, -3.4), v(-21.5, grade + 1.54, 3.4), 0.77))
  add(mergeAll(feet), graphite, 'lc36-erector-hinge')
  for (const y of [33, 63]) {
    const frameX = -21.5 + (y - grade - 1.45) * Math.tan(0.15)
    const yokeRadius = 7.85
    const arm: THREE.BufferGeometry[] = []
    for (const side of [-1, 1]) {
      const elbow = v(-yokeRadius * Math.cos(0.205), y, side * yokeRadius * Math.sin(0.205))
      arm.push(beamGeometry(v(frameX, y, side * 1.85), elbow, 0.43),
        beamGeometry(v(frameX, y - 2.15, side * 1.85), elbow, 0.28))
      let tip = elbow
      for (let j = 1; j <= 5; j++) {
        const a = 0.205 + j * 0.135
        const next = v(-yokeRadius * Math.cos(a), y, side * yokeRadius * Math.sin(a))
        arm.push(beamGeometry(tip, next, 0.4))
        tip = next
      }
    }
    add(mergeAll(arm), steel, 'lc36-strongback-yoke')
  }

  const umbilical = add(latticeTowerGeometry({
    width: 7.1, depth: 7.1, height: 75, bayHeight: 7.5, columnSize: 0.53, braceSize: 0.27, platformEvery: 2,
  }), steel, 'lc36-umbilical-tower')
  umbilical.position.set(-24, grade + 0.18, 14)
  const manifold: THREE.BufferGeometry[] = []
  for (const [i, r] of [0.49, 0.35, 0.22].entries()) {
    const z = 13 + i * 1.2, x = -22.7 + i * 0.64, y = grade + 3.3
    manifold.push(pipeGeometry(v(-47, y, z), v(x, y, z), r),
      pipeGeometry(v(x, y, z), v(x, 69 - i * 1.6, z), r),
      pipeGeometry(v(x, 69 - i * 1.6, z), v(-19.7, 69 - i * 1.6, z), r))
  }
  add(mergeAll(manifold), white, 'lc36-cryogenic-pipes')
  const trestles: THREE.BufferGeometry[] = []
  for (const x of [-46, -39, -32]) {
    for (const z of [11.9, 16.4]) trestles.push(box(0.38, 2.82, 0.38, x, grade + 1.56, z))
    trestles.push(box(0.55, 0.36, 5.3, x, grade + 2.73, 14.15))
  }
  add(mergeAll(trestles), graphite, 'lc36-pipe-rack')

  const water = new THREE.Group()
  water.position.set(44, grade + 0.18, -29)
  group.add(water)
  add(latticeTowerGeometry({
    width: 17, depth: 17, height: 48.5, taper: 0.74, bayHeight: 11.8, columnSize: 0.65, braceSize: 0.27,
  }), steel, 'lc36-water-tower-frame', water)
  add(tankShell([[2, 43.5], [6.5, 46.2], [9.3, 49], [10.7, 52.2]]), white, 'lc36-water-tower-bowl', water)
  add(tankShell([[10.7, 52.2], [10.95, 53.2], [10.95, 60.2], [10.6, 61]]), blue, 'lc36-water-tower', water)
  add(tankShell([[10.6, 61], [9.05, 62.1], [5, 63.3], [0, 63.75]]), white, 'lc36-water-tower-roof', water)
  add(mergeAll([
    pipeGeometry(v(0, 1.3, 0), v(0, 45, 0), 1.14, 16),
    pipeGeometry(v(-11, 1.3, 0), v(0, 1.3, 0), 1.14, 16),
    ...[3, 14, 25, 36, 43].map(y => new THREE.CylinderGeometry(1.3, 1.3, 0.28, 16).translate(0, y, 0)),
  ]), blue, 'lc36-water-riser', water)
  const gallery: THREE.BufferGeometry[] = [
    annularCollarGeometry(10.49, 11.68, 52.07, 52.32, 48),
    new THREE.TorusGeometry(11.58, 0.071, 6, 48).rotateX(Math.PI / 2).translate(0, 53.39, 0),
  ]
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12
    gallery.push(box(0.085, 1.08, 0.085, 11.58 * Math.cos(a), 52.85, 11.58 * Math.sin(a)))
  }
  add(mergeAll(gallery), steel, 'lc36-water-catwalk', water)

  const mast = mergeAll([
    triangularMastGeometry({ baseSide: 5.8, topSide: 1.45, height: 88, bayHeight: 8, columnSize: 0.42, braceSize: 0.23 }),
    new THREE.CylinderGeometry(0.18, 0.67, 20, 10).translate(0, 98, 0),
  ])
  const redLens = new THREE.CylinderGeometry(0.31, 0.36, 0.5, 10)
  for (const x of [-54, 54]) {
    for (const z of [-51, 51]) {
      add(mast, white, 'lc36-lightning-mast').position.set(x, grade, z)
      add(redLens, beacon, 'lc36-lightning-beacon').position.set(x, grade + 108.25, z)
    }
  }
  const floodHead = mergeAll([-0.75, 0.75].map(x => box(1.15, 0.65, 0.46, x, 0, 0)))
  for (const side of [-1, 1]) {
    const x = side * 30, z = side * 22, head = v(x, grade + 18, z)
    add(mergeAll([
      pipeGeometry(v(x, grade + 0.16, z), head, 0.26),
      box(3.3, 0.22, 0.32, x, head.y - 0.42, z),
    ]), graphite, 'lc36-floodlight-pole')
    const lens = add(floodHead, flood, 'lc36-floodlight-head')
    lens.position.copy(head)
    lens.rotation.y = Math.atan2(-x, -z)
    addFloodlight(group, head, v(0, 26, 0), 4100, 0.76)
  }
  return group
}
