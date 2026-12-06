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
  /** ECI参考导数，均按qCurrent转到实际BODY。 */
  omegaCmdEci?: Vec3
  alphaCmdEci?: Vec3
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
  /** 独立限制纵轴滚转时，用滚转机构的力矩和纵轴惯量估算减速能力。 */
  rollAngularAccel?: number
  /**
   * 本阶段改走"限速 + 减速曲线"机动律时的角速度上限 (rad/s)。不填则按阶段默认表
   * （`SLEW_PROFILE_OMEGA_MAX`）决定。
   *
   * 超重的着陆点火要用它：TVC 摆角 ±15° 时标准 PD 一旦要求超出能力就顶满摆角、
   * 来不及反向刹车，实测指令倾角 18°、实际冲到 36°、角速度 25°/s，末段横向全乱
   * （docs/13 §7.5）。减速曲线按真实能力提前刹车，从机理上没有这个超调。
   */
  slewOmegaMax?: number
  /**
   * 减速曲线机动律在小误差处的线性段增益 (1/s)：`ω = min(ω_max, √(2αθ), k·θ)`。
   *
   * √(2αθ) 在 θ → 0 处斜率无穷大，对 FLIP 这种一次性大角度机动无所谓；拿来做持续
   * 跟踪就等于开关控制，摆角在两端来回打满。实测超重末段因此横向振荡 7 m、周期约 5 s。
   * 不填则不加线性段（FLIP / COAST 保持原样）。
   */
  slewLinearGain?: number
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
 * 滑行段的角速度上限，刻意取得比 FLIP 低一个数量级。
 *
 * 这里限的不是"转不转得动"，而是**氮气预算**。转过固定角度所需的冲量正比于
 * 峰值角速度（加速一次、刹车一次，各 I·Δω），所以慢慢转比抢时间转省得多。
 * 滑行段有两百多秒可用，而 FLIP 只有十几秒的窗口——两者的最优取舍完全相反。
 *
 * 实测代价：曾经按最短时间 bang-bang 转 85°，60 秒烧掉 160kg（总量仅 200kg），
 * 之后全程失去姿态控制。限到 1°/s 后转完约 90 秒，冲量需求降到约 1/3。
 */
const COAST_OMEGA_MAX = 1 * DEG

/** 走"限速 + 减速曲线"大角度机动律的阶段。见 slewProfile 的说明。 */
const SLEW_PROFILE_OMEGA_MAX: Partial<Record<Phase, number>> = {
  FLIP: FLIP_OMEGA_MAX,
  COAST: COAST_OMEGA_MAX,
}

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
 * FLIP 与 COAST 走"限速 + 减速曲线"的大角度机动律，而不是直接对四元数误差做
 * PD。原因是标准 PD 输出的是**期望角加速度**，它默认执行机构给得起这个加速度；
 * 一旦要求远超实际能力，闭环就退化成"单向满推、永不刹车"：
 *
 *   实测（滑行段，修复前）：误差 85°，Kp=1.0 → 指令 0.67 rad/s² = 38°/s²，
 *   而分离后只剩冷气 RCS，实际能力 0.115°/s²，**差 330 倍**。控制器于是连续
 *   满喷把箭体越转越快（60 秒加速到 4°/s），Kd 项 0.066 rad/s² 小一个量级
 *   根本刹不住，直到 200kg 氮气烧光只剩 0——之后箭体以 1.887°/s 匀速翻滚，
 *   走完再入、气动下降、着陆全程，姿态完全失控。
 *
 * 梯形剖面从机理上避开这一点：先按可用角加速度把角速度限在 ω_max 以内，再按
 * 减速曲线 ω=√(2αθ) 提前刹车，"能刹住"这个前提被显式保证。
 *
 * ⚠️ 其余阶段仍走标准 PD，因为动力段有 TVC，可用角加速度高两个数量级，PD
 * 要求的加速度落在能力范围内、前提成立。**判据不是"哪个阶段"而是"要求的角
 * 加速度有没有超出执行机构能力"**——新增任何 RCS-only 的大角度机动阶段时，
 * 要先核这一条，否则会重蹈上面那个失效模式。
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

  if (input.omegaCmdEci !== undefined || input.alphaCmdEci !== undefined) {
    const desiredRate = Q.rotateInverse(input.qCurrent, input.omegaCmdEci ?? V.zero())
    const feedforward = Q.rotateInverse(input.qCurrent, input.alphaCmdEci ?? V.zero())
    const bodyError = Q.error(input.qCmd, input.qCurrent)
    const angularAccelCmd = V.add(feedforward, V.add(
      V.scale({ x: bodyError.x, y: bodyError.y, z: bodyError.z }, kp),
      V.scale(V.sub(desiredRate, input.omega), kd)))
    return { angularAccelCmd, errorAngle, rateLimited: false }
  }

  const omegaMax = input.slewOmegaMax ?? SLEW_PROFILE_OMEGA_MAX[input.phase]
  if (omegaMax !== undefined) {
    // qe.xyz = sin(angle/2)·axis，归一化后直接就是误差旋转轴；取负号与标准
    // PD 的 -Kp·qe.xyz 同号，即"转向目标"的方向
    const axis = errorAngle > 1e-6 ? V.normalize(V.negate(errorAxisRaw)) : V.zero()
    // 减速曲线 ω = √(2·α·θ)：以可用减速度 α 从当前角速度刹到零，恰好走完剩余
    // 误差角 θ。α 取真实能力打折后的值，保证"能刹住"这个前提真的成立。
    const allowedRate = (angle: number, maxAccel: number) => {
      const decel = Math.max(maxAccel * FLIP_DECEL_MARGIN, 1e-6)
      const limited = Math.min(omegaMax, Math.sqrt(2 * decel * angle))
      return input.slewLinearGain === undefined ? limited : Math.min(limited, input.slewLinearGain * angle)
    }
    let omegaDesired = V.scale(axis, allowedRate(errorAngle, input.maxAngularAccel))
    if (input.rollAngularAccel !== undefined) {
      // 分开推力轴转动与绕轴滚转，避免大滚转误差吃掉横向制动的角速度余量。
      const correction = Q.conjugate(qe)
      const twist = Q.normalize({ w: correction.w, x: correction.x, y: 0, z: 0 })
      const swing = Q.multiply(correction, Q.conjugate(twist))
      const swingRate = V.scale(V.normalize(swing), allowedRate(Q.angle(swing), input.maxAngularAccel))
      omegaDesired = { ...swingRate, x: Math.sign(twist.x) * allowedRate(Q.angle(twist), input.rollAngularAccel) }
    }
    const angularAccelCmd = V.scale(V.sub(omegaDesired, input.omega), kd)
    const rateLimited = V.length(input.omega) >= omegaMax - 1e-6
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
