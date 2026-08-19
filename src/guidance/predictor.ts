/**
 * 共用弹道预报器。
 *
 * 只考虑重力与阻力（无动力弹道），用粗步长 RK2 在 ENU 近场平面近似下预报轨迹。
 * boostback.ts 的落点反解、aeroDescent.ts 的落点误差都基于它。
 *
 * 制导计算全部在 ENU 系进行（docs/03 第 0 节），位置/速度以目标着陆点为原点，
 * z 分量即海拔高度。这里刻意不复用 core/integrator.ts 的 rk4Step/rk2Step——
 * 那两个函数的状态形状是完整 VehicleState（姿态四元数、角速度、双路推进剂），
 * 而弹道预报器只是一个 3 自由度质点问题，硬套 VehicleState 需要伪造姿态量，
 * 徒增读者理解成本，故在此以同样的 RK2 中点法思路做一个形状匹配的最小实现。
 */

import type { EnvironmentModel, GeodeticSite, Quat, SimConfig, Vec3 } from '@/types'
import { DEG, Q, V } from '@/core/math'

// ============================================================
// 制导上下文（guidance/index.ts 与各子模块共用，定义在此避免循环 import）
// ============================================================

export interface GuidanceContext {
  env: EnvironmentModel
  config: SimConfig
  targetSite: GeodeticSite
}

// ============================================================
// 弹道状态与积分
// ============================================================

export interface BallisticState {
  /** 相对预报起点的时间 (s) */
  t: number
  /** ENU 位置，相对目标着陆点，z 为海拔 (m) */
  position: Vec3
  /** ENU 速度 (m/s) */
  velocity: Vec3
  /** 质量 (kg)，无动力预报中恒定 */
  mass: number
}

function ballisticAccel(state: BallisticState, env: EnvironmentModel): Vec3 {
  const altitude = Math.max(0, state.position.z)
  const g = env.gravityMagnitude(altitude)
  const speed = V.length(state.velocity)
  const dragMag = env.dragAcceleration(altitude, speed, state.mass)
  const dragAccel = speed > 1e-9 ? V.scale(V.normalize(state.velocity), -dragMag) : V.zero()
  return V.add(V.create(0, 0, -g), dragAccel)
}

/** RK2（中点法）弹道预报单步，仅重力 + 阻力。 */
export function rk2BallisticStep(state: BallisticState, env: EnvironmentModel, dt: number): BallisticState {
  const a0 = ballisticAccel(state, env)
  const midState: BallisticState = {
    t: state.t + dt / 2,
    position: V.add(state.position, V.scale(state.velocity, dt / 2)),
    velocity: V.add(state.velocity, V.scale(a0, dt / 2)),
    mass: state.mass,
  }
  const aMid = ballisticAccel(midState, env)
  return {
    t: state.t + dt,
    position: V.add(state.position, V.scale(midState.velocity, dt)),
    velocity: V.add(state.velocity, V.scale(aMid, dt)),
    mass: state.mass,
  }
}

// ============================================================
// 落点预报
// ============================================================

export interface ImpactPrediction {
  /** 预报落点，ENU，z 恒为 0 */
  point: Vec3
  /** 落地时刻速度矢量 (m/s) */
  velocity: Vec3
  /** 到落地的预报时长 (s) */
  timeToImpact: number
  /** false 表示在 maxTime 内未落地（例如轨迹仍在上升或接近水平） */
  reachedGround: boolean
}

/**
 * 前向积分预报落点。粗步长 0.5 s 默认值，保证每制导周期内能跑完，
 * 供 boostback（燃烧后的弹道段）与 aeroDescent（全程无动力滑行）复用。
 */
export function predictImpactPoint(
  initial: BallisticState,
  env: EnvironmentModel,
  opts: { dt?: number; maxTime?: number } = {},
): ImpactPrediction {
  const dt = opts.dt ?? 0.5
  const maxTime = opts.maxTime ?? 600

  if (initial.position.z <= 0) {
    return {
      point: V.create(initial.position.x, initial.position.y, 0),
      velocity: initial.velocity,
      timeToImpact: 0,
      reachedGround: true,
    }
  }

  let s = initial
  while (s.t - initial.t < maxTime) {
    const next = rk2BallisticStep(s, env, dt)
    if (next.position.z <= 0) {
      // 整步跨越地面时线性插值到 z=0，避免落点因粗步长而产生台阶误差
      const denom = s.position.z - next.position.z
      const frac = denom > 1e-9 ? s.position.z / denom : 1
      const point = V.lerp(s.position, next.position, frac)
      const velocity = V.lerp(s.velocity, next.velocity, frac)
      return {
        point: V.create(point.x, point.y, 0),
        velocity,
        timeToImpact: s.t - initial.t + frac * dt,
        reachedGround: true,
      }
    }
    s = next
  }
  return {
    point: V.create(s.position.x, s.position.y, 0),
    velocity: s.velocity,
    timeToImpact: s.t - initial.t,
    reachedGround: false,
  }
}

export interface AltitudeCrossing {
  state: BallisticState
  /** false 表示在 maxTime 内未到达目标高度 */
  reached: boolean
}

/**
 * 前向积分弹道，直到穿过给定高度（而非固定穿到地面）。
 * entry.ts 用它预报"再入点火后到达 40km 时的速度"；语义上是
 * predictImpactPoint（目标高度固定为 0）的推广，两者共享同一套 RK2 步进。
 */
export function predictStateAtAltitude(
  initial: BallisticState,
  targetAltitude: number,
  env: EnvironmentModel,
  opts: { dt?: number; maxTime?: number } = {},
): AltitudeCrossing {
  const dt = opts.dt ?? 0.5
  const maxTime = opts.maxTime ?? 600

  if (initial.position.z <= targetAltitude) return { state: initial, reached: true }

  let s = initial
  while (s.t - initial.t < maxTime) {
    const next = rk2BallisticStep(s, env, dt)
    if (next.position.z <= targetAltitude) {
      const denom = s.position.z - next.position.z
      const frac = denom > 1e-9 ? (s.position.z - targetAltitude) / denom : 1
      return {
        state: {
          t: s.t + frac * dt,
          position: V.lerp(s.position, next.position, frac),
          velocity: V.lerp(s.velocity, next.velocity, frac),
          mass: s.mass,
        },
        reached: true,
      }
    }
    s = next
  }
  return { state: s, reached: false }
}

// ============================================================
// ENU ↔ ECI 姿态近似（★ 见报告"契约问题"）
// ============================================================

/**
 * 站心 ENU 基向量在 ECI 系下的取向。
 *
 * ⚠️ 已知简化：严格的 ENU→ECI 需要目标站点在当前任务时刻的地球自转角
 * （依赖 physics/frames.ts 的 earthRotationAngle），但制导层被要求不
 * import physics，EnvironmentModel 接口也未暴露坐标变换能力。这里退而
 * 求其次，只用站点经纬度构造 ENU 基向量，忽略回收全程（~8 分钟，地球
 * 自转 ω·t ≈ 2°）带来的姿态漂移。对姿态指令而言可接受的近似，但不应
 * 用于位置类高精度变换。详见任务报告"契约问题"一节。
 */
export function enuBasisAtSite(site: GeodeticSite): { east: Vec3; north: Vec3; up: Vec3 } {
  const lat = site.latitude * DEG
  const lon = site.longitude * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const sinLon = Math.sin(lon)
  const cosLon = Math.cos(lon)
  const up: Vec3 = { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat }
  const east: Vec3 = { x: -sinLon, y: cosLon, z: 0 }
  const north: Vec3 = V.cross(up, east)
  return { east, north, up }
}

/** 把 ENU 矢量按站心基向量投影到 ECI 系下的方向。 */
export function enuVectorToEci(v: Vec3, site: GeodeticSite): Vec3 {
  const { east, north, up } = enuBasisAtSite(site)
  return V.add(V.add(V.scale(east, v.x), V.scale(north, v.y)), V.scale(up, v.z))
}

/**
 * 把 ECI 矢量投影到站心 ENU 基向量下的分量。
 *
 * docs/03 第 0 节把 ENU 定义为"原点着陆点"的站心系，但 `GuidanceCommand.aCmd`
 * 在上升段等远离目标点的阶段仍需要一个良定义的 ENU 表示——这里采用的约定是
 * 只借用目标站点的 East/North/Up 三个基向量方向（忽略原点平移，纯方向投影），
 * 让 aCmd 在全部阶段都能用同一坐标基描述，便于 UI 统一绘制。
 */
export function eciVectorToEnu(v: Vec3, site: GeodeticSite): Vec3 {
  const { east, north, up } = enuBasisAtSite(site)
  return V.create(V.dot(v, east), V.dot(v, north), V.dot(v, up))
}

/**
 * 由 ENU 系下的期望推力方向，构造 BODY→ECI 姿态指令。
 * BODY +X 轴指向箭体头部（发动机在 -X 端），推力方向即 +X 轴指向。
 */
export function attitudeFromEnuThrustDirection(thrustDirEnu: Vec3, site: GeodeticSite): Quat {
  const dirEci = enuVectorToEci(thrustDirEnu, site)
  return Q.fromVectors(V.create(1, 0, 0), dirEci)
}
