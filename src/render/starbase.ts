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
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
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
const MOUNT_COLUMN_STANDOFF = 9.3
const MOUNT_COLUMN_RADIUS = 1.7
/** 夹爪：20 个，内侧离箭体外壁（半径 4.5 m）留 0.25 m */
const CLAMP_COUNT = 20
const CLAMP_INNER_RADIUS = 4.75
const CLAMP_RADIAL = 0.7
const CLAMP_HEIGHT = 1.2
/** 塔：九节桁架与开放式顶架合计 TOWER.height。 */
const TOWER_LATTICE_HEIGHT = 140
const TOWER_BAY_HEIGHT = TOWER_LATTICE_HEIGHT / 9
const TOWER_COLUMN_SIZE = 1.25
const TOWER_BRACE_SIZE = 0.55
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
/** 两排储罐沿 Z 错开，从东侧机位能看到各罐的轮廓。 */
const TANK_FARM: ReadonlyArray<readonly [dx: number, dz: number]> = [
  [-106, -12], [-106, 6], [-106, 24], [-106, 42],
  [-153, -3], [-153, 15], [-153, 33], [-153, 51],
]
const TANK_RADIUS = 4.5
const TANK_HEIGHT = 24
const CRYO_FEED_X = -71
const CRYO_FEED_Z = -3.6
const CRYO_FEED_HEIGHT = 3.7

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
  // 从单位盒底面缩放，避免半高先存入 Float32 后平移时抬高或压低接触面。
  return new THREE.BoxGeometry(sx, 1, sz).translate(0, 0.5, 0).scale(1, sy, 1).translate(x, y0, z)
}

/** 同一批次用顶点色区分混凝土、钢件和喷口。 */
function tint(geometry: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const rgb = new THREE.Color(color)
  const colors = new Float32Array(geometry.getAttribute('position').count * 3)
  for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i)
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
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
  const structural = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.24, roughness: 0.76 })
  const sootSteel = surfaceMaterial(deckTex, { vertexColors: true, metalness: 0.42 })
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

  const columns: THREE.BufferGeometry[] = []
  const deluge = new THREE.TorusGeometry(6.2, 0.35, 6, 40)
  const delugeY = tableBottom - 0.7
  const delugeParts: THREE.BufferGeometry[] = [deluge.rotateX(Math.PI / 2).translate(0, delugeY, 0)]
  const plinthHeight = 2.05
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2
    const x = Math.cos(angle)
    const z = Math.sin(angle)
    const plinth = new THREE.CylinderGeometry(1.86, 2.35, plinthHeight, 8)
    columns.push(tint(plinth.translate(x * MOUNT_COLUMN_STANDOFF, apronTop + plinthHeight / 2, z * MOUNT_COLUMN_STANDOFF), 0x8f8d84))
    const leg = cylinderFrom(apronTop + plinthHeight, MOUNT_COLUMN_RADIUS, tableBottom - apronTop - plinthHeight, 12)
    columns.push(tint(leg.translate(x * MOUNT_COLUMN_STANDOFF, 0, z * MOUNT_COLUMN_STANDOFF), 0x696f76))

    const elbow = new THREE.Vector3(x * 7.63, delugeY, z * 7.63)
    delugeParts.push(pipeGeometry(new THREE.Vector3(x * 6.2, delugeY, z * 6.2), elbow, 0.27, 6))
    delugeParts.push(pipeGeometry(elbow, new THREE.Vector3(elbow.x, apronTop + 1.44, elbow.z), 0.27, 6))
  }
  add(mergeAll(columns), structural, 'launch-mount-columns')

  const clamps = Array.from({ length: CLAMP_COUNT }, (_, i) => {
    const angle = (i / CLAMP_COUNT) * Math.PI * 2
    const geometry = new THREE.BoxGeometry(CLAMP_RADIAL, CLAMP_HEIGHT, 0.9)
    geometry.translate(CLAMP_INNER_RADIUS + CLAMP_RADIAL / 2, mountTop + CLAMP_HEIGHT / 2, 0)
    geometry.rotateY(-angle)
    return geometry
  })
  add(mergeAll(clamps), deckSteel, 'mount-clamps')

  // 斜坡围堰托住两级水冷钢板。低面数的环沿与暗孔共用一张钢板贴图。
  const plateTop = apronTop + 1.6
  const plateProfile = [
    [0, apronTop], [9.5, apronTop], [9.5, apronTop + 0.3],
    [7.65, apronTop + 1.18], [6.55, apronTop + 1.18], [6.45, plateTop], [0, plateTop],
  ].map(([r, y]) => new THREE.Vector2(r, y))
  const plate = [tint(new THREE.LatheGeometry(plateProfile, 32), 0x9ea4a8)]
  for (const [radius, count] of [[2.25, 6], [4.85, 12]] as const) {
    for (let i = 0; i < count; i++) {
      const angle = (i + 0.5) * Math.PI * 2 / count
      const x = radius * Math.cos(angle)
      const z = radius * Math.sin(angle)
      const lip = new THREE.RingGeometry(0.21, 0.34, 8).rotateX(-Math.PI / 2).translate(x, plateTop + 0.045, z)
      const hole = new THREE.CircleGeometry(0.212, 8).rotateX(-Math.PI / 2).translate(x, plateTop + 0.02, z)
      plate.push(tint(lip, 0xb6babd), tint(hole, 0x191c20))
    }
  }
  add(mergeAll(plate), sootSteel, 'flame-deflector')
  add(mergeAll(delugeParts), deckSteel, 'deluge-ring')

  // 西侧一级快断护罩向台面倾斜，低温管沿轴线西侧通往罐区。
  const bqdProfile = new THREE.Shape([
    new THREE.Vector2(-19.5, apronTop), new THREE.Vector2(-10.8, apronTop),
    new THREE.Vector2(-10.2, mountTop - 0.9), new THREE.Vector2(-16, mountTop + 3.5),
    new THREE.Vector2(-18.6, mountTop + 3.5),
  ])
  const shield = new THREE.ExtrudeGeometry(bqdProfile, { depth: 2.8, bevelEnabled: false })
  shield.translate(0, 0, CRYO_FEED_Z - 1.4)
  const feedY = groundY + CRYO_FEED_HEIGHT
  const pipeBend = new THREE.Vector3(-23, feedY, CRYO_FEED_Z)
  const bqd = [
    shield,
    boxFrom(-10.95, mountTop - 2.8, CRYO_FEED_Z, 2.4, 2.8, 2.25),
    pipeGeometry(new THREE.Vector3(CRYO_FEED_X, feedY, CRYO_FEED_Z), pipeBend, 0.56, 10),
    pipeGeometry(pipeBend, new THREE.Vector3(-18.7, apronTop + 7.1, CRYO_FEED_Z), 0.56, 10),
  ]
  for (const x of [-60, -44, -28]) bqd.push(boxFrom(x, apronTop, CRYO_FEED_Z, 0.62, feedY - apronTop, 0.8))
  add(mergeAll(bqd), armSteel, 'booster-quick-disconnect')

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
  // 开放式顶架坐在桁架主柱上。塔后的绞盘房和垂直管廊共用同一批次。
  const latticeTop = towerBaseY + TOWER_LATTICE_HEIGHT - TOWER_COLUMN_SIZE / 2
  const rodBase = towerBaseY + TOWER.height
  const half = TOWER.width / 2
  const rearZ = TOWER_CENTER_Z - half
  const housing = [
    boxFrom(0, apronTop, TOWER_CENTER_Z, TOWER.width + 3, 1.0, TOWER.width + 3),
    boxFrom(0, latticeTop, TOWER_CENTER_Z, TOWER.width, 0.48, TOWER.width),
    boxFrom(0, latticeTop + 0.48, TOWER_CENTER_Z - 1.6, 4.1, 3.55, 4.2),
    boxFrom(0, apronTop, rearZ - 5.05, 9.8, 6.2, 7.8),
    boxFrom(0, apronTop + 6.2, rearZ - 5.05, 10.2, 0.28, 8.2),
  ]
  for (const side of [-1, 1]) {
    const edge = side * (half - 0.35)
    for (const z of [TOWER_CENTER_Z + half - 0.58, TOWER_CENTER_Z - half + 0.58]) {
      housing.push(boxFrom(side * (half - TOWER_COLUMN_SIZE / 2), latticeTop, z, 1.15, rodBase - latticeTop - 1.12, 1.15))
      housing.push(boxFrom(edge, rodBase - 1.12, z, 0.16, 1.12, 0.16))
    }
    housing.push(boxFrom(edge, rodBase - 1.64, TOWER_CENTER_Z, 0.78, 0.55, TOWER.width))
    housing.push(boxFrom(edge, rodBase - 0.12, TOWER_CENTER_Z, 0.12, 0.12, TOWER.width - 0.7))
    housing.push(boxFrom(0, rodBase - 0.12, TOWER_CENTER_Z + edge, TOWER.width - 0.7, 0.12, 0.12))
    housing.push(boxFrom(0, rodBase - 1.64, TOWER_CENTER_Z + edge, TOWER.width, 0.55, 0.78))
    const pipeX = side * 0.85
    housing.push(pipeGeometry(new THREE.Vector3(pipeX, apronTop + 6.2, rearZ - 1.42), new THREE.Vector3(pipeX, latticeTop + 1.4, rearZ - 1.42), 0.25))
  }
  for (const x of [-2.8, 0, 2.8]) {
    const axle = new THREE.CylinderGeometry(1.68, 1.68, 0.68, 12).rotateZ(Math.PI / 2)
    housing.push(axle.translate(x, latticeTop + 2.38, TOWER_CENTER_Z + 2.95))
  }
  housing.push(boxFrom(0, latticeTop + 0.48, TOWER_CENTER_Z + 2.95, 8.2, 0.78, 2.55))
  for (const y of [12, 36, 60, 84, 108, 132]) {
    housing.push(boxFrom(0, towerBaseY + y, rearZ - 0.85, 2.8, 0.36, 1.9))
  }
  add(mergeAll(housing), armSteel, 'tower-top-housing')

  add(
    pipeGeometry(new THREE.Vector3(0, latticeTop + 3.8, TOWER_CENTER_Z - 1.6), new THREE.Vector3(0, rodBase + LIGHTNING_ROD_HEIGHT, TOWER_CENTER_Z - 1.6), 0.25),
    railSteel,
    'lightning-rod',
  )

  // 航空障碍灯：塔四角每隔约四分之一塔高一圈
  const obstruction: THREE.BufferGeometry[] = []
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      const lamp = new THREE.IcosahedronGeometry(0.45)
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
    const topY = -TOWER.catchRailHeight
    const chordHeight = 0.36
    const chordWidth = TOWER.catchRailWidth
    const rootLength = 4.1
    const armLength = TOWER.armLength
    const bottomY = (z: number) => -TOWER.armDepth + 0.9 * z / armLength
    const truss = [boxFrom(0, -TOWER.armDepth, rootLength / 2, TOWER.armWidth, TOWER.armDepth + topY, rootLength)]
    for (const edge of [-1, 1]) {
      const x = edge * (TOWER.armWidth - chordWidth) / 2
      truss.push(boxFrom(x, topY - chordHeight, armLength / 2, chordWidth, chordHeight, armLength))
      const lower = boxFrom(x, -TOWER.armDepth, armLength / 2, chordWidth, chordHeight, armLength)
      const positions = lower.getAttribute('position')
      for (let i = 0; i < positions.count; i++) {
        positions.setY(i, positions.getY(i) + 0.9 * positions.getZ(i) / armLength)
      }
      lower.computeVertexNormals()
      truss.push(lower)
      for (let bay = 0; bay < 6; bay++) {
        const z0 = THREE.MathUtils.lerp(rootLength, armLength - 0.2, bay / 6)
        const z1 = THREE.MathUtils.lerp(rootLength, armLength - 0.2, (bay + 1) / 6)
        const up = bay % 2 === 0
        const y0 = up ? bottomY(z0) + chordHeight / 2 : topY - chordHeight / 2
        const y1 = up ? topY - chordHeight / 2 : bottomY(z1) + chordHeight / 2
        truss.push(beamGeometry(new THREE.Vector3(x, y0, z0), new THREE.Vector3(x, y1, z1), 0.22))
        if (edge < 0) {
          const tieY = up ? bottomY(z0) : topY - chordHeight
          truss.push(boxFrom(0, tieY, z0, TOWER.armWidth, 0.22, 0.22))
        }
      }
    }
    truss.push(boxFrom(0, bottomY(armLength), armLength - 0.15, TOWER.armWidth, topY - bottomY(armLength), 0.3))
    // 顶弦和导轨都从单位高度缩放，接缝共用精确的 -catchRailHeight。
    const beam = mergeAll(truss).scale(1, 1 / TOWER.catchRailHeight, 1)
    const beamPositions = beam.getAttribute('position')
    const beamBottom = -TOWER.armDepth / TOWER.catchRailHeight
    for (let i = 0; i < beamPositions.count; i++) {
      const y = beamPositions.getY(i)
      beamPositions.setY(i, y >= -1 - 1e-6 ? -1 : Math.max(beamBottom, y))
    }
    add(beam, armSteel, 'catch-arm-beam', pivot).scale.y = TOWER.catchRailHeight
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
  const qdBeam = latticeTowerGeometry({ width: 1.4, depth: 1.8, height: QUICK_DISCONNECT_LENGTH - 1.5,
    bayHeight: 4.8, columnSize: 0.21, braceSize: 0.13 }).rotateX(Math.PI / 2).translate(0.7, 0, 0)
  const qdParts = [qdBeam, boxFrom(0.7, -0.8, QUICK_DISCONNECT_LENGTH - 1.58, 1.65, 1.6, 0.38)]
  for (const x of [0.08, 1.32]) {
    qdParts.push(boxFrom(x, -0.47, QUICK_DISCONNECT_LENGTH - 0.75, 0.42, 0.94, 1.55))
    qdParts.push(pipeGeometry(new THREE.Vector3(x, 0, QUICK_DISCONNECT_LENGTH - 0.74),
      new THREE.Vector3(x, 0, QUICK_DISCONNECT_LENGTH + 0.08), 0.24))
  }
  add(mergeAll(qdParts), armSteel, 'quick-disconnect-beam', quickDisconnect)

  // ---- 罐区 ----
  const tankProfile = [
    new THREE.Vector2(0, 0), new THREE.Vector2(TANK_RADIUS, 0),
    new THREE.Vector2(TANK_RADIUS, TANK_HEIGHT), new THREE.Vector2(4.12, TANK_HEIGHT + 1.28),
    new THREE.Vector2(3.0, TANK_HEIGHT + 2.44), new THREE.Vector2(1.64, TANK_HEIGHT + 2.95),
    new THREE.Vector2(0, TANK_HEIGHT + 3.14),
  ]
  const tanks = TANK_FARM.map(([dx, dz]) => new THREE.LatheGeometry(tankProfile, 20).translate(dx, groundYAtLocal(dx, dz) - groundY, dz))
  // 八座同构储罐保留索引，顶部和筒壁可复用顶点。
  add(mergeGeometries(tanks)!, tankPaint, 'tank-farm-tank').position.y = groundY
  for (const tank of tanks) tank.dispose()

  const infra: THREE.BufferGeometry[] = []
  for (const z of [-13, -1, 11, 23, 35, 47, 59]) {
    const x = -97
    const wallY = groundYAtLocal(x, z) - groundY
    infra.push(tint(boxFrom(x, wallY, z, 1.3, 5.6, 11.88), 0xe3e4de))
    infra.push(tint(boxFrom(x + 0.18, wallY, z - 6, 1.85, 5.87, 0.61), 0xbcbdb4))
  }
  const rackX = -91.5
  const pipeEnd = new THREE.Vector3(rackX, CRYO_FEED_HEIGHT, CRYO_FEED_Z)
  infra.push(tint(pipeGeometry(new THREE.Vector3(CRYO_FEED_X, CRYO_FEED_HEIGHT, CRYO_FEED_Z), pipeEnd, 0.56, 10), 0xd0d2d1))
  for (const [x, y, radius] of [[rackX, CRYO_FEED_HEIGHT, 0.56], [rackX - 0.95, 4.5, 0.38]] as const) {
    infra.push(tint(pipeGeometry(new THREE.Vector3(x, y, -16), new THREE.Vector3(x, y, 57), radius, 10), 0xd0d2d1))
  }
  for (const [x, z] of [[-79, CRYO_FEED_Z], ...[-16, 0, 16, 32, 48, 57].map(z => [rackX, z] as const)] as const) {
    const rackY = groundYAtLocal(x, z) - groundY
    infra.push(tint(boxFrom(x, rackY, z, 0.54, 4.62 - rackY, 0.65), 0x6a7177))
    infra.push(tint(boxFrom(x - 0.42, 3.02, z, 2.02, 0.27, 0.57), 0x6a7177))
  }
  add(mergeAll(infra), structural, 'tank-farm-infra').position.y = groundY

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
