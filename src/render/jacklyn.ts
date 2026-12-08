import * as THREE from 'three'
import { JACKLYN_DECK } from '@/core/sites'
import type { TrackResource } from './launchComplex'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { beamGeometry, mergeAll, triangularMastGeometry } from './structureGeometry'
import { scorchDecalTexture, steelDeckTextures } from './textures'

export const JACKLYN_FREEBOARD_M = 5

// 船身沿 X 轴，船艏朝 +X。型宽站点同时定义甲板网格、栏杆和地表查询的边界。
const halfLength = JACKLYN_DECK.length / 2
const halfWidth = JACKLYN_DECK.width / 2
const stations = [[-halfLength, 17], [-50, halfWidth], [47, halfWidth], [54, 19.5], [halfLength, 11.8]] as const
const outline = [
  ...stations.map(([x, z]) => new THREE.Vector2(x, z)),
  ...[...stations].reverse().map(([x, z]) => new THREE.Vector2(x, -z)),
]

export function jacklynDeckContains(x: number, z: number): boolean {
  if (Math.abs(x) > halfLength) return false
  for (let i = 1; i < stations.length; i++) {
    const [x1, w1] = stations[i]!
    if (x <= x1) {
      const [x0, w0] = stations[i - 1]!
      return Math.abs(z) <= w0 + (w1 - w0) * (x - x0) / (x1 - x0)
    }
  }
  return false
}

/** 干舷和船底逐层收进，接缝处共享站点，不重叠绘制封口面。 */
function hullBand(top: readonly [number, number, number], bottom: readonly [number, number, number]) {
  const vertices: number[] = []
  const indices: number[] = []
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i]!
    const b = outline[(i + 1) % outline.length]!
    const base = vertices.length / 3
    for (const [y, sx, sz] of [top, bottom]) {
      vertices.push(a.x * sx, y, a.y * sz, b.x * sx, y, b.y * sz)
    }
    indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

function box(width: number, height: number, depth: number, x: number, y: number, z: number) {
  return new THREE.BoxGeometry(width, height, depth).translate(x, y, z)
}

function painted(geometry: THREE.BufferGeometry, hex: number) {
  const color = new THREE.Color(hex)
  const attribute = new THREE.BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3), 3)
  for (let i = 0; i < attribute.count; i++) attribute.setXYZ(i, color.r, color.g, color.b)
  geometry.setAttribute('color', attribute)
  return geometry
}

export function buildJacklyn(deckTopY: number, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'jacklyn-complex'
  group.position.y = deckTopY
  const navy = new THREE.MeshStandardMaterial({ color: 0x16375e, roughness: 0.66, metalness: 0.24 })
  const white = new THREE.MeshStandardMaterial({ color: 0xe3e7e7, roughness: 0.71, metalness: 0.15 })
  const hardware = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.28 })
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x343e47, roughness: 0.72, metalness: 0.38 })
  const add = (name: string, geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, textures?: THREE.Texture[]) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'jacklyn-' + name
    mesh.receiveShadow = true
    mesh.castShadow = true
    group.add(mesh)
    track(geometry, material, textures)
    return mesh
  }

  const waterline = -JACKLYN_FREEBOARD_M
  const keel = waterline - 3.2
  add('sheer-stripe', hullBand([0, 1, 1], [-0.58, 0.998, 0.996]), white)
  add('hull', hullBand([-0.58, 0.998, 0.996], [waterline + 0.35, 0.975, 0.95]), navy)
  add('waterline', hullBand([waterline + 0.35, 0.975, 0.95], [keel, 0.91, 0.83]),
    new THREE.MeshStandardMaterial({ color: 0x803f39, roughness: 0.84, metalness: 0.17 }))
  const plan = new THREE.Shape(outline.map(p => new THREE.Vector2(p.x, -p.y)))
  add('keel', new THREE.ShapeGeometry(plan).rotateX(Math.PI / 2).scale(0.91, 1, 0.83).translate(0, keel, 0), darkSteel)
  const plate = new THREE.ShapeGeometry(plan).rotateX(-Math.PI / 2)
  const uv = plate.getAttribute('uv')
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 7, uv.getY(i) / 7)
  const steel = steelDeckTextures({ seed: 21 })
  add('deck', plate, new THREE.MeshStandardMaterial({
    map: steel.map, normalMap: steel.normalMap, roughnessMap: steel.roughnessMap, roughness: 0.9, metalness: 0.28,
  }), [steel.map, steel.roughnessMap, ...(steel.normalMap ? [steel.normalMap] : [])]).castShadow = false

  const scorch = scorchDecalTexture({ seed: 73, streaks: 11 })
  add('scorch', new THREE.PlaneGeometry(32, 32).rotateX(-Math.PI / 2).translate(0, 0.008, 0),
    new THREE.MeshStandardMaterial({ map: scorch, transparent: true, opacity: 0.64, depthWrite: false, roughness: 1 }), [scorch]).castShadow = false
  const ring = (a: number, b: number) => new THREE.RingGeometry(a, b, 96).rotateX(-Math.PI / 2).translate(0, 0.024, 0)
  add('target', ring(11.5, 14.3), navy).castShadow = false
  add('target-ring', mergeAll([ring(10.95, 11.5), ring(14.3, 14.93), ring(2.65, 2.85)]), white).castShadow = false
  const marks = [box(4.8, 0.014, 0.3, 0, 0.025, 0), box(0.3, 0.014, 4.8, 0, 0.027, 0)]
  for (const sign of [-1, 1]) marks.push(box(4.5, 0.014, 0.36, sign * 17.6, 0.025, 0), box(0.36, 0.014, 4.5, 0, 0.025, sign * 17.6))
  add('target-cross', mergeAll(marks), white).castShadow = false

  const rails: THREE.BufferGeometry[] = []
  const safety: THREE.BufferGeometry[] = []
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i]!
    const b = outline[(i + 1) % outline.length]!
    const railPoint = (p: THREE.Vector2, y: number) => new THREE.Vector3(p.x * 0.987, y, p.y * 0.979)
    for (const height of [0.55, 1.09]) rails.push(beamGeometry(railPoint(a, height), railPoint(b, height), 0.095))
    const posts = Math.ceil(a.distanceTo(b) / 3.4)
    for (let j = 0; j < posts; j++) {
      const p = railPoint(a.clone().lerp(b, j / posts), 0.54)
      rails.push(box(0.09, 1.08, 0.09, p.x, p.y, p.z))
    }
    const dx = (b.x - a.x) * 0.95
    const dz = (b.y - a.y) * 0.9
    safety.push(new THREE.PlaneGeometry(Math.hypot(dx, dz), 0.25).rotateX(-Math.PI / 2)
      .rotateY(-Math.atan2(dz, dx)).translate((a.x + b.x) * 0.475, 0.018, (a.y + b.y) * 0.45))
  }
  add('railings', mergeAll(rails), white)
  add('safety-line', mergeAll(safety), new THREE.MeshStandardMaterial({ color: 0xe4b85a, roughness: 0.83 })).castShadow = false

  const fittings: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) for (const x of [-43, -22, 0, 22, 43]) {
    fittings.push(painted(new THREE.BoxGeometry(1.05, 2.9, 0.45).rotateX(side * 0.25)
      .translate(x, -2.45, side * 22.26), 0x252c31))
    for (const dx of [-0.43, 0.43]) {
      fittings.push(painted(new THREE.CylinderGeometry(0.25, 0.21, 0.52, 10)
        .translate(x + dx, 0.26, side * 21.65), 0x58636a))
    }
  }
  add('fenders-and-bollards', mergeAll(fittings), hardware)

  // 防焰墙迎焰面倾斜，顶缘向艏部收进。折板和背面的三角支架与板面一起批绘。
  const wall = [painted(new THREE.BoxGeometry(0.55, Math.hypot(3, 10), 35)
    .rotateZ(-Math.atan2(3, 10)).translate(35.5, 5, 0), 0x495763)]
  for (let z = -16; z <= 16; z += 4) {
    const top = new THREE.Vector3(36.65, 9.8, z)
    wall.push(painted(beamGeometry(new THREE.Vector3(33.7, 0.15, z), top, 0.16), 0x677984),
      painted(beamGeometry(new THREE.Vector3(40.5, 0.15, z), new THREE.Vector3(37.22, 9.75, z), 0.26), 0x324454))
  }
  add('flame-shield', mergeAll(wall), hardware)
  add('bow-deckhouse', mergeAll([
    painted(box(12.2, 4.75, 24, 47.8, 2.375, 0), 0x214b71),
    painted(box(12.6, 0.3, 24.6, 47.8, 4.9, 0), 0xe3e7e7),
    painted(box(10.1, 3.1, 18.4, 47.5, 6.6, 0), 0xe4eaec),
    painted(box(10.6, 0.28, 20.2, 47.5, 8.25, 0), 0x254967),
  ]), hardware)
  add('bridge', mergeAll([
    box(8.8, 3.25, 18, 47.3, 10, 0), box(9.8, 0.32, 19.4, 47.3, 11.77, 0),
  ]), white)
  const windows: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    for (let z = -7.5; z <= 7.5; z += 2.5) windows.push(box(0.09, 1.25, 2.12, 47.3 + side * 4.42, 10.57, z))
    for (let x = 44.2; x <= 51; x += 2.1) windows.push(box(1.72, 1.25, 0.09, x, 10.57, side * 9.02))
    for (let x = 43.7; x <= 52.3; x += 2.4) {
      windows.push(new THREE.CylinderGeometry(0.29, 0.29, 0.1, 12).rotateX(Math.PI / 2).translate(x, 3.35, side * 12.02))
    }
  }
  const glass = nightLampMaterial(0xffdb9d, 0.025, 1.55)
  glass.color.setHex(0x21425b)
  add('bridge-windows', mergeAll(windows), glass)
  add('radar', mergeAll([
    triangularMastGeometry({ baseSide: 1.65, topSide: 0.48, height: 5.8, bayHeight: 1.7, columnSize: 0.14, braceSize: 0.08 })
      .translate(47, 11.93, 0),
    box(0.32, 0.4, 5.2, 47, 17.9, 0),
    new THREE.CylinderGeometry(0.055, 0.09, 1.6, 8).translate(47.15, 18.65, 0),
    ...[-1, 1].map(side => new THREE.SphereGeometry(0.98, 16, 10).translate(47.7, 12.75, side * 5.7)),
  ]), white)
  const stacks: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    for (const [y, height, radius, color] of [[7.3, 4.5, 0.64, 0x406381], [9.85, 0.6, 0.71, 0x272e33]] as const) {
      stacks.push(painted(new THREE.CylinderGeometry(radius, radius, height, 14).translate(50.8, y, side * 10.7), color))
    }
  }
  add('funnels', mergeAll(stacks), hardware)

  // 开口车库面向 +X。车体、履带轮和折叠机械臂合批，靠舷停放，保留着陆腿展开空间。
  const gx = -38
  const gz = 16.9
  add('garage', mergeAll([
    painted(box(8, 0.32, 5.3, gx, 3.03, gz), 0x8496a0),
    painted(box(0.22, 2.9, 5, gx - 3.88, 1.45, gz), 0x40576a),
    ...[-1, 1].map(s => painted(box(7.8, 2.9, 0.2, gx, 1.45, gz + s * 2.5), 0x637a8a)),
    painted(box(0.19, 0.35, 5.3, gx + 4, 3, gz), 0xe9b153),
  ]), hardware)
  const rov = [
    painted(box(3.2, 0.66, 1.9, -30, 0.82, gz), 0xd7a641),
    painted(box(1.25, 0.45, 1.1, -30.55, 1.36, gz), 0xdeddd3),
    painted(beamGeometry(new THREE.Vector3(-30, 1.15, gz), new THREE.Vector3(-28.8, 1.87, gz), 0.22), 0xe1b148),
    painted(beamGeometry(new THREE.Vector3(-28.8, 1.87, gz), new THREE.Vector3(-28.35, 0.88, gz), 0.16), 0x52616a),
  ]
  for (const side of [-1, 1]) {
    rov.push(painted(box(3.46, 0.6, 0.38, -30, 0.4, gz + side), 0x27313b))
    for (let x = -31.25; x <= -28.75; x += 0.625) {
      rov.push(painted(new THREE.CylinderGeometry(0.29, 0.29, 0.06, 12).rotateX(Math.PI / 2)
        .translate(x, 0.39, gz + side * 1.2), 0x637484))
    }
  }
  add('rov', mergeAll(rov), hardware)

  // 四个可转向吊舱共用一份几何；导管内可见轮毂和叶片。
  const pod = mergeAll([
    new THREE.CylinderGeometry(0.66, 0.48, 2.8, 16).translate(0, -0.55, 0),
    new THREE.TorusGeometry(1.25, 0.23, 8, 24).rotateY(Math.PI / 2).translate(0, -1.85, 0),
    new THREE.SphereGeometry(0.56, 12, 8).scale(1.85, 0.8, 0.8).translate(0, -1.85, 0),
    ...[0, 1, 2, 3].map(i => new THREE.BoxGeometry(0.21, 0.9, 0.32)
      .rotateY(0.48).translate(0, 0.7, 0).rotateX(i * Math.PI / 2).translate(0, -1.85, 0)),
  ])
  const caps: THREE.BufferGeometry[] = []
  for (const x of [-46, 44]) for (const z of [-15, 15]) {
    add('thruster', pod, darkSteel).position.set(x, keel, z)
    caps.push(painted(box(3.4, 0.38, 3.2, x, 0.19, z), 0x344959),
      painted(new THREE.CylinderGeometry(1.2, 1.3, 0.86, 16).translate(x, 0.81, z), 0x8fa0aa))
  }
  add('thruster-hatches', mergeAll(caps), hardware)

  const edgeLights: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    const z = side * 20.9
    for (let x = -48; x <= 40; x += 11) edgeLights.push(box(0.48, 0.22, 0.24, x, 0.13, z))
    add(side < 0 ? 'port-light' : 'starboard-light', new THREE.SphereGeometry(0.21, 10, 8).translate(47.3, 12.1, side * 9.33),
      nightLampMaterial(side < 0 ? 0xff4035 : 0x37f599, 0.55, 5))
  }
  add('deck-light', mergeAll(edgeLights), nightLampMaterial(0xffb24c, 0.3, 4.8))
  add('floodlight-heads', mergeAll([-12, 0, 12].map(z => box(0.48, 0.5, 1.2, 36.7, 9.93, z))),
    nightLampMaterial(0xffedcf, 0.25, 6))
  addFloodlight(group, new THREE.Vector3(36.5, 10, 0), new THREE.Vector3(0, 0, 0), 6500, Math.PI / 4)
  return group
}
