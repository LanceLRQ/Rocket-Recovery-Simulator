/**
 * 共用弹道预报器。
 *
 * 只考虑重力（含地心方向修正与科里奥利）与阻力（无动力弹道），用粗步长 RK2
 * 预报轨迹。boostback.ts 的落点反解、aeroDescent.ts 的落点误差都基于它。
 *
 * 制导计算全部在 ENU 系进行（docs/03 第 0 节），位置/速度以目标着陆点为原点，
 * z 分量即海拔高度。这里刻意不复用 core/integrator.ts 的 rk4Step/rk2Step——
 * 那两个函数的状态形状是完整 VehicleState（姿态四元数、角速度、双路推进剂），
 * 而弹道预报器只是一个 3 自由度质点问题，硬套 VehicleState 需要伪造姿态量，
 * 徒增读者理解成本，故在此以同样的 RK2 中点法思路做一个形状匹配的最小实现。
 */

import type { EnvironmentModel, GeodeticSite, Quat, SimConfig, Vec3 } from '@/types'
import { DEG, Q, V } from '@/core/math'
import { EARTH } from '@/core/constants'

// ============================================================
// 制导上下文（guidance/index.ts 与各子模块共用，定义在此避免循环 import）
// ============================================================

/**
 * 制导层需要的坐标变换能力。装配层（sim/simulation.ts）注入
 * physics/frames.ts 的精确实现（含地球自转角 ω·t）；单元测试可用本文件
 * 导出的 `approximateFrames` 在理想条件下做解析验证。
 *
 * guidance 层不得 import `@/physics`（docs/04 §8 依赖矩阵），这个接口就是
 * 打破该耦合的注入点：结构上与 frames.ts 的两个函数签名完全一致。
 */
export interface GuidanceFrames {
  altitudeOf?(r: Vec3): number
  siteEciPosition?(site: GeodeticSite, t: number): Vec3
  airRelativeVelocity?(r: Vec3, v: Vec3, wind: Vec3): Vec3
  gravityAcceleration?(r: Vec3, j2?: boolean): Vec3
  localUp?(r: Vec3): Vec3
  enuVectorToEci(vEnu: Vec3, site: GeodeticSite, t: number): Vec3
  eciVectorToEnu(vEci: Vec3, site: GeodeticSite, t: number): Vec3
}

export interface GuidanceContext {
  env: EnvironmentModel
  config: SimConfig
  targetSite: GeodeticSite
  /** 坐标变换实现，由装配层注入（生产环境用 physics 精确实现，测试可用 approximateFrames）。 */
  frames: GuidanceFrames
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

/**
 * 弹道预报的参考系修正。
 *
 * ENU 是站心系：原点在着陆点、随地球自转。旧实现把它当平面惯性系处理——
 * 重力恒为 (0,0,-g)、无科氏项——对预报 300+ 秒、横跨 100+ km 的返场弹道
 * 来说这个近似本身就是主误差源。判决性对照（滑行段无推力，起点取 COAST
 * 入口真实状态，终点比对 6-DOF 实际穿越 70km 的位置）：
 *
 *   平面重力+无科氏（旧实现）        7.18 km
 *   仅补地心重力方向                 3.95 km
 *   仅补科里奥利                     6.16 km
 *   仅补离心                         6.98 km
 *   地心重力方向 + 科里奥利（本实现） 2.86 km
 *   再加离心                         2.82 km
 *
 * 离心项只贡献 0.04km（已被 gravityMagnitude 给出的有效重力吸收），
 * 相对两项主修正可忽略——这里测过、故意不做，不是漏做。
 */
function ballisticAccel(state: BallisticState, env: EnvironmentModel, site: GeodeticSite): Vec3 {
  const altitude = Math.max(0, state.position.z)
  const g = env.gravityMagnitude(altitude)
  // 阻力沿**气流相对速度**，不是对地速度。ENU 是随地球自转的站心系，
  // `state.velocity` 已是对地速度，减去风矢量即得气流相对速度。
  //
  // ⚠️ 补这一项之前预报器完全不建模风，后果是闭环消不掉的**偏置**而不是精度
  // 略差：箭体被风推着走，预报器却按对地速度算阻力，同样的误差每周期重新产生，
  // 反馈只能追不能消。实测地面风 15 m/s 时点火时刻制导"以为"落点误差 59 m、
  // 实际 115 m（比值 1.96，且 8/10/15 m/s 三档比值稳定在 1.5~2.0）。
  // 见 docs/06 E47 与 `EnvironmentModel.wind` 的契约注释。
  const vAir = V.sub(state.velocity, env.wind(altitude))
  const airSpeed = V.length(vAir)
  const dragMag = env.dragAcceleration(altitude, airSpeed, state.mass)
  const dragAccel = airSpeed > 1e-9 ? V.scale(V.normalize(vAir), -dragMag) : V.zero()

  // (a) 重力指向地心，而非恒为 -z。ENU 原点在着陆点地表，地心在 ENU 系下
  // 位于 (0, 0, -R)：箭体偏离着陆点上空越远，重力的水平分量越明显，
  // 旧实现漏掉这一项会让预报的水平航程系统性偏大。
  const { x, y, z } = state.position
  const toCenter = V.create(-x, -y, -(EARTH.equatorialRadius + z))
  const gravityAccel = V.scale(V.normalize(toCenter), g)

  // (b) 科里奥利加速度 a_cor = -2·Ω×v。ENU 随地球自转，Ω 在 ENU 分量下
  // 由站点纬度决定（自转轴沿地理北极方向，投影到 east/north/up 只剩
  // north、up 两个分量，east 分量恒为零）。
  const phi = site.latitude * DEG
  const omegaEnu = V.create(0, EARTH.rotationRate * Math.cos(phi), EARTH.rotationRate * Math.sin(phi))
  const coriolisAccel = V.scale(V.cross(omegaEnu, state.velocity), -2)

  return V.add(V.add(gravityAccel, dragAccel), coriolisAccel)
}

/** RK2（中点法）弹道预报单步，重力（地心方向）+ 科氏 + 阻力。 */
export function rk2BallisticStep(state: BallisticState, env: EnvironmentModel, site: GeodeticSite, dt: number): BallisticState {
  const a0 = ballisticAccel(state, env, site)
  const midState: BallisticState = {
    t: state.t + dt / 2,
    position: V.add(state.position, V.scale(state.velocity, dt / 2)),
    velocity: V.add(state.velocity, V.scale(a0, dt / 2)),
    mass: state.mass,
  }
  const aMid = ballisticAccel(midState, env, site)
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
  site: GeodeticSite,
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
    const next = rk2BallisticStep(s, env, site, dt)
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
  site: GeodeticSite,
  opts: { dt?: number; maxTime?: number } = {},
): AltitudeCrossing {
  const dt = opts.dt ?? 0.5
  const maxTime = opts.maxTime ?? 600

  if (initial.position.z <= targetAltitude) return { state: initial, reached: true }

  let s = initial
  while (s.t - initial.t < maxTime) {
    const next = rk2BallisticStep(s, env, site, dt)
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
// ENU ↔ ECI 姿态近似（仅供单元测试使用，生产环境走 GuidanceFrames 注入）
// ============================================================

/**
 * 站心 ENU 基向量在 ECI 系下的取向。
 *
 * ⚠️ 已知简化（D4，见 docs/06-open-issues.md 第 2 节）：只用站点经纬度构造
 * ENU 基向量，不含地球自转角 ω·t，忽略回收全程（~8 分钟，地球自转 ω·t ≈ 2°）
 * 带来的姿态漂移。生产环境已改为经 `GuidanceContext.frames` 注入
 * physics/frames.ts 的精确实现（含自转角）；这个近似版本只保留给单元测试
 * 在理想条件（不关心自转、只验证解析几何关系）下使用，见 `approximateFrames`。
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

/** 把 ENU 矢量按站心基向量投影到 ECI 系下的方向。不含自转修正，仅供测试使用。 */
export function enuVectorToEci(v: Vec3, site: GeodeticSite): Vec3 {
  const { east, north, up } = enuBasisAtSite(site)
  return V.add(V.add(V.scale(east, v.x), V.scale(north, v.y)), V.scale(up, v.z))
}

/**
 * 把 ECI 矢量投影到站心 ENU 基向量下的分量。不含自转修正，仅供测试使用。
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
 * 近似坐标变换实现，忽略地球自转（不看参数 t）。只供单元测试在理想条件下
 * 做解析验证使用——生产环境由装配层注入 `physics.createGuidanceFrames()`
 * 的精确实现。两者的差异正是 D4 债务修复前后的行为差异，predictor.test.ts
 * 有一条断言直接对比这个差异。
 */
export const approximateFrames: GuidanceFrames = {
  enuVectorToEci: (vEnu: Vec3, site: GeodeticSite) => enuVectorToEci(vEnu, site),
  eciVectorToEnu: (vEci: Vec3, site: GeodeticSite) => eciVectorToEnu(vEci, site),
}

/**
 * 由 ENU 系下的期望推力方向，构造 BODY→ECI 姿态指令。
 * BODY +X 轴指向箭体头部（发动机在 -X 端），推力方向即 +X 轴指向。
 */
export function attitudeFromEnuThrustDirection(thrustDirEnu: Vec3, site: GeodeticSite, t: number, frames: GuidanceFrames): Quat {
  const dirEci = frames.enuVectorToEci(thrustDirEnu, site, t)
  return Q.fromVectors(V.create(1, 0, 0), dirEci)
}
