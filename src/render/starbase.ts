/**
 * 星舰基地 2 号发射台（docs/13 §6.1）：轨道发射台、发射塔、滑车与夹臂、加注臂、
 * 罐区与夜间照明。
 *
 * 坐标：发射台中心（箭体轴线）在组原点的水平位置，地面高度取 `groundYAtLocal`；
 * Three x 向东、z 向南，塔在北侧（−z）。几何常量全部来自 `core/constants.ts::TOWER`，
 * 与 sim 层的夹臂运动学共用一份。
 *
 * 不变量（`starbase.test.ts` 逐条断言）：
 * - 发射台台面 `launch-mount-top` 顶面 = 地面 + `TOWER.mountTopHeight`，即起飞时箭底高度；
 * - 塔身朝发射台一侧的外表面到箭体轴线正好 `TOWER.faceToAxis`；
 * - 夹臂全合时两臂内侧在轴线处的间隙 = `TOWER.armClosedGap`；
 * - 固定设施底面不低于所在地面。
 */

import * as THREE from 'three'
import type { CatchMechanismState } from '@/types'
import { TOWER } from '@/core/constants'
import { beamGeometry, latticeTowerGeometry, mergeAll, pipeGeometry } from './structureGeometry'
import { concreteTextures, paintedMetalTextures, rustySteelTextures, steelDeckTextures, type SurfaceTextures } from './textures'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import type { TrackResource } from './launchComplex'

export interface StarbaseContext {
  /** 相对发射台中心偏移 (dx, dz) 处的地面世界 y */
  groundYAtLocal: (dxM: number, dzM: number) => number
  track: TrackResource
}

export interface Starbase {
  group: THREE.Group
  /** 按机构状态摆放滑车、夹臂与加注臂（每帧可调，只改变换不重建几何）。 */
  setMechanism(state: CatchMechanismState): void
}

/** 场坪：混凝土圆坪半径 (m) 与厚度 */
const APRON_RADIUS = 70
const APRON_THICKNESS = 0.3
/** 发射台台面：内孔半径（发动机从孔里朝下喷）、外半径、台面厚度 [近似] */
const MOUNT_HOLE_RADIUS = 5.2
const MOUNT_OUTER_RADIUS = 11
const MOUNT_TABLE_THICKNESS = 3
const MOUNT_COLUMN_RADIUS = 9.5
const MOUNT_COLUMN_SIZE = 2.4
/** 夹爪：20 个，内侧离箭体外壁（半径 4.5 m）留 0.25 m */
const CLAMP_COUNT = 20
const CLAMP_INNER_RADIUS = 4.75
const CLAMP_RADIAL = 0.7
const CLAMP_HEIGHT = 1.2
/** 塔：桁架高度（顶上再压一层绞车房，合计 TOWER.height）、节间高度、主柱与斜撑截面 [近似] */
const TOWER_LATTICE_HEIGHT = 140
const TOWER_BAY_HEIGHT = TOWER_LATTICE_HEIGHT / 15
const TOWER_COLUMN_SIZE = 1.1
const TOWER_BRACE_SIZE = 0.45
/** 塔中心到箭体轴线（z 向北为负） */
const TOWER_CENTER_Z = -(TOWER.faceToAxis + TOWER.width / 2)
/** 塔顶避雷针 */
const LIGHTNING_ROD_HEIGHT = 18
/** 滑车套环：比塔身每边宽 1.2 m，高 3.6 m，位于夹臂下方 */
const CARRIAGE_MARGIN = 1.2
const CARRIAGE_COLLAR_HEIGHT = 3.6
/** 夹臂铰点：塔面上、左右各偏 `armClosedGap/2 + armWidth/2`，两臂全合时平行 */
const ARM_PIVOT_X = TOWER.armClosedGap / 2 + TOWER.armWidth / 2
/** 夹臂顶面的捕获轨道：长度覆盖轴线前后各 7 m */
const CATCH_RAIL_LENGTH = 14
/** 加注臂：铰点高度、长度 [近似]，伸出时端头离箭体外壁约 1.5 m */
const QUICK_DISCONNECT_HEIGHT = 95
const QUICK_DISCONNECT_LENGTH = 16
/** 罐区：在发射台以西约 400 m [近似] */
const TANK_FARM: ReadonlyArray<readonly [dx: number, dz: number]> = [
  [-380, 40],
  [-380, 70],
  [-410, 40],
  [-410, 70],
  [-440, 55],
]
const TANK_RADIUS = 4.5
const TANK_HEIGHT = 24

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

function setRepeat(textures: SurfaceTextures, repeat: number): void {
  for (const texture of texturesOf(textures)) texture.repeat.set(repeat, repeat)
}

/** 以 `y0` 为底面的竖直圆柱（CylinderGeometry 默认以中心为原点）。 */
function cylinderFrom(y0: number, radius: number, height: number, segments = 32): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(radius, radius, height, segments)
  geometry.translate(0, y0 + height / 2, 0)
  return geometry
}

/** 以 (x, y0, z) 为底面中心的方盒。 */
function boxFrom(x: number, y0: number, z: number, sx: number, sy: number, sz: number): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(sx, sy, sz)
  geometry.translate(x, y0 + sy / 2, z)
  return geometry
}

export function buildStarbase(
  context: StarbaseContext,
  initial: CatchMechanismState = { armOpenAngle: TOWER.armMaxOpenAngle, carriageHeight: TOWER.boosterCatchHeight, quickDisconnectAngle: 0 },
): Starbase {
  const { groundYAtLocal, track } = context
  const group = new THREE.Group()
  group.name = 'starbase'
  const groundY = groundYAtLocal(0, 0)
  const apronTop = groundY + APRON_THICKNESS

  // ---- 材质 ----
  const concreteTex = concreteTextures({ slabs: 6, stains: 0.7, seed: 31 })
  setRepeat(concreteTex, 10)
  const deckTex = steelDeckTextures({ seed: 37 })
  const tankTex = paintedMetalTextures({
    baseColor: 0xe9e9e4,
    width: 256,
    height: 256,
    seamRows: [0.2, 0.4, 0.6, 0.8],
    seamColumns: 6,
    grime: 0.4,
    seed: 41,
  })
  const weatheredTex = rustySteelTextures({ baseColor: 0x5c6066, rust: 0.2, seed: 43 })
  const concrete = surfaceMaterial(concreteTex)
  const deckSteel = surfaceMaterial(deckTex, { metalness: 0.6 })
  const tankPaint = surfaceMaterial(tankTex, { metalness: 0.15 })
  const towerSteel = surfaceMaterial(weatheredTex, { metalness: 0.6 })
  const mountSteel = new THREE.MeshStandardMaterial({ color: 0x6d7177, metalness: 0.6, roughness: 0.5 })
  const armSteel = new THREE.MeshStandardMaterial({ color: 0x55595f, metalness: 0.65, roughness: 0.45 })
  const railSteel = new THREE.MeshStandardMaterial({ color: 0xb8bcc0, metalness: 0.85, roughness: 0.3 })
  const bumperYellow = new THREE.MeshStandardMaterial({ color: 0xd9a21b, roughness: 0.65 })
  const sootSteel = new THREE.MeshStandardMaterial({ color: 0x24262a, metalness: 0.5, roughness: 0.8 })
  const floodLamp = nightLampMaterial(0xfff1d0, 0.4, 8)
  const obstructionLamp = nightLampMaterial(0xff2a1a, 0.8, 12)

  const textures = [concreteTex, deckTex, tankTex, weatheredTex].flatMap(texturesOf)
  let texturesTracked = false
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string, parent: THREE.Object3D = group): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    parent.add(mesh)
    track(geometry, material, texturesTracked ? undefined : textures)
    texturesTracked = true
    return mesh
  }

  // ---- 场坪与发射台 ----
  add(cylinderFrom(groundY, APRON_RADIUS, APRON_THICKNESS, 96), concrete, 'pad-apron')

  const mountTop = groundY + TOWER.mountTopHeight
  const tableBottom = mountTop - MOUNT_TABLE_THICKNESS
  const tableProfile = [
    new THREE.Vector2(MOUNT_HOLE_RADIUS, tableBottom),
    new THREE.Vector2(MOUNT_OUTER_RADIUS, tableBottom),
    new THREE.Vector2(MOUNT_OUTER_RADIUS, mountTop),
    new THREE.Vector2(MOUNT_HOLE_RADIUS, mountTop),
    new THREE.Vector2(MOUNT_HOLE_RADIUS, tableBottom),
  ]
  add(new THREE.LatheGeometry(tableProfile, 64), mountSteel, 'launch-mount-top')

  const columns = Array.from({ length: 6 }, (_, i) => {
    const angle = (i / 6) * Math.PI * 2
    return boxFrom(
      MOUNT_COLUMN_RADIUS * Math.cos(angle),
      apronTop,
      MOUNT_COLUMN_RADIUS * Math.sin(angle),
      MOUNT_COLUMN_SIZE,
      tableBottom - apronTop,
      MOUNT_COLUMN_SIZE,
    )
  })
  add(mergeAll(columns), mountSteel, 'launch-mount-columns')

  const clamps = Array.from({ length: CLAMP_COUNT }, (_, i) => {
    const angle = (i / CLAMP_COUNT) * Math.PI * 2
    const geometry = new THREE.BoxGeometry(CLAMP_RADIAL, CLAMP_HEIGHT, 0.9)
    geometry.translate(CLAMP_INNER_RADIUS + CLAMP_RADIAL / 2, mountTop + CLAMP_HEIGHT / 2, 0)
    geometry.rotateY(-angle)
    return geometry
  })
  add(mergeAll(clamps), deckSteel, 'mount-clamps')

  // 台下导流板与喷淋环：正对台面内孔，积碳发黑
  add(cylinderFrom(apronTop, 7, 1.2, 48), sootSteel, 'flame-deflector')
  const deluge = new THREE.TorusGeometry(6.2, 0.35, 10, 64)
  deluge.rotateX(Math.PI / 2)
  deluge.translate(0, tableBottom - 0.7, 0)
  add(deluge, deckSteel, 'deluge-ring')

  // ---- 发射塔 ----
  const towerBaseY = groundYAtLocal(0, TOWER_CENTER_Z)
  const tower = latticeTowerGeometry({
    width: TOWER.width,
    depth: TOWER.width,
    height: TOWER_LATTICE_HEIGHT,
    bayHeight: TOWER_BAY_HEIGHT,
    columnSize: TOWER_COLUMN_SIZE,
    braceSize: TOWER_BRACE_SIZE,
    platformEvery: 4,
    platformThickness: 0.3,
  })
  tower.translate(0, towerBaseY, TOWER_CENTER_Z)
  add(tower, towerSteel, 'tower')
  // 绞车房底面贴住桁架主柱的实际顶端（主柱端点内缩半个截面，见 latticeTowerGeometry），
  // 顶面正好落在 TOWER.height
  const latticeTop = towerBaseY + TOWER_LATTICE_HEIGHT - TOWER_COLUMN_SIZE / 2
  add(
    mergeAll([
      boxFrom(0, latticeTop, TOWER_CENTER_Z, TOWER.width, towerBaseY + TOWER.height - latticeTop, TOWER.width),
      boxFrom(0, towerBaseY, TOWER_CENTER_Z, TOWER.width + 3, 1, TOWER.width + 3),
    ]),
    armSteel,
    'tower-top-housing',
  )
  const rodBase = towerBaseY + TOWER.height
  add(
    pipeGeometry(new THREE.Vector3(0, rodBase, TOWER_CENTER_Z), new THREE.Vector3(0, rodBase + LIGHTNING_ROD_HEIGHT, TOWER_CENTER_Z), 0.25),
    railSteel,
    'lightning-rod',
  )

  // 航空障碍灯：塔四角每隔约四分之一塔高一圈
  const half = TOWER.width / 2
  const obstruction: THREE.BufferGeometry[] = []
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      const lamp = new THREE.SphereGeometry(0.45, 10, 8)
      lamp.translate(sx * (half + 0.3), towerBaseY + TOWER.height * fraction + 0.6, TOWER_CENTER_Z + sz * (half + 0.3))
      obstruction.push(lamp)
    }
  }
  add(mergeAll(obstruction), obstructionLamp, 'tower-obstruction-lights')

  // ---- 滑车与夹臂（可动） ----
  const carriage = new THREE.Group()
  carriage.name = 'carriage'
  group.add(carriage)
  const outer = half + CARRIAGE_MARGIN
  const collarBottom = -TOWER.armDepth - CARRIAGE_COLLAR_HEIGHT
  const collar = [
    boxFrom(-outer + 0.6, collarBottom, TOWER_CENTER_Z, 1.2, CARRIAGE_COLLAR_HEIGHT, 2 * outer),
    boxFrom(outer - 0.6, collarBottom, TOWER_CENTER_Z, 1.2, CARRIAGE_COLLAR_HEIGHT, 2 * outer),
    boxFrom(0, collarBottom, TOWER_CENTER_Z - outer + 0.6, 2 * outer, CARRIAGE_COLLAR_HEIGHT, 1.2),
    boxFrom(0, collarBottom, TOWER_CENTER_Z + outer - 0.6, 2 * outer, CARRIAGE_COLLAR_HEIGHT, 1.2),
    // 两个铰座：夹臂根部的方墩，下接套环
    boxFrom(-ARM_PIVOT_X, collarBottom, -TOWER.faceToAxis - 1.2, 2.6, CARRIAGE_COLLAR_HEIGHT + TOWER.armDepth, 2.4),
    boxFrom(ARM_PIVOT_X, collarBottom, -TOWER.faceToAxis - 1.2, 2.6, CARRIAGE_COLLAR_HEIGHT + TOWER.armDepth, 2.4),
  ]
  add(mergeAll(collar), armSteel, 'carriage-collar', carriage)

  const arms: THREE.Object3D[] = []
  for (const side of [-1, 1] as const) {
    const pivot = new THREE.Group()
    pivot.name = side < 0 ? 'catch-arm-left' : 'catch-arm-right'
    pivot.position.set(side * ARM_PIVOT_X, 0, -TOWER.faceToAxis)
    carriage.add(pivot)
    const beam = new THREE.BoxGeometry(TOWER.armWidth, TOWER.armDepth - TOWER.catchRailHeight, TOWER.armLength)
    beam.translate(0, -(TOWER.armDepth + TOWER.catchRailHeight) / 2, TOWER.armLength / 2)
    add(beam, armSteel, 'catch-arm-beam', pivot)
    // 捕获轨道沿内侧边铺在顶面，正对箭体轴线；缓冲块贴在内侧面、轴线前后各一块，
    // 凸出内侧面 0.25 m——闭合后正好卡住 9 m 箭体，间隙不变量按臂梁本身量
    const innerX = -side * (TOWER.armWidth / 2)
    // 以局部 y=0 为承力面，再向下缩放至轨高，顶面精确等于 carriageHeight。
    const rail = new THREE.BoxGeometry(TOWER.catchRailWidth, 1, CATCH_RAIL_LENGTH)
    rail.translate(innerX + side * (TOWER.catchRailWidth / 2), -0.5, TOWER.faceToAxis)
    add(rail, railSteel, 'catch-rail', pivot).scale.y = TOWER.catchRailHeight
    const bumpers = [-3, 3].map((dz) => {
      const pad = new THREE.BoxGeometry(0.25, 1.6, 2.2)
      pad.translate(innerX - side * 0.125, -TOWER.armDepth / 2, TOWER.faceToAxis + dz)
      return pad
    })
    add(mergeAll(bumpers), bumperYellow, 'catch-bumpers', pivot)
    arms.push(pivot)
  }

  // ---- 加注臂（固定高度，绕塔面左缘的竖轴摆动） ----
  const quickDisconnect = new THREE.Group()
  quickDisconnect.name = 'quick-disconnect-arm'
  quickDisconnect.position.set(-half, towerBaseY + QUICK_DISCONNECT_HEIGHT, -TOWER.faceToAxis)
  group.add(quickDisconnect)
  const qdBeam = new THREE.BoxGeometry(1.4, 2, QUICK_DISCONNECT_LENGTH)
  qdBeam.translate(0.7, 0, QUICK_DISCONNECT_LENGTH / 2)
  add(qdBeam, armSteel, 'quick-disconnect-beam', quickDisconnect)

  // ---- 罐区 ----
  const tankGeometry = (): THREE.BufferGeometry =>
    mergeAll([cylinderFrom(0, TANK_RADIUS, TANK_HEIGHT, 32), new THREE.SphereGeometry(TANK_RADIUS, 24, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, TANK_HEIGHT, 0)])
  for (const [dx, dz] of TANK_FARM) {
    const mesh = add(tankGeometry(), tankPaint, 'tank-farm-tank')
    mesh.position.set(dx, groundYAtLocal(dx, dz), dz)
  }

  // ---- 夜间照明：塔顶两盏照发射台，地面三盏仰照箭体 ----
  const floodHeads: THREE.BufferGeometry[] = []
  const padAim = new THREE.Vector3(0, mountTop + 30, 0)
  for (const sx of [-1, 1]) {
    const position = new THREE.Vector3(sx * half, towerBaseY + TOWER.height - 4, -TOWER.faceToAxis + 0.5)
    addFloodlight(group, position, padAim, 9000, 0.55)
    floodHeads.push(boxFrom(position.x, position.y - 0.6, position.z + 0.5, 1.6, 1.2, 1))
  }
  for (const angle of [0.6, 2.2, 3.9]) {
    const x = 85 * Math.cos(angle)
    const z = 85 * Math.sin(angle)
    const baseY = groundYAtLocal(x, z)
    const position = new THREE.Vector3(x, baseY + 8, z)
    addFloodlight(group, position, new THREE.Vector3(0, mountTop + 40, 0), 8000, 0.45)
    floodHeads.push(beamGeometry(new THREE.Vector3(x, baseY, z), new THREE.Vector3(x, baseY + 7.4, z), 0.3))
    floodHeads.push(boxFrom(x, baseY + 7.4, z, 1.4, 1.2, 1.4))
  }
  add(mergeAll(floodHeads), floodLamp, 'starbase-floodlight-heads')

  function setMechanism(state: CatchMechanismState): void {
    carriage.position.y = groundY + state.carriageHeight
    arms[0]!.rotation.y = -state.armOpenAngle
    arms[1]!.rotation.y = state.armOpenAngle
    quickDisconnect.rotation.y = -state.quickDisconnectAngle
  }
  setMechanism(initial)

  return { group, setMechanism }
}
