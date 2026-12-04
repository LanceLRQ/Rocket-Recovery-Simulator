/**
 * 场站一带的海陆分布：卡纳维拉尔角（docs/12 §4 S5，大西洋岸线 + 香蕉河/印第安河潟湖）
 * 与星舰基地所在的博卡奇卡（docs/13 §3.5，墨西哥湾岸线 + 南湾/马德雷潟湖）。
 *
 * 多边形顶点为近景渲染手工简化，覆盖场站周边的岛屿、潟湖、航道与主要河口。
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

/** 大西洋岸线，自北向南。角尖和港池参考 USGS Cape Canaveral Data Series 957。 */
const ATLANTIC_COAST: readonly LatLon[] = [
  [28.93, -80.816],
  [28.885, -80.787],
  [28.85, -80.759],
  [28.815, -80.737],
  [28.781, -80.717],
  [28.751, -80.699],
  [28.72, -80.681],
  [28.686, -80.656],
  [28.662, -80.638],
  [28.637, -80.617],
  [28.622, -80.605],
  [28.609, -80.595],
  [28.592, -80.586],
  [28.572, -80.572],
  [28.552, -80.563],
  [28.529, -80.554],
  [28.505, -80.547],
  [28.488, -80.540],
  [28.474, -80.532],
  [28.460, -80.524],
  [28.452, -80.522], // 卡纳维拉尔角尖
  [28.445, -80.527],
  [28.435, -80.542],
  [28.426, -80.560],
  [28.419, -80.578],
  [28.414, -80.590],
  [28.418, -80.594], // 三叉戟港池
  [28.417, -80.597],
  [28.4125, -80.5975],
  [28.413, -80.614], // 卡纳维拉尔港主航道
  [28.409, -80.620],
  [28.405, -80.614],
  [28.4085, -80.5925],
  [28.394, -80.598],
  [28.369, -80.601],
  [28.342, -80.605],
  [28.31, -80.604],
  [28.25, -80.600],
  [28.15, -80.585],
]

/** 大西洋：岸线 + 向东远处闭合。 */
const ATLANTIC_OCEAN: readonly LatLon[] = [...ATLANTIC_COAST, [28.15, -79.6], [28.93, -79.6]]

/** 香蕉河：卡纳维拉尔角与梅里特岛之间的潟湖。 */
const BANANA_RIVER: readonly LatLon[] = [
  [28.573, -80.650],
  [28.563, -80.631],
  [28.548, -80.620],
  [28.530, -80.607],
  [28.515, -80.596],
  [28.498, -80.593],
  [28.474, -80.588],
  [28.455, -80.588],
  [28.432, -80.601],
  [28.417, -80.614],
  [28.405, -80.624],
  [28.390, -80.626],
  [28.376, -80.614],
  [28.360, -80.619],
  [28.344, -80.626],
  [28.320, -80.630],
  [28.295, -80.625],
  [28.295, -80.664],
  [28.322, -80.667],
  [28.341, -80.674],
  [28.357, -80.676],
  [28.375, -80.663],
  [28.395, -80.661],
  [28.407, -80.644],
  [28.431, -80.649],
  [28.453, -80.655],
  [28.473, -80.648],
  [28.500, -80.649],
  [28.518, -80.643],
  [28.537, -80.644],
  [28.554, -80.650],
  [28.564, -80.659],
]

/** 印第安河：梅里特岛以西的长条潟湖。 */
const INDIAN_RIVER: readonly LatLon[] = [
  [28.904, -80.871],
  [28.887, -80.845],
  [28.857, -80.817],
  [28.808, -80.793],
  [28.774, -80.775],
  [28.750, -80.764],
  [28.731, -80.757],
  [28.706, -80.760],
  [28.677, -80.753],
  [28.650, -80.741],
  [28.629, -80.739],
  [28.610, -80.725],
  [28.588, -80.729],
  [28.558, -80.724],
  [28.536, -80.731],
  [28.518, -80.731],
  [28.495, -80.725],
  [28.478, -80.727],
  [28.463, -80.709],
  [28.431, -80.710],
  [28.403, -80.700],
  [28.371, -80.707],
  [28.333, -80.706],
  [28.295, -80.688],
  [28.295, -80.728],
  [28.326, -80.731],
  [28.352, -80.735],
  [28.382, -80.746],
  [28.411, -80.752],
  [28.441, -80.760],
  [28.475, -80.771],
  [28.511, -80.781],
  [28.540, -80.788],
  [28.568, -80.793],
  [28.597, -80.803],
  [28.632, -80.809],
  [28.672, -80.822],
  [28.722, -80.839],
  [28.760, -80.854],
  [28.826, -80.864],
]

/**
 * 南帕德雷岛与博卡奇卡海滩，自北向南。水道、南湾及河口参考 USFWS
 * 海岸屏障图 48-051B、48-053B 及 NOAA 的布拉索斯圣地亚哥验潮站。
 */
const BOCA_CHICA_COAST: readonly LatLon[] = [
  [26.29, -97.205],
  [26.263, -97.195],
  [26.230, -97.185],
  [26.198, -97.178],
  [26.169, -97.170],
  [26.141, -97.164],
  [26.112, -97.1575],
  [26.087, -97.153],
  [26.071, -97.1518],
  [26.0672, -97.1548], // 布拉索斯圣地亚哥水道北堤
  [26.0670, -97.162],
  [26.0659, -97.168],
  [26.0645, -97.1733],
  [26.0612, -97.1706],
  [26.0618, -97.1607],
  [26.0618, -97.1529], // 南堤
  [26.051, -97.1535],
  [26.030, -97.1522],
  [26.013, -97.1527],
  [25.997, -97.1534],
  [25.985, -97.1516],
  [25.972, -97.1489],
  [25.9572, -97.1463], // 格兰德河口
  [25.950, -97.1458],
  [25.937, -97.1461],
  [25.92, -97.147],
  [25.886, -97.1485],
  [25.85, -97.152],
  [25.72, -97.16],
]

/** 墨西哥湾：岸线 + 向东远处闭合。 */
const GULF_OF_MEXICO: readonly LatLon[] = [...BOCA_CHICA_COAST, [25.72, -96.5], [26.29, -96.5]]

/** 南湾：星舰基地西北的浅水湾。 */
const SOUTH_BAY: readonly LatLon[] = [
  [26.054, -97.174],
  [26.050, -97.171],
  [26.043, -97.175],
  [26.034, -97.169],
  [26.027, -97.175],
  [26.021, -97.173],
  [26.012, -97.181],
  [26.010, -97.189],
  [26.014, -97.198],
  [26.013, -97.204],
  [26.022, -97.210],
  [26.028, -97.216],
  [26.036, -97.211],
  [26.041, -97.203],
  [26.044, -97.193],
  [26.042, -97.185],
  [26.049, -97.179],
]

/** 马德雷潟湖南段：南帕德雷岛以西的长条潟湖。 */
const LAGUNA_MADRE: readonly LatLon[] = [
  [26.30, -97.221],
  [26.272, -97.211],
  [26.246, -97.201],
  [26.224, -97.195],
  [26.197, -97.190],
  [26.171, -97.183],
  [26.140, -97.175],
  [26.119, -97.169],
  [26.099, -97.165],
  [26.083, -97.167],
  [26.073, -97.174],
  [26.068, -97.176],
  [26.065, -97.171],
  [26.062, -97.171],
  [26.057, -97.178],
  [26.052, -97.189],
  [26.047, -97.204],
  [26.051, -97.210],
  [26.059, -97.204], // 长岛、伊莎贝尔港
  [26.063, -97.211],
  [26.064, -97.218],
  [26.072, -97.230],
  [26.084, -97.230],
  [26.095, -97.242],
  [26.115, -97.251],
  [26.131, -97.267],
  [26.149, -97.281],
  [26.174, -97.285],
  [26.198, -97.277],
  [26.223, -97.293],
  [26.243, -97.301],
  [26.269, -97.316],
  [26.30, -97.330],
]

/** 格兰德河下游河口，细化入海前的回弯及两岸。 */
const RIO_GRANDE_MOUTH: readonly LatLon[] = [
  [25.9576, -97.1448],
  [25.9581, -97.1494],
  [25.9591, -97.1532],
  [25.9601, -97.1580],
  [25.9594, -97.1623],
  [25.9562, -97.1655],
  [25.9522, -97.1670],
  [25.9514, -97.1707],
  [25.9542, -97.1748],
  [25.9551, -97.1805],
  [25.9541, -97.1890],
  [25.9508, -97.1935],
  [25.9490, -97.201],
  [25.9475, -97.201],
  [25.9491, -97.1925],
  [25.9528, -97.1878],
  [25.9533, -97.1804],
  [25.9527, -97.1754],
  [25.9499, -97.1712],
  [25.9507, -97.1660],
  [25.9550, -97.1644],
  [25.9578, -97.1615],
  [25.9584, -97.1578],
  [25.9575, -97.1534],
  [25.9564, -97.1496],
  [25.9558, -97.1448],
]

/** 大格兰德湾：南湾以西的季节性浅湾。 */
const BAHIA_GRANDE: readonly LatLon[] = [
  [26.045, -97.27],
  [26.005, -97.262],
  [25.985, -97.295],
  [26.02, -97.325],
  [26.05, -97.305],
]

/** 文昌龙楼镇东岸与铜鼓岭海岬的近景轮廓。 */
const WENCHANG_COAST: readonly LatLon[] = [
  [19.92, 110.945], [19.83, 110.946], [19.76, 110.985], [19.70, 111.010],
  [19.67, 111.016], [19.644, 110.999], [19.625, 110.968], [19.614, 110.951],
  [19.600, 110.946], [19.582, 110.934], [19.555, 110.911], [19.527, 110.887],
  [19.493, 110.864], [19.44, 110.837], [19.30, 110.759], [19.25, 111.70], [19.96, 111.70],
]

/** 岸线分区：每个场站一套水域多边形。 */
export type CoastRegion = 'CAPE_CANAVERAL' | 'BOCA_CHICA' | 'WENCHANG'

const REGIONS: Record<CoastRegion, { ocean: readonly (readonly LatLon[])[]; lagoon: readonly (readonly LatLon[])[] }> = {
  CAPE_CANAVERAL: { ocean: [ATLANTIC_OCEAN], lagoon: [BANANA_RIVER, INDIAN_RIVER] },
  WENCHANG: { ocean: [WENCHANG_COAST], lagoon: [] },
  BOCA_CHICA: { ocean: [GULF_OF_MEXICO], lagoon: [SOUTH_BAY, LAGUNA_MADRE, BAHIA_GRANDE, RIO_GRANDE_MOUTH] },
}

/** 场景水平坐标（Three x/z）下的一组水域多边形。 */
export interface WaterPolygons {
  ocean: THREE.Vector2[][]
  lagoon: THREE.Vector2[][]
}

/** 把经纬度多边形换算到以 `target` 为原点的场景水平坐标（x 东、z 南）。 */
export function waterPolygonsInScene(target: GeodeticSite, region: CoastRegion = 'CAPE_CANAVERAL'): WaterPolygons {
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
  const { ocean, lagoon } = REGIONS[region]
  return { ocean: ocean.map(convert), lagoon: lagoon.map(convert) }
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
    const dx = x - (a.x + abx * t)
    const dy = y - (a.y + aby * t)
    best = Math.min(best, dx * dx + dy * dy)
  }
  return Math.sqrt(best)
}

/** 场景点 (x, z) 到最近岸线的有符号距离 (m)：陆地为正、水域为负；同时报告所在水域是否为潟湖。 */
export function coastSignedDistance(x: number, z: number, water: WaterPolygons): { distance: number; lagoon: boolean } {
  let distance = Infinity
  let lagoon = false
  for (const [list, isLagoon] of [
    [water.ocean, false],
    [water.lagoon, true],
  ] as const) {
    for (const polygon of list) {
      const nearest = distanceToPolygonEdges(x, z, polygon)
      const inside = pointInPolygon(x, z, polygon)
      // 河口、水道可以接入外海，重叠区域取水域并集的有符号距离。
      distance = Math.min(distance, inside ? -nearest : nearest)
      lagoon ||= inside && isLagoon
    }
  }
  return { distance, lagoon }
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
export function buildCoastMaskTexture(
  target: GeodeticSite,
  center: THREE.Vector2,
  halfSizeM: number,
  region: CoastRegion = 'CAPE_CANAVERAL',
): THREE.DataTexture {
  const key = `${region}:${target.latitude},${target.longitude}:${center.x.toFixed(1)},${center.y.toFixed(1)}:${halfSizeM}`
  let data = maskCache.get(key)
  if (!data) {
    const water = waterPolygonsInScene(target, region)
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
