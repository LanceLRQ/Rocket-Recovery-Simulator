/**
 * 坐标系变换。
 *
 * 约定（docs/03 第 0 节）：
 *   ECI  地心惯性系，动力学积分的基准系
 *   ECEF 地心固连系，随地球自转
 *   ENU  站心系，原点在指定地面站点，East-North-Up
 *
 * 仿真起始时刻（t=0）约定 ECI 与 ECEF 重合，此后 ECEF 相对 ECI 已转过 ω·t。
 * 这个约定让所有变换只依赖任务时间 t，不需要引入真实历元与恒星时。
 *
 * ⚠️ 本文件是阶段 0 锁定的签名骨架，函数体由阶段 1A 填充。
 *    实现时只删除 `void` 行与 `throw`，不要改动签名。
 */

import type { SpheroidBodySpec } from '@/core/bodies'
import type { Vec3, GeodeticSite } from '@/types'
import { V, DEG } from '@/core/math'
import { EARTH } from '@/core/constants'

/** WGS-84 第一偏心率平方 e² = 1 - (b/a)²。 */
const E2 = 1 - (EARTH.polarRadius * EARTH.polarRadius) / (EARTH.equatorialRadius * EARTH.equatorialRadius)
/** WGS-84 第二偏心率平方 e'² = (a²-b²)/b²，Bowring 公式用。 */
const EP2 =
  (EARTH.equatorialRadius * EARTH.equatorialRadius - EARTH.polarRadius * EARTH.polarRadius) /
  (EARTH.polarRadius * EARTH.polarRadius)

/**
 * 体积平均地球半径 (m)，供 groundRange 的球面近似使用。
 * 与 physics/gravity.ts 的选取依据相同：椭球体积等效球半径。
 */
const MEAN_EARTH_RADIUS = (2 * EARTH.equatorialRadius + EARTH.polarRadius) / 3

/** 绕 Z 轴（自转轴）旋转矢量 angle 弧度。 */
function rotateAboutZ(v: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c, z: v.z }
}

/** 卯酉圈曲率半径 N(lat) = a / sqrt(1 - e²·sin²(lat))。 */
function primeVerticalRadius(sinLat: number): number {
  return EARTH.equatorialRadius / Math.sqrt(1 - E2 * sinLat * sinLat)
}

/** 站点在 ECEF 系下的位置 (m)，由大地纬经度与海拔直接构造。 */
function siteEcefPosition(site: GeodeticSite): Vec3 {
  const lat = site.latitude * DEG
  const lon = site.longitude * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  const n = primeVerticalRadius(sinLat)
  const h = site.elevation
  return {
    x: (n + h) * cosLat * cosLon,
    y: (n + h) * cosLat * sinLon,
    z: (n * (1 - E2) + h) * sinLat,
  }
}

/** 站点的 East/North/Up 单位基向量，在 ECEF 系下（站点固连于地球，基向量不随 t 变化）。 */
function siteEcefBasis(site: GeodeticSite): { east: Vec3; north: Vec3; up: Vec3 } {
  const lat = site.latitude * DEG
  const lon = site.longitude * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  const up: Vec3 = { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat }
  const east: Vec3 = { x: -sinLon, y: cosLon, z: 0 }
  const north = V.cross(up, east)
  return { east, north, up }
}

/** 站点 ENU 基向量在 t 时刻 ECI 系下的取向：ECEF 基向量绕 Z 轴转过自转角。 */
function siteEnuBasisEci(site: GeodeticSite, t: number): { east: Vec3; north: Vec3; up: Vec3 } {
  const theta = earthRotationAngle(t)
  const { east, north, up } = siteEcefBasis(site)
  return { east: rotateAboutZ(east, theta), north: rotateAboutZ(north, theta), up: rotateAboutZ(up, theta) }
}

/** t 时刻 ECEF 相对 ECI 转过的角度 (rad)。 */
export function earthRotationAngle(t: number): number {
  return EARTH.rotationRate * t
}

/**
 * ECI 位置对应的海拔高度 (m)。采用 WGS-84 椭球（Bowring 闭式解）。
 * 地球绕 Z 轴自转不改变椭球（旋转体）相对某一点的形状，故直接用 ECI 坐标
 * 计算即可，不需要先转换到 ECEF——两者对这个标量结果完全等价。
 */
export function altitudeOf(rEci: Vec3): number {
  const { x, y, z } = rEci
  const a = EARTH.equatorialRadius
  const b = EARTH.polarRadius
  const p = Math.sqrt(x * x + y * y)

  // 近极点退化：p→0 时 Bowring 公式的 p/cos(lat) 项在浮点下不稳定，
  // 退回到沿自转轴的一阶近似（此项目的弹道远离极区，只是数值兜底）。
  if (p < 1e-6) {
    return Math.abs(z) - b
  }

  const theta = Math.atan2(z * a, p * b)
  const sinTheta = Math.sin(theta)
  const cosTheta = Math.cos(theta)
  const lat = Math.atan2(z + EP2 * b * sinTheta ** 3, p - E2 * a * cosTheta ** 3)
  const sinLat = Math.sin(lat)
  const n = primeVerticalRadius(sinLat)
  return p / Math.cos(lat) - n
}

/**
 * 当地"上"方向在 ECI 系中的单位矢量：WGS-84 椭球法向（大地垂线），
 * 不是位置矢量方向——椭球的扁率使两者相差约 0.2°，量级虽小但姿态
 * 与制导层的重力对齐逻辑依赖的正是这个法向量，故不做球形近似。
 */
export function localUp(rEci: Vec3): Vec3 {
  const { x, y, z } = rEci
  const a = EARTH.equatorialRadius
  const b = EARTH.polarRadius
  const p = Math.sqrt(x * x + y * y)

  if (p < 1e-6) {
    return { x: 0, y: 0, z: Math.sign(z || 1) }
  }

  const lon = Math.atan2(y, x)
  const theta = Math.atan2(z * a, p * b)
  const sinTheta = Math.sin(theta)
  const cosTheta = Math.cos(theta)
  const lat = Math.atan2(z + EP2 * b * sinTheta ** 3, p - E2 * a * cosTheta ** 3)
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  return { x: cosLat * Math.cos(lon), y: cosLat * Math.sin(lon), z: sinLat }
}

/** 地面站点在 t 时刻的 ECI 位置 (m)。 */
export function siteEciPosition(site: GeodeticSite, t: number): Vec3 {
  return rotateAboutZ(siteEcefPosition(site), earthRotationAngle(t))
}

/**
 * 地面站点因地球自转获得的 ECI 牵连速度 (m/s)。
 * 站点固连于 ECEF，刚体运动学给出 v = ω × r，ω 沿自转轴。
 */
export function siteEciVelocity(site: GeodeticSite, t: number): Vec3 {
  const omega: Vec3 = { x: 0, y: 0, z: EARTH.rotationRate }
  return V.cross(omega, siteEciPosition(site, t))
}

/** ECI 位置 → 以站点为原点的 ENU 位置 (m)。含平移。 */
export function eciToEnu(rEci: Vec3, site: GeodeticSite, t: number): Vec3 {
  const rel = V.sub(rEci, siteEciPosition(site, t))
  const { east, north, up } = siteEnuBasisEci(site, t)
  return { x: V.dot(rel, east), y: V.dot(rel, north), z: V.dot(rel, up) }
}

/** ENU 位置 → ECI 位置 (m)。含平移，是 eciToEnu 的逆变换。 */
export function enuToEci(rEnu: Vec3, site: GeodeticSite, t: number): Vec3 {
  const { east, north, up } = siteEnuBasisEci(site, t)
  const rel = V.add(V.add(V.scale(east, rEnu.x), V.scale(north, rEnu.y)), V.scale(up, rEnu.z))
  return V.add(siteEciPosition(site, t), rel)
}

/** ECI 矢量 → ENU 矢量。纯方向变换，不含平移，用于速度与加速度。 */
export function eciVectorToEnu(vEci: Vec3, site: GeodeticSite, t: number): Vec3 {
  const { east, north, up } = siteEnuBasisEci(site, t)
  return { x: V.dot(vEci, east), y: V.dot(vEci, north), z: V.dot(vEci, up) }
}

/** ENU 矢量 → ECI 矢量。纯方向变换，不含平移。 */
export function enuVectorToEci(vEnu: Vec3, site: GeodeticSite, t: number): Vec3 {
  const { east, north, up } = siteEnuBasisEci(site, t)
  return V.add(V.add(V.scale(east, vEnu.x), V.scale(north, vEnu.y)), V.scale(up, vEnu.z))
}

/**
 * 相对大气的速度 (m/s，ECI 系)。
 * 扣除地球自转牵连速度（大气随地球旋转）与风速——气动力算的是相对气流，不是惯性速度。
 */
export function airRelativeVelocity(rEci: Vec3, vEci: Vec3, windEci: Vec3): Vec3 {
  const w = EARTH.rotationRate
  // 与 V.sub(V.sub(vEci, V.cross({ x: 0, y: 0, z: w }, rEci)), windEci) 保持 IEEE-754 逐位一致（含 ±0 符号）。
  return {
    x: vEci.x - (0 * rEci.z - w * rEci.y) - windEci.x,
    y: vEci.y - (w * rEci.x - 0 * rEci.z) - windEci.y,
    z: vEci.z - (0 * rEci.y - 0 * rEci.x) - windEci.z,
  }
}

/**
 * 两个 ECI 位置在地表投影之间的大圆距离 (m)。用于计算航程与落点误差。
 * 两点绕自转轴施加相同旋转不改变它们的夹角，故无需先转换到 ECEF；
 * 用体积平均半径的球面近似，量级 (~百公里内航程) 下与椭球公式偏差可忽略。
 */
export function groundRange(a: Vec3, b: Vec3): number {
  const angle = V.angleBetween(a, b)
  return MEAN_EARTH_RADIUS * angle
}

/** 天体惯性系与站心 ENU 的变换。t=0 时惯性系与天体固连系重合。 */
export function createSpheroidFrames(body: SpheroidBodySpec) {
  const { equatorialRadius: a, polarRadius: b, rotationRate } = body
  const e2 = 1 - (b * b) / (a * a)
  const ep2 = (a * a - b * b) / (b * b)
  const meanRadius = (2 * a + b) / 3
  const omega = { x: 0, y: 0, z: rotationRate }
  const rotationAngle = (t: number) => rotationRate * t
  const verticalRadius = (sinLat: number) => a / Math.sqrt(1 - e2 * sinLat * sinLat)

  // Bowring 大地纬度；调用处单独处理自转轴上的退化情形。
  function latitude(p: number, z: number): number {
    const theta = Math.atan2(z * a, p * b)
    return Math.atan2(z + ep2 * b * Math.sin(theta) ** 3, p - e2 * a * Math.cos(theta) ** 3)
  }

  function siteEciPosition(site: GeodeticSite, t: number): Vec3 {
    const lat = site.latitude * DEG
    const lon = site.longitude * DEG
    const sinLat = Math.sin(lat)
    const n = verticalRadius(sinLat)
    const horizontal = (n + site.elevation) * Math.cos(lat)
    return rotateAboutZ({
      x: horizontal * Math.cos(lon), y: horizontal * Math.sin(lon),
      z: (n * (1 - e2) + site.elevation) * sinLat,
    }, rotationAngle(t))
  }

  function basisAt(site: GeodeticSite, t: number) {
    const { east, north, up } = siteEcefBasis(site)
    const angle = rotationAngle(t)
    return { east: rotateAboutZ(east, angle), north: rotateAboutZ(north, angle), up: rotateAboutZ(up, angle) }
  }

  function eciVectorToEnu(v: Vec3, site: GeodeticSite, t: number): Vec3 {
    const { east, north, up } = basisAt(site, t)
    return { x: V.dot(v, east), y: V.dot(v, north), z: V.dot(v, up) }
  }

  function enuVectorToEci(v: Vec3, site: GeodeticSite, t: number): Vec3 {
    const { east, north, up } = basisAt(site, t)
    return V.add(V.add(V.scale(east, v.x), V.scale(north, v.y)), V.scale(up, v.z))
  }

  return {
    rotationAngle, siteEciPosition, eciVectorToEnu, enuVectorToEci,
    altitudeOf({ x, y, z }: Vec3): number {
      const p = Math.sqrt(x * x + y * y)
      if (p < 1e-6) return Math.abs(z) - b
      const lat = latitude(p, z)
      return p / Math.cos(lat) - verticalRadius(Math.sin(lat))
    },
    localUp({ x, y, z }: Vec3): Vec3 {
      const p = Math.sqrt(x * x + y * y)
      if (p < 1e-6) return { x: 0, y: 0, z: Math.sign(z || 1) }
      const lon = Math.atan2(y, x)
      const lat = latitude(p, z)
      const cosLat = Math.cos(lat)
      return { x: cosLat * Math.cos(lon), y: cosLat * Math.sin(lon), z: Math.sin(lat) }
    },
    siteEciVelocity(site: GeodeticSite, t: number): Vec3 {
      return V.cross(omega, siteEciPosition(site, t))
    },
    eciToEnu(r: Vec3, site: GeodeticSite, t: number): Vec3 {
      return eciVectorToEnu(V.sub(r, siteEciPosition(site, t)), site, t)
    },
    enuToEci(r: Vec3, site: GeodeticSite, t: number): Vec3 {
      return V.add(siteEciPosition(site, t), enuVectorToEci(r, site, t))
    },
    airRelativeVelocity(r: Vec3, v: Vec3, wind: Vec3): Vec3 {
      return V.sub(V.sub(v, V.cross(omega, r)), wind)
    },
    groundRange(first: Vec3, second: Vec3): number {
      return meanRadius * V.angleBetween(first, second)
    },
  }
}
