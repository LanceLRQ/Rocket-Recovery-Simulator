/**
 * 姿态控制（docs/03 第 6 节）：四元数误差 PD + 按阶段增益调度 + 气动段按动压
 * 缩放增益 + 翻转机动的梯形角速度剖面限幅。
 *
 * ⚠️ 输出量纲说明：falcon9.ts::defaultGains() 给出的 Kp/Kd（约 2~8）是对
 * 无量纲误差量（qe.xyz 分量、rad/s 角速度）的增益，直接当作 N·m 力矩会比
 * 真实所需力矩（TVC 摆角 5° 下可达上百万 N·m 量级）小七个数量级，闭环仿真
 * 里几乎转不动。更合理、也是本实现采用的约定：这里输出的是**期望角加速度
 * 指令**（rad/s²），由 allocation.ts 结合当前转动惯量 τ = I·α_cmd 换算成
 * 真实力矩后再做执行机构分配——增益调参时调的是"响应多快"，惯量差异
 * （随推进剂消耗变化）留给分配层用实时惯量去补偿，这样两层职责更清晰。
 */

import type { ControlGains, Phase, Quat, Vec3 } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'

export interface AttitudeControlInput {
  qCurrent: Quat
  qCmd: Quat
  /** 体系角速度 (rad/s) */
  omega: Vec3
  phase: Phase
  gains: ControlGains
  /** 动压 (Pa)，仅气动下降段用于增益缩放 */
  dynamicPressure: number
  /**
   * 当前**实际可用**的最大角加速度 (rad/s²)，由调用方按可用执行机构的力矩
   * 能力除以当前横向惯量算出。
   *
   * FLIP 的梯形剖面靠它反算减速点，这个值必须反映真实能力：若填得比实际大，
   * 控制器会一直全速转到很小的误差角才开始刹车，而真实执行机构根本刹不住，
   * 结果是冲过目标、来回打转的极限环——阶段 3 实测到过 43 倍的高估，
   * 姿态误差在 10°~175° 之间反复振荡，翻转机动永远收敛不了。
   */
  maxAngularAccel: number
}

export interface AttitudeControlResult {
  /** 期望体系角加速度指令 (rad/s²)，由 allocation.ts 乘以转动惯量换算成力矩 */
  angularAccelCmd: Vec3
  /** 姿态误差角 (rad)，供决策日志使用 */
  errorAngle: number
  /** 是否处于角速度限幅状态（仅 FLIP 阶段有意义） */
  rateLimited: boolean
}

function gainFor(table: Partial<Record<Phase, number>> & { default: number }, phase: Phase): number {
  return table[phase] ?? table.default
}

/** 气动增益按动压缩放的参考点：q̄ 达到此值时增益缩放因子为 1（docs/03 6.2 节，增益 ∝ 1/q̄）。 */
const AERO_GAIN_REFERENCE_Q = 20_000 // Pa
/** 动压下限保护，避免 q̄ → 0 时缩放因子发散。 */
const AERO_GAIN_MIN_Q = 500 // Pa

/** 翻转机动的角速度绝对上限（docs/03 6.3 节）。实际限速通常由减速曲线给出，更小。 */
const FLIP_OMEGA_MAX = 10 * DEG

/**
 * 减速能力折扣系数。
 *
 * `maxAngularAccel` 是单轴满力矩下的理想值，实际机动中三轴共享同一组推力器、
 * 还要扣掉死区与作动延迟，可用于减速的份额达不到满值。留 40% 余量，宁可
 * 提前刹车也不要刹不住——刹不住的代价是极限环，提前刹车只是慢一点。
 */
const FLIP_DECEL_MARGIN = 0.6

/**
 * 一次姿态控制解算。
 *
 * FLIP 阶段走独立的速度剖面跟踪律而不是直接对四元数误差做 PD——180° 大角度
 * 机动如果只用比例项，Kp 越大转得越快、但角速度没有上限，容易在目标附近
 * 因为惯性冲过头（超调）；梯形剖面先按最大角加速度把角速度限制在
 * ω_max 以内，再根据剩余误差角提前减速，从机理上就不会超调。
 */
export function computeAttitudeTorque(input: AttitudeControlInput): AttitudeControlResult {
  const qe = Q.error(input.qCurrent, input.qCmd)
  const errorAngle = Q.angle(qe)
  const errorAxisRaw = V.create(qe.x, qe.y, qe.z)

  let kp = gainFor(input.gains.attitudeKp, input.phase)
  let kd = gainFor(input.gains.attitudeKd, input.phase)

  if (input.phase === 'AERO_DESCENT') {
    const qClamped = Math.max(input.dynamicPressure, AERO_GAIN_MIN_Q)
    const scale = AERO_GAIN_REFERENCE_Q / qClamped
    kp *= scale
    kd *= scale
  }

  if (input.phase === 'FLIP') {
    // qe.xyz = sin(angle/2)·axis，归一化后直接就是误差旋转轴；取负号与标准
    // PD 的 -Kp·qe.xyz 同号，即"转向目标"的方向
    const axis = errorAngle > 1e-6 ? V.normalize(V.negate(errorAxisRaw)) : V.zero()
    // 减速曲线 ω = √(2·α·θ)：以可用减速度 α 从当前角速度刹到零，恰好走完剩余
    // 误差角 θ。α 取真实能力打折后的值，保证"能刹住"这个前提真的成立。
    const decel = Math.max(input.maxAngularAccel * FLIP_DECEL_MARGIN, 1e-6)
    const omegaAllowed = Math.min(FLIP_OMEGA_MAX, Math.sqrt(2 * decel * errorAngle))
    const omegaDesired = V.scale(axis, omegaAllowed)
    const angularAccelCmd = V.scale(V.sub(omegaDesired, input.omega), kd)
    const rateLimited = V.length(input.omega) >= FLIP_OMEGA_MAX - 1e-6
    return { angularAccelCmd, errorAngle, rateLimited }
  }

  // 标准四元数误差 PD（docs/03 6.1 节）：α_cmd = -Kp·qe.xyz - Kd·ω
  const angularAccelCmd = V.sub(V.scale(errorAxisRaw, -kp), V.scale(input.omega, kd))
  return { angularAccelCmd, errorAngle, rateLimited: false }
}

/** 供调试面板展示：把误差角限制到 [0, π] 并换算成度，避免各处重复换算。 */
export function errorAngleDegrees(result: AttitudeControlResult): number {
  return clamp(result.errorAngle, 0, Math.PI) / DEG
}
