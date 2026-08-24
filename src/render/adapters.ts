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
import type { Vec3, Quat } from '@/types'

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
export function enuToThreeVector3(enu: Vec3): THREE.Vector3 {
  return new THREE.Vector3(enu.x, enu.z, -enu.y)
}

export function threeToEnuVector3(v: THREE.Vector3): Vec3 {
  return { x: v.x, y: -v.z, z: v.y }
}

// ============================================================
// 箭体姿态 -> Three 四元数
// ============================================================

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
// 大地坐标（近似，仅供渲染层布景使用）
// ============================================================

/**
 * 纬经度差 -> 局部 ENU 平面偏移 (m)，按参考椭球在 `from` 处的局部曲率半径展开。
 *
 * 用于把发射场/着陆区等静态地标放进以某一站点为原点的场景（真正的物理级
 * ECI<->ENU 变换属 physics/frames.ts，渲染层不依赖该模块，见 docs/04 第 8 节
 * 依赖矩阵）。
 *
 * 两个方向用的**不是同一个半径**——这正是早期实现（两个方向都乘赤道半径 a）
 * 的错误所在：
 *   - 北向走子午线，曲率半径 M(φ) = a(1−e²)/(1−e²sin²φ)^1.5
 *   - 东向走卯酉圈，曲率半径 N(φ) = a/√(1−e²sin²φ)
 * 在 28.6°N（卡纳维拉尔角）处 M ≈ 6,350.0 km、N ≈ 6,383.0 km，分别比 a 小
 * 0.44%、大 0.077%。LC-39A→LZ-1 北向跨度 13.58 km，0.44% 就是 60 m——足以让
 * 按发射台坐标布置的建筑群整体偏出火箭所站的位置。
 */
export function approxGeodeticOffsetEnu(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
  equatorialRadiusM: number,
  polarRadiusM: number,
): { east: number; north: number } {
  const DEG = Math.PI / 180
  const flattening = (equatorialRadiusM - polarRadiusM) / equatorialRadiusM
  const eccentricitySq = flattening * (2 - flattening)

  const sinLat = Math.sin(from.latitude * DEG)
  // w² = 1 − e²sin²φ，两个曲率半径的公共因子
  const wSq = 1 - eccentricitySq * sinLat * sinLat
  const w = Math.sqrt(wSq)
  const meridionalRadius = (equatorialRadiusM * (1 - eccentricitySq)) / (wSq * w)
  const primeVerticalRadius = equatorialRadiusM / w

  const dLat = (to.latitude - from.latitude) * DEG
  const dLon = (to.longitude - from.longitude) * DEG
  const north = dLat * meridionalRadius
  const east = dLon * primeVerticalRadius * Math.cos(from.latitude * DEG)
  return { east, north }
}
