import { describe, it, expect } from 'vitest'
import {
  V,
  Q,
  M,
  DEG,
  clamp,
  smoothstep,
  interpolateTable,
  newtonSolve,
  bisect,
  solveQuadraticReal,
  solveCubicReal,
  solveQuarticReal,
} from './math'

const EPS = 1e-10

function expectVecClose(a: { x: number; y: number; z: number }, x: number, y: number, z: number, tol = EPS) {
  expect(a.x).toBeCloseTo(x, -Math.log10(tol))
  expect(a.y).toBeCloseTo(y, -Math.log10(tol))
  expect(a.z).toBeCloseTo(z, -Math.log10(tol))
}

describe('标量工具', () => {
  it('clamp 钳位到区间', () => {
    expect(clamp(5, 0, 10)).toBe(5)
    expect(clamp(-1, 0, 10)).toBe(0)
    expect(clamp(11, 0, 10)).toBe(10)
  })

  it('smoothstep 在两端取 0 与 1，中点为 0.5', () => {
    expect(smoothstep(1000, 5000, 500)).toBe(0)
    expect(smoothstep(1000, 5000, 6000)).toBe(1)
    expect(smoothstep(1000, 5000, 3000)).toBeCloseTo(0.5, 12)
  })

  it('interpolateTable 线性插值且不外推', () => {
    const xs = [0, 1, 2]
    const ys = [10, 20, 40]
    expect(interpolateTable(xs, ys, 0.5)).toBeCloseTo(15, 12)
    expect(interpolateTable(xs, ys, 1.5)).toBeCloseTo(30, 12)
    expect(interpolateTable(xs, ys, -5)).toBe(10)
    expect(interpolateTable(xs, ys, 99)).toBe(40)
  })
})

describe('Vec3', () => {
  it('叉乘满足右手系', () => {
    const c = V.cross(V.create(1, 0, 0), V.create(0, 1, 0))
    expectVecClose(c, 0, 0, 1)
  })

  it('归一化后模长为 1，零矢量返回零矢量', () => {
    expect(V.length(V.normalize(V.create(3, 4, 0)))).toBeCloseTo(1, 12)
    expect(V.length(V.normalize(V.zero()))).toBe(0)
  })

  it('clampMagnitude 保持方向', () => {
    const a = V.create(3, 4, 0)
    const c = V.clampMagnitude(a, 1)
    expect(V.length(c)).toBeCloseTo(1, 12)
    expect(V.angleBetween(a, c)).toBeCloseTo(0, 12)
    // 未超限时原样返回
    expect(V.length(V.clampMagnitude(a, 100))).toBeCloseTo(5, 12)
  })

  it('rejectFrom 去掉平行分量', () => {
    const r = V.rejectFrom(V.create(1, 1, 0), V.create(1, 0, 0))
    expectVecClose(r, 0, 1, 0)
  })

  it('clampToCone 把超限矢量压到锥面且保持幅值', () => {
    const axis = V.create(0, 0, 1)
    const a = V.create(1, 0, 0) // 与轴夹角 90°
    const maxAngle = 20 * DEG
    const c = V.clampToCone(a, axis, maxAngle)

    expect(V.length(c)).toBeCloseTo(V.length(a), 12)
    expect(V.angleBetween(c, axis)).toBeCloseTo(maxAngle, 12)
  })

  it('clampToCone 对锥内矢量不作改动', () => {
    const axis = V.create(0, 0, 1)
    const a = V.create(0.1, 0, 1)
    const c = V.clampToCone(a, axis, 20 * DEG)
    expectVecClose(c, a.x, a.y, a.z)
  })

  it('anyPerpendicular 返回垂直单位矢量', () => {
    for (const a of [V.create(1, 0, 0), V.create(0, 0, 1), V.create(1, 2, 3)]) {
      const p = V.anyPerpendicular(a)
      expect(V.dot(p, a)).toBeCloseTo(0, 12)
      expect(V.length(p)).toBeCloseTo(1, 12)
    }
  })
})

describe('Quat', () => {
  it('绕 Z 轴 90° 把 X 轴转到 Y 轴', () => {
    const q = Q.fromAxisAngle(V.create(0, 0, 1), Math.PI / 2)
    expectVecClose(Q.rotate(q, V.create(1, 0, 0)), 0, 1, 0)
  })

  it('rotateInverse 是 rotate 的逆运算', () => {
    const q = Q.fromAxisAngle(V.create(1, 2, 3), 0.7)
    const v = V.create(4, -5, 6)
    expectVecClose(Q.rotateInverse(q, Q.rotate(q, v)), v.x, v.y, v.z)
  })

  it('旋转保持矢量长度', () => {
    const q = Q.fromAxisAngle(V.create(1, 1, 1), 1.234)
    const v = V.create(3, -4, 12)
    expect(V.length(Q.rotate(q, v))).toBeCloseTo(V.length(v), 10)
  })

  it('乘法对应旋转复合：两次 90° 等于一次 180°', () => {
    const z = V.create(0, 0, 1)
    const q90 = Q.fromAxisAngle(z, Math.PI / 2)
    const composed = Q.multiply(q90, q90)
    const q180 = Q.fromAxisAngle(z, Math.PI)
    expectVecClose(
      Q.rotate(composed, V.create(1, 0, 0)),
      ...(V.toArray(Q.rotate(q180, V.create(1, 0, 0))) as [number, number, number]),
    )
  })

  it('共轭与自身相乘得到单位四元数', () => {
    const q = Q.fromAxisAngle(V.create(2, -1, 3), 1.1)
    const r = Q.multiply(q, Q.conjugate(q))
    expect(r.w).toBeCloseTo(1, 12)
    expectVecClose(V.create(r.x, r.y, r.z), 0, 0, 0)
  })

  it('fromVectors 把 a 精确转到 b 的方向', () => {
    const cases: Array<[number[], number[]]> = [
      [[1, 0, 0], [0, 1, 0]],
      [[1, 0, 0], [-1, 0, 0]], // 反向，退化情形
      [[1, 0, 0], [1, 0, 0]], // 同向
      [[3, 4, 5], [-2, 7, 1]],
    ]
    for (const [av, bv] of cases) {
      const a = V.fromArray(av)
      const b = V.fromArray(bv)
      const rotated = Q.rotate(Q.fromVectors(a, b), V.normalize(a))
      expect(V.angleBetween(rotated, b)).toBeCloseTo(0, 8)
    }
  })

  it('相同姿态的误差四元数为单位四元数', () => {
    const q = Q.fromAxisAngle(V.create(1, 2, 3), 0.5)
    const e = Q.error(q, q)
    expect(Math.abs(e.w)).toBeCloseTo(1, 12)
    expect(Q.angle(e)).toBeCloseTo(0, 10)
  })

  it('误差四元数走最短路径，不因双覆盖绕远', () => {
    const q = Q.fromAxisAngle(V.create(0, 0, 1), 0.2)
    const qNeg: typeof q = { w: -q.w, x: -q.x, y: -q.y, z: -q.z }
    // q 与 -q 表示同一姿态，误差应当为零而不是 360°
    const e = Q.error(qNeg, q)
    expect(e.w).toBeGreaterThanOrEqual(0)
    expect(Q.angle(e)).toBeCloseTo(0, 10)
  })

  it('误差四元数角度等于两姿态的真实夹角', () => {
    const axis = V.create(0, 1, 0)
    const q1 = Q.fromAxisAngle(axis, 0.3)
    const q2 = Q.fromAxisAngle(axis, 0.3 + 0.4)
    expect(Q.angle(Q.error(q1, q2))).toBeCloseTo(0.4, 8)
  })

  it('由角速度积分姿态：恒定角速度转过的角度正确', () => {
    // 绕体系 Z 轴以 1 rad/s 转 1 秒，应转过 1 rad
    const omega = V.create(0, 0, 1)
    let q = Q.identity()
    const dt = 1e-4
    for (let i = 0; i < 10_000; i++) {
      const d = Q.derivative(q, omega)
      q = Q.normalize({ w: q.w + d.w * dt, x: q.x + d.x * dt, y: q.y + d.y * dt, z: q.z + d.z * dt })
    }
    expect(Q.angle(q)).toBeCloseTo(1.0, 5)
  })

  it('欧拉角往返转换自洽', () => {
    const yaw = 0.3
    const pitch = -0.6
    const roll = 1.1
    const e = Q.toEuler(Q.fromEuler(yaw, pitch, roll))
    expect(e.yaw).toBeCloseTo(yaw, 10)
    expect(e.pitch).toBeCloseTo(pitch, 10)
    expect(e.roll).toBeCloseTo(roll, 10)
  })

  it('slerp 端点取值正确', () => {
    const a = Q.identity()
    const b = Q.fromAxisAngle(V.create(0, 0, 1), 1.0)
    expect(Q.angle(Q.error(Q.slerp(a, b, 0), a))).toBeCloseTo(0, 8)
    expect(Q.angle(Q.error(Q.slerp(a, b, 1), b))).toBeCloseTo(0, 8)
    expect(Q.angle(Q.slerp(a, b, 0.5))).toBeCloseTo(0.5, 8)
  })
})

describe('Mat3', () => {
  it('fromQuat 与 rotate 结果一致', () => {
    const q = Q.fromAxisAngle(V.create(1, -2, 0.5), 0.9)
    const v = V.create(2, 3, -1)
    const byQuat = Q.rotate(q, v)
    const byMat = M.multiplyVec3(M.fromQuat(q), v)
    expectVecClose(byMat, byQuat.x, byQuat.y, byQuat.z, 1e-9)
  })

  it('旋转矩阵与其转置相乘得单位阵', () => {
    const m = M.fromQuat(Q.fromAxisAngle(V.create(1, 1, 0), 0.4))
    const p = M.multiply(m, M.transpose(m))
    const id = M.identity()
    for (let i = 0; i < 9; i++) expect(p.e[i]!).toBeCloseTo(id.e[i]!, 10)
  })
})

describe('数值求根', () => {
  it('二次方程求出已知根', () => {
    // (x-2)(x+3) = x² + x - 6
    expect(solveQuadraticReal(1, 1, -6)).toEqual([-3, 2])
    // 判别式为负时无实根
    expect(solveQuadraticReal(1, 0, 1)).toEqual([])
  })

  it('三次方程求出三个实根', () => {
    // (x-1)(x-2)(x-3) = x³ - 6x² + 11x - 6
    const roots = solveCubicReal(1, -6, 11, -6)
    expect(roots).toHaveLength(3)
    expect(roots[0]!).toBeCloseTo(1, 8)
    expect(roots[1]!).toBeCloseTo(2, 8)
    expect(roots[2]!).toBeCloseTo(3, 8)
  })

  it('三次方程只有一个实根时正确返回', () => {
    // x³ + x + 1 = 0，唯一实根约 -0.6823
    const roots = solveCubicReal(1, 0, 1, 1)
    expect(roots).toHaveLength(1)
    expect(roots[0]!).toBeCloseTo(-0.682_327_803_828, 8)
  })

  it('四次方程求出四个实根', () => {
    // (x+2)(x-1)(x-3)(x-5)
    const roots = solveQuarticReal(1, -7, 5, 31, -30)
    expect(roots).toHaveLength(4)
    for (const [i, want] of [-2, 1, 3, 5].entries()) {
      expect(roots[i]!).toBeCloseTo(want, 6)
    }
  })

  it('四次方程的双二次特例（无一次项）', () => {
    // x⁴ - 5x² + 4 = (x²-1)(x²-4)
    const roots = solveQuarticReal(1, 0, -5, 0, 4)
    expect(roots).toHaveLength(4)
    for (const [i, want] of [-2, -1, 1, 2].entries()) {
      expect(roots[i]!).toBeCloseTo(want, 8)
    }
  })

  it('四次方程求出的根确实满足原方程', () => {
    const coef: Array<[number, number, number, number, number]> = [
      [1, -7, 5, 31, -30],
      [2, 3, -11, -6, 8],
      [1, 0, -5, 0, 4],
      [1, 4, 3, -2, -6],
    ]
    for (const [a, b, c, d, e] of coef) {
      for (const x of solveQuarticReal(a, b, c, d, e)) {
        const val = (((a * x + b) * x + c) * x + d) * x + e
        expect(Math.abs(val)).toBeLessThan(1e-6)
      }
    }
  })

  it('牛顿迭代收敛到根', () => {
    // 求 x² - 2 = 0 的正根
    const res = newtonSolve(
      (x) => x * x - 2,
      (x) => 2 * x,
      1.0,
    )
    expect(res.converged).toBe(true)
    expect(res.root).toBeCloseTo(Math.SQRT2, 10)
  })

  it('牛顿迭代在导数为零处不发散，标记为未收敛', () => {
    // f(x) = x² + 1 无实根，从 x=0 出发导数为零
    const res = newtonSolve(
      (x) => x * x + 1,
      (x) => 2 * x,
      0,
    )
    expect(res.converged).toBe(false)
    expect(Number.isFinite(res.root)).toBe(true)
  })

  it('牛顿迭代遵守定义域钳位', () => {
    const res = newtonSolve(
      (x) => x - 100,
      () => 1,
      1,
      { min: 0.5, max: 60 },
    )
    expect(res.root).toBeLessThanOrEqual(60)
    expect(res.root).toBeGreaterThanOrEqual(0.5)
  })

  it('二分法在异号区间收敛', () => {
    const res = bisect((x) => x * x * x - 8, 0, 10, { tol: 1e-9 })
    expect(res.converged).toBe(true)
    expect(res.root).toBeCloseTo(2, 6)
  })

  it('二分法在同号区间报告未收敛而不是给出假根', () => {
    const res = bisect((x) => x * x + 1, 0, 10)
    expect(res.converged).toBe(false)
  })
})
