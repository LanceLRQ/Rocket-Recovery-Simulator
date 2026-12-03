/**
 * RTLS 着陆区 LZ-1（docs/12 §4 S5）：混凝土圆形着陆坪 + 通用着陆标线 + 场坪、
 * 照明塔、进场道路、控制室、设备棚、围栏、风向袋。标线是通用的同心圆 + 中心靶
 * + 方位刻度，不复制任何品牌图案。
 *
 * 所有网格底面都不低于触地平面 `groundY`（world.test 的不变量）；坪面比触地平面
 * 高 10 cm——对数深度缓冲在着色器里写 `gl_FragDepth`，polygonOffset 对它无效，
 * 只能靠真实高度差避开与陆地色块的 z-fighting。脚垫厚 15 cm，仍露在坪面之上。
 */

import * as THREE from 'three'
import { RECOVERY_GEOMETRY } from '@/core/constants'
import type { TrackResource } from './launchComplex'
import { beamGeometry, mergeAll, pipeGeometry, worldScaledBoxGeometry } from './structureGeometry'
import { concreteTextures, corrugatedTextures, landingPadConcreteTextures, paintSurfaceMap, scorchDecalTexture, type SurfaceTextures } from './textures'
import { addFloodlight, nightLampMaterial } from './siteLighting'

const PAD_RADIUS = RECOVERY_GEOMETRY.padRadiusM
const PAD_TOP = 0.1
const APRON_TOP = 0.06
const MARKING_THICKNESS = 0.02
export const LANDSPACE_APRON_WIDTH_M = 5
export const LANDSPACE_APRON_DROP_M = 0.025

function texturesOf(t: SurfaceTextures): THREE.Texture[] {
  return [t.map, t.roughnessMap, ...(t.normalMap ? [t.normalMap] : [])]
}

/**
 * 建 LZ-1，返回名为 `target-site-complex` 的组。`groundY` 是触地平面（场景原点处
 * "仿真视为地面"的高度，E56：RTLS 下是 −站点海拔）。
 */
export function buildLandingZone(groundY: number, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'target-site-complex'

  const padTex = concreteTextures({ slabs: 4, stains: 0.45, seed: 13 })
  const apronTex = concreteTextures({ baseColor: 0x8b8a84, slabs: 2, stains: 0.7, seed: 17 })
  const asphaltTex = concreteTextures({ baseColor: 0x3b3c3d, slabs: 0, stains: 0.3, seed: 19 })
  const wallTex = corrugatedTextures({ baseColor: 0xd9d8d2, seed: 23 })
  // 坪面用圆柱的顶盖 UV（整张贴图铺满 86 m 直径），重复 4 次后约 5 m 一格
  for (const t of texturesOf(padTex)) t.repeat.set(4, 4)

  const surface = (t: SurfaceTextures, params: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial =>
    new THREE.MeshStandardMaterial({ map: t.map, roughnessMap: t.roughnessMap, normalMap: t.normalMap ?? null, roughness: 1, ...params })
  const padConcrete = surface(padTex)
  const apronConcrete = surface(apronTex)
  const asphalt = surface(asphaltTex)
  const wall = surface(wallTex, { metalness: 0.3 })
  const paint = new THREE.MeshStandardMaterial({ color: 0xe9e8e2, roughness: 0.65 })
  const steel = new THREE.MeshStandardMaterial({ color: 0x55595e, metalness: 0.55, roughness: 0.5 })
  const roof = new THREE.MeshStandardMaterial({ color: 0x6c6f73, metalness: 0.4, roughness: 0.6 })
  const glass = new THREE.MeshStandardMaterial({ color: 0x1d2730, metalness: 0.2, roughness: 0.15 })
  const lamp = nightLampMaterial(0xfff1d0, 0.4, 8)
  const windsockCloth = new THREE.MeshStandardMaterial({ color: 0xe0601e, roughness: 0.8, side: THREE.DoubleSide })

  const textures = [padTex, apronTex, asphaltTex, wallTex].flatMap(texturesOf)
  let texturesTracked = false
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, z = 0, name = ''): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.position.set(x, groundY, z)
    group.add(mesh)
    track(geometry, material, texturesTracked ? undefined : textures)
    texturesTracked = true
    return mesh
  }

  // ---- 场坪（方形，略低于坪面）+ 圆形着陆坪 ----
  const apron = worldScaledBoxGeometry(150, APRON_TOP, 150, 18)
  apron.translate(0, APRON_TOP / 2, 0)
  add(apron, apronConcrete)

  const pad = new THREE.CylinderGeometry(PAD_RADIUS, PAD_RADIUS, PAD_TOP, 128)
  pad.translate(0, PAD_TOP / 2, 0)
  add(pad, padConcrete, 0, 0, 'landing-pad')

  // ---- 标线：外圈环 + 内圈环 + 中心靶 + 十字准线 + 8 个方位刻度（坪面之上 2 cm，不与坪面共面）----
  // 圆环只取一个顶面（底面压在坪面上看不见，2 cm 的侧面也看不见），抬到标线顶高；
  // 直条和刻度用有厚度的盒子。
  const markings: THREE.BufferGeometry[] = []
  const ring = (inner: number, outer: number): void => {
    const g = new THREE.RingGeometry(inner, outer, 128)
    g.rotateX(-Math.PI / 2)
    g.translate(0, MARKING_THICKNESS / 2, 0)
    markings.push(g)
  }
  ring(37.5, 39)
  ring(18, 19.2)
  ring(3.2, 4.2)
  for (const angle of [0, Math.PI / 2]) {
    const bar = new THREE.BoxGeometry(14, MARKING_THICKNESS, 0.6)
    bar.rotateY(angle)
    markings.push(bar)
  }
  for (let k = 0; k < 8; k++) {
    const tick = new THREE.BoxGeometry(5, MARKING_THICKNESS, 0.9)
    tick.translate(32, 0, 0)
    tick.rotateY((k / 8) * Math.PI * 2)
    markings.push(tick)
  }
  const markingGeometry = mergeAll(markings)
  markingGeometry.translate(0, PAD_TOP + MARKING_THICKNESS / 2, 0)
  add(markingGeometry, paint, 0, 0, 'landing-markings')

  // 中心烧灼贴花（坪面之上 5 mm，在标线之下）
  const scorchTexture = scorchDecalTexture({ seed: 29, streaks: 16 })
  const scorchMaterial = new THREE.MeshStandardMaterial({ map: scorchTexture, transparent: true, depthWrite: false, roughness: 1 })
  const scorch = new THREE.PlaneGeometry(30, 30)
  scorch.rotateX(-Math.PI / 2)
  scorch.translate(0, PAD_TOP + 0.005, 0)
  add(scorch, scorchMaterial, 0, 0, 'landing-scorch')
  track(scorch, scorchMaterial, [scorchTexture])

  // ---- 四角照明塔：立柱 + 灯排 ----
  for (const [x, z] of [
    [62, 62],
    [-62, 62],
    [62, -62],
    [-62, -62],
  ] as const) {
    const mast = pipeGeometry(new THREE.Vector3(0, APRON_TOP, 0), new THREE.Vector3(0, 26, 0), 0.35, 10)
    add(mast, steel, x, z)
    // 灯排朝向坪心
    const head = new THREE.BoxGeometry(3.2, 1.0, 0.6)
    head.rotateY(-Math.atan2(-z, -x))
    head.translate(0, 26.5, 0)
    add(head, lamp, x, z)
    // 夜间四塔交叉照向坪心：单塔到坪心约 92 m，3000 cd 给出 ~0.35 的照度，四盏叠加
    // 约为月光的 4 倍，着陆坪是夜景里最亮的一块地面
    addFloodlight(group, new THREE.Vector3(x, groundY + 26, z), new THREE.Vector3(0, groundY + PAD_TOP, 0), 3000, 0.6)
  }

  // ---- 进场道路（向西，朝发射场方向）----
  const road = worldScaledBoxGeometry(420, 0.08, 9, 9)
  road.translate(-75 - 210, 0.04, 20)
  add(road, asphalt)

  // ---- 控制室：波纹墙 + 窗带 + 平屋顶 ----
  {
    const x = 60
    const z = -100
    const body = worldScaledBoxGeometry(14, 5, 9, 6)
    body.translate(0, APRON_TOP + 2.5, 0)
    add(body, wall, x, z)
    const windows = new THREE.BoxGeometry(14.06, 1.1, 9.06)
    windows.translate(0, APRON_TOP + 3.2, 0)
    add(windows, glass, x, z)
    const top = new THREE.BoxGeometry(14.8, 0.35, 9.8)
    top.translate(0, APRON_TOP + 5.17, 0)
    add(top, roof, x, z)
  }

  // ---- 设备棚 ----
  {
    const shed = worldScaledBoxGeometry(6, 3.6, 5, 4)
    shed.translate(0, APRON_TOP + 1.8, 0)
    add(shed, wall, -68, -40)
  }

  // ---- 围栏：200 m 方形，立柱 + 两道横杆（合并成一个网格）----
  {
    const half = 100
    const parts: THREE.BufferGeometry[] = []
    const corners: Array<[number, number]> = [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, half],
    ]
    for (let side = 0; side < 4; side++) {
      const [x0, z0] = corners[side]!
      const [x1, z1] = corners[(side + 1) % 4]!
      const posts = 20
      for (let k = 0; k < posts; k++) {
        const t = k / posts
        const x = x0 + (x1 - x0) * t
        const z = z0 + (z1 - z0) * t
        parts.push(beamGeometry(new THREE.Vector3(x, 0.06, z), new THREE.Vector3(x, 2.4, z), 0.08))
      }
      for (const h of [1.2, 2.3]) {
        parts.push(beamGeometry(new THREE.Vector3(x0, h, z0), new THREE.Vector3(x1, h, z1), 0.05))
      }
    }
    add(mergeAll(parts), steel)
  }

  // ---- 风向袋：立杆 + 指向下风向的锥形布筒 ----
  {
    const x = 85
    const z = 55
    add(pipeGeometry(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 8, 0), 0.08, 8), steel, x, z)
    const sock = new THREE.CylinderGeometry(0.45, 0.2, 3.2, 16, 1, true)
    sock.rotateZ(Math.PI / 2) // 轴线转到水平
    sock.rotateZ(-0.12) // 尾端略微下垂
    sock.translate(-1.7, 7.75, 0)
    add(sock, windsockCloth, x, z)
  }

  return group
}

export function buildSquareLandingZone(groundY: number, halfSize: number, siteMark: string, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'target-site-complex'
  group.position.y = groundY

  const size = 2 * halfSize
  const concrete = landingPadConcreteTextures()
  const paint = paintSurfaceMap(concrete.map, (ctx, width, height) => {
    const white = '#eef2f6'
    const fullCircle = Math.PI * 2
    ctx.save()
    ctx.scale(width, height)
    ctx.globalAlpha = 0.94
    ctx.strokeStyle = white
    ctx.lineWidth = 0.035
    ctx.beginPath()
    ctx.arc(0.5, 0.5, 0.468, 0, fullCircle)
    ctx.stroke()

    ctx.strokeStyle = '#f2c500'
    ctx.lineWidth = 0.037
    const halfGap = THREE.MathUtils.degToRad(2.4)
    for (let quadrant = 0; quadrant < 4; quadrant++) {
      const start = quadrant * Math.PI / 2 - Math.PI / 4
      ctx.beginPath()
      ctx.arc(0.5, 0.5, 0.28, start + halfGap, start + Math.PI / 2 - halfGap)
      ctx.stroke()
    }

    ctx.globalAlpha = 1
    ctx.fillStyle = '#0c5ec4'
    ctx.beginPath()
    ctx.arc(0.5, 0.5, 0.067, 0, fullCircle)
    ctx.fill()

    // 以蓝圆半径为单位描出航拍图上的飞鸟边线与上扬箭尖。
    ctx.translate(0.5, 0.5)
    ctx.scale(0.067, 0.067)
    ctx.fillStyle = white
    ctx.beginPath()
    ctx.moveTo(-0.42, 0.51)
    ctx.bezierCurveTo(-0.82, -0.08, -0.63, -0.58, -0.27, -0.49)
    ctx.bezierCurveTo(-0.07, -0.45, 0.09, -0.36, 0.19, -0.26)
    ctx.lineTo(0.76, -0.58)
    ctx.lineTo(0.30, -0.14)
    ctx.bezierCurveTo(0.48, 0.03, 0.48, 0.33, 0.31, 0.42)
    ctx.bezierCurveTo(0.14, 0.51, -0.09, 0.31, -0.25, 0.19)
    ctx.lineTo(-0.18, 0.09)
    ctx.bezierCurveTo(0.06, 0.27, 0.24, 0.40, 0.30, 0.23)
    ctx.bezierCurveTo(0.37, 0.05, 0.17, -0.09, 0.06, -0.17)
    ctx.bezierCurveTo(-0.58, -0.62, -0.57, -0.06, -0.32, 0.44)
    ctx.closePath()
    ctx.fill()
    ctx.restore()

    ctx.fillStyle = white
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = `900 ${0.08 * height}px "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`
    ctx.fillText(siteMark, 0.5 * width, 0.139 * height, 0.31 * width)
    ctx.fillText('蓝箭航天', 0.5 * width, 0.671 * height, 0.31 * width)
    ctx.font = `italic 900 ${0.094 * height}px Arial, sans-serif`
    ctx.fillText('LANDSPACE', 0.5 * width, 0.851 * height, 0.42 * width)
  })
  const thickness = 0.24
  const padGeometry = new THREE.BoxGeometry(size, thickness, size)
  padGeometry.translate(0, -thickness / 2, 0)
  const edges = new THREE.MeshStandardMaterial({ color: 0x66635f, roughness: 0.94 })
  const surface = new THREE.MeshStandardMaterial({
    map: paint, roughnessMap: concrete.roughnessMap, normalMap: concrete.normalMap ?? null,
    normalScale: new THREE.Vector2(0.42, 0.42), roughness: 1,
  })
  const pad = new THREE.Mesh(padGeometry, [edges, edges, surface, edges, edges, edges])
  pad.name = 'landing-pad'
  group.add(pad)
  track(padGeometry, edges)
  track(padGeometry, surface, paint === concrete.map ? texturesOf(concrete) : [...texturesOf(concrete), paint])

  const apronSize = size + 2 * LANDSPACE_APRON_WIDTH_M
  const apronGeometry = new THREE.BoxGeometry(apronSize, 0.14, apronSize)
  apronGeometry.translate(0, -0.14 / 2 - LANDSPACE_APRON_DROP_M, 0)
  const compacted = concreteTextures({ baseColor: 0x9a7e60, slabs: 0, stains: 0.85, seed: 97 })
  const apronMaterial = new THREE.MeshStandardMaterial({
    map: compacted.map, roughnessMap: compacted.roughnessMap, normalMap: compacted.normalMap ?? null,
    normalScale: new THREE.Vector2(0.24, 0.24), roughness: 1,
  })
  const apron = new THREE.Mesh(apronGeometry, apronMaterial)
  apron.name = 'landing-apron'
  group.add(apron)
  track(apronGeometry, apronMaterial, texturesOf(compacted))
  return group
}

