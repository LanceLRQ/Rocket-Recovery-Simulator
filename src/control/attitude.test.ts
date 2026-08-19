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
