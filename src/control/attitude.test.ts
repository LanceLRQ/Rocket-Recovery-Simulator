import { describe, expect, it } from 'vitest'
import type { ControlGains } from '@/types'
import { DEG, Q, V } from '@/core/math'
import { computeAttitudeTorque } from './attitude'

function gains(overrides: Partial<ControlGains> = {}): ControlGains {
  return {
    attitudeKp: { default: 3.0, FLIP: 2.0, AERO_DESCENT: 4.0 },
    attitudeKd: { default: 4.0, FLIP: 5.0, AERO_DESCENT: 7.0 },
    aeroKp: 1.2,
    aeroKd: 0.8,
    ...overrides,
  }
}

describe('computeAttitudeTorque', () => {
  it('姿态与角速度都已对齐指令时输出零力矩', () => {
    const qCmd = Q.fromAxisAngle(V.create(0, 0, 1), 30 * DEG)
    const result = computeAttitudeTorque({
      qCurrent: qCmd,
      qCmd,
      omega: V.zero(),
      phase: 'GRAVITY_TURN',
      gains: gains(),
      dynamicPressure: 0,
      maxAngularAccel: 5 * DEG,
    })
    expect(V.length(result.angularAccelCmd)).toBeCloseTo(0, 9)
    expect(result.errorAngle).toBeCloseTo(0, 9)
  })

  it('四元数双覆盖：q 与 -q 表示同一姿态，输出的力矩相同', () => {
    const qCmd = Q.fromAxisAngle(V.create(1, 0, 0), 45 * DEG)
    const qCurrent = Q.fromAxisAngle(V.create(0, 1, 0), 10 * DEG)
    const negatedCmd = { w: -qCmd.w, x: -qCmd.x, y: -qCmd.y, z: -qCmd.z }
    const a = computeAttitudeTorque({ qCurrent, qCmd, omega: V.zero(), phase: 'GRAVITY_TURN', gains: gains(), dynamicPressure: 0, maxAngularAccel: 5 * DEG })
    const b = computeAttitudeTorque({
      qCurrent,
      qCmd: negatedCmd,
      omega: V.zero(),
      phase: 'GRAVITY_TURN',
      gains: gains(),
      dynamicPressure: 0,
      maxAngularAccel: 5 * DEG,
    })
    expect(a.angularAccelCmd.x).toBeCloseTo(b.angularAccelCmd.x, 9)
    expect(a.angularAccelCmd.y).toBeCloseTo(b.angularAccelCmd.y, 9)
    expect(a.angularAccelCmd.z).toBeCloseTo(b.angularAccelCmd.z, 9)
  })

  it('气动下降段增益与动压成反比', () => {
    const qCmd = Q.fromAxisAngle(V.create(0, 0, 1), 20 * DEG)
    const qCurrent = Q.identity()
    const low = computeAttitudeTorque({ qCurrent, qCmd, omega: V.zero(), phase: 'AERO_DESCENT', gains: gains(), dynamicPressure: 2000, maxAngularAccel: 5 * DEG })
    const high = computeAttitudeTorque({ qCurrent, qCmd, omega: V.zero(), phase: 'AERO_DESCENT', gains: gains(), dynamicPressure: 40000, maxAngularAccel: 5 * DEG })
    // 动压越高，缩放因子越小，力矩幅值应越小
    expect(V.length(low.angularAccelCmd)).toBeGreaterThan(V.length(high.angularAccelCmd))
  })

  it('FLIP 阶段角速度不超过 10°/s 上限', () => {
    const qCmd = Q.fromAxisAngle(V.create(0, 0, 1), 179 * DEG)
    const result = computeAttitudeTorque({
      qCurrent: Q.identity(),
      qCmd,
      omega: V.create(0, 0, 15 * DEG), // 已经超过上限
      phase: 'FLIP',
      gains: gains(),
      dynamicPressure: 0,
      maxAngularAccel: 5 * DEG,
    })
    expect(result.rateLimited).toBe(true)
    // 超限时力矩应指向减速方向（与当前角速度符号相反）
    expect(result.angularAccelCmd.z).toBeLessThan(0)
  })
})

describe('180° 翻转闭环仿真：无过冲，稳态误差 < 0.5°', () => {
  // computeAttitudeTorque 输出的是角加速度指令（rad/s²），闭环仿真直接积分，
  // 不需要另外除以转动惯量——惯量补偿是 allocation.ts 换算真实力矩时才做的事。
  function simulate(qCmd: ReturnType<typeof Q.fromAxisAngle>, phase: 'FLIP' | 'GRAVITY_TURN', steps: number, dt: number) {
    let q = Q.identity()
    let omega = V.zero()
    const errors: number[] = []
    for (let i = 0; i < steps; i++) {
      const result = computeAttitudeTorque({ qCurrent: q, qCmd, omega, phase, gains: gains(), dynamicPressure: 0, maxAngularAccel: 5 * DEG })
      errors.push(result.errorAngle)
      omega = V.add(omega, V.scale(result.angularAccelCmd, dt))
      const qDot = Q.derivative(q, omega)
      q = Q.normalize({ w: q.w + qDot.w * dt, x: q.x + qDot.x * dt, y: q.y + qDot.y * dt, z: q.z + qDot.z * dt })
    }
    return errors
  }

  it('FLIP 梯形剖面：误差角单调不增（无超调），最终收敛到很小的值', () => {
    const qCmd = Q.fromAxisAngle(V.create(0, 0, 1), 180 * DEG)
    const errors = simulate(qCmd, 'FLIP', 3000, 0.01) // 30s @ 100Hz

    let maxSoFar = errors[0]!
    let overshoot = 0
    for (const e of errors) {
      if (e > maxSoFar + 1e-6) overshoot = Math.max(overshoot, e - maxSoFar)
      maxSoFar = Math.min(maxSoFar, e)
    }
    // 允许极小的数值噪声，但不应有实质性的"转过头又转回来"
    expect(overshoot).toBeLessThan(0.5 * DEG)
    expect(errors[errors.length - 1]!).toBeLessThan(0.5 * DEG)
  })

  it('常规 PD（非 FLIP）在小角度机动下最终稳态误差 < 0.5°', () => {
    const qCmd = Q.fromAxisAngle(V.create(0, 1, 0), 20 * DEG)
    const errors = simulate(qCmd, 'GRAVITY_TURN', 3000, 0.01) // 30s
    expect(errors[errors.length - 1]!).toBeLessThan(0.5 * DEG)
  })
})

describe('computeAttitudeTorque：滑行段的限速机动律', () => {
  // 这一组断言的是"执行机构给不起时闭环不能退化成单向满推"。
  // 分离后只剩冷气 RCS，实测可用角加速度只有 0.115°/s²；旧实现在此工况下
  // 连续满喷把箭体转到 4°/s、烧光全部氮气，之后全程翻滚（见 docs/06 E23）。
  const RCS_ONLY_ACCEL = 0.115 * DEG // rad/s²，分离后的真实能力

  function coastCase(errorDeg: number, omega: ReturnType<typeof V.create>) {
    return computeAttitudeTorque({
      qCurrent: Q.identity(),
      qCmd: Q.fromAxisAngle(V.create(0, 0, 1), errorDeg * DEG),
      omega,
      phase: 'COAST',
      gains: gains({ attitudeKp: { default: 3.0, COAST: 1.0 }, attitudeKd: { default: 4.0, COAST: 2.0 } }),
      dynamicPressure: 0,
      maxAngularAccel: RCS_ONLY_ACCEL,
    })
  }

  it('大角度误差下，角速度已超过限值时指令必须是减速而非继续加速', () => {
    // 误差 85°（实测滑行段的真实工况），且已经转到 4°/s——旧的标准 PD 在这里
    // 仍然输出"继续朝目标加速"，因为 Kp·qe（0.67 rad/s²）比 Kd·ω（0.14）大得多。
    // 角速度方向取"正在朝目标转"（+z 即 -qe.xyz 方向），这一点是本用例能否
    // 抓住回归的关键：若取成背离目标，新旧控制律都会输出刹车指令，断言恒真。
    const omega = V.create(0, 0, 4 * DEG)
    const result = coastCase(85, omega)
    // 指令角加速度必须与当前角速度反向（即刹车），点积为负。
    // 旧的标准 PD 在此工况给出 +0.54 rad/s²（继续加速），会让这条断言失败。
    expect(V.dot(result.angularAccelCmd, omega)).toBeLessThan(0)
  })

  // 说明：这是一条性质断言而非回归护栏——标准 PD 在此工况下同样输出刹车指令。
  // 保留它是为了把"误差趋零时限速律退化为纯阻尼"这个性质写死，避免日后改动
  // 减速曲线时在小误差端引入残余转速。
  it('误差很小时不再要求任何转动速度，退化为纯阻尼', () => {
    const omega = V.create(0, 0, 0.5 * DEG)
    const result = coastCase(0.01, omega)
    expect(V.dot(result.angularAccelCmd, omega)).toBeLessThan(0)
  })

  it('限速上限比 FLIP 低一个数量级——滑行段省氮气优先于抢时间', () => {
    // 同一个大误差工况下，从静止起步时 COAST 要求的角速度应显著低于 FLIP。
    // 转过固定角度所需冲量正比于峰值角速度，滑行段有两百多秒可用。
    const atRest = V.zero()
    const coast = coastCase(85, atRest)
    const flip = computeAttitudeTorque({
      qCurrent: Q.identity(),
      qCmd: Q.fromAxisAngle(V.create(0, 0, 1), 85 * DEG),
      omega: atRest,
      phase: 'FLIP',
      gains: gains(),
      dynamicPressure: 0,
      maxAngularAccel: RCS_ONLY_ACCEL,
    })
    // 静止起步时 α_cmd = Kd·ω_desired，两者 Kd 不同，故比较归一化后的期望角速度
    const coastOmegaDesired = V.length(coast.angularAccelCmd) / 2.0 // COAST 的 Kd
    const flipOmegaDesired = V.length(flip.angularAccelCmd) / 5.0 // FLIP 的 Kd
    expect(coastOmegaDesired).toBeLessThan(flipOmegaDesired)
    expect(coastOmegaDesired).toBeLessThanOrEqual(1 * DEG + 1e-9)
  })
})
