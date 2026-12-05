import * as THREE from 'three'
import { NET_GANTRY, netBoxSizeFor } from '@/core/netGeometry'
import type { NetCatchMechanismState } from '@/types'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import { beamGeometry, latticeTowerGeometry, mergeAll, pipeGeometry } from './structureGeometry'
import { canvasColorMap, hash2 } from './textures'

const { deckWidth, hullWidth, deckLength, freeboard, gantryHeight, innerSpan, pillarSize, netPlaneHeight, mainRopeRadius } = NET_GANTRY
const INNER = innerSpan / 2
const COLUMN = INNER + pillarSize / 2
const OUTER = INNER + pillarSize
const GUIDE = INNER - 0.35
const CARRIAGE_LIMIT = GUIDE - 2
const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const
const ROPE_SIDES = 12
const UP = new THREE.Vector3(0, 1, 0)
const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z)
}

/** 四个截面依次通过索端滑车、两个井字承力交点和对侧滑车。节点截面法线沿两侧切线的角平分线。 */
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
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, netPlaneHeight - 5, 0), Math.hypot(OUTER, OUTER, 24))
  }

  update(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): void {
    const points = this.sectionPoints
    points[0] = a
    points[1] = b
    points[2] = c
    points[3] = d
    for (let ring = 0; ring < 4; ring++) {
      const p = points[ring]!
      this.incoming.subVectors(p, points[Math.max(0, ring - 1)]!)
      if (this.incoming.lengthSq() > 1e-10) this.incoming.normalize()
      this.outgoing.subVectors(points[Math.min(3, ring + 1)]!, p)
      if (this.outgoing.lengthSq() > 1e-10) this.outgoing.normalize()
      this.axis.addVectors(this.incoming, this.outgoing)
      if (this.axis.lengthSq() < 1e-10) this.axis.subVectors(d, a)
      this.axis.normalize()
      this.across.crossVectors(this.axis, UP)
      if (this.across.lengthSq() < 1e-10) this.across.set(1, 0, 0)
      else this.across.normalize()
      this.normalUp.crossVectors(this.across, this.axis)
      for (let i = 0; i < ROPE_SIDES; i++) {
        const side = this.sides[i]!
        const n = this.normal.copy(this.across).multiplyScalar(side.x).addScaledVector(this.normalUp, side.y)
        const index = ring * ROPE_SIDES + i
        this.normals.setXYZ(index, n.x, n.y, n.z)
        this.positions.setXYZ(index, p.x + n.x * mainRopeRadius, p.y + n.y * mainRopeRadius, p.z + n.z * mainRopeRadius)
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
  private readonly ropes = Array.from({ length: 4 }, () => new MainRope())
  private readonly ropeSteel = new THREE.MeshStandardMaterial({
    color: 0xf0dcb0, metalness: 0.48, roughness: 0.36, emissive: 0xd5b781, emissiveIntensity: 0.075,
  })
  private readonly nodes: THREE.Mesh[] = []
  /** 沿四角立柱竖直导轨随液压缓冲同步下沉的四边水平滑车轨道框。 */
  private readonly railFrame = new THREE.Group()
  /** 8 个边梁水平牵引滑车：0-1 北侧(西/东), 2-3 南侧(西/东), 4-5 西侧(北/南), 6-7 东侧(北/南) */
  private readonly carriages: THREE.Group[] = []
  private readonly pistons: THREE.Mesh[] = []
  private readonly auxiliary: THREE.InstancedMesh
  private readonly segmentPosition = new THREE.Vector3()
  private readonly segmentDirection = new THREE.Vector3()
  private readonly segmentScale = new THREE.Vector3()
  private readonly segmentRotation = new THREE.Quaternion()
  private readonly segmentMatrix = new THREE.Matrix4()
  private readonly guidePoint = new THREE.Vector3()
  private readonly zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0)
  private disposed = false

  constructor(deckTopY: number) {
    this.object.name = 'target-site-complex'
    this.object.position.y = deckTopY
    const g = this.object
    const metal = (color: number, metalness = 0.32, roughness = 0.62) => new THREE.MeshStandardMaterial({ color, metalness, roughness })
    const deck = metal(0x8e9ca4)
    const hull = metal(0x163954)
    const blue = metal(0x21394b)
    const armor = metal(0x3a4f5b)
    const topDeck = metal(0x7c8a92, 0.25, 0.68)
    const black = metal(0x243137)
    const white = metal(0xe3ebec, 0.15)
    const red = metal(0xbd382d)
    const orange = metal(0xe16326)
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
    const halfHullW = hullWidth / 2
    const halfL = deckLength / 2
    const midLen = 68 // 中段龙门架外飘承重台长度
    const end = halfL - INNER
    const midEdge = halfW - INNER

    // 干舷向水线收折，船首的首柱比船尾更前倾；上缘保留原有甲板轮廓。
    const bowRake = 2.6
    const sternRake = 0.9
    const freeboardSkin = box(hullWidth, freeboard - 0.24, deckLength, 0, -(freeboard + 0.24) / 2, 0)
    const skinVertices = freeboardSkin.getAttribute('position')
    for (let i = 0; i < skinVertices.count; i++) {
      if (skinVertices.getY(i) > -freeboard / 2) continue
      const z = skinVertices.getZ(i)
      skinVertices.setX(i, Math.sign(skinVertices.getX(i)) * (halfHullW - 0.1))
      skinVertices.setZ(i, z + (z < 0 ? bowRake : -sternRake))
    }
    freeboardSkin.computeVertexNormals()

    // 主船体（型宽 38 m × 总长 144 m）+ 中段外扩支座平台（宽 50 m × 长 68 m），
    // 让 56.8 m 宽的巨型龙门架视觉上横跨并外挑于船体之上，还原实拍比例。
    add(mergeAll([
      freeboardSkin,
      box(deckWidth, freeboard - 0.24, midLen, 0, -(freeboard + 0.24) / 2, 0),
      ...[-1, 1].flatMap(sign => [
        box(midEdge, 0.24, innerSpan, sign * (INNER + midEdge / 2), -0.12, 0),
        box(hullWidth, 0.24, end, 0, -0.12, sign * (INNER + end / 2)),
        box(deckWidth, 0.24, (midLen - innerSpan) / 2, 0, -0.12, sign * (INNER + (midLen - innerSpan) / 4)),
      ]),
    ]), hull, 'linghangzhe-deck')
    add(mergeAll([
      box(hullWidth - 0.04, 0.018, end - 0.04, 0, 0.007, INNER + end / 2),
      ...[-1, 1].map(sign => box(midEdge - 0.04, 0.018, innerSpan - 0.04, sign * (INNER + midEdge / 2), 0.007, 0)),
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
      const scorch = ctx.createRadialGradient(w / 2, h / 2, 24, w / 2, h / 2, 265)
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

    const draft = new THREE.BoxGeometry(hullWidth - 0.2, 4.6, deckLength - 0.2)
    const draftVertices = draft.getAttribute('position')
    for (let i = 0; i < draftVertices.count; i++) {
      const z = draftVertices.getZ(i)
      const waterlineZ = z + (z < 0 ? bowRake - 0.1 : 0.1 - sternRake)
      if (draftVertices.getY(i) < 0) {
        draftVertices.setX(i, draftVertices.getX(i) * 0.87)
        draftVertices.setZ(i, waterlineZ * 0.90)
      } else {
        draftVertices.setZ(i, waterlineZ)
      }
    }
    draft.computeVertexNormals()
    add(draft.translate(0, -freeboard - 2.3, 0), black, 'linghangzhe-underwater-hull')

    // 四角醒目橙红浮箱（实拍侧视图：船首浮箱细长至龙门架前柱，船尾浮箱包覆龙门架后柱下方）
    const pontoons: THREE.BufferGeometry[] = []
    const thrusters: THREE.BufferGeometry[] = []
    for (const [sx, sz] of CORNERS) {
      const isBow = sz < 0
      const len = isBow ? 36 : 18
      const zCenter = isBow ? -49 : 33
      const float = new THREE.Shape()
      float.moveTo(-3.4, -len / 2)
      float.lineTo(0.8, -len / 2 - 1.2)
      float.lineTo(3.2, -len / 2 + 2.4)
      float.lineTo(3.2, len / 2 - 2.4)
      float.lineTo(0.8, len / 2 + 1.2)
      float.lineTo(-3.4, len / 2)
      float.closePath()
      const sponson = new THREE.ExtrudeGeometry(float, { depth: 4.8, bevelEnabled: false }).rotateX(-Math.PI / 2)
      if (sx < 0) sponson.rotateY(Math.PI)
      pontoons.push(sponson.translate(sx * (halfHullW + 2.6), -5.6, zCenter))
      pontoons.push(box(5.6, 0.28, len - 2.5, sx * (halfHullW + 2.8), 0.08, zCenter))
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
      map: titleMap('中国运载火箭技术研究院', '#163954', 0x163954), roughness: 0.71, metalness: 0.13,
    })
    const nameplate = new THREE.MeshStandardMaterial({
      map: canvasColorMap(768, 144, 0x163954, (ctx, w, h) => {
        ctx.fillStyle = '#163954'
        ctx.fillRect(0, 0, w, h)
        ctx.strokeStyle = '#69869b'
        ctx.lineWidth = 3
        ctx.strokeRect(5, 5, w - 10, h - 10)
        ctx.fillStyle = '#fff'
        ctx.font = `800 111px ${FONT}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        Array.from('领航者').forEach((char, i) => ctx.fillText(char, w / 2 + (i - 1) * 146, h / 2 + 2))
      }),
      roughness: 0.62,
    })
    for (const sx of [-1, 1]) {
      const title = add(new THREE.PlaneGeometry(42, 2.8), institute, 'linghangzhe-institute')
      title.rotation.y = sx * Math.PI / 2
      title.position.set(sx * (halfW + 0.04), -2.6, 0)
      const name = add(new THREE.PlaneGeometry(11.6, 2.15), nameplate, 'linghangzhe-nameplate')
      name.rotation.y = sx * Math.PI / 2
      name.position.set(sx * 13.06, 5.62, 56)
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
      ctx.arc(w / 2, h * 0.52, 225, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = '#f0f0df'
      ctx.font = '800 220px Arial, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('H', w / 2, h * 0.60)
      for (const x of [31, w - 38]) {
        ctx.fillStyle = '#d4a830'
        ctx.fillRect(x, 35, 9, h - 70)
        for (let y = 58; y < h - 65; y += 38) ctx.fillRect(x - 10, y, 28, 8)
      }
    })
    const bow = add(new THREE.PlaneGeometry(hullWidth - 0.06, end - 0.04),
      new THREE.MeshStandardMaterial({ map: bowMap, roughness: 0.77 }), 'linghangzhe-bow-deck')
    bow.rotation.x = -Math.PI / 2
    bow.position.set(0, 0.012, -INNER - end / 2)

    // 船尾舰桥上层建筑（匹配 38 m 主船体型宽，突出前方巨型龙门架的尺度差）
    add(mergeAll([
      box(32, 4.2, 24, 0, 2.1, 54),
      box(26, 3.5, 17, 0, 6.06, 56),
      box(20, 3.07, 11, 0, 9.4, 55.5),
      box(20.7, 0.34, 11.7, 0, 11.1, 55.5),
      box(14, 0.55, 5.0, 0, 11.49, 58),
    ]), white, 'linghangzhe-bridge')
    add(mergeAll([
      // 一层腰线沿外墙收边，露出吊艇架所落的屋顶。
      ...[-1, 1].flatMap(side => [
        box(0.04, 1.05, 24.04, side * 16, 3.88, 54),
        box(31.96, 1.05, 0.04, 0, 3.88, 54 + side * 12),
      ]),
      box(26.05, 0.34, 17.05, 0, 7.10, 56),
    ]), red, 'linghangzhe-bridge-belt')
    const windows: THREE.BufferGeometry[] = []
    for (const sign of [-1, 1]) {
      for (let i = -4; i <= 4; i++) windows.push(box(1.54, 1.38, 0.06, i * 1.91, 9.41, 55.5 + sign * 5.51))
      for (let i = -2; i <= 2; i++) windows.push(box(0.06, 1.38, 1.62, sign * 10.01, 9.41, 55.5 + i * 2.05))
      for (let i = -5; i <= 5; i++) windows.push(box(0.06, 0.92, 0.74, sign * 16.01, 1.9, 54 + i * 1.75))
    }
    add(mergeAll(windows), glass, 'linghangzhe-bridge-windows')
    add(mergeAll([
      latticeTowerGeometry({ width: 2.5, depth: 2.1, height: 9.5, taper: 0.39, bayHeight: 2, columnSize: 0.21, braceSize: 0.105 }).translate(0, 11.7, 56.5),
      box(6.4, 0.29, 0.64, 0, 20.9, 56.5),
      box(3.5, 0.14, 0.35, 0, 21.55, 56.5).rotateY(0.16),
    ]), armor, 'linghangzhe-radar-mast')
    add(mergeAll([-1, 1].map(s => new THREE.SphereGeometry(1.30, 20, 12).translate(s * 6.0, 12.91, 58.6))),
      white, 'linghangzhe-satcom-domes')
    const boatX = 14.8
    const boatZ = 46.5
    add(mergeAll([-1, 1].map(s => new THREE.CapsuleGeometry(0.90, 4.5, 6, 12).rotateX(Math.PI / 2)
      .scale(1, 0.73, 1).translate(s * boatX, 5.45, boatZ))), orange, 'linghangzhe-lifeboats')
    const davits: THREE.BufferGeometry[] = []
    for (const side of [-1, 1]) {
      for (const z of [boatZ - 1.9, boatZ + 1.9]) {
        const shoulder = new THREE.Vector3(side * 15.61, 5.87, z)
        davits.push(
          box(1.58, 0.18, 0.64, side * 14.84, 4.29, z),
          box(1.04, 0.44, 0.36, side * boatX, 4.58, z),
          beamGeometry(new THREE.Vector3(side * 15.47, 4.37, z), shoulder, 0.22),
          beamGeometry(shoulder, new THREE.Vector3(side * 15.27, 6.03, z), 0.18),
        )
      }
    }
    add(mergeAll(davits), armor, 'linghangzhe-lifeboat-davits')

    const bowRailEnd = -67.3
    const bulwark = new THREE.Shape([
      new THREE.Vector2(-18.52, -bowRailEnd), new THREE.Vector2(-17.2, 71.7),
      new THREE.Vector2(17.2, 71.7), new THREE.Vector2(18.52, -bowRailEnd),
      new THREE.Vector2(18.28, -bowRailEnd), new THREE.Vector2(17.02, 71.46),
      new THREE.Vector2(-17.02, 71.46), new THREE.Vector2(-18.28, -bowRailEnd),
    ])
    const rail: THREE.BufferGeometry[] = [new THREE.ExtrudeGeometry(bulwark, { depth: 1, bevelEnabled: false }).rotateX(-Math.PI / 2)]
    const bollards: THREE.BufferGeometry[] = []
    for (const sx of [-1, 1]) {
      const x = sx * (halfHullW - 0.6)
      for (const [a, b] of [[bowRailEnd, -35], [35, 70]] as const) {
        for (const y of [0.63, 1.18]) rail.push(pipeGeometry(new THREE.Vector3(x, y, a), new THREE.Vector3(x, y, b), 0.053))
        for (let z = a; z <= b; z += 2.6) rail.push(box(0.13, 1.19, 0.13, x, 0.59, z))
      }
      for (const z of [-68, -46, 45, 68]) {
        bollards.push(box(0.92, 0.11, 1.19, sx * (halfHullW - 2.3), 0.055, z))
        for (const dz of [-0.34, 0.34]) {
          bollards.push(new THREE.CylinderGeometry(0.16, 0.18, 0.48, 12).translate(sx * (halfHullW - 2.3), 0.31, z + dz))
          bollards.push(new THREE.CylinderGeometry(0.22, 0.22, 0.095, 12).translate(sx * (halfHullW - 2.3), 0.57, z + dz))
        }
      }
    }
    rail.push(box(hullWidth - 1.2, 0.075, 0.075, 0, 1.19, 70), box(hullWidth - 1.2, 0.06, 0.06, 0, 0.63, 70))
    for (let x = -(halfHullW - 1.5); x <= halfHullW - 1.5; x += 2.6) rail.push(box(0.11, 1.19, 0.11, x, 0.59, 70))
    add(mergeAll(rail), white, 'linghangzhe-deck-rails')
    add(mergeAll(bollards), armor, 'linghangzhe-bollards')
    add(new THREE.SphereGeometry(0.3, 12, 8), beacon, 'linghangzhe-port-light').position.set(-16.6, 4.2, 43)
    add(new THREE.SphereGeometry(0.3, 12, 8), starboard, 'linghangzhe-starboard-light').position.set(16.6, 4.2, 43)

    // 巨型龙门架（高 70 m，内净空 46 m × 46 m，外廓 56.8 m × 56.8 m，底部外延底座纵跨 68 m）
    // 四角立柱止于顶部环梁底面（gantryHeight - pillarSize），避免与环梁在四角共面导致 Z-fighting 闪烁。
    const columnHeight = gantryHeight - pillarSize
    const column = latticeTowerGeometry({ width: pillarSize, depth: pillarSize, height: columnHeight + 0.17,
      bayHeight: 6.4, columnSize: 0.68, braceSize: 0.33, platformEvery: 2, platformThickness: 0.22 })
    const ring: THREE.BufferGeometry[] = []
    const topWalkways: THREE.BufferGeometry[] = []
    const stays: THREE.BufferGeometry[] = []
    const guides: THREE.BufferGeometry[] = []
    const railBeams: THREE.BufferGeometry[] = []
    const ladders: THREE.BufferGeometry[] = []
    const bases: THREE.BufferGeometry[] = []
    const armorPanels: THREE.BufferGeometry[] = []
    const lowerFrame: THREE.BufferGeometry[] = []

    const walkwayH = 0.24
    const ringH = pillarSize - walkwayH
    const ringY = columnHeight + ringH * 0.5
    const walkwayY = gantryHeight - walkwayH * 0.5
    for (const s of [-1, 1]) {
      // 厚重回字形顶部主环梁（顶面止于 gantryHeight - walkwayH）+ 独立贴合于其上的浅灰检修走道面（消除顶面共面闪烁）
      ring.push(box(2 * OUTER, ringH, pillarSize, 0, ringY, s * COLUMN))
      ring.push(box(pillarSize, ringH, innerSpan, s * COLUMN, ringY, 0))
      topWalkways.push(box(2 * OUTER - 0.3, walkwayH, pillarSize - 0.3, 0, walkwayY, s * COLUMN))
      topWalkways.push(box(pillarSize - 0.3, walkwayH, innerSpan + 0.28, s * COLUMN, walkwayY, 0))
      // 四边水平滑车轨道梁（装在可随缓冲同步升降的 railFrame 上，南北与东西梁端点错开避免角部共面闪烁）
      railBeams.push(box(innerSpan + 0.94, 0.72, 0.58, 0, 0, s * (INNER + 0.18)))
      railBeams.push(box(0.58, 0.72, innerSpan - 0.22, s * (INNER + 0.18), 0, 0))
      // 顶部环梁外护板
      for (const x of [-21, -14, -7, 0, 7, 14, 21]) {
        armorPanels.push(box(6.4, ringH - 0.8, 0.22, x, ringY, s * (OUTER + 0.08)))
        armorPanels.push(box(0.22, ringH - 0.8, 6.4, s * (OUTER + 0.08), ringY, x))
      }
      // 实拍侧视图特征：底部 0 ~ 8.8 m 高的重型下层钢构围框，跨接在四角立柱之间避免四角共面闪烁
      lowerFrame.push(box(innerSpan, 1.35, 3.6, 0, 8.2, s * COLUMN))
      lowerFrame.push(box(3.6, 1.35, innerSpan, s * COLUMN, 8.2, 0))
      lowerFrame.push(box(innerSpan, 1.1, 3.6, 0, 1.2, s * COLUMN))
      lowerFrame.push(box(3.6, 1.1, innerSpan, s * COLUMN, 1.2, 0))
      for (let k = -21; k <= 21; k += 7) {
        lowerFrame.push(box(0.7, 7.6, 0.9, k, 4.6, s * (INNER + 1.0)))
        lowerFrame.push(box(0.9, 7.6, 0.7, s * (INNER + 1.0), 4.6, k))
        if (k < 21) {
          lowerFrame.push(pipeGeometry(new THREE.Vector3(k, 1.4, s * (INNER + 1.0)), new THREE.Vector3(k + 7, 8.0, s * (INNER + 1.0)), 0.19))
          lowerFrame.push(pipeGeometry(new THREE.Vector3(s * (INNER + 1.0), 1.4, k), new THREE.Vector3(s * (INNER + 1.0), 8.0, k + 7), 0.19))
        }
      }
      // 四面外侧大交叉稳定拉索
      for (const t of [-1, 1]) {
        stays.push(pipeGeometry(new THREE.Vector3(t * COLUMN, 8.5, s * COLUMN), new THREE.Vector3(-t * COLUMN, gantryHeight - 6, s * COLUMN), 0.135))
        stays.push(pipeGeometry(new THREE.Vector3(s * COLUMN, 8.5, t * COLUMN), new THREE.Vector3(s * COLUMN, gantryHeight - 6, -t * COLUMN), 0.135))
      }
    }
    const pivots: THREE.BufferGeometry[] = []
    const topLights: THREE.BufferGeometry[] = []
    for (const [sx, sz] of CORNERS) {
      const x = sx * COLUMN
      const z = sz * COLUMN
      add(column, blue, 'linghangzhe-pillar').position.set(x, 0, z)
      // 柱脚重型底座与纵向外延斜撑（还原底部 54m × 70m 外廓）
      bases.push(box(7.2, 1.1, 7.6, sx * (COLUMN - 0.6), 0.55, z))
      bases.push(pipeGeometry(new THREE.Vector3(x, 12.5, z), new THREE.Vector3(x, 0.8, sz * (OUTER + 5.8)), 0.42))
      bases.push(box(3.4, 1.4, 5.8, x, 0.7, sz * (OUTER + 3.0)))
      topLights.push(new THREE.SphereGeometry(0.32, 12, 8).translate(x, gantryHeight + 0.42, z))
      pivots.push(pipeGeometry(new THREE.Vector3(x, gantryHeight, z), new THREE.Vector3(x, gantryHeight + 2.5, z), 0.09))
      // 四角立柱液压缓冲导轨与上下导向滑轮
      for (const offset of [0, pillarSize - 0.65]) {
        guides.push(box(0.24, 38, 0.20, sx * (GUIDE + 0.25), 45, sz * (GUIDE + 0.30 + offset)))
      }
      for (const y of [42.0, 63.5]) {
        guides.push(box(1.9, 0.48, 1.45, sx * (GUIDE + 0.40), y, sz * (GUIDE + 0.40)))
        pivots.push(new THREE.CylinderGeometry(0.50, 0.50, 0.34, 16).rotateX(Math.PI / 2).translate(sx * GUIDE, y, sz * GUIDE))
      }
      for (const dx of [-0.38, 0.38]) ladders.push(box(0.11, 66, 0.11, x + dx, 33.5, sz * (OUTER + 0.15)))
      for (let y = 1; y < 66.5; y += 0.48) ladders.push(box(0.82, 0.08, 0.09, x, y, sz * (OUTER + 0.15)))
    }
    add(mergeAll(ring), blue, 'linghangzhe-gantry-ring')
    add(mergeAll(topWalkways), topDeck, 'linghangzhe-gantry-top-deck')
    add(mergeAll(lowerFrame), blue, 'linghangzhe-lower-frame')
    add(mergeAll(armorPanels), armor, 'linghangzhe-ring-heat-shields')
    add(mergeAll(bases), armor, 'linghangzhe-gantry-shoes')
    add(mergeAll(stays), blue, 'linghangzhe-gantry-stays')
    add(mergeAll(guides), armor, 'linghangzhe-carriage-guides')
    this.railFrame.name = 'linghangzhe-rail-frame'
    this.railFrame.position.y = netPlaneHeight
    g.add(this.railFrame)
    add(mergeAll(railBeams), armor, 'linghangzhe-horizontal-rails', this.railFrame)
    add(mergeAll(ladders), chrome, 'linghangzhe-pillar-ladders')
    add(mergeAll(pivots), chrome, 'linghangzhe-sheaves-and-antennas')
    add(mergeAll(topLights), beacon, 'linghangzhe-gantry-lights')

    // 实拍俯视图右上角：单柱 C 形抱夹转运装置
    const clamp = new THREE.TorusGeometry(4.8, 0.54, 12, 44, Math.PI * 1.55).rotateX(Math.PI / 2)
    const clampGroup = new THREE.Group()
    clampGroup.name = 'linghangzhe-transfer-clamp'
    clampGroup.position.set(COLUMN - 7.0, 42.5, -COLUMN + 2.8)
    g.add(clampGroup)
    add(clamp, armor, 'linghangzhe-transfer-jaw', clampGroup).rotation.y = -0.86
    add(mergeAll([box(7.0, 0.90, 1.15, 3.5, 0, -1.8), box(1.8, 3.8, 3.6, 6.2, 0, -1.85)]),
      blue, 'linghangzhe-transfer-sled', clampGroup)

    for (const s of [-1, 1]) {
      const p = new THREE.Vector3(s * 20.5, 63.6, 25)
      add(box(1.5, 0.62, 0.50, p.x, p.y, p.z), workLamp)
      addFloodlight(g, p, new THREE.Vector3(s * 4, 38, -1), 62_000, Math.PI / 5)
    }

    // 4 个井字交点金属节点 + 4 套角柱缓冲活塞
    const nodeHardware = new THREE.CylinderGeometry(0.28, 0.28, 0.32, 16)
    const pin = new THREE.CylinderGeometry(0.22, 0.22, 1, 16)
    for (const [sx, sz] of CORNERS) {
      const piston = add(pin, chrome, 'net-carriage-piston')
      piston.position.set(sx * (GUIDE + 1.6), 0, sz * (GUIDE + 1.25))
      add(new THREE.CylinderGeometry(0.38, 0.38, 4.4, 16), black, 'net-carriage-cylinder')
        .position.set(piston.position.x, 44.0, piston.position.z)
      add(box(1.68, 0.65, 1.05, sx * (INNER + 0.55), -0.525, sz * (INNER + 0.58)),
        armor, 'net-carriage-piston-shoe', this.railFrame)
      this.pistons.push(piston)
      this.nodes.push(add(nodeHardware, chrome, 'net-crossing'))
    }

    // 8 个沿四边水平轨道滑动的牵引滑车（初始靠边收纳，使中央完全清空；收紧时沿四边向中心平移构成标准井字）
    const carriageChassisX = mergeAll([
      box(2.1, 1.35, 1.65, 0, 0, 0),
      box(1.1, 2.0, 1.2, 0, -1.0, 0),
    ])
    const carriageChassisZ = mergeAll([
      box(1.65, 1.35, 2.1, 0, 0, 0),
      box(1.2, 2.0, 1.1, 0, -1.0, 0),
    ])
    const drum = new THREE.CylinderGeometry(0.55, 0.55, 0.44, 18).rotateX(Math.PI / 2)
    for (let i = 0; i < 8; i++) {
      const carriage = new THREE.Group()
      carriage.name = 'net-carriage'
      g.add(carriage)
      const alongX = i < 4 // 0-3 位于南北边梁沿 X 滑动；4-7 位于东西边梁沿 Z 滑动
      add(alongX ? carriageChassisX : carriageChassisZ, yellow, 'net-carriage-chassis', carriage)
      const sheave = add(drum, chrome, 'net-carriage-sheave', carriage)
      if (!alongX) sheave.rotation.y = Math.PI / 2
      this.carriages.push(carriage)
    }

    for (const rope of this.ropes) add(rope.geometry, this.ropeSteel, 'net-main-rope')
    const auxGeometry = new THREE.CylinderGeometry(0.08, 0.08, 1, 8, 1, true)
    this.auxiliary = new THREE.InstancedMesh(auxGeometry, chrome, 8)
    this.auxiliary.name = 'net-auxiliary-ropes'
    this.auxiliary.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.auxiliary.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 52, 0), Math.hypot(OUTER, OUTER, 24))
    this.geometries.add(auxGeometry)
    this.materials.add(chrome)
    g.add(this.auxiliary)
    this.update(null)
  }

  update(mechanism: NetCatchMechanismState | null): void {
    const cinchRatio = mechanism?.cinchRatio ?? 0
    const halfOpening = netBoxSizeFor(cinchRatio) / 2
    // 未收紧时四根绳索严格贴靠龙门架四周边缘，中央完全敞开无遮挡；收紧过程同步对准火箭偏心位置。
    const centerWeight = THREE.MathUtils.smoothstep(cinchRatio, 0, 0.35)
    const centerX = (mechanism?.netCenterOffset.x ?? 0) * centerWeight
    const centerZ = -(mechanism?.netCenterOffset.y ?? 0) * centerWeight
    const hookY = mechanism?.netHeight ?? netPlaneHeight
    const carriageY = netPlaneHeight - (mechanism?.carriageDrop ?? 0)

    const xWest = THREE.MathUtils.clamp(centerX - halfOpening, -GUIDE, GUIDE)
    const xEast = THREE.MathUtils.clamp(centerX + halfOpening, -GUIDE, GUIDE)
    const zNorth = THREE.MathUtils.clamp(centerZ - halfOpening, -GUIDE, GUIDE)
    const zSouth = THREE.MathUtils.clamp(centerZ + halfOpening, -GUIDE, GUIDE)

    // 4 个井字交点：0 西北, 1 东北, 2 西南, 3 东南
    const nodeCoords: readonly [number, number][] = [
      [xWest, zNorth], [xEast, zNorth], [xWest, zSouth], [xEast, zSouth],
    ]
    for (let i = 0; i < CORNERS.length; i++) {
      const [nx, nz] = nodeCoords[i]!
      const node = this.nodes[i]!.position.set(nx, hookY, nz)
      const piston = this.pistons[i]!
      const bottom = 45.6
      const top = carriageY - 0.85
      piston.position.y = (bottom + top) * 0.5
      piston.scale.y = Math.max(0.1, top - bottom)

      // 8 根边角稳固斜拉索：空网待命时收拢隐藏于角柱滑轮内，收紧开始后随交点张开。
      const [sx, sz] = CORNERS[i]!
      for (let j = 0; j < 2; j++) {
        if (cinchRatio <= 0.02) {
          this.auxiliary.setMatrixAt(i * 2 + j, this.zeroMatrix)
          continue
        }
        const guide = this.guidePoint.set(sx * GUIDE, j === 0 ? 42.0 : 63.5, sz * GUIDE)
        this.segmentDirection.subVectors(guide, node)
        this.segmentScale.set(1, this.segmentDirection.length(), 1)
        this.segmentRotation.setFromUnitVectors(UP, this.segmentDirection.normalize())
        this.segmentPosition.copy(node).lerp(guide, 0.5)
        this.segmentMatrix.compose(this.segmentPosition, this.segmentRotation, this.segmentScale)
        this.auxiliary.setMatrixAt(i * 2 + j, this.segmentMatrix)
      }
    }

    // 滑车在角部限位前停住，避免空网时两条垂直轨道的滑车在角上相撞。
    this.railFrame.position.y = carriageY
    for (let i = 0; i < this.carriages.length; i++) {
      const alongX = i < 4
      const crossing = nodeCoords[alongX ? i : (i % 2) * 2]!
      const slide = THREE.MathUtils.clamp(crossing[alongX ? 0 : 1], -CARRIAGE_LIMIT, CARRIAGE_LIMIT)
      const edge = i % 4 < 2 ? -GUIDE : GUIDE
      this.carriages[i]!.position.set(alongX ? slide : edge, carriageY, alongX ? edge : slide)
    }

    // 4 根主拦阻索：2 根南北向 + 2 根东西向，平行从四边向中央收紧成标准“井”字
    this.ropes[0]!.update(this.carriages[0]!.position, this.nodes[0]!.position, this.nodes[2]!.position, this.carriages[2]!.position)
    this.ropes[1]!.update(this.carriages[1]!.position, this.nodes[1]!.position, this.nodes[3]!.position, this.carriages[3]!.position)
    this.ropes[2]!.update(this.carriages[4]!.position, this.nodes[0]!.position, this.nodes[1]!.position, this.carriages[6]!.position)
    this.ropes[3]!.update(this.carriages[5]!.position, this.nodes[2]!.position, this.nodes[3]!.position, this.carriages[7]!.position)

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
