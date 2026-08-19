/**
 * 矢量、四元数与数值方法。
 *
 * 独立于 Three.js 实现，避免物理层耦合渲染层；渲染时再转换为 Three.js 类型。
 * 全部为纯函数，相同输入必得相同输出——这是仿真可复现的前提。
 */

import type { Vec3, Quat, Mat3 } from '@/types'

// ============================================================
// 标量工具
// ============================================================

export const DEG = Math.PI / 180
export const RAD = 180 / Math.PI

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** 三次平滑插值。x <= edge0 返回 0，x >= edge1 返回 1，中间平滑过渡。 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** 保号立方根。Math.cbrt 在部分环境对负数处理不一致，这里显式处理。 */
export function cbrt(x: number): number {
  return x >= 0 ? Math.pow(x, 1 / 3) : -Math.pow(-x, 1 / 3)
}

/**
 * 单调递增采样表的线性插值，超出范围时取端点值（不外推）。
 * 用于 Cd(Mach)、大气分层等查表。
 */
export function interpolateTable(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length
  if (n === 0) return 0
  if (n === 1 || x <= xs[0]!) return ys[0]!
  if (x >= xs[n - 1]!) return ys[n - 1]!

  // 采样表通常只有十几项，线性扫描比二分更快且无边界错误风险
  for (let i = 1; i < n; i++) {
    const x1 = xs[i]!
    if (x <= x1) {
      const x0 = xs[i - 1]!
      const span = x1 - x0
      const t = span === 0 ? 0 : (x - x0) / span
      return lerp(ys[i - 1]!, ys[i]!, t)
    }
  }
  return ys[n - 1]!
}

// ============================================================
// Vec3
// ============================================================

export const V = {
  create(x = 0, y = 0, z = 0): Vec3 {
    return { x, y, z }
  },

  zero(): Vec3 {
    return { x: 0, y: 0, z: 0 }
  },

  clone(a: Vec3): Vec3 {
    return { x: a.x, y: a.y, z: a.z }
  },

  add(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
  },

  sub(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }
  },

  scale(a: Vec3, s: number): Vec3 {
    return { x: a.x * s, y: a.y * s, z: a.z * s }
  },

  negate(a: Vec3): Vec3 {
    return { x: -a.x, y: -a.y, z: -a.z }
  },

  /** 逐分量相乘。用于对角惯量张量与角速度的乘法。 */
  mulComponents(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x * b.x, y: a.y * b.y, z: a.z * b.z }
  },

  /** 逐分量相除。用于由力矩和对角惯量求角加速度。 */
  divComponents(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x / b.x, y: a.y / b.y, z: a.z / b.z }
  },

  dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z
  },

  cross(a: Vec3, b: Vec3): Vec3 {
    return {
      x: a.y * b.z - a.z * b.y,
      y: a.z * b.x - a.x * b.z,
      z: a.x * b.y - a.y * b.x,
    }
  },

  lengthSq(a: Vec3): number {
    return a.x * a.x + a.y * a.y + a.z * a.z
  },

  length(a: Vec3): number {
    return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z)
  },

  distance(a: Vec3, b: Vec3): number {
    const dx = a.x - b.x
    const dy = a.y - b.y
    const dz = a.z - b.z
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  },

  /** 归一化。零矢量返回零矢量，不抛异常——制导中零推力指令是合法状态。 */
  normalize(a: Vec3): Vec3 {
    const len = V.length(a)
    if (len < 1e-12) return V.zero()
    return { x: a.x / len, y: a.y / len, z: a.z / len }
  },

  lerp(a: Vec3, b: Vec3, t: number): Vec3 {
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
    }
  },

  /** 限制矢量幅值，方向不变。推力饱和与横向加速度限幅都用它。 */
  clampMagnitude(a: Vec3, maxLen: number): Vec3 {
    const len = V.length(a)
    if (len <= maxLen || len < 1e-12) return V.clone(a)
    return V.scale(a, maxLen / len)
  },

  /** 两矢量夹角 (rad)，返回 [0, π]。 */
  angleBetween(a: Vec3, b: Vec3): number {
    const la = V.length(a)
    const lb = V.length(b)
    if (la < 1e-12 || lb < 1e-12) return 0
    return Math.acos(clamp(V.dot(a, b) / (la * lb), -1, 1))
  },

  /** a 在 b 方向上的投影分量矢量。 */
  projectOnto(a: Vec3, b: Vec3): Vec3 {
    const lenSq = V.lengthSq(b)
    if (lenSq < 1e-24) return V.zero()
    return V.scale(b, V.dot(a, b) / lenSq)
  },

  /** 去掉 a 中沿 b 的分量，保留垂直分量。 */
  rejectFrom(a: Vec3, b: Vec3): Vec3 {
    return V.sub(a, V.projectOnto(a, b))
  },

  /**
   * 把矢量投影到以 axis 为轴、半角为 maxAngle 的圆锥内。
   * 用于推力方向锥约束（docs/03 第 5.3 节）。
   */
  clampToCone(a: Vec3, axis: Vec3, maxAngle: number): Vec3 {
    const len = V.length(a)
    if (len < 1e-12) return V.clone(a)
    const n = V.normalize(axis)
    const angle = V.angleBetween(a, n)
    if (angle <= maxAngle) return V.clone(a)

    // 在 a 与 axis 张成的平面内，把 a 旋转到锥面上
    const perp = V.normalize(V.rejectFrom(a, n))
    if (V.lengthSq(perp) < 1e-24) return V.scale(n, len)
    return V.scale(V.add(V.scale(n, Math.cos(maxAngle)), V.scale(perp, Math.sin(maxAngle))), len)
  },

  /** 任取一个与 a 垂直的单位矢量。用于 180° 旋转的轴选取等退化情形。 */
  anyPerpendicular(a: Vec3): Vec3 {
    const n = V.normalize(a)
    // 选与 n 最不平行的基轴做叉乘，避免退化
    const ref = Math.abs(n.x) < 0.9 ? V.create(1, 0, 0) : V.create(0, 1, 0)
    return V.normalize(V.cross(n, ref))
  },

  isFinite(a: Vec3): boolean {
    return Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z)
  },

  toArray(a: Vec3): [number, number, number] {
    return [a.x, a.y, a.z]
  },

  fromArray(arr: readonly number[]): Vec3 {
    return { x: arr[0] ?? 0, y: arr[1] ?? 0, z: arr[2] ?? 0 }
  },
}

// ============================================================
// Quat
// ============================================================

export const Q = {
  identity(): Quat {
    return { w: 1, x: 0, y: 0, z: 0 }
  },

  create(w: number, x: number, y: number, z: number): Quat {
    return { w, x, y, z }
  },

  clone(q: Quat): Quat {
    return { w: q.w, x: q.x, y: q.y, z: q.z }
  },

  /** 绕单位轴旋转指定角度 (rad)。 */
  fromAxisAngle(axis: Vec3, angle: number): Quat {
    const n = V.normalize(axis)
    const h = angle * 0.5
    const s = Math.sin(h)
    return { w: Math.cos(h), x: n.x * s, y: n.y * s, z: n.z * s }
  },

  /** Hamilton 乘法 a ⊗ b。语义：先施加 b 的旋转，再施加 a 的旋转。 */
  multiply(a: Quat, b: Quat): Quat {
    return {
      w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    }
  },

  conjugate(q: Quat): Quat {
    return { w: q.w, x: -q.x, y: -q.y, z: -q.z }
  },

  /** 单位四元数的逆等于共轭。这里对非单位四元数也做正确处理。 */
  inverse(q: Quat): Quat {
    const nSq = q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z
    if (nSq < 1e-24) return Q.identity()
    const inv = 1 / nSq
    return { w: q.w * inv, x: -q.x * inv, y: -q.y * inv, z: -q.z * inv }
  },

  norm(q: Quat): number {
    return Math.sqrt(q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z)
  },

  /** 归一化。每个积分步都要调用，抑制数值漂移。 */
  normalize(q: Quat): Quat {
    const n = Q.norm(q)
    if (n < 1e-12) return Q.identity()
    return { w: q.w / n, x: q.x / n, y: q.y / n, z: q.z / n }
  },

  /**
   * 用四元数旋转矢量：v' = q ⊗ v ⊗ q*。
   * 使用免展开的快速公式，比构造旋转矩阵快。
   */
  rotate(q: Quat, v: Vec3): Vec3 {
    const qv = V.create(q.x, q.y, q.z)
    const t = V.scale(V.cross(qv, v), 2)
    return V.add(V.add(v, V.scale(t, q.w)), V.cross(qv, t))
  },

  /** 用四元数的逆旋转矢量，即从参考系变换回 BODY 系。 */
  rotateInverse(q: Quat, v: Vec3): Vec3 {
    return Q.rotate(Q.conjugate(q), v)
  },

  /**
   * 把矢量 a 转到矢量 b 的最短弧四元数。
   * 引力转弯中"推力对齐速度矢量"直接用它求姿态指令。
   */
  fromVectors(a: Vec3, b: Vec3): Quat {
    const na = V.normalize(a)
    const nb = V.normalize(b)
    if (V.lengthSq(na) < 1e-24 || V.lengthSq(nb) < 1e-24) return Q.identity()

    const d = V.dot(na, nb)
    if (d >= 1 - 1e-12) return Q.identity()
    // 反向：绕任意垂直轴转 180°
    if (d <= -1 + 1e-12) {
      return Q.fromAxisAngle(V.anyPerpendicular(na), Math.PI)
    }

    const axis = V.cross(na, nb)
    return Q.normalize({ w: 1 + d, x: axis.x, y: axis.y, z: axis.z })
  },

  /**
   * 姿态误差四元数 q_e = q_cmd⁻¹ ⊗ q_current，并取最短路径。
   * 四元数双覆盖（q 与 -q 表示同一姿态）若不处理，会让控制器绕远路转 360°。
   */
  error(qCurrent: Quat, qCmd: Quat): Quat {
    const qe = Q.multiply(Q.conjugate(Q.normalize(qCmd)), Q.normalize(qCurrent))
    return qe.w < 0 ? { w: -qe.w, x: -qe.x, y: -qe.y, z: -qe.z } : qe
  },

  /** 四元数表示的旋转总角度 (rad)，返回 [0, π]。 */
  angle(q: Quat): number {
    const n = Q.normalize(q)
    return 2 * Math.acos(clamp(Math.abs(n.w), -1, 1))
  },

  /**
   * 由角速度求四元数导数：q̇ = ½ · q ⊗ (0, ω_body)。
   * ω 在 BODY 系，q 表示 BODY → 参考系。
   */
  derivative(q: Quat, omegaBody: Vec3): Quat {
    const wq: Quat = { w: 0, x: omegaBody.x, y: omegaBody.y, z: omegaBody.z }
    const d = Q.multiply(q, wq)
    return { w: d.w * 0.5, x: d.x * 0.5, y: d.y * 0.5, z: d.z * 0.5 }
  },

  /** 球面线性插值。用于渲染层的姿态平滑，不参与物理积分。 */
  slerp(a: Quat, b: Quat, t: number): Quat {
    let qb = Q.normalize(b)
    const qa = Q.normalize(a)
    let d = qa.w * qb.w + qa.x * qb.x + qa.y * qb.y + qa.z * qb.z

    if (d < 0) {
      qb = { w: -qb.w, x: -qb.x, y: -qb.y, z: -qb.z }
      d = -d
    }
    if (d > 0.9995) {
      return Q.normalize({
        w: lerp(qa.w, qb.w, t),
        x: lerp(qa.x, qb.x, t),
        y: lerp(qa.y, qb.y, t),
        z: lerp(qa.z, qb.z, t),
      })
    }

    const theta = Math.acos(clamp(d, -1, 1))
    const sinTheta = Math.sin(theta)
    const sa = Math.sin((1 - t) * theta) / sinTheta
    const sb = Math.sin(t * theta) / sinTheta
    return {
      w: qa.w * sa + qb.w * sb,
      x: qa.x * sa + qb.x * sb,
      y: qa.y * sa + qb.y * sb,
      z: qa.z * sa + qb.z * sb,
    }
  },

  /** 由 3-2-1 顺序欧拉角（偏航→俯仰→滚转，rad）构造四元数。 */
  fromEuler(yaw: number, pitch: number, roll: number): Quat {
    const cy = Math.cos(yaw * 0.5)
    const sy = Math.sin(yaw * 0.5)
    const cp = Math.cos(pitch * 0.5)
    const sp = Math.sin(pitch * 0.5)
    const cr = Math.cos(roll * 0.5)
    const sr = Math.sin(roll * 0.5)
    return {
      w: cr * cp * cy + sr * sp * sy,
      x: sr * cp * cy - cr * sp * sy,
      y: cr * sp * cy + sr * cp * sy,
      z: cr * cp * sy - sr * sp * cy,
    }
  },

  /** 分解为 3-2-1 顺序欧拉角 [yaw, pitch, roll] (rad)。俯仰接近 ±90° 时存在万向节奇异。 */
  toEuler(q: Quat): { yaw: number; pitch: number; roll: number } {
    const n = Q.normalize(q)
    const sinp = 2 * (n.w * n.y - n.z * n.x)
    const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp)
    const roll = Math.atan2(2 * (n.w * n.x + n.y * n.z), 1 - 2 * (n.x * n.x + n.y * n.y))
    const yaw = Math.atan2(2 * (n.w * n.z + n.x * n.y), 1 - 2 * (n.y * n.y + n.z * n.z))
    return { yaw, pitch, roll }
  },

  isFinite(q: Quat): boolean {
    return (
      Number.isFinite(q.w) && Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z)
    )
  },
}

// ============================================================
// Mat3
// ============================================================

export const M = {
  identity(): Mat3 {
    return { e: [1, 0, 0, 0, 1, 0, 0, 0, 1] }
  },

  fromRows(r0: Vec3, r1: Vec3, r2: Vec3): Mat3 {
    return { e: [r0.x, r0.y, r0.z, r1.x, r1.y, r1.z, r2.x, r2.y, r2.z] }
  },

  /** 对角矩阵。惯量张量在主轴系下就是对角阵。 */
  diagonal(d: Vec3): Mat3 {
    return { e: [d.x, 0, 0, 0, d.y, 0, 0, 0, d.z] }
  },

  /** 四元数转旋转矩阵（BODY → 参考系）。 */
  fromQuat(q: Quat): Mat3 {
    const n = Q.normalize(q)
    const { w, x, y, z } = n
    return {
      e: [
        1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
      ],
    }
  },

  multiplyVec3(m: Mat3, v: Vec3): Vec3 {
    const e = m.e
    return {
      x: e[0]! * v.x + e[1]! * v.y + e[2]! * v.z,
      y: e[3]! * v.x + e[4]! * v.y + e[5]! * v.z,
      z: e[6]! * v.x + e[7]! * v.y + e[8]! * v.z,
    }
  },

  multiply(a: Mat3, b: Mat3): Mat3 {
    const out = new Array<number>(9).fill(0)
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        let sum = 0
        for (let k = 0; k < 3; k++) sum += a.e[i * 3 + k]! * b.e[k * 3 + j]!
        out[i * 3 + j] = sum
      }
    }
    return { e: out }
  },

  transpose(m: Mat3): Mat3 {
    const e = m.e
    return { e: [e[0]!, e[3]!, e[6]!, e[1]!, e[4]!, e[7]!, e[2]!, e[5]!, e[8]!] }
  },
}

// ============================================================
// 数值求解
// ============================================================

export interface SolveOptions {
  tol?: number
  maxIter?: number
  min?: number
  max?: number
}

export interface SolveResult {
  root: number
  iterations: number
  converged: boolean
}

/**
 * 牛顿迭代求根，带定义域钳位。
 * t_go 求解的主力方法（docs/03 第 5.2 节）。失败时返回未收敛标记，
 * 由调用方回退到上一周期解——绝不把发散结果当成有效值往下传。
 */
export function newtonSolve(
  f: (x: number) => number,
  df: (x: number) => number,
  x0: number,
  opts: SolveOptions = {},
): SolveResult {
  const tol = opts.tol ?? 1e-8
  const maxIter = opts.maxIter ?? 20
  const min = opts.min ?? -Infinity
  const max = opts.max ?? Infinity

  let x = clamp(x0, min, max)
  for (let i = 1; i <= maxIter; i++) {
    const fx = f(x)
    if (!Number.isFinite(fx)) return { root: x, iterations: i, converged: false }
    if (Math.abs(fx) < tol) return { root: x, iterations: i, converged: true }

    const d = df(x)
    if (!Number.isFinite(d) || Math.abs(d) < 1e-14) {
      return { root: x, iterations: i, converged: false }
    }

    const next = clamp(x - fx / d, min, max)
    if (Math.abs(next - x) < tol) return { root: next, iterations: i, converged: true }
    x = next
  }
  return { root: x, iterations: maxIter, converged: false }
}

/**
 * 二分法求根。要求 f(lo) 与 f(hi) 异号。
 * suicide burn 点火高度求解用它——比牛顿法慢但绝不发散，
 * 而点火时刻算错的代价是撞地，这里稳健性优先于速度。
 */
export function bisect(
  f: (x: number) => number,
  lo: number,
  hi: number,
  opts: SolveOptions = {},
): SolveResult {
  const tol = opts.tol ?? 1e-6
  const maxIter = opts.maxIter ?? 60

  let a = lo
  let b = hi
  let fa = f(a)
  const fb = f(b)

  if (!Number.isFinite(fa) || !Number.isFinite(fb)) {
    return { root: (a + b) / 2, iterations: 0, converged: false }
  }
  if (fa === 0) return { root: a, iterations: 0, converged: true }
  if (fb === 0) return { root: b, iterations: 0, converged: true }
  if (fa * fb > 0) return { root: (a + b) / 2, iterations: 0, converged: false }

  for (let i = 1; i <= maxIter; i++) {
    const mid = (a + b) / 2
    const fm = f(mid)
    if (!Number.isFinite(fm)) return { root: mid, iterations: i, converged: false }
    if (Math.abs(fm) < tol || (b - a) / 2 < tol) {
      return { root: mid, iterations: i, converged: true }
    }
    if (fa * fm < 0) {
      b = mid
    } else {
      a = mid
      fa = fm
    }
  }
  return { root: (a + b) / 2, iterations: maxIter, converged: false }
}

/**
 * 实系数三次方程 ax³ + bx² + cx + d = 0 的全部实根，升序返回。
 * 判别式分三种情形处理，负判别式走三角法以避开复数运算。
 */
export function solveCubicReal(a: number, b: number, c: number, d: number): number[] {
  if (Math.abs(a) < 1e-14) {
    return solveQuadraticReal(b, c, d)
  }

  const p = b / a
  const q = c / a
  const r = d / a

  // 代换 x = t - p/3 消去二次项，得 t³ + At + B = 0
  const A = q - (p * p) / 3
  const B = (2 * p * p * p) / 27 - (p * q) / 3 + r
  const shift = -p / 3

  const disc = (B * B) / 4 + (A * A * A) / 27
  let roots: number[]

  if (disc > 1e-14) {
    // 一个实根
    const sq = Math.sqrt(disc)
    roots = [cbrt(-B / 2 + sq) + cbrt(-B / 2 - sq)]
  } else if (disc > -1e-14) {
    // 判别式为零：重根
    if (Math.abs(A) < 1e-14 && Math.abs(B) < 1e-14) {
      roots = [0]
    } else {
      const u = cbrt(-B / 2)
      roots = [2 * u, -u]
    }
  } else {
    // 三个不同实根，三角法：t_k = m·cos(θ - 2πk/3)
    const m = 2 * Math.sqrt(-A / 3)
    const cos3theta = clamp((-B / 2) / Math.sqrt(-((A * A * A) / 27)), -1, 1)
    const theta = Math.acos(cos3theta) / 3
    roots = [
      m * Math.cos(theta),
      m * Math.cos(theta - (2 * Math.PI) / 3),
      m * Math.cos(theta - (4 * Math.PI) / 3),
    ]
  }

  // 还原代换并用牛顿法抛光，抵消三角法与立方根的精度损失
  const f = (x: number) => ((a * x + b) * x + c) * x + d
  const df = (x: number) => (3 * a * x + 2 * b) * x + c
  return roots
    .map((t) => polish(f, df, t + shift))
    .sort((m1, m2) => m1 - m2)
}

/**
 * 实系数四次方程 ax⁴ + bx³ + cx² + dx + e = 0 的全部实根，升序返回。
 * Ferrari 法：降次为 depressed quartic 后解 resolvent cubic，再拆成两个二次方程。
 *
 * ZEM/ZEV 的 t_go 最优性条件是四次方程（docs/03 第 5.2 节）。工程实现以牛顿迭代
 * 为主，这里提供解析解用于生成可靠初值与单元测试的对照基准。
 */
export function solveQuarticReal(
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
): number[] {
  if (Math.abs(a) < 1e-14) return solveCubicReal(b, c, d, e)

  const B = b / a
  const C = c / a
  const D = d / a
  const E = e / a

  // 代换 x = y - B/4 消去三次项，得 y⁴ + p·y² + q·y + r = 0
  const p = C - (3 * B * B) / 8
  const q = D - (B * C) / 2 + (B * B * B) / 8
  const r = E - (B * D) / 4 + (B * B * C) / 16 - (3 * B * B * B * B) / 256
  const shift = -B / 4

  let yRoots: number[]

  if (Math.abs(q) < 1e-12) {
    // 双二次：y² = (-p ± √(p²-4r)) / 2
    yRoots = []
    const disc = p * p - 4 * r
    if (disc >= 0) {
      const sq = Math.sqrt(disc)
      for (const y2 of [(-p + sq) / 2, (-p - sq) / 2]) {
        if (y2 >= 0) {
          const y = Math.sqrt(y2)
          yRoots.push(y, -y)
        }
      }
    }
  } else {
    // resolvent cubic: m³ + p·m² + (p²/4 - r)·m - q²/8 = 0
    // 常数项 -q²/8 < 0 保证 (0, ∞) 上必有实根，故 A = √(2m) 实数存在
    const cubicRoots = solveCubicReal(1, p, (p * p) / 4 - r, -(q * q) / 8)
    const m = cubicRoots.filter((x) => x > 1e-14).pop()
    if (m === undefined) return []

    const A2 = 2 * m
    const Acoef = Math.sqrt(A2)
    const Bcoef = q / (2 * Acoef)
    const s = p / 2 + m

    // (y² + s)² = (A·y - B)²  →  y² ∓ A·y + (s ± B) = 0
    yRoots = [
      ...solveQuadraticReal(1, -Acoef, s + Bcoef),
      ...solveQuadraticReal(1, Acoef, s - Bcoef),
    ]
  }

  const f = (x: number) => (((a * x + b) * x + c) * x + d) * x + e
  const df = (x: number) => ((4 * a * x + 3 * b) * x + 2 * c) * x + d
  return yRoots
    .map((y) => polish(f, df, y + shift))
    .sort((m1, m2) => m1 - m2)
}

/** 实系数二次方程 ax² + bx + c = 0 的全部实根，升序返回。 */
export function solveQuadraticReal(a: number, b: number, c: number): number[] {
  if (Math.abs(a) < 1e-14) {
    if (Math.abs(b) < 1e-14) return []
    return [-c / b]
  }
  const disc = b * b - 4 * a * c
  if (disc < -1e-12) return []
  if (disc <= 1e-12) return [-b / (2 * a)]

  // 避免 b 与 √disc 相近时的相消误差
  const sq = Math.sqrt(disc)
  const qTerm = -0.5 * (b + Math.sign(b || 1) * sq)
  const r1 = qTerm / a
  const r2 = Math.abs(qTerm) < 1e-300 ? r1 : c / qTerm
  return r1 <= r2 ? [r1, r2] : [r2, r1]
}

/** 对已有近似根做少量牛顿迭代抛光，抵消解析公式的浮点误差。 */
function polish(f: (x: number) => number, df: (x: number) => number, x0: number): number {
  let x = x0
  for (let i = 0; i < 3; i++) {
    const fx = f(x)
    const d = df(x)
    if (!Number.isFinite(fx) || !Number.isFinite(d) || Math.abs(d) < 1e-14) break
    const next = x - fx / d
    if (!Number.isFinite(next)) break
    if (Math.abs(next - x) < 1e-14) return next
    x = next
  }
  return x
}
