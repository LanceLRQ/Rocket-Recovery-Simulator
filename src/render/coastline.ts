/**
 * 卡纳维拉尔角一带的海陆分布（docs/12 §4 S5）：大西洋岸线 + 香蕉河/印第安河潟湖。
 *
 * ⚠️ **[近似] 纯装饰**：多边形顶点是手工概略的经纬度点（量级对：发射台在海岸以西
 * ~1.5 km、LZ-1 在海岸以西 ~0.6 km、卡纳维拉尔角尖向东突出），不是测绘数据，
 * 不参与任何仿真判据。改造前陆地色块是"以发射台为圆心、半径 8 km 的圆形海岸"，
 * 14.85 km 外的 LZ-1 落进了海里——这里只为把它放回陆地。
 *
 * 输出一张以陆地色块圆心为中心的**有符号距离**掩码（陆地为正、水域为负，单位 m），
 * 在**场景坐标**里烘焙（多边形顶点经 ECEF 精确换算到当前回收目标点的 ENU 系），
 * 着色器按世界坐标直接采样，RTLS/ASDS 两种场景原点下都对得上。
 */

import * as THREE from 'three'
import type { GeodeticSite } from '@/types'
import { EARTH } from '@/core/constants'
import { enuToThreeVector3, preciseGeodeticOffsetEnu } from './adapters'

type LatLon = readonly [latitude: number, longitude: number]

/** 大西洋岸线，自北向南。 */
const ATLANTIC_COAST: readonly LatLon[] = [
  [28.85, -80.755],
  [28.8, -80.725],
  [28.72, -80.68],
  [28.66, -80.64],
  [28.625, -80.612],
  [28.6, -80.588],
  [28.565, -80.567],
  [28.53, -80.555],
  [28.495, -80.54],
  [28.47, -80.528],
  [28.452, -80.524], // 卡纳维拉尔角尖
  [28.435, -80.54],
  [28.42, -80.565],
  [28.41, -80.59],
  [28.405, -80.605], // 卡纳维拉尔港口
  [28.38, -80.603],
  [28.33, -80.6],
  [28.25, -80.595],
  [28.15, -80.585],
]

/** 大西洋：岸线 + 向东远处闭合。 */
const ATLANTIC_OCEAN: readonly LatLon[] = [...ATLANTIC_COAST, [28.15, -79.6], [28.85, -79.6]]

/** 香蕉河：卡纳维拉尔角与梅里特岛之间的潟湖。 */
const BANANA_RIVER: readonly LatLon[] = [
  [28.56, -80.615],
  [28.53, -80.598],
  [28.49, -80.59],
  [28.45, -80.588],
  [28.415, -80.608],
  [28.4, -80.625],
  [28.4, -80.645],
  [28.45, -80.65],
  [28.5, -80.648],
  [28.545, -80.64],
]

/** 印第安河：梅里特岛以西的长条潟湖。 */
const INDIAN_RIVER: readonly LatLon[] = [
  [28.85, -80.79],
  [28.85, -80.735],
  [28.7, -80.705],
  [28.6, -80.695],
  [28.5, -80.7],
  [28.4, -80.705],
  [28.3, -80.71],
  [28.15, -80.7],
  [28.15, -80.76],
  [28.3, -80.765],
  [28.45, -80.775],
  [28.6, -80.785],
  [28.7, -80.79],
]

/** 场景水平坐标（Three x/z）下的一组水域多边形。 */
export interface WaterPolygons {
  ocean: THREE.Vector2[][]
  lagoon: THREE.Vector2[][]
}

/** 把经纬度多边形换算到以 `target` 为原点的场景水平坐标（x 东、z 南）。 */
export function waterPolygonsInScene(target: GeodeticSite): WaterPolygons {
  const convert = (polygon: readonly LatLon[]): THREE.Vector2[] =>
    polygon.map(([latitude, longitude]) => {
      const { east, north } = preciseGeodeticOffsetEnu(
        target,
        { latitude, longitude, elevation: 0 },
        EARTH.equatorialRadius,
        EARTH.polarRadius,
      )
      const scene = enuToThreeVector3({ x: east, y: north, z: 0 })
      return new THREE.Vector2(scene.x, scene.z)
    })
  return { ocean: [convert(ATLANTIC_OCEAN)], lagoon: [convert(BANANA_RIVER), convert(INDIAN_RIVER)] }
}

function pointInPolygon(x: number, y: number, polygon: readonly THREE.Vector2[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!
    const b = polygon[j]!
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

function distanceToPolygonEdges(x: number, y: number, polygon: readonly THREE.Vector2[]): number {
  let best = Infinity
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j]!
    const b = polygon[i]!
    const abx = b.x - a.x
    const aby = b.y - a.y
    const t = Math.max(0, Math.min(1, ((x - a.x) * abx + (y - a.y) * aby) / (abx * abx + aby * aby)))
    best = Math.min(best, Math.hypot(x - (a.x + abx * t), y - (a.y + aby * t)))
  }
  return best
}

/** 场景点 (x, z) 到最近岸线的有符号距离 (m)：陆地为正、水域为负；同时报告所在水域是否为潟湖。 */
export function coastSignedDistance(x: number, z: number, water: WaterPolygons): { distance: number; lagoon: boolean } {
  let nearest = Infinity
  let inWater = false
  let lagoon = false
  for (const [list, isLagoon] of [
    [water.ocean, false],
    [water.lagoon, true],
  ] as const) {
    for (const polygon of list) {
      nearest = Math.min(nearest, distanceToPolygonEdges(x, z, polygon))
      if (pointInPolygon(x, z, polygon)) {
        inWater = true
        lagoon = isLagoon
      }
    }
  }
  return { distance: inWater ? -nearest : nearest, lagoon }
}

/** 掩码里距离的编码量程 (m)：超出 ±本值的都钳到端点（足够远，颜色不再随距离变）。 */
export const COAST_MASK_RANGE_M = 3_000
const MASK_SIZE = 512

const maskCache = new Map<string, Uint8Array>()

/**
 * 以 `center`（场景水平坐标）为中心、边长 `2 × halfSizeM` 的方形区域的岸线掩码。
 * R 通道：有符号距离，`128 + d / RANGE × 127`；G 通道：水域是否为潟湖（255/0）。
 * 纹素 (i, j) 对应场景 x = center.x − half + (i + 0.5) × 2half/N，z 同理——着色器
 * 按 `(worldXZ − center + half) / (2·half)` 采样，不需要翻转。
 *
 * 像素数据按目标点与中心缓存（单测会反复构造同一配置的布景），贴图对象每次新建。
 */
export function buildCoastMaskTexture(target: GeodeticSite, center: THREE.Vector2, halfSizeM: number): THREE.DataTexture {
  const key = `${target.latitude},${target.longitude}:${center.x.toFixed(1)},${center.y.toFixed(1)}:${halfSizeM}`
  let data = maskCache.get(key)
  if (!data) {
    const water = waterPolygonsInScene(target)
    data = new Uint8Array(MASK_SIZE * MASK_SIZE * 4)
    const step = (2 * halfSizeM) / MASK_SIZE
    for (let j = 0; j < MASK_SIZE; j++) {
      const z = center.y - halfSizeM + (j + 0.5) * step
      for (let i = 0; i < MASK_SIZE; i++) {
        const x = center.x - halfSizeM + (i + 0.5) * step
        const { distance, lagoon } = coastSignedDistance(x, z, water)
        const encoded = 128 + (Math.max(-COAST_MASK_RANGE_M, Math.min(COAST_MASK_RANGE_M, distance)) / COAST_MASK_RANGE_M) * 127
        const k = (j * MASK_SIZE + i) * 4
        data[k] = Math.round(encoded)
        data[k + 1] = lagoon ? 255 : 0
        data[k + 2] = 0
        data[k + 3] = 255
      }
    }
    maskCache.set(key, data)
  }
  const texture = new THREE.DataTexture(data, MASK_SIZE, MASK_SIZE, THREE.RGBAFormat)
  texture.colorSpace = THREE.NoColorSpace
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return texture
}
