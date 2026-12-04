import * as THREE from 'three'
import { NET_GANTRY, netBoxSizeFor } from '@/core/netGeometry'
import type { NetCatchMechanismState } from '@/types'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { latticeTowerGeometry, mergeAll, pipeGeometry } from './structureGeometry'
import { canvasColorMap, hash2 } from './textures'

const { deckWidth, deckLength, freeboard, gantryHeight, innerSpan, pillarSize, netPlaneHeight } = NET_GANTRY
const INNER = innerSpan / 2
const COLUMN = INNER + pillarSize / 2
const OUTER = INNER + pillarSize
const GUIDE = INNER - 0.37
const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const
const ROPE_PATHS = [
  [0, 0, 1, 1], [2, 2, 3, 3], [0, 0, 2, 2], [1, 1, 3, 3],
] as const
const ROPE_RADIUS = 0.18
const ROPE_SIDES = 12
const UP = new THREE.Vector3(0, 1, 0)
const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z)
}

/** 四个截面依次通过索端、两个承力点和对侧索端。节点截面法线沿两侧切线的角平分线。 */
class MainRope {
  readonly geometry = new THREE.BufferGeometry()
  private readonly positions = new THREE.BufferAttribute(new Float32Array(4 * ROPE_SIDES * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private readonly normals = new THREE.BufferAttribute(new Float32Array(4 * ROPE_SIDES * 3), 3).setUsage(THREE.DynamicDrawUsage)
  private readonly sides = Array.from({ length: ROPE_SIDES }, (_, i) =>
    new THREE.Vector2(Math.cos(i / ROPE_SIDES * Math.PI * 2), Math.sin(i / ROPE_SIDES * Math.PI * 2)))
  private readonly sectionPoints = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  private readonly axis = new THREE.Vector3()
  private readonly incoming = new THREE.Vector3()
  private readonly outgoing = new THREE.Vector3()
  private readonly across = new THREE.Vector3()
  private readonly normalUp = new THREE.Vector3()
  private readonly normal = new THREE.Vector3()

  constructor() {
    const faces: number[] = []
    for (let ring = 0; ring < 3; ring++) {
      for (let i = 0; i < ROPE_SIDES; i++) {
        const a = ring * ROPE_SIDES + i
        const b = ring * ROPE_SIDES + (i + 1) % ROPE_SIDES
        faces.push(a, a + ROPE_SIDES, b, b, a + ROPE_SIDES, b + ROPE_SIDES)
      }
    }
    this.geometry.setIndex(faces)
    this.geometry.setAttribute('position', this.positions)
    this.geometry.setAttribute('normal', this.normals)
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, netPlaneHeight - 5, 0), Math.hypot(OUTER, OUTER, 20))
  }

  update(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): void {
    const points = this.sectionPoints
    points[0] = a
    points[1] = b
    points[2] = c
    points[3] = d
    for (let ring = 0; ring < 4; ring++) {
      const p = points[ring]!
      this.incoming.subVectors(p, points[Math.max(0, ring - 1)]!).normalize()
      this.outgoing.subVectors(points[Math.min(3, ring + 1)]!, p).normalize()
      this.axis.addVectors(this.incoming, this.outgoing).normalize()
      this.across.crossVectors(this.axis, UP).normalize()
      this.normalUp.crossVectors(this.across, this.axis)
      for (let i = 0; i < ROPE_SIDES; i++) {
        const side = this.sides[i]!
        const n = this.normal.copy(this.across).multiplyScalar(side.x).addScaledVector(this.normalUp, side.y)
        const index = ring * ROPE_SIDES + i
        this.normals.setXYZ(index, n.x, n.y, n.z)
        this.positions.setXYZ(index, p.x + n.x * ROPE_RADIUS, p.y + n.y * ROPE_RADIUS, p.z + n.z * ROPE_RADIUS)
      }
    }
    this.positions.needsUpdate = true
    this.normals.needsUpdate = true
  }
}

export class Linghangzhe {
  readonly object = new THREE.Group()
  private readonly geometries = new Set<THREE.BufferGeometry>()
  private readonly materials = new Set<THREE.Material>()
  private readonly textures = new Set<THREE.Texture>()
  private readonly ropes = ROPE_PATHS.map(() => new MainRope())
  private readonly ropeSteel = new THREE.MeshStandardMaterial({
    color: 0xf0dcb0, metalness: 0.48, roughness: 0.36, emissive: 0xd5b781, emissiveIntensity: 0.075,
  })
  private readonly nodes: THREE.Mesh[] = []
  private readonly carriages: THREE.Group[] = []
  private readonly pistons: THREE.Mesh[] = []
  private readonly auxiliary: THREE.InstancedMesh
  private readonly segmentPosition = new THREE.Vector3()
  private readonly segmentDirection = new THREE.Vector3()
  private readonly segmentScale = new THREE.Vector3()
  private readonly segmentRotation = new THREE.Quaternion()
  private readonly segmentMatrix = new THREE.Matrix4()
  private readonly guidePoint = new THREE.Vector3()
  private disposed = false

  constructor(deckTopY: number) {
    this.object.name = 'target-site-complex'
    this.object.position.y = deckTopY
    const g = this.object
    const metal = (color: number, metalness = 0.32, roughness = 0.62) => new THREE.MeshStandardMaterial({ color, metalness, roughness })
    const deck = metal(0x8e9ca4)
    const hull = metal(0x173a55)
    const blue = metal(0x253c4d)
    const armor = metal(0x3e535d)
    const black = metal(0x27343a)
    const white = metal(0xe3ebec, 0.15)
    const red = metal(0xbd382d)
    const orange = metal(0xe16a2a)
    const glass = metal(0x214e70, 0.44, 0.25)
    const chrome = metal(0xc1d1d9, 0.68, 0.26)
    const yellow = metal(0xe7ad29)
    const beacon = nightLampMaterial(0xff2d21, 1.2, 5.4)
    const starboard = nightLampMaterial(0x3cff9d, 0.9, 4.6)
    const workLamp = nightLampMaterial(0xfff2ce, 0.5, 6)
    const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name = '', parent: THREE.Object3D = g) => {
      this.geometries.add(geometry)
      this.materials.add(material)
      if (material.map) this.textures.add(material.map)
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = name
      parent.add(mesh)
      return mesh
    }

    const halfW = deckWidth / 2
    const halfL = deckLength / 2
    const edge = halfW - INNER
    const end = halfL - INNER
    // 中央防热板与两翼甲板齐平，留槽避免两个表面重叠。
    add(mergeAll([
      box(deckWidth, freeboard - 0.24, deckLength, 0, -(freeboard + 0.24) / 2, 0),
      ...[-1, 1].flatMap(sign => [
        box(edge, 0.24, innerSpan, sign * (INNER + edge / 2), -0.12, 0),
        box(deckWidth, 0.24, end, 0, -0.12, sign * (INNER + end / 2)),
      ]),
    ]), hull, 'linghangzhe-deck')
    add(mergeAll([
      box(deckWidth - 0.04, 0.018, end - 0.04, 0, 0.007, INNER + end / 2),
      ...[-1, 1].map(sign => box(edge - 0.04, 0.018, innerSpan - 0.04, sign * (INNER + edge / 2), 0.007, 0)),
    ]), deck, 'linghangzhe-deck-walkways')

    const heatMap = canvasColorMap(1024, 1024, 0xa57541, (ctx, w, h) => {
      ctx.fillStyle = '#a87847'
      ctx.fillRect(0, 0, w, h)
      for (let i = 0; i < 2800; i++) {
        const grain = hash2(i, 7, 43)
        ctx.fillStyle = grain < 0.42 ? '#632d1c24' : '#dbc07a26'
        ctx.fillRect(hash2(i, 17, 43) * w, hash2(i, 61, 43) * h, 3 + 32 * grain, 2 + 11 * grain)
      }
      for (let row = 0; row < 9; row++) {
        const y = row * h / 9
        ctx.fillStyle = '#513d2b'
        ctx.fillRect(0, y, w, 2)
        for (let x = -w / 8 * (row % 2); x < w; x += w / 4) ctx.fillRect(x, y, 2, h / 9)
        ctx.fillStyle = '#c39762'
        ctx.fillRect(0, y + 2, w, 1)
      }
      const scorch = ctx.createRadialGradient(w / 2, h / 2, 24, w / 2, h / 2, 257)
      for (const [stop, color] of [[0, '#24181337'], [0.20, '#2c2420ae'], [0.34, '#130f0ee8'], [0.51, '#161313db'], [0.69, '#49292283'], [1, '#3b211e00']] as const) {
        scorch.addColorStop(stop, color)
      }
      ctx.fillStyle = scorch
      ctx.fillRect(0, 0, w, h)
      for (let i = 0; i < 55; i++) {
        const a = i * Math.PI * 2 / 55
        const r = 91 + hash2(i, 13, 32) * 63
        ctx.beginPath()
        ctx.strokeStyle = '#20181523'
        ctx.lineWidth = 2 + 7 * hash2(i, 45, 12)
        ctx.moveTo(w / 2 + r * Math.cos(a), h / 2 + r * Math.sin(a))
        ctx.lineTo(w / 2 + (r + 87) * Math.cos(a), h / 2 + (r + 87) * Math.sin(a))
        ctx.stroke()
      }
      ctx.strokeStyle = '#f6cc734f'
      ctx.lineWidth = 7
      ctx.strokeRect(15, 15, w - 30, h - 30)
    })
    add(box(innerSpan, 0.24, innerSpan, 0, -0.12, 0),
      new THREE.MeshStandardMaterial({ map: heatMap, roughness: 0.79, metalness: 0.21 }), 'linghangzhe-heat-deck')

    const draft = new THREE.BoxGeometry(deckWidth - 0.2, 4.6, deckLength - 0.2)
    const draftVertices = draft.getAttribute('position')
    for (let i = 0; i < draftVertices.count; i++) {
      if (draftVertices.getY(i) < 0) {
        draftVertices.setX(i, draftVertices.getX(i) * 0.87)
        draftVertices.setZ(i, draftVertices.getZ(i) * 0.90)
      }
    }
    draft.computeVertexNormals()
    add(draft.translate(0, -freeboard - 2.3, 0), black, 'linghangzhe-underwater-hull')
    const pontoons: THREE.BufferGeometry[] = []
    const thrusters: THREE.BufferGeometry[] = []
    for (const [sx, sz] of CORNERS) {
      const float = new THREE.Shape()
      float.moveTo(-2.8, -6.8)
      float.lineTo(0.15, -7.2)
      float.lineTo(2.31, -5.3)
      float.lineTo(2.31, 4.94)
      float.lineTo(0.08, 7.2)
      float.lineTo(-2.8, 6.8)
      float.closePath()
      const sponson = new THREE.ExtrudeGeometry(float, { depth: 4.3, bevelEnabled: false }).rotateX(-Math.PI / 2)
      if (sx < 0) sponson.rotateY(Math.PI)
      pontoons.push(sponson.translate(sx * 22.7, -5.9, sz * 63.6))
      pontoons.push(box(2.35, 0.25, 12.1, sx * 23.79, 0.065, sz * 63.6))
      const x = sx * 21.4
      const z = sz * 58
      thrusters.push(new THREE.CylinderGeometry(1.95, 1.72, 2.4, 16).translate(x, -freeboard - 4.35, z))
      thrusters.push(new THREE.TorusGeometry(1.18, 0.24, 8, 20).translate(x, -freeboard - 5.42, z))
    }
    add(mergeAll(pontoons), orange, 'linghangzhe-sponsons')
    add(mergeAll(thrusters), black, 'linghangzhe-dp2-thrusters')

    const titleMap = (label: string, background: string, fallback: number) =>
      canvasColorMap(2048, 128, fallback, (ctx, w, h) => {
        ctx.fillStyle = background
        ctx.fillRect(0, 0, w, h)
        ctx.fillStyle = '#f3f6f5'
        ctx.font = `800 100px ${FONT}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, w / 2, h / 2 + 3)
      })
    const institute = new THREE.MeshStandardMaterial({
      map: titleMap('中国运载火箭技术研究院', '#173a55', 0x173a55), roughness: 0.71, metalness: 0.13,
    })
    const nameplate = new THREE.MeshStandardMaterial({
      map: canvasColorMap(512, 128, 0x214d6d, (ctx, w, h) => {
        ctx.fillStyle = '#214d6d'
        ctx.fillRect(0, 0, w, h)
        ctx.fillStyle = '#f3f6f5'
        ctx.font = `800 92px ${FONT}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText('领航者', w / 2, h / 2 + 3)
      }),
      roughness: 0.62,
    })
    for (const sx of [-1, 1]) {
      const title = add(new THREE.PlaneGeometry(48, 3), institute, 'linghangzhe-institute')
      title.rotation.y = sx * Math.PI / 2
      title.position.set(sx * (halfW + 0.02), -2.6, 0)
      const name = add(new THREE.PlaneGeometry(12, 3), nameplate, 'linghangzhe-nameplate')
      name.rotation.y = sx * Math.PI / 2
      name.position.set(sx * 18.02, 2.61, 52)
    }

    const bowMap = canvasColorMap(1024, 1024, 0x9fa9ac, (ctx, w, h) => {
      ctx.fillStyle = '#9fa9ac'
      ctx.fillRect(0, 0, w, h)
      ctx.strokeStyle = '#444c50'
      ctx.lineWidth = 2
      for (let a = 0; a < w; a += w / 8) {
        ctx.beginPath()
        ctx.moveTo(a, 0)
        ctx.lineTo(a, h)
        ctx.stroke()
      }
      ctx.strokeStyle = '#efe5b3'
      ctx.lineWidth = 9
      ctx.beginPath()
      ctx.arc(w / 2, h * 0.52, 230, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = '#f0f0df'
      ctx.font = '800 225px Arial, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('H', w / 2, h * 0.60)
      for (const x of [31, w - 38]) {
        ctx.fillStyle = '#d4a830'
        ctx.fillRect(x, 35, 9, h - 70)
        for (let y = 58; y < h - 65; y += 38) ctx.fillRect(x - 10, y, 28, 8)
      }
    })
    const bow = add(new THREE.PlaneGeometry(deckWidth - 0.05, end - 0.04),
      new THREE.MeshStandardMaterial({ map: bowMap, roughness: 0.77 }), 'linghangzhe-bow-deck')
    bow.rotation.x = -Math.PI / 2
    bow.position.set(0, 0.012, -INNER - end / 2)

    add(mergeAll([
      box(36, 4.2, 25, 0, 2.1, 52),
      box(29, 3.5, 17.6, 0, 6.06, 54),
      box(22, 3.07, 11.3, 0, 9.4, 53.5),
      box(22.7, 0.34, 12, 0, 11.1, 53.5),
      box(15, 0.55, 5.1, 0, 11.49, 56.1),
    ]), white, 'linghangzhe-bridge')
    add(mergeAll([box(36.03, 1.05, 25.03, 0, 3.88, 52), box(29.05, 0.34, 17.65, 0, 7.10, 54)]), red, 'linghangzhe-bridge-belt')
    const windows: THREE.BufferGeometry[] = []
    for (const sign of [-1, 1]) {
      for (let i = -5; i <= 5; i++) windows.push(box(1.54, 1.38, 0.06, i * 1.91, 9.41, 53.5 + sign * 5.66))
      for (let i = -2; i <= 2; i++) windows.push(box(0.06, 1.38, 1.62, sign * 11.01, 9.41, 53.5 + i * 2.05))
      for (let i = -6; i <= 6; i++) windows.push(box(0.06, 0.92, 0.74, sign * 18.01, 1.9, 52 + i * 1.7))
    }
    add(mergeAll(windows), glass, 'linghangzhe-bridge-windows')
    add(mergeAll([
      latticeTowerGeometry({ width: 2.7, depth: 2.2, height: 9.5, taper: 0.39, bayHeight: 2, columnSize: 0.21, braceSize: 0.105 }).translate(0, 11.7, 54.5),
      box(6.7, 0.29, 0.64, 0, 20.9, 54.5),
      box(3.7, 0.14, 0.35, 0, 21.55, 54.5).rotateY(0.16),
    ]), armor, 'linghangzhe-radar-mast')
    add(mergeAll([-1, 1].map(s => new THREE.SphereGeometry(1.34, 20, 12).translate(s * 6.4, 12.91, 56.7))),
      white, 'linghangzhe-satcom-domes')
    add(mergeAll([-1, 1].map(s => new THREE.CapsuleGeometry(0.92, 4.5, 6, 12).rotateX(Math.PI / 2)
      .scale(1, 0.73, 1).translate(s * 17.7, 5.55, 56))), orange, 'linghangzhe-lifeboats')

    const rail: THREE.BufferGeometry[] = []
    const bollards: THREE.BufferGeometry[] = []
    for (const sx of [-1, 1]) {
      const x = sx * 24.3
      for (const [a, b] of [[-70, -29], [29, 70]] as const) {
        for (const y of [0.63, 1.18]) rail.push(pipeGeometry(new THREE.Vector3(x, y, a), new THREE.Vector3(x, y, b), 0.053))
        for (let z = a; z <= b; z += 2.6) rail.push(box(0.13, 1.19, 0.13, x, 0.59, z))
      }
      for (const z of [-68, -44, 43, 68]) {
        bollards.push(box(0.92, 0.11, 1.19, sx * 22.17, 0.055, z))
        for (const dz of [-0.34, 0.34]) {
          bollards.push(new THREE.CylinderGeometry(0.16, 0.18, 0.48, 12).translate(sx * 22.17, 0.31, z + dz))
          bollards.push(new THREE.CylinderGeometry(0.22, 0.22, 0.095, 12).translate(sx * 22.17, 0.57, z + dz))
        }
      }
    }
    for (const z of [-70, 70]) {
      rail.push(box(48.6, 0.075, 0.075, 0, 1.19, z), box(48.6, 0.06, 0.06, 0, 0.63, z))
      for (let x = -23; x < 24; x += 2.6) rail.push(box(0.11, 1.19, 0.11, x, 0.59, z))
    }
    add(mergeAll(rail), white, 'linghangzhe-deck-rails')
    add(mergeAll(bollards), armor, 'linghangzhe-bollards')
    add(new THREE.SphereGeometry(0.3, 12, 8), beacon, 'linghangzhe-port-light').position.set(-18.6, 4.2, 43)
    add(new THREE.SphereGeometry(0.3, 12, 8), starboard, 'linghangzhe-starboard-light').position.set(18.6, 4.2, 43)

    const column = latticeTowerGeometry({ width: pillarSize, depth: pillarSize, height: gantryHeight,
      bayHeight: 6, columnSize: 0.56, braceSize: 0.27, platformEvery: 2, platformThickness: 0.19 })
    const ring: THREE.BufferGeometry[] = []
    const stays: THREE.BufferGeometry[] = []
    const guides: THREE.BufferGeometry[] = []
    const ladders: THREE.BufferGeometry[] = []
    const bases: THREE.BufferGeometry[] = []
    const armorPanels: THREE.BufferGeometry[] = []
    for (const s of [-1, 1]) {
      const y = gantryHeight - pillarSize * 0.5
      ring.push(box(2 * OUTER, pillarSize, pillarSize, 0, y, s * COLUMN))
      ring.push(box(pillarSize, pillarSize, innerSpan, s * COLUMN, y, 0))
      for (const x of [-18, -12, -6, 0, 6, 12, 18]) {
        armorPanels.push(box(5.7, 3.9, 0.19, x, y, s * (OUTER + 0.07)))
        armorPanels.push(box(0.19, 3.9, 5.7, s * (OUTER + 0.07), y, x))
      }
      for (const t of [-1, 1]) {
        stays.push(pipeGeometry(new THREE.Vector3(t * COLUMN, 5.0, s * COLUMN), new THREE.Vector3(-t * COLUMN, 61, s * COLUMN), 0.115))
        stays.push(pipeGeometry(new THREE.Vector3(s * COLUMN, 5.0, t * COLUMN), new THREE.Vector3(s * COLUMN, 61, -t * COLUMN), 0.115))
      }
    }
    const pivots: THREE.BufferGeometry[] = []
    const topLights: THREE.BufferGeometry[] = []
    for (const [sx, sz] of CORNERS) {
      const x = sx * COLUMN
      const z = sz * COLUMN
      add(column, blue, 'linghangzhe-pillar').position.set(x, 0, z)
      bases.push(box(6, 0.82, 6.4, sx * 23.35, 0.41, z))
      bases.push(box(2.15, 1.8, 5.3, sx * 22.4, 0.9, z))
      topLights.push(new THREE.SphereGeometry(0.27, 12, 8).translate(x, gantryHeight + 0.36, z))
      pivots.push(pipeGeometry(new THREE.Vector3(x, gantryHeight, z), new THREE.Vector3(x, gantryHeight + 2.1, z), 0.082))
      for (const offset of [0, pillarSize - 0.56]) {
        guides.push(box(0.22, 38, 0.18, sx * (GUIDE + 0.22), 41, sz * (GUIDE + 0.28 + offset)))
      }
      for (const y of [37.6, 60.5]) {
        guides.push(box(1.8, 0.45, 1.38, sx * (GUIDE + 0.36), y, sz * (GUIDE + 0.38)))
        pivots.push(new THREE.CylinderGeometry(0.46, 0.46, 0.32, 16).rotateX(Math.PI / 2).translate(sx * GUIDE, y, sz * GUIDE))
      }
      for (const dx of [-0.37, 0.37]) ladders.push(box(0.105, 62, 0.105, x + dx, 31.5, sz * (OUTER + 0.13)))
      for (let y = 1; y < 62.5; y += 0.46) ladders.push(box(0.80, 0.075, 0.09, x, y, sz * (OUTER + 0.13)))
    }
    add(mergeAll(ring), blue, 'linghangzhe-gantry-ring')
    add(mergeAll(armorPanels), armor, 'linghangzhe-ring-heat-shields')
    for (const s of [-1, 1]) {
      bases.push(box(1.45, 0.40, 2 * COLUMN, s * 23.67, 0.2, 0))
      bases.push(box(innerSpan, 0.40, 1.45, 0, 0.2, s * 23.67))
    }
    add(mergeAll(bases), armor, 'linghangzhe-gantry-shoes')
    add(mergeAll(stays), blue, 'linghangzhe-gantry-stays')
    add(mergeAll(guides), armor, 'linghangzhe-carriage-guides')
    add(mergeAll(ladders), chrome, 'linghangzhe-pillar-ladders')
    add(mergeAll(pivots), chrome, 'linghangzhe-sheaves-and-antennas')
    add(mergeAll(topLights), beacon, 'linghangzhe-gantry-lights')

    const clamp = new THREE.TorusGeometry(4.65, 0.51, 12, 44, Math.PI * 1.55).rotateX(Math.PI / 2)
    const clampGroup = new THREE.Group()
    clampGroup.name = 'linghangzhe-transfer-clamp'
    clampGroup.position.set(COLUMN - 6.8, 40.1, -COLUMN + 2.5)
    g.add(clampGroup)
    add(clamp, armor, 'linghangzhe-transfer-jaw', clampGroup).rotation.y = -0.86
    add(mergeAll([box(6.8, 0.86, 1.1, 3.4, 0, -1.8), box(1.7, 3.6, 3.5, 6.05, 0, -1.85)]),
      blue, 'linghangzhe-transfer-sled', clampGroup)

    for (const s of [-1, 1]) {
      const p = new THREE.Vector3(s * 19.5, 59.8, 24)
      add(box(1.4, 0.58, 0.48, p.x, p.y, p.z), workLamp)
      addFloodlight(g, p, new THREE.Vector3(s * 4, 35, -1), 58_000, Math.PI / 5)
    }

    const nodeHardware = mergeAll([
      box(0.78, 0.3, 0.62, 0, 0, 0),
      ...[-1, 1].flatMap(sign => [
        new THREE.TorusGeometry(0.23, 0.065, 8, 16).rotateY(Math.PI / 2).translate(sign * 0.36, 0, 0),
        new THREE.TorusGeometry(0.23, 0.065, 8, 16).translate(0, 0, sign * 0.36),
      ]),
    ])
    const drum = new THREE.CylinderGeometry(0.53, 0.53, 0.42, 18).rotateX(Math.PI / 2)
    const pin = new THREE.CylinderGeometry(0.21, 0.21, 1, 16)
    for (const [sx, sz] of CORNERS) {
      const carriage = new THREE.Group()
      carriage.name = 'net-carriage'
      carriage.position.set(sx * GUIDE, netPlaneHeight, sz * GUIDE)
      g.add(carriage)
      add(mergeAll([
        box(3.9, 1.21, 1.54, sx * 1.72, 0, sz * 0.87),
        box(1.52, 1.21, 3.55, sx * 0.91, 0, sz * 1.95),
        box(1.25, 2.35, 1.52, sx * 1.61, -1.2, sz * 1.25),
      ]), yellow, 'net-carriage-chassis', carriage)
      add(drum, chrome, 'net-carriage-sheave', carriage).position.set(sx * 0.2, 0, sz * 0.12)
      const piston = add(pin, chrome, 'net-carriage-piston')
      piston.position.set(sx * (GUIDE + 1.6), 0, sz * (GUIDE + 1.25))
      add(new THREE.CylinderGeometry(0.36, 0.36, 4, 16), black, 'net-carriage-cylinder')
        .position.set(piston.position.x, 39.6, piston.position.z)
      this.pistons.push(piston)
      this.carriages.push(carriage)
      this.nodes.push(add(nodeHardware, chrome, 'net-crossing'))
    }
    for (const rope of this.ropes) add(rope.geometry, this.ropeSteel, 'net-main-rope')
    const auxGeometry = new THREE.CylinderGeometry(0.075, 0.075, 1, 8, 1, true)
    this.auxiliary = new THREE.InstancedMesh(auxGeometry, chrome, 8)
    this.auxiliary.name = 'net-auxiliary-ropes'
    this.auxiliary.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.auxiliary.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 49, 0), Math.hypot(OUTER, OUTER, 20))
    this.geometries.add(auxGeometry)
    this.materials.add(chrome)
    g.add(this.auxiliary)
    this.update(null)
  }

  update(mechanism: NetCatchMechanismState | null): void {
    const halfOpening = netBoxSizeFor(mechanism?.cinchRatio ?? 0) / 2
    const centerX = mechanism?.netCenterOffset.x ?? 0
    const centerZ = -(mechanism?.netCenterOffset.y ?? 0)
    const hookY = netPlaneHeight - (mechanism?.hookDrop ?? 0)
    const carriageY = netPlaneHeight - (mechanism?.carriageDrop ?? 0)
    for (let i = 0; i < CORNERS.length; i++) {
      const corner = CORNERS[i]!
      const node = this.nodes[i]!.position.set(centerX + corner[0] * halfOpening, hookY, centerZ + corner[1] * halfOpening)
      const carriage = this.carriages[i]!.position
      carriage.y = carriageY

      // 活塞与动滑车同轴；杆身始终从固定筒口伸到滑车底部。
      const piston = this.pistons[i]!
      const bottom = 41.2
      const top = carriageY - 0.85
      piston.position.y = (bottom + top) * 0.5
      piston.scale.y = Math.max(0.1, top - bottom)

      for (let j = 0; j < 2; j++) {
        const guide = this.guidePoint.set(carriage.x, j === 0 ? 37.6 : 60.5, carriage.z)
        this.segmentDirection.subVectors(guide, node)
        this.segmentScale.set(1, this.segmentDirection.length(), 1)
        this.segmentRotation.setFromUnitVectors(UP, this.segmentDirection.normalize())
        this.segmentPosition.copy(node).lerp(guide, 0.5)
        this.segmentMatrix.compose(this.segmentPosition, this.segmentRotation, this.segmentScale)
        this.auxiliary.setMatrixAt(i * 2 + j, this.segmentMatrix)
      }
    }
    for (let i = 0; i < ROPE_PATHS.length; i++) {
      const path = ROPE_PATHS[i]!
      this.ropes[i]!.update(
        this.carriages[path[0]]!.position, this.nodes[path[1]]!.position,
        this.nodes[path[2]]!.position, this.carriages[path[3]]!.position,
      )
    }
    this.auxiliary.instanceMatrix.needsUpdate = true
    this.ropeSteel.emissiveIntensity = 0.075 + 0.12 * THREE.MathUtils.clamp(mechanism?.tensionRatio ?? 0, 0, 1.5)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.auxiliary.dispose()
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    for (const texture of this.textures) texture.dispose()
  }
}
