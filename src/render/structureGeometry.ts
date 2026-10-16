/**
 * 钢结构几何：梁、格构塔、三角桅杆、悬链线（docs/12 §4 S4）。发射场、着陆区
 * 照明塔、驳船桅杆共用。
 *
 * 全部产出**已合并、变换已烘焙进顶点**的 BufferGeometry：
 * - 合并：一座格构塔有上百根杆件，逐根一个 Mesh 会把 draw call 撑爆；
 * - 烘焙：布景测试用 `Box3.setFromObject` 量"不陷进地里"，它变换的是几何包围盒
 *   的 8 个角点。一个绕轴倾斜的网格即使所有顶点都在地面以上，包围盒的角也可能
 *   探到地下。把倾斜直接写进顶点、网格本身不旋转，包围盒就是真实外形的轴对齐框。
 */

import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const UP = new THREE.Vector3(0, 1, 0)

/** 合并并释放输入；非索引化保证带/不带 index 的几何能混合合并。 */
export function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = parts.map((g) => (g.index ? g.toNonIndexed() : g))
  const merged = mergeGeometries(prepared)
  for (const g of parts) g.dispose()
  for (const g of prepared) g.dispose()
  if (!merged) throw new Error('mergeAll: mergeGeometries 失败（属性不一致）')
  return merged
}

/** 两点之间的方截面梁（盒子沿 y 拉长后转到 p0→p1 方向）。 */
export function beamGeometry(p0: THREE.Vector3, p1: THREE.Vector3, size: number): THREE.BufferGeometry {
  const direction = new THREE.Vector3().subVectors(p1, p0)
  const length = direction.length()
  const geometry = new THREE.BoxGeometry(size, length, size)
  if (length > 0) {
    geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, direction.normalize()))
  }
  geometry.translate((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, (p0.z + p1.z) / 2)
  return geometry
}

/** 两点之间的圆管（管线、推杆、拉索立柱）。 */
export function pipeGeometry(p0: THREE.Vector3, p1: THREE.Vector3, radius: number, radialSegments = 8): THREE.BufferGeometry {
  const direction = new THREE.Vector3().subVectors(p1, p0)
  const length = direction.length()
  const geometry = new THREE.CylinderGeometry(radius, radius, length, radialSegments, 1, false)
  if (length > 0) {
    geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, direction.normalize()))
  }
  geometry.translate((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, (p0.z + p1.z) / 2)
  return geometry
}

export interface LatticeTowerOptions {
  /** 底部截面（x × z），塔底中心在原点、底面 y=0 */
  width: number
  depth: number
  height: number
  /** 顶部截面相对底部的缩放（1 = 不收分） */
  taper?: number
  bayHeight: number
  /** 主柱截面 */
  columnSize: number
  /** 横杆/斜撑截面 */
  braceSize: number
  /** 每隔几个节间铺一层平台板（0 = 不铺） */
  platformEvery?: number
  platformThickness?: number
}

/**
 * 矩形格构塔：四根主柱 + 每个节间四面横杆 + 四面 X 形斜撑，可选收分与平台层。
 * 主柱底端恰在 y=0（杆件截面的一半会伸到 y<0，所以底端端点抬高半个截面）。
 */
export function latticeTowerGeometry(options: LatticeTowerOptions): THREE.BufferGeometry {
  const { width, depth, height, bayHeight, columnSize, braceSize } = options
  const taper = options.taper ?? 1
  const parts: THREE.BufferGeometry[] = []
  const bays = Math.max(1, Math.round(height / bayHeight))
  const lift = columnSize / 2

  const corner = (i: number, y: number): THREE.Vector3 => {
    const scale = 1 + (taper - 1) * (y / height)
    const sx = i === 0 || i === 3 ? -1 : 1
    const sz = i < 2 ? -1 : 1
    // 主柱轴线内缩半个截面，让塔的外廓恰好是 width × depth
    return new THREE.Vector3((sx * (width - columnSize) * scale) / 2, y, (sz * (depth - columnSize) * scale) / 2)
  }

  for (let i = 0; i < 4; i++) parts.push(beamGeometry(corner(i, lift), corner(i, height - lift), columnSize))

  for (let b = 0; b <= bays; b++) {
    const y = Math.min(height - lift, Math.max(lift, b * (height / bays)))
    for (let i = 0; i < 4; i++) parts.push(beamGeometry(corner(i, y), corner((i + 1) % 4, y), braceSize))
    if (b === bays) continue
    const yNext = Math.min(height - lift, (b + 1) * (height / bays))
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      parts.push(beamGeometry(corner(i, y), corner(j, yNext), braceSize))
      parts.push(beamGeometry(corner(j, y), corner(i, yNext), braceSize))
    }
    const every = options.platformEvery ?? 0
    if (every > 0 && b > 0 && b % every === 0) {
      const scale = 1 + (taper - 1) * (y / height)
      const slab = new THREE.BoxGeometry(width * scale * 0.96, options.platformThickness ?? 0.25, depth * scale * 0.96)
      slab.translate(0, y, 0)
      parts.push(slab)
    }
  }
  return mergeAll(parts)
}

export interface TriangularMastOptions {
  baseSide: number
  topSide: number
  height: number
  bayHeight: number
  columnSize: number
  braceSize: number
}

/** 三角形截面格构桅杆（避雷塔、通信桅杆）：三根主柱 + 每节间三面横杆与单斜撑。 */
export function triangularMastGeometry(options: TriangularMastOptions): THREE.BufferGeometry {
  const { baseSide, topSide, height, bayHeight, columnSize, braceSize } = options
  const parts: THREE.BufferGeometry[] = []
  const bays = Math.max(1, Math.round(height / bayHeight))
  const lift = columnSize / 2
  const vertex = (i: number, y: number): THREE.Vector3 => {
    const side = baseSide + (topSide - baseSide) * (y / height)
    const circumradius = side / Math.sqrt(3)
    const a = (i / 3) * Math.PI * 2
    return new THREE.Vector3(circumradius * Math.cos(a), y, circumradius * Math.sin(a))
  }
  for (let i = 0; i < 3; i++) parts.push(beamGeometry(vertex(i, lift), vertex(i, height - lift), columnSize))
  for (let b = 0; b <= bays; b++) {
    const y = Math.min(height - lift, Math.max(lift, b * (height / bays)))
    for (let i = 0; i < 3; i++) parts.push(beamGeometry(vertex(i, y), vertex((i + 1) % 3, y), braceSize))
    if (b === bays) continue
    const yNext = Math.min(height - lift, (b + 1) * (height / bays))
    // 斜撑方向逐节间交替，形成连续的之字形
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3
      if (b % 2 === 0) parts.push(beamGeometry(vertex(i, y), vertex(j, yNext), braceSize))
      else parts.push(beamGeometry(vertex(j, y), vertex(i, yNext), braceSize))
    }
  }
  return mergeAll(parts)
}

/**
 * 两点间的下垂悬链线采样点（抛物线近似，垂度 = 跨距 × sagRatio）。用于避雷线、
 * 系缆。返回折线顶点（含两端）。
 */
export function catenaryPoints(p0: THREE.Vector3, p1: THREE.Vector3, sagRatio: number, segments = 24): THREE.Vector3[] {
  const span = Math.hypot(p1.x - p0.x, p1.z - p0.z)
  const sag = span * sagRatio
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments
    const p = new THREE.Vector3().lerpVectors(p0, p1, t)
    p.y -= 4 * sag * t * (1 - t)
    return p
  })
}

/** 把若干条折线展开成 LineSegments 用的成对顶点。 */
export function polylinesToSegments(polylines: readonly THREE.Vector3[][]): THREE.BufferGeometry {
  const positions: number[] = []
  for (const line of polylines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i]!
      const b = line[i + 1]!
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  return geometry
}

/**
 * 盒子 + 按世界尺度设好的 UV（贴图以 `metersPerTile` 米平铺一次，不随盒子尺寸
 * 拉伸）。建筑外墙、场坪、墙体用它，贴图密度在所有尺寸的盒子上一致。
 */
export function worldScaledBoxGeometry(sx: number, sy: number, sz: number, metersPerTile: number): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(sx, sy, sz)
  const position = geometry.getAttribute('position')
  const normal = geometry.getAttribute('normal')
  const uv = geometry.getAttribute('uv')
  for (let i = 0; i < position.count; i++) {
    const nx = Math.abs(normal.getX(i))
    const ny = Math.abs(normal.getY(i))
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    // 按面朝向取两个切向坐标作 UV：竖直墙面用 (水平, 高度)，顶/底面用 (x, z)
    const [u, v] = ny > 0.5 ? [x, z] : nx > 0.5 ? [z, y] : [x, y]
    uv.setXY(i, u / metersPerTile, v / metersPerTile)
  }
  uv.needsUpdate = true
  return geometry
}
