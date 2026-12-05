/**
 * 发射场（docs/12 §4 S4）：参照 LC-39A 布局的通用发射工位，不复制任何标识。
 *
 * 由 `world.ts::WorldScenery` 调用。坐标约定：`(dx, dz)` 是相对发射台中心的
 * 场景水平偏移（Three x/z，dz = −北向，见 adapters.ts），每个设施的**落地高度**
 * 都按它自己的锚点调用 `groundYAtLocal(dx, dz)`——曲率口径见 world.ts
 * `groundEnuZ` 的用法审计（基准锚精确 up，组内只做局部差分）。
 *
 * 所有静态几何都是"合并 + 变换烘焙进顶点"的（见 structureGeometry.ts 文件头），
 * 网格本身只有平移，不带旋转——布景测试用 `Box3.setFromObject` 量"不入地"，
 * 带旋转的网格包围盒角点会虚假下探。唯一的例外是沿 y 轴转的道路：绕竖轴转
 * 不改变包围盒的最低 y。
 */

import * as THREE from 'three'
import { NOZZLE_GROUND_GAP } from './padClearance'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import {
  beamGeometry,
  catenaryPoints,
  latticeTowerGeometry,
  mergeAll,
  pipeGeometry,
  polylinesToSegments,
  worldScaledBoxGeometry,
} from './structureGeometry'
import {
  concreteTextures,
  corrugatedTextures,
  paintedMetalTextures,
  rustySteelTextures,
  scorchDecalTexture,
  type SurfaceTextures,
} from './textures'

/** 布景资源登记：几何、材质、贴图由 WorldScenery.dispose() 统一释放。 */
export type TrackResource = (geometry: THREE.BufferGeometry, material: THREE.Material, textures?: THREE.Texture[]) => void

// ============================================================
// 布局（相对发射台中心的场景偏移，m）
// ============================================================

/** 勤务塔在箭轴东南侧，与东北机位错开。 */
const FSS_ANCHOR = [26, 6] as const
/** 起竖架（strongback）中心：箭体与 2.6 m 半径整流罩之外留 0.8 m 间隙。 */
const STRONGBACK_FACE_X = 3.4
const STRONGBACK_DEPTH_X = 2.4
const STRONGBACK_ANCHOR = [STRONGBACK_FACE_X + STRONGBACK_DEPTH_X / 2, 0] as const
const WATER_TOWER_ANCHOR = [-55, -35] as const
const LOX_SPHERE_ANCHOR = [-80, 10] as const
const RP1_TANK_ANCHORS = [
  [-82, 30],
  [-82, 37],
] as const
const HELIUM_BANK_ANCHOR = [-60, 32] as const
const TANK_APRON_ANCHOR = [-75, 22] as const
const PIPE_RACK_START = [-62, 18] as const
const PIPE_RACK_END = [-8, 9] as const
const HIF_ANCHOR = [-260, 140] as const
const HIF_ANNEX_ANCHOR = [-260, 182] as const

/**
 * 建筑群的非对称锚点（用于 PAD 机位选边，见 `LAUNCH_PAD_CLUSTER_DIRECTION`）。
 * 对称分布的设施（支座四腿、灯杆环）合力为零，不列入。避雷设施从属于勤务塔。
 * **改布局时只改上面的常量**，方向由下面从这张表算出，不再手抄数值。
 */
const ASYMMETRIC_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  FSS_ANCHOR,
  STRONGBACK_ANCHOR,
  WATER_TOWER_ANCHOR,
  LOX_SPHERE_ANCHOR,
  ...RP1_TANK_ANCHORS,
  HELIUM_BANK_ANCHOR,
  TANK_APRON_ANCHOR,
  [(PIPE_RACK_START[0] + PIPE_RACK_END[0]) / 2, (PIPE_RACK_START[1] + PIPE_RACK_END[1]) / 2],
  HIF_ANCHOR,
  HIF_ANNEX_ANCHOR,
  [HIF_ANCHOR[0] / 2, HIF_ANCHOR[1] / 2], // 道路中点
]

/**
 * 发射场建筑群相对发射台中心的质心方向（Three x/z，y 恒 0），供 `cameras.ts`
 * 的 PAD 机位选边：两个候选法向里选**背离**这个方向的那个，否则镜头会被储罐、
 * 水塔、厂房整片挡死。取各非对称锚点偏移的未加权向量和再归一化。
 */
export const LAUNCH_PAD_CLUSTER_DIRECTION = (() => {
  let x = 0
  let z = 0
  for (const [dx, dz] of ASYMMETRIC_ANCHORS) {
    x += dx
    z += dz
  }
  return new THREE.Vector3(x, 0, z).normalize()
})()

// ============================================================
// 构建
// ============================================================

export interface LaunchComplexContext {
  /** 发射台中心的场景水平坐标（y 分量不用） */
  offset: THREE.Vector3
  /** 相对发射台中心偏移 (dx, dz) 处的地面世界 y */
  groundYAtLocal: (dxM: number, dzM: number) => number
  track: TrackResource
}

/** LC-96B 导流槽半尺寸，以芯级直径为单位。地表着色器在同一轮廓留出槽口。 */
export const LC96B_TRENCH_HALF_SCALE = new THREE.Vector2(0.96, 4.8)

export interface JiuquanLaunchComplex {
  group: THREE.Group
  setUmbilicalAngle(angle: number): void
}

/** 沿 +X 铺开的矩形桁架，由摆臂和塔吊吊臂共用。 */
function horizontalTruss(length: number, width: number, height: number, bays: number): THREE.BufferGeometry {
  const chord = height * 0.13
  const web = chord * 0.68
  const parts: THREE.BufferGeometry[] = []
  for (const z of [-width / 2, width / 2]) {
    for (const y of [-height / 2, height / 2]) {
      parts.push(new THREE.BoxGeometry(length, chord, chord).translate(length / 2, y, z))
    }
    for (let bay = 0; bay <= bays; bay++) {
      const x = bay * length / bays
      parts.push(new THREE.BoxGeometry(web, height, web).translate(x, 0, z))
      if (bay === bays) continue
      const y = bay % 2 === 0 ? -height / 2 : height / 2
      parts.push(beamGeometry(new THREE.Vector3(x, y, z), new THREE.Vector3(x + length / bays, -y, z), web))
    }
  }
  for (let bay = 0; bay <= bays; bay++) {
    for (const y of [-height / 2, height / 2]) {
      parts.push(new THREE.BoxGeometry(web, web, width).translate(bay * length / bays, y, 0))
    }
  }
  return mergeAll(parts)
}

export function buildJiuquanLaunchComplex(
  { offset, groundYAtLocal, track }: LaunchComplexContext,
  coreDiameter: number,
  nozzleClearance: number,
  trenchHalfExtent: THREE.Vector2,
): JiuquanLaunchComplex {
  const group = new THREE.Group()
  group.name = 'launch-pad-complex'
  const groundY = groundYAtLocal(0, 0)
  group.position.set(offset.x, groundY, offset.z)

  const slabTexture = concreteTextures({ baseColor: 0x9c9385, stains: 0.75, seed: 96 })
  const concrete = surfaceMaterial(slabTexture, { normalScale: new THREE.Vector2(0.45, 0.45) })
  const darkConcrete = new THREE.MeshStandardMaterial({ color: 0x514541, roughness: 0.98 })
  const mountSteel = new THREE.MeshStandardMaterial({ color: 0x233b55, metalness: 0.38, roughness: 0.67 })
  const yellow = new THREE.MeshStandardMaterial({ color: 0xbf9344, roughness: 0.72 })
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name = '', x = 0, z = 0, textures?: THREE.Texture[]) => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.position.set(x, groundYAtLocal(x, z) - groundY, z)
    group.add(mesh)
    track(geometry, material, textures)
    return mesh
  }

  const radius = coreDiameter / 2
  const { x: trenchX, y: trenchZ } = trenchHalfExtent
  const trenchDepth = coreDiameter * 1.16
  const outletY = -0.18
  const rise = trenchDepth + outletY
  const floor = worldScaledBoxGeometry(trenchX * 2, 0.36, Math.hypot(2 * trenchZ, rise), 5)
  // 坪下槽底通向 -Z 侧出口，始终低于场坪和喷口。
  floor.rotateX(Math.atan2(rise, 2 * trenchZ))
  floor.translate(0, (outletY - trenchDepth) / 2 - 0.18, 0)
  add(floor, darkConcrete, 'flame-trench')

  const platformHalfX = trenchX + coreDiameter * 1.7
  const platformHalfZ = trenchZ + coreDiameter * 1.1
  const walls: THREE.BufferGeometry[] = [
    worldScaledBoxGeometry(trenchX * 2, trenchDepth + 0.28, 0.65, 5)
      .translate(0, (0.28 - trenchDepth) / 2, trenchZ),
  ]
  const slabs: THREE.BufferGeometry[] = []
  const railings: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    walls.push(worldScaledBoxGeometry(0.65, trenchDepth + 0.28, trenchZ * 2, 5)
      .translate(side * trenchX, (0.28 - trenchDepth) / 2, 0))
    slabs.push(worldScaledBoxGeometry(platformHalfX * 2, 0.32, platformHalfZ - trenchZ, 6)
      .translate(0, -0.02, side * (platformHalfZ + trenchZ) / 2))
    slabs.push(worldScaledBoxGeometry(platformHalfX - trenchX, 0.32, trenchZ * 2, 6)
      .translate(side * (platformHalfX + trenchX) / 2, -0.02, 0))
    for (const z of [-trenchZ + 1.2, -12, -5, 5, 12, trenchZ - 1.2]) {
      railings.push(new THREE.BoxGeometry(0.095, 0.95, 0.095).translate(side * (trenchX + 0.38), 0.58, z))
    }
    for (const y of [0.54, 1.02]) {
      railings.push(new THREE.BoxGeometry(0.075, 0.065, trenchZ * 2 - 2.4).translate(side * (trenchX + 0.38), y, 0))
    }
  }
  add(mergeAll(slabs), concrete, 'launch-pad-surface', 0, 0, texturesOf(slabTexture))
  add(mergeAll(walls), darkConcrete, 'flame-trench-walls')
  add(mergeAll(railings), yellow, 'flame-trench-railings')

  const posts: THREE.BufferGeometry[] = []
  const shoes: THREE.BufferGeometry[] = []
  const shoeHeight = coreDiameter * 0.105
  for (let i = 0; i < 4; i++) {
    const angle = (i + 0.5) * Math.PI / 2
    const postHeight = trenchDepth + nozzleClearance - shoeHeight
    posts.push(new THREE.BoxGeometry(radius * 0.58, postHeight, radius * 0.56)
      .translate(radius * 1.15, postHeight / 2 - trenchDepth, 0).rotateY(angle))
    shoes.push(new THREE.BoxGeometry(radius * 0.37, shoeHeight, radius * 0.42)
      .translate(radius * 1.16, nozzleClearance - shoeHeight / 2, 0).rotateY(angle))
  }
  add(mergeAll(posts), mountSteel, 'launch-mount')
  add(mergeAll(shoes), mountSteel, 'launch-mount-top')
  const deckY = nozzleClearance - shoeHeight - 0.49
  const deck = [-1, 1].flatMap(side => [
    new THREE.BoxGeometry(1.2, 0.98, 8.4).translate(side * 3.6, deckY, 0),
    new THREE.BoxGeometry(6, 0.98, 1.2).translate(0, deckY, side * 3.6),
  ])
  add(mergeAll(deck), mountSteel, 'lc96b-launch-platform')

  const towerBlue = new THREE.MeshStandardMaterial({ color: 0x1fa0d4, metalness: 0.22, roughness: 0.64 })
  const platformBlue = new THREE.MeshStandardMaterial({ color: 0x26a4d6, metalness: 0.26, roughness: 0.65 })
  const buildingWhite = new THREE.MeshStandardMaterial({ color: 0xdfdfd8, roughness: 0.94 })
  const trimBlue = new THREE.MeshStandardMaterial({ color: 0x17386b, roughness: 0.81 })
  const craneOrange = new THREE.MeshStandardMaterial({ color: 0xe85a12, metalness: 0.19, roughness: 0.65 })
  const armOrange = new THREE.MeshStandardMaterial({ color: 0xd94e14, metalness: 0.22, roughness: 0.67 })
  const galvanized = new THREE.MeshStandardMaterial({ color: 0xa9afb5, metalness: 0.5, roughness: 0.61 })

  // 以箭轴为原点挪近塔身，保留箭体到塔面的 11.5 m 净距。
  const towerWidth = 12
  const towerDepth = 10.8
  const towerX = -(towerWidth / 2 + radius + 11.5)
  const towerZ = 1.5
  const towerHeight = 86
  const buildingHeight = 5.8
  const baseX = towerX - 4
  add(new THREE.BoxGeometry(22, buildingHeight, 24).translate(0, buildingHeight / 2, 0),
    buildingWhite, 'lc96b-tower-foundation', baseX, towerZ)
  add(mergeAll([
    new THREE.BoxGeometry(22.08, 0.78, 24.08).translate(0, 4.51, 0),
    new THREE.BoxGeometry(22.14, 0.42, 24.14).translate(0, 0.33, 0),
    ...[-7.5, -3.6, 6.5].map(z => new THREE.BoxGeometry(0.09, 3.5, 3.2).translate(11, 1.95, z)),
  ]), trimBlue, 'lc96b-building-trim', baseX, towerZ)
  add(new THREE.BoxGeometry(22.7, 0.36, 24.7).translate(0, buildingHeight + 0.18, 0),
    buildingWhite, 'lc96b-building-roof', baseX, towerZ)
  const towerFoot = buildingHeight + 0.36
  const tower = latticeTowerGeometry({
    width: towerWidth, depth: towerDepth, height: towerHeight - towerFoot,
    bayHeight: 6.2, columnSize: 0.67, braceSize: 0.34, platformEvery: 2, platformThickness: 0.17,
  }).translate(0, towerFoot, 0)
  add(tower, towerBlue, 'lc96b-service-tower', towerX, towerZ)

  const access: THREE.BufferGeometry[] = [
    latticeTowerGeometry({ width: 3.5, depth: 2.45, height: 28, bayHeight: 3.8, columnSize: 0.23, braceSize: 0.12 })
      .translate(-1.9, 54, -towerDepth / 2 - 0.95),
  ]
  const ladderZ = -towerDepth / 2 - 0.25
  for (const x of [2.85, 3.65]) {
    access.push(new THREE.BoxGeometry(0.12, 77, 0.12).translate(x, towerFoot + 38.5, ladderZ))
  }
  for (let y = towerFoot + 0.4; y < 83; y += 0.48) {
    access.push(new THREE.BoxGeometry(0.8, 0.075, 0.08).translate(3.25, y, ladderZ))
  }
  for (const y of [23.5, 38.8, 54, 60.3, 78.4, 85.6]) {
    const edge = -towerDepth / 2 - 2.7
    access.push(new THREE.BoxGeometry(8.4, 0.28, 3).translate(-0.5, y, edge + 1.5))
    for (const h of [y + 0.62, y + 1.18]) {
      access.push(new THREE.BoxGeometry(8.4, 0.09, 0.09).translate(-0.5, h, edge))
      for (const x of [-4.7, 3.7]) access.push(new THREE.BoxGeometry(0.09, 0.09, 2.7).translate(x, h, edge + 1.35))
    }
    for (const x of [-4.7, -2.6, -0.5, 1.6, 3.7]) {
      access.push(new THREE.BoxGeometry(0.09, 1.18, 0.09).translate(x, y + 0.59, edge))
    }
  }
  add(mergeAll(access), platformBlue, 'lc96b-tower-access', towerX, towerZ)

  const jibY = towerHeight + 2.6
  const peakY = towerHeight + 12.6
  const craneParts = [
    new THREE.CylinderGeometry(2.1, 2.55, 1.75, 24).translate(0, towerHeight + 0.86, 0),
    horizontalTruss(25, 1.8, 1.8, 9).translate(0, jibY, 0),
    horizontalTruss(11, 2.15, 1.8, 4).translate(-11, jibY, 0),
    new THREE.BoxGeometry(2.3, 2.4, 2.6).translate(1.8, jibY + 0.95, -1.45),
  ]
  for (const z of [-0.84, 0.84]) {
    const peak = new THREE.Vector3(-0.6, peakY, z * 0.7)
    craneParts.push(beamGeometry(new THREE.Vector3(-3.5, jibY, z), peak, 0.42))
    craneParts.push(beamGeometry(new THREE.Vector3(1.6, jibY, z), peak, 0.42))
    for (const x of [-10, 13, 23.5]) {
      craneParts.push(pipeGeometry(peak, new THREE.Vector3(x, jibY + 0.85, z), 0.105))
    }
  }
  // 吊臂朝箭侧伸出并略偏航，火箭上升时保留竖向净空。
  const craneYaw = -Math.PI / 12
  add(mergeAll(craneParts).rotateY(craneYaw), craneOrange, 'lc96b-crane', towerX, towerZ)
  add(new THREE.BoxGeometry(3.5, 2.35, 2.2).translate(-9.2, jibY + 1.68, 0).rotateY(craneYaw),
    mountSteel, 'lc96b-crane-counterweight', towerX, towerZ)

  // 铰点落在塔面外侧的转角，沿 -Z 摆离箭轴并停在塔侧。
  const hingeX = towerX + towerWidth / 2 + 0.45
  const hingeZ = towerZ - towerDepth / 2 - 0.25
  const closedYaw = Math.atan2(hingeZ, -hingeX)
  const reach = Math.hypot(hingeX, hingeZ) - radius - 0.55
  const arms = [42.8, 48.8].map((height, index) => {
    const geometry = mergeAll([
      horizontalTruss(reach, 1.8, index === 0 ? 2.2 : 1.55, 5),
      new THREE.CylinderGeometry(0.56, 0.56, 2.6, 16),
      new THREE.BoxGeometry(0.82, 0.75, 1.28).translate(reach - 0.41, 0, 0),
    ])
    const arm = add(geometry, armOrange, 'lc96b-service-arm', hingeX, hingeZ)
    arm.position.y += nozzleClearance + height
    arm.rotation.y = closedYaw
    return arm
  })

  for (const [x, z, height] of [[-62, -48, 106], [61, -36, 108], [48, 57, 104], [-59, 37, 107]] as const) {
    const latticeHeight = height - 3
    const mast = latticeTowerGeometry({
      width: 4.8, depth: 4.8, taper: 0.13, height: latticeHeight, bayHeight: 8, columnSize: 0.19, braceSize: 0.085,
    })
    const rod = pipeGeometry(new THREE.Vector3(0, latticeHeight - 0.3, 0), new THREE.Vector3(0, height, 0), 0.06)
    const decks = [0.55, 0.74].map(ratio => {
      const width = 4.8 * (1 - 0.87 * ratio) + 0.86
      return new THREE.BoxGeometry(width, 0.23, width).translate(0, latticeHeight * ratio, 0)
    })
    add(mergeAll([mast, rod, ...decks]), galvanized, 'lc96b-lightning-mast', x, z)
  }
  addFloodlight(group, new THREE.Vector3(towerX, 25, towerZ), new THREE.Vector3(0, 2, 0), 3900, 0.56)
  return {
    group,
    setUmbilicalAngle(angle) {
      for (const arm of arms) arm.rotation.y = closedYaw + angle
    },
  }
}

function surfaceMaterial(textures: SurfaceTextures, params: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: textures.map,
    roughnessMap: textures.roughnessMap,
    normalMap: textures.normalMap ?? null,
    roughness: 1,
    ...params,
  })
}

function texturesOf(textures: SurfaceTextures): THREE.Texture[] {
  return [textures.map, textures.roughnessMap, ...(textures.normalMap ? [textures.normalMap] : [])]
}

/**
 * 建发射场，返回名为 `launch-pad-complex` 的组（其中支座子组名 `launch-mount`）。
 */
export function buildLaunchComplex(context: LaunchComplexContext): THREE.Group {
  const { offset, groundYAtLocal, track } = context
  const group = new THREE.Group()
  group.name = 'launch-pad-complex'
  const padGroundY = groundYAtLocal(0, 0)

  // ---- 材质（同类设施共享一份，dispose 重复调用无害）----
  const concreteTex = concreteTextures({ slabs: 4, stains: 0.6 })
  const asphaltTex = concreteTextures({ baseColor: 0x3b3c3d, slabs: 0, stains: 0.3, seed: 7 })
  const tankTex = paintedMetalTextures({
    baseColor: 0xecece8,
    width: 256,
    height: 256,
    seamRows: [0.25, 0.5, 0.75],
    seamColumns: 8,
    grime: 0.45,
    seed: 11,
  })
  const pipeTex = rustySteelTextures({ baseColor: 0x7a7e83, rust: 0.35 })
  const wallTex = corrugatedTextures({ baseColor: 0xd6d6d0 })
  const claddingTex = corrugatedTextures({ baseColor: 0x30343a, ribs: 16, seed: 57 })

  const concrete = surfaceMaterial(concreteTex)
  const asphalt = surfaceMaterial(asphaltTex)
  const tankPaint = surfaceMaterial(tankTex, { metalness: 0.15 })
  const pipeSteel = surfaceMaterial(pipeTex, { metalness: 0.5 })
  const hangarWall = surfaceMaterial(wallTex, { metalness: 0.3 })
  const fssCladding = surfaceMaterial(claddingTex, { metalness: 0.38, normalScale: new THREE.Vector2(0.52, 0.52) })
  const towerSteel = new THREE.MeshStandardMaterial({ color: 0x8d9197, metalness: 0.55, roughness: 0.55 })
  const strongbackSteel = new THREE.MeshStandardMaterial({ color: 0xd2d4d6, metalness: 0.45, roughness: 0.5 })
  const accessWhite = new THREE.MeshStandardMaterial({ color: 0xf7f8f8, metalness: 0.17, roughness: 0.47 })
  const accessGlass = new THREE.MeshStandardMaterial({ color: 0x19354f, metalness: 0.36, roughness: 0.24 })
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x3e4247, metalness: 0.5, roughness: 0.6 })
  const sootFloor = new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.95 })
  const doorPanel = new THREE.MeshStandardMaterial({ color: 0x5b5f63, metalness: 0.4, roughness: 0.6 })
  const roofPanel = new THREE.MeshStandardMaterial({ color: 0x9b9d9f, metalness: 0.4, roughness: 0.55 })
  const lampHead = nightLampMaterial(0xfff1d0, 0.4, 8)
  const markingYellow = new THREE.MeshStandardMaterial({ color: 0xd8a524, roughness: 0.7 })

  const textures = [concreteTex, asphaltTex, tankTex, pipeTex, wallTex, claddingTex].flatMap(texturesOf)
  let texturesTracked = false

  /** 加一个网格：几何是"以锚点地面为 y=0"的局部坐标，这里只做平移落位。 */
  const add = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    dxM: number,
    dzM: number,
    name = '',
    parent: THREE.Object3D = group,
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.position.set(offset.x + dxM, groundYAtLocal(dxM, dzM), offset.z + dzM)
    parent.add(mesh)
    // 贴图只登记一次（随第一个网格），避免同一贴图对象被重复 dispose 时的无谓开销
    track(geometry, material, texturesTracked ? undefined : textures)
    texturesTracked = true
    return mesh
  }

  /** 按各自锚点贴地，再烘焙到以发射台为原点的合批坐标。 */
  const atAnchor = (geometry: THREE.BufferGeometry, dx: number, dz: number) =>
    geometry.translate(dx, groundYAtLocal(dx, dz) - padGroundY, dz)

  // ---- 发射台场坪 ----
  // 0.3 m 厚混凝土板：顶面 +0.3，与原圆盘同高（火焰导流道 +0.35 起才在它之上）。
  const padSize = 140
  const pad = worldScaledBoxGeometry(padSize, 0.3, padSize, 17.5)
  pad.translate(0, 0.15, 0)
  add(pad, concrete, 0, 0, 'launch-pad-surface')

  // 烧灼贴花沿导流槽延伸到两个出口外侧，比场坪顶面高 5 mm。
  const scorchTexture = scorchDecalTexture({ seed: 71 })
  const scorchMaterial = new THREE.MeshStandardMaterial({
    map: scorchTexture,
    transparent: true,
    depthWrite: false,
    roughness: 1,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  const scorch = mergeAll([
    new THREE.PlaneGeometry(56, 40).rotateX(-Math.PI / 2).translate(0, 0.305, 0),
    ...[-1, 1].map(side => new THREE.PlaneGeometry(36, 15).rotateX(-Math.PI / 2).translate(side * 49, 0.305, 0)),
  ])
  add(scorch, scorchMaterial, 0, 0, 'launch-pad-scorch')
  track(scorch, scorchMaterial, [scorchTexture])

  // ---- 火焰导流道 ----
  // 槽底（`flame-trench`）整段高于场坪顶面（+0.35~+0.65），不变量见 world.test。
  const trench = new THREE.BoxGeometry(70, 0.3, 12)
  trench.translate(0, 0.35 + 0.15, 0)
  add(trench, sootFloor, 0, 0, 'flame-trench')
  // 北侧较低，低机位也能看到箭身下缘；两侧台堤外坡均为 35°。
  const berms: THREE.BufferGeometry[] = []
  const trenchSteel: THREE.BufferGeometry[] = []
  const outletProfile = new THREE.Shape([
    new THREE.Vector2(34.9, 0.38), new THREE.Vector2(42.5, 0.32),
    new THREE.Vector2(42.5, 0.47), new THREE.Vector2(34.9, 0.68),
  ])
  for (const side of [-1, 1]) {
    const crestY = side < 0 ? 1.45 : 2.55
    const toe = 7.3 + (crestY - 0.3) / Math.tan(THREE.MathUtils.degToRad(35))
    const section = new THREE.Shape([
      new THREE.Vector2(6, 0.3), new THREE.Vector2(toe, 0.3),
      new THREE.Vector2(7.3, crestY), new THREE.Vector2(6, crestY),
    ])
    const berm = new THREE.ExtrudeGeometry(section, { depth: 70, bevelEnabled: false })
    const uv = berm.getAttribute('uv')
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 5, uv.getY(i) / 5)
    berms.push(berm.rotateY(-side * Math.PI / 2).translate(side * 35, 0, 0))

    const pipeY = crestY - 0.23
    trenchSteel.push(pipeGeometry(new THREE.Vector3(-33, pipeY, side * 5.85), new THREE.Vector3(33, pipeY, side * 5.85), 0.16))
    for (const x of [-30, -22, -14, -6, 6, 14, 22, 30]) {
      trenchSteel.push(pipeGeometry(new THREE.Vector3(x, pipeY, side * 5.97), new THREE.Vector3(x, pipeY - 0.18, side * 5.2), 0.095, 6))
    }
    const hood = new THREE.ExtrudeGeometry(outletProfile, { depth: 12, bevelEnabled: false }).translate(0, 0, -6)
    trenchSteel.push(hood.rotateY(side < 0 ? Math.PI : 0))
  }
  add(mergeAll(berms), concrete, 0, 0, 'flame-trench-berms')
  add(mergeAll(trenchSteel), pipeSteel, 0, 0, 'flame-trench-deflectors')

  buildLaunchMount(group, add, groundYAtLocal, darkSteel)
  buildStrongback(add, strongbackSteel, darkSteel, accessWhite)

  // ---- 固定勤务塔 ----
  {
    const [dx, dz] = FSS_ANCHOR
    const towerHeight = 82
    const fss = latticeTowerGeometry({ width: 10, depth: 10, height: towerHeight, bayHeight: 7.5,
      columnSize: 0.7, braceSize: 0.28, platformEvery: 2 })
    const roof = new THREE.BoxGeometry(10, 0.46, 10).translate(0, towerHeight - 0.23, 0)
    add(mergeAll([fss, roof]), towerSteel, dx, dz, 'fixed-service-structure')
    // 朝箭侧和顶部节间保留格构，核心电梯井及其余三面为深色波纹板。
    const cladding = [
      worldScaledBoxGeometry(3.4, 78, 3.9, 5).translate(1.3, 39, 0),
      worldScaledBoxGeometry(0.2, 65, 9.4, 4).translate(4.81, 32.5, 0),
      worldScaledBoxGeometry(9.2, 65, 0.2, 4).translate(0.18, 32.5, -4.81),
      worldScaledBoxGeometry(9.2, 61.5, 0.2, 4).translate(0.18, 30.75, 4.81),
    ]
    add(mergeAll(cladding), fssCladding, dx, dz, 'fss-cladding')

    // 通道臂在 62 m 高处沿东南方向收起，末端是加宽的登舱室。
    const armY = 62
    const armYaw = THREE.MathUtils.degToRad(22)
    const arm = mergeAll([
      new THREE.BoxGeometry(2.7, 2.7, 18.5).translate(0, armY, 9.25),
      new THREE.BoxGeometry(3.6, 3.25, 3.5).translate(0, armY, 20.25),
    ])
    const windows: THREE.BufferGeometry[] = []
    for (const side of [-1, 1]) {
      for (const z of [3.5, 6.25, 9, 11.75, 14.5, 17.25]) {
        windows.push(new THREE.BoxGeometry(0.06, 0.83, 2.58).translate(side * 1.36, armY + 0.33, z))
      }
      windows.push(new THREE.BoxGeometry(0.06, 0.96, 1.88).translate(side * 1.81, armY + 0.4, 20.25))
    }
    add(arm.rotateY(armYaw).translate(1.15, 0, 4.5), accessWhite, dx, dz, 'crew-access-arm')
    add(mergeAll(windows).rotateY(armYaw).translate(1.15, 0, 4.5), accessGlass, dx, dz, 'crew-access-arm-windows')

    const mastTop = towerHeight + 24
    const mast = new THREE.CylinderGeometry(0.17, 0.48, mastTop - towerHeight, 10)
    add(mast.translate(0, (towerHeight + mastTop) / 2, 0), towerSteel, dx, dz, 'lightning-mast')

    // 桅杆顶部各引一根接地线到场坪南北边缘，线段以塔脚为原点以保留远 ENU 下的精度。
    const towerGroundY = groundYAtLocal(dx, dz)
    const anchorHeight = 1.2
    const anchors: THREE.BufferGeometry[] = []
    const lines = ([[-72, -54], [dx, 72]] as const).map(([anchorX, anchorZ]) => {
      anchors.push(atAnchor(worldScaledBoxGeometry(3, anchorHeight, 3, 3).translate(0, anchorHeight / 2, 0), anchorX, anchorZ))
      return catenaryPoints(new THREE.Vector3(0, mastTop, 0),
        new THREE.Vector3(anchorX - dx, groundYAtLocal(anchorX, anchorZ) - towerGroundY + anchorHeight, anchorZ - dz), 0.022)
    })
    add(mergeAll(anchors), concrete, 0, 0, 'lightning-anchors')
    const wireGeometry = polylinesToSegments(lines)
    const wireMaterial = new THREE.LineBasicMaterial({ color: 0x2e3033 })
    const wires = new THREE.LineSegments(wireGeometry, wireMaterial)
    wires.name = 'lightning-catenary'
    wires.position.set(offset.x + dx, towerGroundY, offset.z + dz)
    group.add(wires)
    track(wireGeometry, wireMaterial)
  }

  // ---- 水塔：收分格构腿 + 椭球水箱 + 中央立管 ----
  {
    const [dx, dz] = WATER_TOWER_ANCHOR
    const legHeight = 46
    add(
      latticeTowerGeometry({ width: 11, depth: 11, height: legHeight, taper: 0.55, bayHeight: 7.5, columnSize: 0.6, braceSize: 0.22 }),
      towerSteel,
      dx,
      dz,
    )
    add(pipeGeometry(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, legHeight, 0), 0.8, 12), tankPaint, dx, dz)
    const tankRadius = 9
    const tank = new THREE.SphereGeometry(tankRadius, 32, 20)
    tank.scale(1, 0.75, 1)
    tank.translate(0, legHeight + tankRadius * 0.75, 0)
    add(tank, tankPaint, dx, dz)
  }

  // ---- 储罐区：混凝土场地、液氧球罐、煤油卧罐、氦气瓶组、管廊 ----
  {
    const apron = worldScaledBoxGeometry(56, 0.2, 44, 14)
    apron.translate(0, 0.1, 0)
    add(apron, concrete, TANK_APRON_ANCHOR[0], TANK_APRON_ANCHOR[1])

    const [lx, lz] = LOX_SPHERE_ANCHOR
    const skirt = new THREE.CylinderGeometry(5.5, 6, 4.5, 24)
    skirt.translate(0, 2.45, 0)
    add(skirt, tankPaint, lx, lz)
    const sphere = new THREE.SphereGeometry(9, 40, 28)
    sphere.translate(0, 0.2 + 3.6 + 9, 0)
    add(sphere, tankPaint, lx, lz)

    const saddles: THREE.BufferGeometry[] = []
    for (const [tx, tz] of RP1_TANK_ANCHORS) {
      const tankLength = 18
      const tankRadius = 2.6
      const body = new THREE.CylinderGeometry(tankRadius, tankRadius, tankLength, 28)
      body.rotateZ(Math.PI / 2)
      body.translate(0, 0.2 + 1.3 + tankRadius, 0)
      const tank: THREE.BufferGeometry[] = [body]
      for (const end of [-1, 1]) {
        const cap = new THREE.SphereGeometry(tankRadius, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2)
        cap.scale(1, 0.35, 1)
        cap.rotateZ(-end * (Math.PI / 2))
        cap.translate(end * (tankLength / 2), 0.2 + 1.3 + tankRadius, 0)
        tank.push(cap)
      }
      add(mergeAll(tank), tankPaint, tx, tz)
      for (const sx of [-6, 0, 6]) {
        const saddle = worldScaledBoxGeometry(1.0, 2.0, 4.2, 2)
        saddle.translate(sx, 0.2 + 1.0, 0)
        saddles.push(atAnchor(saddle, tx, tz))
      }
    }
    add(mergeAll(saddles), concrete, 0, 0, 'rp1-tank-saddles')

    {
      const [hx, hz] = HELIUM_BANK_ANCHOR
      const bottles: THREE.BufferGeometry[] = []
      for (let row = 0; row < 2; row++) {
        for (let k = 0; k < 4; k++) {
          const y = 0.2 + 0.9 + row * 1.35
          bottles.push(pipeGeometry(new THREE.Vector3(-5, y, k * 1.35 - 2), new THREE.Vector3(5, y, k * 1.35 - 2), 0.6, 14))
        }
      }
      add(mergeAll(bottles), tankPaint, hx, hz)
      const rack: THREE.BufferGeometry[] = []
      for (const sx of [-4, 0, 4]) {
        rack.push(beamGeometry(new THREE.Vector3(sx, 0.2, -3), new THREE.Vector3(sx, 3.2, -3), 0.25))
        rack.push(beamGeometry(new THREE.Vector3(sx, 0.2, 3), new THREE.Vector3(sx, 3.2, 3), 0.25))
        rack.push(beamGeometry(new THREE.Vector3(sx, 3.2, -3), new THREE.Vector3(sx, 3.2, 3), 0.25))
      }
      add(mergeAll(rack), darkSteel, hx, hz)
    }

    // 管廊：储罐区 → 支座北侧，避开导流槽挡墙（|z| ≤ 7）。几何以起点地面为基准，
    // 沿途曲率差（百米内毫米级）忽略。
    {
      const [sx, sz] = PIPE_RACK_START
      const [ex, ez] = PIPE_RACK_END
      const length = Math.hypot(ex - sx, ez - sz)
      const dirX = (ex - sx) / length
      const dirZ = (ez - sz) / length
      const parts: THREE.BufferGeometry[] = []
      const supports = Math.floor(length / 8)
      for (let k = 0; k <= supports; k++) {
        const along = (k / supports) * length
        const px = dirX * along
        const pz = dirZ * along
        parts.push(beamGeometry(new THREE.Vector3(px, 0.15, pz), new THREE.Vector3(px, 3.2, pz), 0.3))
        parts.push(
          beamGeometry(
            new THREE.Vector3(px - dirZ * 1.1, 3.2, pz + dirX * 1.1),
            new THREE.Vector3(px + dirZ * 1.1, 3.2, pz - dirX * 1.1),
            0.25,
          ),
        )
      }
      add(mergeAll(parts), darkSteel, sx, sz)
      const pipes: THREE.BufferGeometry[] = []
      for (const [side, radius] of [
        [-0.5, 0.28],
        [0.5, 0.2],
      ] as const) {
        const ox = -dirZ * side
        const oz = dirX * side
        pipes.push(
          pipeGeometry(
            new THREE.Vector3(ox, 3.35 + radius, oz),
            new THREE.Vector3(ox + dirX * length, 3.35 + radius, oz + dirZ * length),
            radius,
            10,
          ),
        )
      }
      add(mergeAll(pipes), pipeSteel, sx, sz)
    }
  }

  // ---- 水平总装厂房 HIF：波纹墙 + 山墙屋顶 + 朝发射台的大门 + 附楼 ----
  {
    const [hx, hz] = HIF_ANCHOR
    const hall = worldScaledBoxGeometry(90, 20, 45, 8)
    hall.translate(0, 10, 0)
    add(hall, hangarWall, hx, hz)
    const roofShape = new THREE.Shape()
    roofShape.moveTo(-22.5, 0)
    roofShape.lineTo(22.5, 0)
    roofShape.lineTo(0, 4.5)
    roofShape.closePath()
    const roof = new THREE.ExtrudeGeometry(roofShape, { depth: 90, bevelEnabled: false })
    // 形状在 XY、沿 +Z 拉伸；绕 Y 转 90° 后拉伸方向变成 +X，三角截面落在 Z-Y 平面
    roof.rotateY(Math.PI / 2)
    roof.translate(-45, 20, 0)
    add(roof, roofPanel, hx, hz)
    const door = new THREE.BoxGeometry(0.4, 17, 32)
    door.translate(45.2, 8.5, 0)
    add(door, doorPanel, hx, hz)
    const [ax, az] = HIF_ANNEX_ANCHOR
    const annex = worldScaledBoxGeometry(34, 9, 18, 8)
    annex.translate(0, 4.5, 0)
    add(annex, hangarWall, ax, az)
  }

  // ---- 道路：HIF → 发射台（沥青 + 中线）----
  {
    const [roadDx, roadDz] = HIF_ANCHOR
    const roadLength = Math.hypot(roadDx, roadDz)
    // 绕 Y 转 θ 后 +X 指向 (cosθ, 0, −sinθ)；要指向 (dx, dz) 方向需 θ = −atan2(dz, dx)
    const roadAngle = -Math.atan2(roadDz, roadDx)
    const road = worldScaledBoxGeometry(roadLength, 0.2, 9, 9)
    road.translate(0, 0.1, 0)
    const roadMesh = add(road, asphalt, roadDx / 2, roadDz / 2)
    roadMesh.rotation.y = roadAngle
    const centerLine = new THREE.BoxGeometry(roadLength - 20, 0.02, 0.18)
    centerLine.translate(0, 0.21, 0)
    const lineMesh = add(centerLine, markingYellow, roadDx / 2, roadDz / 2)
    lineMesh.rotation.y = roadAngle
  }

  // ---- 场坪灯杆环 ----
  const poles: THREE.BufferGeometry[] = []
  const heads: THREE.BufferGeometry[] = []
  for (let k = 0; k < 6; k++) {
    // 东北与正北机位的视线都落在两杆之间。
    const a = (k / 6) * Math.PI * 2
    const dx = 78 * Math.cos(a)
    const dz = 78 * Math.sin(a)
    poles.push(atAnchor(pipeGeometry(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 24, 0), 0.25), dx, dz))
    poles.push(atAnchor(new THREE.BoxGeometry(1.25, 0.48, 1.25).translate(0, 0.24, 0), dx, dz))
    const head = new THREE.BoxGeometry(1.4, 0.5, 0.9)
    head.translate(0, 24.25, 0)
    heads.push(atAnchor(head, dx, dz))
    // 隔一根杆装一盏泛光灯，照向箭体中段：夜间发射时被照亮的白色箭体是画面主角
    if (k % 2 === 0) {
      addFloodlight(
        group,
        new THREE.Vector3(offset.x + dx, groundYAtLocal(dx, dz) + 24, offset.z + dz),
        new THREE.Vector3(offset.x, padGroundY + 20, offset.z),
        4000,
        0.45,
      )
    }
  }
  add(mergeAll(poles), darkSteel, 0, 0, 'launch-pad-light-poles')
  add(mergeAll(heads), lampHead, 0, 0, 'launch-pad-light-heads')

  return group
}

/**
 * 支座：箭体收起态最低几何（喷管出口）坐在支座顶面上，顶面高度只能从
 * rocket.ts 的 `NOZZLE_GROUND_GAP` 反解（见 world.test 的对齐断言）。
 *
 * 结构：四条箱形支腿 + 腿间横撑 + 顶面环（`launch-mount-top`，零厚度、恰在设计
 * 高度）+ 环下裙板 + 四个压紧装置（hold-down clamp）。压紧装置立在顶面环上、
 * 高度恰好够到一级箭体底面（`GROUND_CLEARANCE − NOZZLE_GROUND_GAP` = 1.1 m），
 * 留 2 cm 缝——箭体看起来是被夹住的，而不是悬在环上方。方位与收起的着陆腿
 * （45° 系列）错开，取 0°/90°/180°/270°。
 */
function buildLaunchMount(
  parentGroup: THREE.Group,
  add: (geometry: THREE.BufferGeometry, material: THREE.Material, dxM: number, dzM: number, name?: string, parent?: THREE.Object3D) => THREE.Mesh,
  groundYAtLocal: (dxM: number, dzM: number) => number,
  steel: THREE.Material,
): void {
  const mountGroup = new THREE.Group()
  mountGroup.name = 'launch-mount'
  parentGroup.add(mountGroup)

  const groundY = groundYAtLocal(0, 0)
  const mountTop = NOZZLE_GROUND_GAP // 相对支座中心地面

  const legOffset = 2.4
  const legSize = 0.7
  const legBearings = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4]
  for (const bearing of legBearings) {
    const dx = legOffset * Math.sin(bearing)
    const dz = -legOffset * Math.cos(bearing)
    // 腿顶对齐支座顶面的绝对高度——腿脚落在各自地面上，高度差由曲率决定
    const legHeight = groundY + mountTop - groundYAtLocal(dx, dz) - 0.01
    const leg = new THREE.BoxGeometry(legSize, legHeight, legSize)
    leg.translate(0, legHeight / 2, 0)
    add(leg, steel, dx, dz, '', mountGroup)
  }

  // 环下裙板：开口圆管，从环下 0.5 m 到环下 1 cm（不与零厚度的顶面环共面）
  const skirt = new THREE.CylinderGeometry(3.2, 3.2, 0.49, 32, 1, true)
  skirt.translate(0, mountTop - 0.01 - 0.245, 0)
  add(skirt, steel, 0, 0, 'launch-mount-skirt', mountGroup)

  const topGeometry = new THREE.RingGeometry(2.0, 3.2, 32)
  topGeometry.rotateX(-Math.PI / 2)
  topGeometry.translate(0, mountTop, 0)
  const topMaterial = new THREE.MeshStandardMaterial({ color: 0x55585c, metalness: 0.55, roughness: 0.5, side: THREE.DoubleSide })
  add(topGeometry, topMaterial, 0, 0, 'launch-mount-top', mountGroup)

  // 压紧装置：径向 1.9 → 2.7 m，高 1.08 m（够到箭体底面，留 2 cm）
  const clampHeight = 2.1 - NOZZLE_GROUND_GAP - 0.02
  for (const bearing of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
    const clamp = new THREE.BoxGeometry(0.8, clampHeight, 0.55)
    clamp.translate(2.3, mountTop + 0.005 + clampHeight / 2, 0)
    clamp.rotateY(bearing)
    add(clamp, steel, 0, 0, '', mountGroup)
  }
}

/**
 * 起竖架（strongback）：箭体旁的格构立架，发射前后倾约 1.5° 让开箭体，带一级、
 * 二级两道脐带臂。
 *
 * 后倾绕**远离箭体那条底边**转，所以整个架子只会抬起、不会有任何顶点压到地面
 * 以下；倾角写进顶点（见文件头）。
 */
function buildStrongback(
  add: (geometry: THREE.BufferGeometry, material: THREE.Material, dxM: number, dzM: number, name?: string) => THREE.Mesh,
  steel: THREE.Material,
  darkSteel: THREE.Material,
  white: THREE.Material,
): void {
  const height = 65
  const tilt = (1.5 * Math.PI) / 180
  const farEdgeX = STRONGBACK_FACE_X + STRONGBACK_DEPTH_X
  const leanBack = (geometry: THREE.BufferGeometry) => geometry.translate(-farEdgeX, 0, 0)
    .rotateZ(-tilt).translate(farEdgeX, 0, 0)

  const frame = latticeTowerGeometry({
    width: STRONGBACK_DEPTH_X,
    depth: 3.0,
    height,
    bayHeight: 3.6,
    columnSize: 0.35,
    braceSize: 0.14,
  })
  frame.translate(STRONGBACK_ANCHOR[0], 0, 0)
  add(leanBack(frame), steel, 0, 0, 'strongback')

  // 白色二级夹爪收在起竖架南侧，留出东北机位对箭体的视线。
  const clawProfile = new THREE.Shape([
    new THREE.Vector2(1.05, height - 3.2), new THREE.Vector2(5.75, height - 4.5),
    new THREE.Vector2(5.75, height), new THREE.Vector2(2.2, height),
  ])
  const claw: THREE.BufferGeometry[] = [2.45, 3.6].map(z => new THREE.ExtrudeGeometry(clawProfile, { depth: 0.52, bevelEnabled: false })
    .translate(0, 0, z - 0.26))
  claw.push(new THREE.BoxGeometry(0.92, 2.35, 2.5).translate(5.25, height - 2.35, 2.67))
  add(leanBack(mergeAll(claw)), white, 0, 0, 'strongback-claw')

  const hinge = new THREE.BoxGeometry(3.2, 1.6, 3.6).translate(STRONGBACK_ANCHOR[0], 0.8, 0)
  const base: THREE.BufferGeometry[] = [hinge]
  for (const z of [-1.45, 1.45]) {
    base.push(new THREE.BoxGeometry(8.6, 0.68, 0.63).translate(7.7, 0.34, z))
    const foot = new THREE.Vector3(11.4, 0.92, z)
    const rod = new THREE.Vector3(5.98, 9.2, z)
    const sleeve = foot.clone().lerp(rod, 0.61)
    base.push(pipeGeometry(foot, sleeve, 0.43, 10), pipeGeometry(sleeve, rod, 0.2, 8))
  }
  add(mergeAll(base), darkSteel, 0, 0, 'strongback-base')

  // 脐带臂：从立架近箭面水平伸到箭体外壁外 0.15 m。立架后倾后近箭面随高度外移。
  const arms: THREE.BufferGeometry[] = []
  for (const armHeight of [16, 50]) {
    const faceX = STRONGBACK_FACE_X + (armHeight * Math.sin(tilt) - (farEdgeX - STRONGBACK_FACE_X) * (1 - Math.cos(tilt)))
    const tipX = 1.83 + 0.15
    for (const z of [-0.6, 0.6]) {
      arms.push(beamGeometry(new THREE.Vector3(faceX, armHeight, z), new THREE.Vector3(tipX, armHeight, z), 0.25))
    }
    const plate = new THREE.BoxGeometry(0.3, 1.2, 1.6)
    plate.translate(tipX + 0.15, armHeight, 0)
    arms.push(plate)
  }
  add(mergeAll(arms), darkSteel, 0, 0)
}
