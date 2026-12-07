/**
 * 2016 HO3 多面体解码与静态 AABB-BVH 地形查询（物理碰撞、LiDAR 测距与 3D 渲染共享唯一真相源）。
 *
 * 坐标系约定：小行星主轴固连系（Body-Fixed），单位 m。
 * 网格源自 MIT 许可的 exoplanet5/tianwen-2 v2 精简模型（src/core/asteroid/ho3MeshData.ts）。
 */

import type { Vec3 } from '@/types'
import type { TerrainField, TerrainProximitySample, TerrainRaycastHit } from '@/core/terrain'
import { HO3_MESH_HO3M_BASE64 } from './ho3MeshData'

export interface PolyhedronMeshData {
  readonly vertices: number
  readonly triangles: number
  /** 长度 vertices * 3，小行星固连系坐标 (m) */
  readonly positions: Float32Array
  /** 长度 vertices * 3，单位外法向 */
  readonly normals: Float32Array
  /** 长度 vertices，相对灰度反照率 [0, 1] */
  readonly albedos: Float32Array
  /** 长度 triangles * 3，三角形顶点索引 */
  readonly indices: Uint16Array
  readonly boundsMin: Vec3
  readonly boundsMax: Vec3
  readonly maxRadiusM: number
}

export interface PolyhedronTerrainField extends TerrainField {
  readonly kind: 'POLYHEDRON_MESH'
  readonly mesh: PolyhedronMeshData
  raycast(origin: Vec3, direction: Vec3, maxDistance?: number): TerrainRaycastHit | null
  signedDistance(point: Vec3): TerrainProximitySample
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** 解码 HO3M 紧凑二进制网格（浏览器、Web Worker 与 Node 通用）。 */
export function decodeHo3Mesh(base64: string = HO3_MESH_HO3M_BASE64): PolyhedronMeshData {
  const bytes = decodeBase64ToBytes(base64)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    bytes[0] !== 0x48 || bytes[1] !== 0x4f || bytes[2] !== 0x33 || bytes[3] !== 0x4d
  ) {
    throw new Error('Invalid HO3M magic header')
  }
  const nv = view.getUint32(4, true)
  const nf = view.getUint32(8, true)
  const posScale = view.getFloat32(12, true)

  let offset = 16
  const posRaw = new Int16Array(bytes.buffer, bytes.byteOffset + offset, nv * 3)
  offset += nv * 3 * 2
  const nrmRaw = new Int8Array(bytes.buffer, bytes.byteOffset + offset, nv * 3)
  offset += nv * 3
  const albRaw = new Uint8Array(bytes.buffer, bytes.byteOffset + offset, nv)
  offset += nv
  if (offset % 2 !== 0) offset += 1
  const idxRaw = new Uint16Array(bytes.buffer, bytes.byteOffset + offset, nf * 3)

  const positions = new Float32Array(nv * 3)
  const normals = new Float32Array(nv * 3)
  const albedos = new Float32Array(nv)
  const indices = new Uint16Array(idxRaw)

  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let maxRadiusSq = 0

  for (let i = 0; i < nv; i++) {
    const o = i * 3
    const x = posRaw[o]! * posScale
    const y = posRaw[o + 1]! * posScale
    const z = posRaw[o + 2]! * posScale
    positions[o] = x
    positions[o + 1] = y
    positions[o + 2] = z

    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
    const r2 = x * x + y * y + z * z
    if (r2 > maxRadiusSq) maxRadiusSq = r2

    const nx = nrmRaw[o]! / 127
    const ny = nrmRaw[o + 1]! / 127
    const nz = nrmRaw[o + 2]! / 127
    const nl = Math.hypot(nx, ny, nz) || 1
    normals[o] = nx / nl
    normals[o + 1] = ny / nl
    normals[o + 2] = nz / nl
    albedos[i] = albRaw[i]! / 255
  }

  return {
    vertices: nv,
    triangles: nf,
    positions,
    normals,
    albedos,
    indices,
    boundsMin: { x: minX, y: minY, z: minZ },
    boundsMax: { x: maxX, y: maxY, z: maxZ },
    maxRadiusM: Math.sqrt(maxRadiusSq),
  }
}

interface BvhNode {
  minX: number; minY: number; minZ: number
  maxX: number; maxY: number; maxZ: number
  left: number
  right: number
  start: number
  count: number
}

const LEAF_TRIS = 8

/** 计算点到三角形的最近点与重心特征（Ericson RTCD §5.1.5）。 */
function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { x: number; y: number; z: number; distSq: number; u: number; v: number; w: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const acx = cx - ax, acy = cy - ay, acz = cz - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) {
    return { x: ax, y: ay, z: az, distSq: apx * apx + apy * apy + apz * apz, u: 1, v: 0, w: 0 }
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz
  const d3 = abx * bpx + aby * bpy + abz * bpz
  const d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) {
    return { x: bx, y: by, z: bz, distSq: bpx * bpx + bpy * bpy + bpz * bpz, u: 0, v: 1, w: 0 }
  }

  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3)
    const x = ax + v * abx, y = ay + v * aby, z = az + v * abz
    const dx = px - x, dy = py - y, dz = pz - z
    return { x, y, z, distSq: dx * dx + dy * dy + dz * dz, u: 1 - v, v, w: 0 }
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz
  const d5 = abx * cpx + aby * cpy + abz * cpz
  const d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) {
    return { x: cx, y: cy, z: cz, distSq: cpx * cpx + cpy * cpy + cpz * cpz, u: 0, v: 0, w: 1 }
  }

  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6)
    const x = ax + w * acx, y = ay + w * acy, z = az + w * acz
    const dx = px - x, dy = py - y, dz = pz - z
    return { x, y, z, distSq: dx * dx + dy * dy + dz * dz, u: 1 - w, v: 0, w }
  }

  const va = d3 * d6 - d5 * d4
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6))
    const x = bx + w * (cx - bx), y = by + w * (cy - by), z = bz + w * (cz - bz)
    const dx = px - x, dy = py - y, dz = pz - z
    return { x, y, z, distSq: dx * dx + dy * dy + dz * dz, u: 0, v: 1 - w, w }
  }

  const denom = 1 / (va + vb + vc)
  const v = vb * denom
  const w = vc * denom
  const u = 1 - v - w
  const x = ax + abx * v + acx * w
  const y = ay + aby * v + acy * w
  const z = az + abz * v + acz * w
  const dx = px - x, dy = py - y, dz = pz - z
  return { x, y, z, distSq: dx * dx + dy * dy + dz * dz, u, v, w }
}

function pointToAabbDistSq(px: number, py: number, pz: number, node: BvhNode): number {
  let dx = 0
  if (px < node.minX) dx = node.minX - px
  else if (px > node.maxX) dx = px - node.maxX
  let dy = 0
  if (py < node.minY) dy = node.minY - py
  else if (py > node.maxY) dy = py - node.maxY
  let dz = 0
  if (pz < node.minZ) dz = node.minZ - pz
  else if (pz > node.maxZ) dz = pz - node.maxZ
  return dx * dx + dy * dy + dz * dz
}

function rayIntersectsAabb(
  ox: number, oy: number, oz: number,
  invDx: number, invDy: number, invDz: number,
  maxT: number,
  node: BvhNode,
): number {
  const tx1 = (node.minX - ox) * invDx
  const tx2 = (node.maxX - ox) * invDx
  let tmin = Math.min(tx1, tx2)
  let tmax = Math.max(tx1, tx2)

  const ty1 = (node.minY - oy) * invDy
  const ty2 = (node.maxY - oy) * invDy
  tmin = Math.max(tmin, Math.min(ty1, ty2))
  tmax = Math.min(tmax, Math.max(ty1, ty2))

  const tz1 = (node.minZ - oz) * invDz
  const tz2 = (node.maxZ - oz) * invDz
  tmin = Math.max(tmin, Math.min(tz1, tz2))
  tmax = Math.min(tmax, Math.max(tz1, tz2))

  if (tmax < 0 || tmin > tmax || tmin > maxT) return Infinity
  return tmin >= 0 ? tmin : 0
}

/** 为闭多面体网格构建静态 AABB-BVH 地形查询场。 */
export function createPolyhedronTerrain(mesh: PolyhedronMeshData): PolyhedronTerrainField {
  const { positions, normals, indices, triangles } = mesh
  const triOrder = new Uint32Array(triangles)
  const triCentroids = new Float32Array(triangles * 3)
  const triMin = new Float32Array(triangles * 3)
  const triMax = new Float32Array(triangles * 3)
  const faceNormals = new Float32Array(triangles * 3)

  for (let f = 0; f < triangles; f++) {
    triOrder[f] = f
    const a = indices[f * 3]! * 3
    const b = indices[f * 3 + 1]! * 3
    const c = indices[f * 3 + 2]! * 3
    const ax = positions[a]!, ay = positions[a + 1]!, az = positions[a + 2]!
    const bx = positions[b]!, by = positions[b + 1]!, bz = positions[b + 2]!
    const cx = positions[c]!, cy = positions[c + 1]!, cz = positions[c + 2]!

    const o = f * 3
    triCentroids[o] = (ax + bx + cx) / 3
    triCentroids[o + 1] = (ay + by + cy) / 3
    triCentroids[o + 2] = (az + bz + cz) / 3
    triMin[o] = Math.min(ax, bx, cx)
    triMin[o + 1] = Math.min(ay, by, cy)
    triMin[o + 2] = Math.min(az, bz, cz)
    triMax[o] = Math.max(ax, bx, cx)
    triMax[o + 1] = Math.max(ay, by, cy)
    triMax[o + 2] = Math.max(az, bz, cz)

    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const nl = Math.hypot(nx, ny, nz) || 1
    faceNormals[o] = nx / nl
    faceNormals[o + 1] = ny / nl
    faceNormals[o + 2] = nz / nl
  }

  const nodes: BvhNode[] = []

  function buildNode(start: number, count: number): number {
    let minX = Infinity, minY = Infinity, minZ = Infinity
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity

    for (let i = start; i < start + count; i++) {
      const o = triOrder[i]! * 3
      if (triMin[o]! < minX) minX = triMin[o]!
      if (triMin[o + 1]! < minY) minY = triMin[o + 1]!
      if (triMin[o + 2]! < minZ) minZ = triMin[o + 2]!
      if (triMax[o]! > maxX) maxX = triMax[o]!
      if (triMax[o + 1]! > maxY) maxY = triMax[o + 1]!
      if (triMax[o + 2]! > maxZ) maxZ = triMax[o + 2]!

      const cx = triCentroids[o]!, cy = triCentroids[o + 1]!, cz = triCentroids[o + 2]!
      if (cx < cMinX) cMinX = cx
      if (cy < cMinY) cMinY = cy
      if (cz < cMinZ) cMinZ = cz
      if (cx > cMaxX) cMaxX = cx
      if (cy > cMaxY) cMaxY = cy
      if (cz > cMaxZ) cMaxZ = cz
    }

    const nodeIndex = nodes.length
    nodes.push({ minX, minY, minZ, maxX, maxY, maxZ, left: -1, right: -1, start, count })
    if (count <= LEAF_TRIS) return nodeIndex

    const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2
    const pivot = axis === 0 ? 0.5 * (cMinX + cMaxX) : axis === 1 ? 0.5 * (cMinY + cMaxY) : 0.5 * (cMinZ + cMaxZ)

    let i = start
    let j = start + count - 1
    while (i <= j) {
      const val = triCentroids[triOrder[i]! * 3 + axis]!
      if (val < pivot) {
        i++
      } else {
        const tmp = triOrder[i]!
        triOrder[i] = triOrder[j]!
        triOrder[j] = tmp
        j--
      }
    }

    let leftCount = i - start
    if (leftCount === 0 || leftCount === count) {
      leftCount = count >> 1
    }

    const left = buildNode(start, leftCount)
    const right = buildNode(start + leftCount, count - leftCount)
    const node = nodes[nodeIndex]!
    node.left = left
    node.right = right
    node.count = 0
    return nodeIndex
  }

  if (triangles > 0) buildNode(0, triangles)

  // 可复用栈（单线程同步查询，无堆分配）
  const rayStack = new Int32Array(128)
  const distStack = new Int32Array(128)

  function raycast(origin: Vec3, direction: Vec3, maxDistance = Infinity): TerrainRaycastHit | null {
    if (nodes.length === 0) return null
    const dLen = Math.hypot(direction.x, direction.y, direction.z)
    if (dLen < 1e-12) return null
    const dx = direction.x / dLen
    const dy = direction.y / dLen
    const dz = direction.z / dLen
    const invDx = dx === 0 ? Infinity : 1 / dx
    const invDy = dy === 0 ? Infinity : 1 / dy
    const invDz = dz === 0 ? Infinity : 1 / dz

    let bestT = maxDistance
    let bestFace = -1

    let sp = 0
    if (rayIntersectsAabb(origin.x, origin.y, origin.z, invDx, invDy, invDz, bestT, nodes[0]!) < bestT) {
      rayStack[sp++] = 0
    }

    while (sp > 0) {
      const node = nodes[rayStack[--sp]!]!
      if (node.count > 0) {
        for (let k = 0; k < node.count; k++) {
          const f = triOrder[node.start + k]!
          const ia = indices[f * 3]! * 3
          const ib = indices[f * 3 + 1]! * 3
          const ic = indices[f * 3 + 2]! * 3
          const ax = positions[ia]!, ay = positions[ia + 1]!, az = positions[ia + 2]!
          const e1x = positions[ib]! - ax, e1y = positions[ib + 1]! - ay, e1z = positions[ib + 2]! - az
          const e2x = positions[ic]! - ax, e2y = positions[ic + 1]! - ay, e2z = positions[ic + 2]! - az
          const hx = dy * e2z - dz * e2y
          const hy = dz * e2x - dx * e2z
          const hz = dx * e2y - dy * e2x
          const det = e1x * hx + e1y * hy + e1z * hz
          if (Math.abs(det) < 1e-10) continue
          const invDet = 1 / det
          const sx = origin.x - ax, sy = origin.y - ay, sz = origin.z - az
          const u = invDet * (sx * hx + sy * hy + sz * hz)
          if (u < 0 || u > 1) continue
          const qx = sy * e1z - sz * e1y
          const qy = sz * e1x - sx * e1z
          const qz = sx * e1y - sy * e1x
          const v = invDet * (dx * qx + dy * qy + dz * qz)
          if (v < 0 || u + v > 1) continue
          const t = invDet * (e2x * qx + e2y * qy + e2z * qz)
          if (t >= 0 && t < bestT) {
            bestT = t
            bestFace = f
          }
        }
      } else {
        const tL = rayIntersectsAabb(origin.x, origin.y, origin.z, invDx, invDy, invDz, bestT, nodes[node.left]!)
        const tR = rayIntersectsAabb(origin.x, origin.y, origin.z, invDx, invDy, invDz, bestT, nodes[node.right]!)
        if (tL < bestT && tR < bestT) {
          // 近的先弹栈
          if (tL < tR) {
            rayStack[sp++] = node.right
            rayStack[sp++] = node.left
          } else {
            rayStack[sp++] = node.left
            rayStack[sp++] = node.right
          }
        } else if (tL < bestT) {
          rayStack[sp++] = node.left
        } else if (tR < bestT) {
          rayStack[sp++] = node.right
        }
      }
    }

    if (bestFace < 0) return null
    const fo = bestFace * 3
    return {
      distance: bestT,
      point: {
        x: origin.x + dx * bestT,
        y: origin.y + dy * bestT,
        z: origin.z + dz * bestT,
      },
      normal: {
        x: faceNormals[fo]!,
        y: faceNormals[fo + 1]!,
        z: faceNormals[fo + 2]!,
      },
      faceIndex: bestFace,
    }
  }

  function signedDistance(point: Vec3): TerrainProximitySample {
    if (nodes.length === 0) {
      return {
        signedDistance: Math.hypot(point.x, point.y, point.z),
        closestPoint: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        inside: false,
      }
    }

    let bestDistSq = Infinity
    let bestX = 0, bestY = 0, bestZ = 0
    let bestFace = 0
    let bestU = 1, bestV = 0, bestW = 0

    let sp = 0
    distStack[sp++] = 0

    while (sp > 0) {
      const node = nodes[distStack[--sp]!]!
      if (pointToAabbDistSq(point.x, point.y, point.z, node) >= bestDistSq) continue
      if (node.count > 0) {
        for (let k = 0; k < node.count; k++) {
          const f = triOrder[node.start + k]!
          const ia = indices[f * 3]! * 3
          const ib = indices[f * 3 + 1]! * 3
          const ic = indices[f * 3 + 2]! * 3
          const c = closestPointOnTriangle(
            point.x, point.y, point.z,
            positions[ia]!, positions[ia + 1]!, positions[ia + 2]!,
            positions[ib]!, positions[ib + 1]!, positions[ib + 2]!,
            positions[ic]!, positions[ic + 1]!, positions[ic + 2]!,
          )
          if (c.distSq < bestDistSq) {
            bestDistSq = c.distSq
            bestX = c.x; bestY = c.y; bestZ = c.z
            bestFace = f
            bestU = c.u; bestV = c.v; bestW = c.w
          }
        }
      } else {
        const dL = pointToAabbDistSq(point.x, point.y, point.z, nodes[node.left]!)
        const dR = pointToAabbDistSq(point.x, point.y, point.z, nodes[node.right]!)
        if (dL < bestDistSq && dR < bestDistSq) {
          if (dL < dR) {
            distStack[sp++] = node.right
            distStack[sp++] = node.left
          } else {
            distStack[sp++] = node.left
            distStack[sp++] = node.right
          }
        } else if (dL < bestDistSq) {
          distStack[sp++] = node.left
        } else if (dR < bestDistSq) {
          distStack[sp++] = node.right
        }
      }
    }

    const ia = indices[bestFace * 3]! * 3
    const ib = indices[bestFace * 3 + 1]! * 3
    const ic = indices[bestFace * 3 + 2]! * 3
    // 三角形内部用精确面法向，边/顶点处用插值光滑顶点伪法向以避免角点符号翻转
    let nx: number, ny: number, nz: number
    if (bestU > 1e-4 && bestV > 1e-4 && bestW > 1e-4) {
      const fo = bestFace * 3
      nx = faceNormals[fo]!
      ny = faceNormals[fo + 1]!
      nz = faceNormals[fo + 2]!
    } else {
      nx = bestU * normals[ia]! + bestV * normals[ib]! + bestW * normals[ic]!
      ny = bestU * normals[ia + 1]! + bestV * normals[ib + 1]! + bestW * normals[ic + 1]!
      nz = bestU * normals[ia + 2]! + bestV * normals[ib + 2]! + bestW * normals[ic + 2]!
      const nl = Math.hypot(nx, ny, nz) || 1
      nx /= nl; ny /= nl; nz /= nl
    }

    const root = nodes[0]!
    const outsideBox =
      point.x < root.minX || point.x > root.maxX ||
      point.y < root.minY || point.y > root.maxY ||
      point.z < root.minZ || point.z > root.maxZ
    const diffDot = (point.x - bestX) * nx + (point.y - bestY) * ny + (point.z - bestZ) * nz
    const inside = !outsideBox && diffDot < 0
    const dist = Math.sqrt(bestDistSq)

    return {
      signedDistance: inside ? -dist : dist,
      closestPoint: { x: bestX, y: bestY, z: bestZ },
      normal: { x: nx, y: ny, z: nz },
      inside,
    }
  }

  // 兼容平面 TerrainField 接口：沿 +Z 向 -Z 向下投射查询顶面高度与法向
  const topOriginZ = mesh.boundsMax.z + 5
  const downDir: Vec3 = { x: 0, y: 0, z: -1 }

  return {
    kind: 'POLYHEDRON_MESH',
    mesh,
    heightAt(x: number, y: number): number {
      const hit = raycast({ x, y, z: topOriginZ }, downDir)
      return hit ? hit.point.z : mesh.boundsMin.z
    },
    normalAt(x: number, y: number): Vec3 {
      const hit = raycast({ x, y, z: topOriginZ }, downDir)
      return hit ? hit.normal : { x: 0, y: 0, z: 1 }
    },
    raycast,
    signedDistance,
  }
}

let cachedHo3Mesh: PolyhedronMeshData | null = null
let cachedHo3Terrain: PolyhedronTerrainField | null = null

/** 获取缓存的 2016 HO3 多面体网格（物理与渲染共享，首次调用解码一次）。 */
export function getHo3Mesh(): PolyhedronMeshData {
  return (cachedHo3Mesh ??= decodeHo3Mesh())
}

/** 获取缓存的 2016 HO3 BVH 地形场（首次调用构建一次）。 */
export function getHo3Terrain(): PolyhedronTerrainField {
  return (cachedHo3Terrain ??= createPolyhedronTerrain(getHo3Mesh()))
}
