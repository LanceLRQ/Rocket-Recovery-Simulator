/**
 * ASDS 无人驳船（docs/12 §4 S6）：通用远洋驳船改装的回收平台外形，不复制任何舰名、
 * 标识与品牌图案。
 *
 * 坐标：x 沿船长（艏艉）、z 沿船宽，原点在甲板中心；`deckTopY` 是触地平面。
 *
 * 不变量（world.test）：
 *   - `drone-ship-deck` 顶面 = `deckTopY`；`drone-ship-hull-draft` 紧接甲板底面向下
 *     `HULL_DRAFT_M`；`drone-ship-thruster`、`drone-ship-hull-shell` 是刻意占据甲板
 *     以下空间的部件。
 *   - 其余所有网格的**包围盒底面都贴在甲板顶面上**（0.1 m 容差只留给防 z-fighting
 *     的薄片）。所以离开甲板的部件（灯、雷达罩、机器人车身）都和它们的支撑结构
 *     合并成同一个网格；需要不同材质时用多材质分组，而不是拆成悬空的网格。
 */

import * as THREE from 'three'
import { RECOVERY_GEOMETRY } from '@/core/constants'
import type { TrackResource } from './launchComplex'
import { beamGeometry, mergeAll, pipeGeometry, triangularMastGeometry, worldScaledBoxGeometry } from './structureGeometry'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { addFloodlight, nightLampMaterial } from './siteLighting'
import {
  corrugatedTextures,
  hazardStripeTextures,
  rustySteelTextures,
  scorchDecalTexture,
  steelDeckTextures,
  type SurfaceTextures,
} from './textures'

const { deckLengthM: DECK_LENGTH, deckWidthM: DECK_WIDTH } = RECOVERY_GEOMETRY
const HULL_DRAFT_M = 6
/** 艏艉斜坡在甲板高度处向外伸出的长度 */
const RAKE_OVERHANG_M = 6
const MARKING_LIFT = 0.02

function texturesOf(t: SurfaceTextures): THREE.Texture[] {
  return [t.map, t.roughnessMap, ...(t.normalMap ? [t.normalMap] : [])]
}

function surface(t: SurfaceTextures, params: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ map: t.map, roughnessMap: t.roughnessMap, normalMap: t.normalMap ?? null, roughness: 1, ...params })
}

/** 两组几何合并成一个带材质分组的几何（组 0 / 组 1），供"结构 + 灯"这类同一网格两种材质的部件。 */
function mergeWithGroups(structure: THREE.BufferGeometry, accent: THREE.BufferGeometry): THREE.BufferGeometry {
  const a = structure.index ? structure.toNonIndexed() : structure
  const b = accent.index ? accent.toNonIndexed() : accent
  const merged = mergeGeometries([a, b], true)
  for (const g of new Set([structure, accent, a, b])) g.dispose()
  if (!merged) throw new Error('mergeWithGroups: mergeGeometries 失败')
  return merged
}

/**
 * 建驳船，返回名为 `target-site-complex` 的组。
 * @param freeboardM 干舷（甲板本体厚度），与 world.ts 海面下移量同一个值
 */
export function buildDroneShip(deckTopY: number, freeboardM: number, track: TrackResource): THREE.Group {
  const group = new THREE.Group()
  group.name = 'target-site-complex'
  const deckBottomY = deckTopY - freeboardM

  const deckTex = steelDeckTextures({ seed: 21 })
  const hullTex = rustySteelTextures({ baseColor: 0x3a3e43, rust: 0.55, seed: 31 })
  const wallTex = rustySteelTextures({ baseColor: 0x5b6067, rust: 0.3, seed: 33 })
  const stripeTex = hazardStripeTextures({ stripes: 4 })
  const containerTex = [0xb5541f, 0x2f5d8a, 0x8a8f94].map((c, i) => corrugatedTextures({ baseColor: c, ribs: 20, seed: 43 + i }))

  const deckSteel = surface(deckTex, { metalness: 0.45 })
  const hullSteel = surface(hullTex, { metalness: 0.4 })
  const wallSteel = surface(wallTex, { metalness: 0.4 })
  const stripes = surface(stripeTex)
  const containers = containerTex.map((t) => surface(t, { metalness: 0.3 }))
  const paint = new THREE.MeshStandardMaterial({ color: 0xe8e7e1, roughness: 0.6 })
  const darkSteel = new THREE.MeshStandardMaterial({ color: 0x33363a, metalness: 0.55, roughness: 0.5 })
  const yellowSteel = new THREE.MeshStandardMaterial({ color: 0xd6a12a, metalness: 0.35, roughness: 0.5 })
  const whiteDome = new THREE.MeshStandardMaterial({ color: 0xeeeeea, roughness: 0.45 })
  const navLight = nightLampMaterial(0xff3b2f, 1.6, 6)
  const workLight = nightLampMaterial(0xfff2d6, 0.5, 8)

  const textures = [deckTex, hullTex, wallTex, stripeTex, ...containerTex].flatMap(texturesOf)
  let texturesTracked = false
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material | THREE.Material[], name = ''): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    group.add(mesh)
    for (const m of Array.isArray(material) ? material : [material]) {
      track(geometry, m, texturesTracked ? undefined : textures)
      texturesTracked = true
    }
    return mesh
  }

  // ---- 船体 ----
  const deck = worldScaledBoxGeometry(DECK_LENGTH, freeboardM, DECK_WIDTH, 6)
  deck.translate(0, deckTopY - freeboardM / 2, 0)
  add(deck, deckSteel, 'drone-ship-deck')

  const draft = worldScaledBoxGeometry(DECK_LENGTH + 2, HULL_DRAFT_M, DECK_WIDTH + 2, 8)
  draft.translate(0, deckBottomY - HULL_DRAFT_M / 2, 0)
  add(draft, hullSteel, 'drone-ship-hull-draft')

  // 艏艉斜坡：驳船两端从甲板边缘斜向内收到船底，截面是梯形，沿船宽拉伸
  {
    const half = DECK_LENGTH / 2
    const bottomY = deckBottomY - HULL_DRAFT_M
    const ends: THREE.BufferGeometry[] = []
    for (const sign of [1, -1]) {
      const shape = new THREE.Shape()
      shape.moveTo(half, deckTopY)
      shape.lineTo(half + RAKE_OVERHANG_M, deckTopY)
      shape.lineTo(half + 1, bottomY)
      shape.lineTo(half, bottomY)
      shape.closePath()
      const wedge = new THREE.ExtrudeGeometry(shape, { depth: DECK_WIDTH, bevelEnabled: false })
      wedge.translate(0, 0, -DECK_WIDTH / 2)
      if (sign < 0) wedge.rotateY(Math.PI)
      ends.push(wedge)
    }
    add(mergeAll(ends), hullSteel, 'drone-ship-hull-shell')
  }

  // 艏艉方位推进器舱（水下）
  {
    const pods: THREE.BufferGeometry[] = []
    for (const x of [40, -40]) {
      for (const z of [-14, 14]) {
        const pod = new THREE.CylinderGeometry(2, 2, 3, 16)
        pod.translate(x, deckBottomY - HULL_DRAFT_M - 1.5, z)
        pods.push(pod)
      }
    }
    add(mergeAll(pods), darkSteel, 'drone-ship-thruster')
  }

  // ---- 甲板标线：通用同心圆 + 十字 + 刻度（白漆薄片，抬高 2 cm）----
  {
    const parts: THREE.BufferGeometry[] = []
    for (const [inner, outer] of [
      [17, 18.5],
      [7, 7.8],
    ] as const) {
      const ring = new THREE.RingGeometry(inner, outer, 128)
      ring.rotateX(-Math.PI / 2)
      ring.translate(0, deckTopY + MARKING_LIFT, 0)
      parts.push(ring)
    }
    for (const angle of [0, Math.PI / 2]) {
      const bar = new THREE.BoxGeometry(10, MARKING_LIFT, 0.7)
      bar.rotateY(angle)
      bar.translate(0, deckTopY + MARKING_LIFT / 2, 0)
      parts.push(bar)
    }
    for (let k = 0; k < 4; k++) {
      const tick = new THREE.BoxGeometry(4, MARKING_LIFT, 0.8)
      tick.translate(23, deckTopY + MARKING_LIFT / 2, 0)
      tick.rotateY((k / 4) * Math.PI * 2 + Math.PI / 4)
      parts.push(tick)
    }
    add(mergeAll(parts), paint, 'drone-ship-markings')
  }

  // 中心烧灼贴花
  {
    const texture = scorchDecalTexture({ seed: 37, streaks: 14 })
    const material = new THREE.MeshStandardMaterial({ map: texture, transparent: true, depthWrite: false, roughness: 1 })
    const plane = new THREE.PlaneGeometry(26, 26)
    plane.rotateX(-Math.PI / 2)
    plane.translate(0, deckTopY + 0.008, 0)
    add(plane, material, 'drone-ship-scorch')
    track(plane, material, [texture])
  }

  // ---- 甲板边警戒条（沿四边一圈，宽 1.5 m）----
  {
    const strips: THREE.BufferGeometry[] = []
    const w = 1.5
    for (const z of [-DECK_WIDTH / 2 + w / 2, DECK_WIDTH / 2 - w / 2]) {
      const s = worldScaledBoxGeometry(DECK_LENGTH, MARKING_LIFT, w, 6)
      s.translate(0, deckTopY + MARKING_LIFT / 2, z)
      strips.push(s)
    }
    for (const x of [-DECK_LENGTH / 2 + w / 2, DECK_LENGTH / 2 - w / 2]) {
      const s = worldScaledBoxGeometry(w, MARKING_LIFT, DECK_WIDTH - 2 * w, 6)
      s.translate(x, deckTopY + MARKING_LIFT / 2, 0)
      strips.push(s)
    }
    add(mergeAll(strips), stripes, 'drone-ship-hazard-stripes')
  }

  // ---- 舷边：两长边的矮挡板 + 护栏立柱与扶手 + 系缆桩 ----
  {
    const parts: THREE.BufferGeometry[] = []
    for (const side of [-1, 1]) {
      const z = side * (DECK_WIDTH / 2 - 0.15)
      const lip = new THREE.BoxGeometry(DECK_LENGTH, 0.45, 0.3)
      lip.translate(0, deckTopY + 0.225, z)
      parts.push(lip)
      for (let x = -DECK_LENGTH / 2 + 1; x <= DECK_LENGTH / 2 - 1; x += 3) {
        parts.push(beamGeometry(new THREE.Vector3(x, deckTopY + 0.45, z), new THREE.Vector3(x, deckTopY + 1.15, z), 0.06))
      }
      for (const h of [0.8, 1.15]) {
        parts.push(beamGeometry(new THREE.Vector3(-DECK_LENGTH / 2 + 1, deckTopY + h, z), new THREE.Vector3(DECK_LENGTH / 2 - 1, deckTopY + h, z), 0.05))
      }
      for (const x of [-30, -10, 10, 30]) {
        const bollard = new THREE.CylinderGeometry(0.3, 0.35, 0.7, 12)
        bollard.translate(x, deckTopY + 0.35, side * (DECK_WIDTH / 2 - 1.8))
        parts.push(bollard)
      }
    }
    add(mergeAll(parts), yellowSteel, 'drone-ship-railing')
  }

  // ---- 艉部防爆墙：一道横墙 + 两翼斜墙，护住墙后的设备 ----
  const wallX = -35
  {
    const walls: THREE.BufferGeometry[] = []
    const main = worldScaledBoxGeometry(1.2, 7, 30, 4)
    main.translate(wallX, deckTopY + 3.5, 0)
    walls.push(main)
    for (const side of [-1, 1]) {
      const wing = worldScaledBoxGeometry(1.2, 5, 9, 4)
      wing.rotateY(side * 0.5)
      wing.translate(wallX - 3.6, deckTopY + 2.5, side * 18.5)
      walls.push(wing)
    }
    add(mergeAll(walls), wallSteel, 'drone-ship-blast-wall')
  }

  // ---- 墙后设备：三个集装箱、两台发电机组（带排气管）----
  const containerLayout: Array<[number, number, number, number, number]> = [
    [-41, -9, 6.1, 2.6, 2.45],
    [-41, -5.8, 6.1, 2.6, 2.45],
    [-41, 7, 6.1, 2.6, 2.45],
  ]
  containerLayout.forEach(([x, z, sx, sy, sz], i) => {
    const box = worldScaledBoxGeometry(sx, sy, sz, 2.6)
    box.translate(x, deckTopY + sy / 2, z)
    add(box, containers[i]!, `drone-ship-container-${i}`)
  })
  {
    const parts: THREE.BufferGeometry[] = []
    for (const z of [-1, 2.5]) {
      const genset = new THREE.BoxGeometry(3.2, 2.2, 2.4)
      genset.translate(-41.5, deckTopY + 1.1, z)
      parts.push(genset)
      parts.push(pipeGeometry(new THREE.Vector3(-40.6, deckTopY + 2.2, z), new THREE.Vector3(-40.6, deckTopY + 4.2, z), 0.18, 10))
    }
    add(mergeAll(parts), darkSteel, 'drone-ship-gensets')
  }

  // ---- 甲板机器人：停在防爆墙后，车轮着地、车身与车轮合为一个网格 ----
  {
    const parts: THREE.BufferGeometry[] = []
    const body = new THREE.BoxGeometry(4.6, 0.9, 3.2)
    body.translate(0, 0.35 + 0.45, 0)
    parts.push(body)
    for (const x of [-1.7, 1.7]) {
      for (const z of [-1.5, 1.5]) {
        const wheel = new THREE.CylinderGeometry(0.35, 0.35, 0.4, 16)
        wheel.rotateX(Math.PI / 2)
        wheel.translate(x, 0.35, z)
        parts.push(wheel)
      }
    }
    const robot = mergeAll(parts)
    robot.translate(-41, deckTopY, 16.5)
    add(robot, yellowSteel, 'drone-ship-robot')
  }

  // ---- 通信桅杆 + 雷达罩 + 航行灯（结构与灯合为一个两材质网格）----
  {
    const mastHeight = 14
    const structure = mergeAll([
      triangularMastGeometry({ baseSide: 1.6, topSide: 0.7, height: mastHeight, bayHeight: 1.8, columnSize: 0.12, braceSize: 0.06 }),
      (() => {
        const dome = new THREE.SphereGeometry(0.9, 20, 14)
        dome.translate(0, mastHeight + 0.7, 0)
        return dome
      })(),
    ])
    const light = new THREE.SphereGeometry(0.22, 12, 8)
    light.translate(0, mastHeight + 1.75, 0)
    const mast = mergeWithGroups(structure, light)
    mast.translate(-43, deckTopY, -19)
    add(mast, [whiteDome, navLight], 'drone-ship-mast')
  }

  // ---- 甲板吊机（立柱 + 吊臂）+ 两座照明灯杆 ----
  {
    const crane = mergeAll([
      pipeGeometry(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 5, 0), 0.4, 12),
      beamGeometry(new THREE.Vector3(0, 5, 0), new THREE.Vector3(6, 7.5, 0), 0.4),
    ])
    crane.translate(-38, deckTopY, -14)
    add(crane, yellowSteel, 'drone-ship-crane')

    for (const z of [-21, 21]) {
      const pole = pipeGeometry(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 9, 0), 0.15, 8)
      const lamp = new THREE.BoxGeometry(1.2, 0.4, 0.6)
      lamp.translate(0.4, 9.1, 0)
      const fixture = mergeWithGroups(pole, lamp)
      fixture.translate(-33, deckTopY, z)
      add(fixture, [darkSteel, workLight], 'drone-ship-light-pole')
      addFloodlight(group, new THREE.Vector3(-32.4, deckTopY + 9, z), new THREE.Vector3(0, deckTopY, z * 0.3), 1200, 0.75)
    }
  }

  return group
}
