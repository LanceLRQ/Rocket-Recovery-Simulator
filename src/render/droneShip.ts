/**
 * ASDS 回收驳船：x 沿艏艉方向，z 沿船宽。网格在甲板局部坐标系中构造，
 * 甲板顶面 y=0，吃水、推进舱和斜坡船壳以外的部件都从甲板面起算。
 */

import * as THREE from 'three'
import { RECOVERY_GEOMETRY } from '@/core/constants'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { TrackResource } from './launchComplex'
import { mergeAll, triangularMastGeometry, worldScaledBoxGeometry } from './structureGeometry'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { rustySteelTextures, scorchDecalTexture, steelDeckTextures, type SurfaceTextures } from './textures'

const { deckLengthM: DECK_LENGTH, deckWidthM: DECK_WIDTH } = RECOVERY_GEOMETRY
const HULL_WIDTH = 30
const HULL_DRAFT_M = 6
const WING_THICKNESS = 1.4
const CHAMFER_LENGTH = 17
const MARKING_LIFT = 0.02
const THRUSTER_X = 37.5
const THRUSTER_Z = 12.5

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z)
}

function profile(points: readonly (readonly [number, number])[], depth: number): THREE.ExtrudeGeometry {
  return new THREE.ExtrudeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))), { depth, bevelEnabled: false })
}

/** 斜边和直边等距内缩，使线漆与围堰在倒角处保持等宽。 */
function deckOutline(inset: number): THREE.Vector2[] {
  const chamferWidth = (DECK_WIDTH - HULL_WIDTH) / 2
  const hypotenuse = Math.hypot(CHAMFER_LENGTH, chamferWidth)
  const x = DECK_LENGTH / 2 - inset
  const z = DECK_WIDTH / 2 - inset
  const shoulder = DECK_LENGTH / 2 - CHAMFER_LENGTH - inset * (hypotenuse - CHAMFER_LENGTH) / chamferWidth
  const end = HULL_WIDTH / 2 - inset * (hypotenuse - chamferWidth) / CHAMFER_LENGTH
  return [
    new THREE.Vector2(-x, -end), new THREE.Vector2(-shoulder, -z), new THREE.Vector2(shoulder, -z), new THREE.Vector2(x, -end),
    new THREE.Vector2(x, end), new THREE.Vector2(shoulder, z), new THREE.Vector2(-shoulder, z), new THREE.Vector2(-x, end),
  ]
}

function deckPlate(depth: number, inset = 0, bandWidth?: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape(deckOutline(inset))
  if (bandWidth !== undefined) shape.holes.push(new THREE.Path(deckOutline(inset + bandWidth).reverse()))
  return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).rotateX(-Math.PI / 2)
}

/** 两端留开口，由统一的斜坡船壳封口，避免干舷与吃水段的端面重叠。 */
function hullSection(top: number, bottom: number, halfTop: number, halfBottom: number, tileM: number): THREE.BufferGeometry {
  const geometry = worldScaledBoxGeometry(halfTop * 2, top - bottom, HULL_WIDTH, tileM)
  geometry.setIndex([...geometry.index!.array.slice(12)])
  geometry.clearGroups()
  const vertices = geometry.getAttribute('position')
  for (let i = 0; i < vertices.count; i++) {
    const lower = vertices.getY(i) < 0
    if (lower) vertices.setX(i, Math.sign(vertices.getX(i)) * halfBottom)
    vertices.setY(i, lower ? bottom : top)
  }
  return geometry
}

function surface(t: SurfaceTextures, params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ map: t.map, roughnessMap: t.roughnessMap, normalMap: t.normalMap, roughness: 1, ...params })
}

function texturesOf(t: SurfaceTextures): THREE.Texture[] {
  return [t.map, t.roughnessMap, ...(t.normalMap ? [t.normalMap] : [])]
}

/** 用顶点色合批同一设施的钢件、浅灰罩壳和黑色栅格。 */
function colored(geometry: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const rgb = new THREE.Color(color).toArray()
  const values = new Float32Array(geometry.getAttribute('position').count * 3)
  for (let i = 0; i < values.length; i += 3) values.set(rgb, i)
  return geometry.setAttribute('color', new THREE.BufferAttribute(values, 3))
}

function withLamp(structure: THREE.BufferGeometry, lamp: THREE.BufferGeometry): THREE.BufferGeometry {
  const a = structure.index ? structure.toNonIndexed() : structure
  const b = lamp.index ? lamp.toNonIndexed() : lamp
  const joined = mergeGeometries([a, b], true)
  for (const geometry of new Set([structure, lamp, a, b])) geometry.dispose()
  if (!joined) throw new Error('ASDS 灯具网格属性不一致')
  return joined
}

export function buildDroneShip(deckTopY: number, freeboardM: number, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'target-site-complex'
  group.position.y = deckTopY
  const deckBottom = -freeboardM
  const bottom = deckBottom - HULL_DRAFT_M
  const halfLength = DECK_LENGTH / 2
  const waterlineHalfLength = halfLength - 1
  const bottomHalfLength = halfLength - 6.5

  const deckTex = steelDeckTextures({ seed: 21 })
  const hullTex = rustySteelTextures({ baseColor: 0x3a3e43, rust: 0.4, seed: 31 })
  const deckSteel = surface(deckTex, { color: 0x646970, metalness: 0.32 })
  const hullSteel = surface(hullTex, { metalness: 0.35 })
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x23282d, metalness: 0.38, roughness: 0.68 })
  const armor = new THREE.MeshStandardMaterial({ color: 0x404850, metalness: 0.34, roughness: 0.75 })
  const hardware = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.25, roughness: 0.69 })
  const paint = new THREE.MeshStandardMaterial({ color: 0xf1f1ec, roughness: 0.7 })
  const navLight = nightLampMaterial(0xff3b2f, 1.6, 6)
  const workLight = nightLampMaterial(0xfff2d6, 0.5, 8)
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], name: string, textures?: THREE.Texture[]) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'drone-ship-' + name
    group.add(mesh)
    for (const entry of Array.isArray(material) ? material : [material]) track(geometry, entry, textures)
  }

  // 30 m 窄船体承托八边形悬挑甲板，中段 56 m 为全宽。
  const wing = deckPlate(WING_THICKNESS)
  const wingVertices = wing.getAttribute('position')
  const wingUv = wing.getAttribute('uv')
  for (let i = 0; i < wingVertices.count; i++) {
    // 直接写顶面高度，避免 Float32 挤出后相减导致甲板与触地平面相差一个舍入量。
    wingVertices.setY(i, wingVertices.getY(i) > WING_THICKNESS / 2 ? 0 : -WING_THICKNESS)
    wingUv.setXY(i, wingUv.getX(i) / 6, wingUv.getY(i) / 6)
  }
  add(mergeAll([hullSection(-WING_THICKNESS, deckBottom, halfLength, waterlineHalfLength, 6), wing]),
    deckSteel, 'deck', texturesOf(deckTex))
  add(hullSection(deckBottom, bottom, waterlineHalfLength, bottomHalfLength, 8), hullSteel, 'hull-draft', texturesOf(hullTex))

  const shell: THREE.BufferGeometry[] = []
  const endHeights = [-WING_THICKNESS, deckBottom, bottom]
  const endLengths = [halfLength, waterlineHalfLength, bottomHalfLength]
  for (const side of [-1, 1]) {
    const rake = new THREE.PlaneGeometry(HULL_WIDTH, 1, 1, 2).rotateY(side * Math.PI / 2)
    const vertices = rake.getAttribute('position')
    const uv = rake.getAttribute('uv')
    for (let i = 0; i < vertices.count; i++) {
      const row = Math.floor(i / 2)
      vertices.setX(i, side * endLengths[row]!)
      vertices.setY(i, endHeights[row]!)
      uv.setXY(i, vertices.getZ(i) / 8, endHeights[row]! / 8)
    }
    rake.computeVertexNormals()
    shell.push(rake)
    for (const x of [-23, -12, 0, 12, 23]) {
      shell.push(profile([[0, deckBottom], [9.5, -WING_THICKNESS], [0, -WING_THICKNESS]], 0.4)
        .rotateY(-side * Math.PI / 2).translate(x + side * 0.2, 0, side * (HULL_WIDTH / 2 - 0.02)))
    }
  }
  add(mergeAll(shell), hullSteel, 'hull-shell')

  const pods: THREE.BufferGeometry[] = []
  const towers: THREE.BufferGeometry[] = []
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = sx * THRUSTER_X
      const z = sz * THRUSTER_Z
      pods.push(new THREE.CylinderGeometry(1.8, 1.55, 2.8, 14).translate(x, bottom - 1.15, z))
      towers.push(
        colored(box(3.9, 0.38, 3.55, x, 0.19, z), 0x333b42),
        colored(box(2.64, 1.72, 2.82, x - sx * 0.38, 1.24, z), 0xc9ced0),
        colored(box(2.30, 0.14, 2.60, x - sx * 0.38, 2.17, z), 0xdfe3e4),
        colored(new THREE.CylinderGeometry(0.11, 0.14, 0.52, 8).translate(x - sx * 0.93, 2.48, z + 0.66), 0x34383a),
        colored(box(0.54, 0.28, 1.82, x + sx * 1.43, 3.26, z), 0x6f7c83),
      )
      for (const offset of [-0.8, 0.8]) {
        towers.push(colored(box(0.26, 3.04, 0.27, x + sx * 1.43, 1.71, z + offset), 0x515b62))
      }
      for (const offset of [-0.42, -0.14, 0.14, 0.42]) {
        towers.push(colored(box(1.1, 0.055, 0.12, x - sx * 0.44, 2.264, z + offset), 0x40494e))
      }
    }
  }
  add(mergeAll(pods), darkSteel, 'thruster')
  add(mergeAll(towers), hardware, 'thruster-decks')

  const coaming: THREE.BufferGeometry[] = [deckPlate(0.42, 0.06, 0.24)]
  for (const side of [-1, 1]) {
    for (const x of [-23, -7, 7, 23]) {
      coaming.push(new THREE.CylinderGeometry(0.23, 0.3, 0.42, 8).translate(x, 0.21, side * 23.92))
    }
  }
  add(mergeAll(coaming), darkSteel, 'coaming')
  add(deckPlate(0.012, 1.4, 0.36).translate(0, MARKING_LIFT - 0.012, 0), paint, 'border')

  const markings: THREE.BufferGeometry[] = []
  for (const radius of [13.4, 15]) {
    markings.push(new THREE.RingGeometry(radius - 0.24, radius, 64)
      .rotateX(-Math.PI / 2).translate(0, MARKING_LIFT, 0))
  }
  for (const side of [-1, 1]) {
    markings.push(box(2.2, 0.01, 0.24, side * 16.6, MARKING_LIFT / 2, 0),
      box(0.24, 0.01, 2.2, 0, MARKING_LIFT / 2, side * 16.6))
  }
  add(mergeAll(markings), paint, 'markings')
  const scorch = scorchDecalTexture({ seed: 37, streaks: 14 })
  add(new THREE.PlaneGeometry(26, 26).rotateX(-Math.PI / 2).translate(0, 0.008, 0),
    new THREE.MeshStandardMaterial({ map: scorch, color: 0x878b91, transparent: true, depthWrite: false, roughness: 1 }),
    'scorch', [scorch])

  for (const side of [-1, 1]) {
    const suffix = side < 0 ? 'aft' : 'fwd'
    const x = side < 0 ? -33 : 34
    const height = 3.8
    const topX = x - side * height * Math.tan(THREE.MathUtils.degToRad(18))
    const wall = profile([[x - 0.31, 0], [x + 0.31, 0], [topX + 0.31, height], [topX - 0.31, height]], 24)
      .translate(0, 0, -12)
    const ribs = [-10, -5, 0, 5, 10].map(z =>
      profile([[x + side * 0.2, 0], [x + side * 2.0, 0], [topX + side * 0.2, height - 0.15]], 0.24)
        .translate(0, 0, z - 0.12))
    add(mergeAll([wall, ...ribs]), armor, 'blast-wall-' + suffix)

    const equipmentX = side * 40.1
    const shelterZ = -side * 5.3
    const generatorZ = side * 3.5
    add(mergeAll([
      colored(box(6.0, 0.19, 5.8, equipmentX, 0.095, shelterZ), 0x313a41),
      colored(box(5.6, 2.0, 5.35, equipmentX, 1.17, shelterZ), 0x777e81),
      colored(box(5.75, 0.16, 5.5, equipmentX, 2.25, shelterZ), 0x969d9f),
      colored(box(1.65, 1.25, 0.09, equipmentX, 1.14, shelterZ + side * 2.7), 0x42494e),
      colored(new THREE.CylinderGeometry(0.24, 0.58, 0.3, 12).translate(equipmentX, 2.47, shelterZ), 0xb6bec1),
      colored(new THREE.SphereGeometry(0.83, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.58)
        .translate(equipmentX, 2.82, shelterZ), 0xf0f2f1),
      colored(box(3.95, 0.22, 3.5, equipmentX - side * 0.55, 0.11, generatorZ), 0x353e45),
      colored(box(3.6, 1.24, 3.0, equipmentX - side * 0.55, 0.84, generatorZ), 0x525e65),
      colored(box(2.3, 0.7, 0.09, equipmentX - side * 0.55, 0.92, generatorZ - side * 1.51), 0x30383c),
      colored(new THREE.CylinderGeometry(0.17, 0.17, 1.45, 8)
        .translate(equipmentX + side * 0.65, 2.14, generatorZ + 0.76), 0x40464a),
    ]), hardware, 'equipment-' + suffix)
  }

  // 艉部车库朝中央开放，侧墙和薄钢顶共用同一个倾斜轮廓。
  const garageX = -28.2
  const garageZ = 8.6
  const garage = mergeAll([
    profile([[-2.8, 0], [2.8, 0], [2.8, 1.93], [-2.8, 2.16]], 0.2).translate(0, 0, -2.6),
    profile([[-2.8, 0], [2.8, 0], [2.8, 1.93], [-2.8, 2.16]], 0.2).translate(0, 0, 2.4),
    profile([[-2.8, 2.15], [2.8, 1.92], [2.8, 2.07], [-2.8, 2.3]], 5.2).translate(0, 0, -2.6),
    box(0.22, 2.16, 4.8, -2.69, 1.08, 0),
  ]).translate(garageX, 0, garageZ)
  add(garage, armor, 'garage')

  const robot: THREE.BufferGeometry[] = [
    colored(box(2.75, 0.46, 2.04, 0, 0.38, 0), 0x3d444a),
    colored(box(2.42, 0.19, 1.82, 0, 0.705, 0), 0x4c535a),
    colored(new THREE.RingGeometry(0.48, 0.82, 8).rotateX(-Math.PI / 2).translate(0, 0.802, 0), 0x676e73),
  ]
  for (const side of [-1, 1]) {
    robot.push(colored(profile([[-1.31, 0], [1.31, 0], [1.6, 0.15], [1.6, 0.40],
      [1.31, 0.57], [-1.31, 0.57], [-1.6, 0.40], [-1.6, 0.15]], 0.58).translate(0, 0, side * 1.21 - 0.29), 0x202428))
  }
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4
    robot.push(colored(new THREE.BoxGeometry(0.30, 0.34, 0.18).rotateY(-angle)
      .translate(0.69 * Math.cos(angle), 0.965, 0.69 * Math.sin(angle)), 0x5a6167))
  }
  add(mergeAll(robot).translate(-24.0, 0, garageZ), hardware, 'robot')

  const mast = mergeAll([
    triangularMastGeometry({ baseSide: 1.4, topSide: 0.52, height: 9.75, bayHeight: 2, columnSize: 0.10, braceSize: 0.055 }),
    box(0.70, 0.19, 0.70, 0, 9.75, 0),
  ])
  const beacon = new THREE.SphereGeometry(0.17, 10, 6).translate(0, 9.9, 0)
  add(withLamp(mast, beacon).translate(-42, 0, -9.6), [armor, navLight], 'mast')

  const poles: THREE.BufferGeometry[] = []
  const lamps: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    const x = side * 32.4
    const z = side * 16.7
    poles.push(box(0.86, 0.18, 0.86, x, 0.09, z), box(0.28, 4.35, 0.28, x, 2.28, z),
      box(0.49, 0.58, 1.15, x, 4.43, z))
    lamps.push(box(0.08, 0.33, 0.84, x - side * 0.27, 4.43, z))
    addFloodlight(group, new THREE.Vector3(x - side * 0.33, 4.43, z), new THREE.Vector3(0, 0, z * 0.25), 1200, 0.75)
  }
  add(withLamp(mergeAll(poles), mergeAll(lamps)), [darkSteel, workLight], 'light-pole')

  return group
}
