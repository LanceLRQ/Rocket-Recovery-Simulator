/**
 * 项目自有 Vec3/Quat（纯数据接口）与 Three.js 数学类型的转换。
 *
 * 物理层不依赖 Three.js，坐标/姿态转换只在渲染层做（docs/04 第 1 节）。
 * 本文件全部为纯函数，不持有任何 Three.js 场景状态，可在无 DOM/WebGL 的环境
 * （包括 vitest 的 node 环境）中直接单元测试。
 *
 * 场景单位约定：1 Three.js 单位 = 1 米（docs/04 第 6.1 节）。
 */

import * as THREE from 'three'
import type { DerivedState, Vec3, Quat } from '@/types'

// ============================================================
// Vec3 / Quat <-> THREE 类型（纯表示转换，不涉及坐标系语义）
// ============================================================

export function vec3ToThree(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.y, v.z)
}

export function threeToVec3(v: THREE.Vector3): Vec3 {
  return { x: v.x, y: v.y, z: v.z }
}

/** Quat 标量在前 {w,x,y,z}；THREE.Quaternion 构造顺序是 (x,y,z,w)。 */
export function quatToThree(q: Quat): THREE.Quaternion {
  return new THREE.Quaternion(q.x, q.y, q.z, q.w)
}

export function threeToQuat(q: THREE.Quaternion): Quat {
  return { w: q.w, x: q.x, y: q.y, z: q.z }
}

// ============================================================
// ENU -> Three 场景坐标
// ============================================================

/**
 * 约定：DerivedState 中标记为 ENU 的 Vec3，字段按分量顺序对应
 * x = East（东）、y = North（北）、z = Up（上）。
 * 这一约定 src/types.ts 未显式注明，属本渲染层的实现假设，见交付报告「契约问题」。
 *
 * Three.js 场景取右手系、Y 轴向上：
 *   threeX = east
 *   threeY = up
 *   threeZ = -north
 * （East × Up = -North，保证是合法的正交旋转而非镜像变换。）
 */
export function enuToThreeVector3(enu: Vec3, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(enu.x, enu.z, -enu.y)
}

export function threeToEnuVector3(v: THREE.Vector3): Vec3 {
  return { x: v.x, y: -v.z, z: v.y }
}

// ============================================================
// 箭体姿态 -> Three 四元数
// ============================================================

const frameNose = new THREE.Vector3()
const frameBelly = new THREE.Vector3()
const frameLateral = new THREE.Vector3()
const frameBasis = new THREE.Matrix4()

/** 网格本地 +Y 朝机头、+Z 朝腹部、+X 由两者叉乘得到。 */
export function enuFrameToThreeQuaternion(
  frame: NonNullable<DerivedState['targetEnuFrame']>,
  out = new THREE.Quaternion(),
): THREE.Quaternion {
  enuToThreeVector3(frame.nose, frameNose)
  enuToThreeVector3(frame.belly, frameBelly)
  frameLateral.crossVectors(frameNose, frameBelly).normalize()
  return out.setFromRotationMatrix(frameBasis.makeBasis(frameLateral, frameNose, frameBelly))
}

/**
 * 由 DerivedState 的 pitch/yaw/roll（“相对当地水平面”，rad）构造箭体在
 * Three 场景中的朝向四元数。
 *
 * 约定（本渲染层的实现假设，types.ts 未进一步明确，见交付报告）：
 *   - pitch：箭体纵轴（箭头方向）相对当地水平面的仰角，0 = 水平，+90° = 垂直向上
 *   - yaw：水平面内的方位角，0 = 指向正北，+90° = 指向正东（顺时针，罗盘习惯）
 *   - roll：绕箭体纵轴的滚转角
 *
 * 箭体网格的本地约定（rocket.ts 建模时遵守）：+Y 为箭头（喷管朝 -Y）。
 */
export function attitudeToThreeQuaternion(pitch: number, yaw: number, roll: number): THREE.Quaternion {
  const noseEast = Math.cos(pitch) * Math.sin(yaw)
  const noseNorth = Math.cos(pitch) * Math.cos(yaw)
  const noseUp = Math.sin(pitch)
  const nose = enuToThreeVector3({ x: noseEast, y: noseNorth, z: noseUp }).normalize()

  const worldUp = new THREE.Vector3(0, 1, 0)
  let lateral = new THREE.Vector3().crossVectors(worldUp, nose)
  if (lateral.lengthSq() < 1e-8) {
    // 箭体接近正上/正下方向时 worldUp 与 nose 近似共线，退化为固定参考轴
    lateral = new THREE.Vector3(1, 0, 0)
  }
  lateral.normalize()
  // 右手系：X(lateral) × Y(nose) = Z(belly)，顺序不能颠倒，否则得到镜像矩阵
  const belly = new THREE.Vector3().crossVectors(lateral, nose).normalize()

  if (roll !== 0) {
    const rollQ = new THREE.Quaternion().setFromAxisAngle(nose, roll)
    lateral.applyQuaternion(rollQ)
    belly.applyQuaternion(rollQ)
  }

  // 网格本地基：X = 侧向, Y = 机头(+Y), Z = 腹部
  const basis = new THREE.Matrix4().makeBasis(lateral, nose, belly)
  return new THREE.Quaternion().setFromRotationMatrix(basis)
}

// ============================================================
// 大地坐标（精确椭球解，仅供渲染层布景使用）
// ============================================================

/** `preciseGeodeticOffsetEnu` 的返回值：`to` 相对 `from` 的精确 ENU 偏移 (m)。 */
export interface PreciseGeodeticOffsetEnu {
  east: number
  north: number
  /** `to` 高出/低于 `from` 当地切平面的量——不是 `to.elevation − from.elevation`
   *  那种海拔差，而是把两点都摆进 ECEF 后精确算出的量，含地球曲率整段效应。 */
  up: number
}

/**
 * 纬经度 -> 精确 ENU 偏移 (m)：ECEF 直角坐标差分，再旋转进 `from` 的当地
 * East/North/Up 基。任意距离都准确，不做小角度/局部曲率半径展开的近似。
 *
 * 用于把发射场/着陆区/驳船等静态地标放进以某一站点为原点的场景（真正的
 * 物理级 ECI<->ENU 变换属 physics/frames.ts，渲染层不依赖该模块，见 docs/04
 * 第 8 节依赖矩阵——这里是独立实现，数学上与 frames.ts 的
 * `siteEcefPosition`/`siteEcefBasis` 等价，两处已交叉核对过分量吻合，见交付
 * 报告）。
 *
 * ⚠️ 这个函数取代了原来的 `approxGeodeticOffsetEnu`（等距圆柱近似：北向用
 * 子午线曲率半径、东向用卯酉圈曲率半径展开 dLat/dLon）。那个近似在 RTLS
 * 尺度（发射场→LZ-1，~15 km）足够准（实测残差 <1 m），但 ASDS 驳船站点距
 * 发射场可达 ~600 km——这个距离上"局部曲率半径展开"本身就不成立（经度线的
 * 收敛不再是 cos(lat) 那一阶修正能描述的），实测北向分量偏差 14.2 km，喂进
 * 发射台竖向定位公式 `d²/(2R)` 后被平方放大成 **104.7 m** 的竖向错位——箭体
 * 因此悬在发射台支座上方 105 m（箭体全长才 47 m）。这不是"多取几位精度"能
 * 缝上的洞，必须换成不做小角度假设的精确解。
 *
 * ⚠️ 这个精确解只解决"某点相对某原点的 ENU 偏移有多准"，不解决
 * `groundEnuZ` 那套"曲率下沉"公式在超远距离上还能不能用于**装饰性**下沉
 * （land patch / sea patch 的 30 km 局部范围内二阶近似依然成立，见 world.ts
 * 的相关注释与用法，未改动）。凡是需要跟箭体/着陆判据严格对齐的量（发射台
 * 竖向基准、发射台支座顶面），一律直接取这里的 `up`，不再经过 `groundEnuZ`
 * 反推。
 */
export function preciseGeodeticOffsetEnu(
  from: { latitude: number; longitude: number; elevation: number },
  to: { latitude: number; longitude: number; elevation: number },
  equatorialRadiusM: number,
  polarRadiusM: number,
): PreciseGeodeticOffsetEnu {
  const DEG = Math.PI / 180
  const flattening = (equatorialRadiusM - polarRadiusM) / equatorialRadiusM
  const eccentricitySq = flattening * (2 - flattening)

  const primeVerticalRadius = (sinLat: number): number =>
    equatorialRadiusM / Math.sqrt(1 - eccentricitySq * sinLat * sinLat)

  const toEcef = (site: { latitude: number; longitude: number; elevation: number }) => {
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
      z: (n * (1 - eccentricitySq) + h) * sinLat,
    }
  }

  const fromEcef = toEcef(from)
  const toPositionEcef = toEcef(to)
  const dx = toPositionEcef.x - fromEcef.x
  const dy = toPositionEcef.y - fromEcef.y
  const dz = toPositionEcef.z - fromEcef.z

  const lat0 = from.latitude * DEG
  const lon0 = from.longitude * DEG
  const sinLat0 = Math.sin(lat0)
  const cosLat0 = Math.cos(lat0)
  const sinLon0 = Math.sin(lon0)
  const cosLon0 = Math.cos(lon0)

  return {
    east: -sinLon0 * dx + cosLon0 * dy,
    north: -sinLat0 * cosLon0 * dx - sinLat0 * sinLon0 * dy + cosLat0 * dz,
    up: cosLat0 * cosLon0 * dx + cosLat0 * sinLon0 * dy + sinLat0 * dz,
  }
}
