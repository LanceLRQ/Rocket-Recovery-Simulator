/**
 * 猎鹰 9 号 Block 5 参数表。
 *
 * 唯一数据来源是 docs/01-falcon9-parameters.md，本文件不得出现该文档未记录的数值。
 * 每项的可信度分级（官方 / 遥测 / 估算 / 近似）见文档，实现时不要把工程重建值
 * 当作实测数据来解读。
 */

import type { SimConfig, ControlGains } from '@/types'
import { G0, ATMOSPHERE, PHASE_TRIGGERS, SITES } from '@/core/constants'
import { DEG, interpolateTable } from '@/core/math'

export const FALCON9 = {
  /** 全长（含整流罩）(m) [官方]。减去一级长度即上面级堆叠段的跨度 */
  totalLength: 70,

  stage1: {
    engineCount: 9,
    /** 单台海平面推力 (N) [官方] */
    thrustSeaLevel: 845_000,
    /** 单台真空推力 (N) [官方] */
    thrustVacuum: 981_000,
    /** 海平面比冲 (s) [官方] */
    ispSeaLevel: 282,
    /** 真空比冲 (s) [官方] */
    ispVacuum: 311,
    /** 节流下限 [估算]。另一说法 0.57 对应 Merlin 1C 与早期 1D */
    throttleMin: 0.4,
    throttleMax: 1.0,
    /** 一级推进剂质量 (kg) [估算] */
    propellantMass: 411_000,
    /** 一级干质量 (kg) [估算]，含栅格翼与着陆腿 */
    dryMass: 25_600,
    /** 一级长度 (m) [估算] */
    length: 42.6,
    /** 箭体直径 (m) [官方] */
    diameter: 3.66,
    /** 气动参考面积 (m²)，由直径计算 */
    refArea: 10.52,
    /** TVC 万向节最大摆角 (rad) [近似] */
    gimbalMax: 5 * DEG,
    /** TVC 摆动速率上限 (rad/s) [近似] */
    gimbalRate: 5 * DEG,
    /** 节流一阶滞后时间常数 (s) [近似] */
    throttleTau: 0.15,
    /** 节流变化率上限 (1/s) [近似] */
    throttleRate: 1.0,
    /** TVC 一阶滞后时间常数 (s) [近似] */
    gimbalTau: 0.05,
    /** 点火到达到节流下限推力的时间 (s) [近似]。这是 hoverslam 必须留余量的直接原因 */
    ignitionDelay: 0.5,
    /** 关机后推力衰减到零的时间 (s) [近似] */
    shutdownDelay: 0.3,
  },

  gridFin: {
    count: 4,
    /** 单片参考面积 (m²) [近似]，1.2 × 1.5 */
    area: 1.8,
    /** 最大偏转角 (rad) [近似] */
    maxDeflect: 20 * DEG,
    /** 作动速率上限 (rad/s) [近似] */
    rate: 30 * DEG,
    /** 到质心的力臂 (m) [近似]，级间段顶部至质心 */
    armFromCoM: 18.0,
    /** 展开耗时 (s) [近似] */
    deployDuration: 2.0,
    /** 升力线斜率 (1/rad) [近似]，栅格翼在跨音速有效性下降，此处取平均值 */
    liftSlope: 2.5,
  },

  rcs: {
    /** 单组推力 (N) [近似] */
    thrustPerCluster: 1_000,
    /** 氮气装载量 (kg) [近似] */
    propellantMass: 200,
    /** 冷气比冲 (s) [近似] */
    isp: 65,
    /** 姿态死区 (rad) [近似] */
    deadband: 0.5 * DEG,
    /** 到质心的力臂 (m) [近似] */
    armFromCoM: 16.0,
  },

  landingLegs: {
    count: 4,
    /** 展开跨度 (m) [官方] */
    span: 18.0,
    /** 展开耗时 (s) [近似] */
    deployDuration: 5.0,
    /** 展开后附加阻力系数增量 [近似] */
    extraDragCoefficient: 0.15,
  },

  stage2: {
    /** 真空推力 (N) [官方] */
    thrustVacuum: 981_000,
    /** 真空比冲 (s) [官方] */
    ispVacuum: 348,
    /** 推进剂质量 (kg) [估算] */
    propellantMass: 107_500,
    /** 干质量 (kg) [估算] */
    dryMass: 4_000,
  },

  /** 整流罩与载荷的合计质量 (kg) [估算]，分离时一并抛掉 */
  payloadMass: 15_000,
} as const

// ============================================================
// 气动系数表
// ============================================================

/**
 * 轴向阻力系数随马赫数变化 [近似]。
 * 无公开的猎鹰 9 号气动数据库，采用细长圆柱体经验曲线，跨音速峰值出现在 M≈1。
 */
const CD_MACH = [0.0, 0.6, 0.8, 1.0, 1.5, 2.0, 4.0, 6.0] as const
const CD_VALUE = [0.85, 0.85, 1.05, 1.35, 1.2, 1.0, 0.8, 0.72] as const

export function dragCoefficient(mach: number): number {
  return interpolateTable(CD_MACH, CD_VALUE, mach)
}

/**
 * 压心位置随马赫数变化 [近似]，以距箭底的距离占箭长的比例表示。
 *
 * 跨音速时压心前移约 8% 箭长，静稳定裕度剧变——这是姿态环增益必须按动压
 * 分段调度的物理原因（docs/03 第 6.2 节）。
 */
const XCP_MACH = [0.0, 0.8, 1.0, 1.2, 2.0, 6.0] as const
const XCP_RATIO = [0.55, 0.55, 0.63, 0.62, 0.58, 0.55] as const

export function centerOfPressureRatio(mach: number): number {
  return interpolateTable(XCP_MACH, XCP_RATIO, mach)
}

/** 法向力系数，细长体理论近似：CN ≈ 2·sin(α)·cos(α)。 */
export function normalForceCoefficient(aoa: number): number {
  return 2.0 * Math.sin(aoa) * Math.cos(aoa)
}

// ============================================================
// 推进性能
// ============================================================

/** 大气压强比，用于海平面与真空性能之间插值。 */
export function pressureRatio(ambientPressure: number): number {
  return Math.max(0, Math.min(1, ambientPressure / ATMOSPHERE.seaLevelPressure))
}

/**
 * 单台发动机在给定环境压强下的推力 (N)。
 * 喷管在低压环境效率更高，推力从海平面值线性插值到真空值。
 */
export function engineThrust(ambientPressure: number, thrustScale = 1.0): number {
  const ratio = pressureRatio(ambientPressure)
  const { thrustVacuum, thrustSeaLevel } = FALCON9.stage1
  return (thrustVacuum - (thrustVacuum - thrustSeaLevel) * ratio) * thrustScale
}

/** 单台发动机在给定环境压强下的比冲 (s)。 */
export function engineIsp(ambientPressure: number): number {
  const ratio = pressureRatio(ambientPressure)
  const { ispVacuum, ispSeaLevel } = FALCON9.stage1
  return ispVacuum - (ispVacuum - ispSeaLevel) * ratio
}

/** 推进剂质量流率 (kg/s)。 */
export function massFlowRate(thrust: number, isp: number): number {
  if (isp <= 0) return 0
  return thrust / (isp * G0)
}

/**
 * 着陆时刻的最小推重比。
 *
 * 这是整个项目算法设计的出发点：结果恒大于 1，意味着一级物理上无法悬停，
 * 减速必须一路减到触地瞬间速度恰好归零，着陆点火时刻因而存在唯一解。
 * 详见 docs/01 第 5.1 节。
 */
export function minLandingTWR(options?: {
  dryMass?: number
  residualPropellant?: number
  throttleMin?: number
  engineCount?: number
}): number {
  const dryMass = options?.dryMass ?? FALCON9.stage1.dryMass
  const residual = options?.residualPropellant ?? 2_000
  const throttleMin = options?.throttleMin ?? FALCON9.stage1.throttleMin
  const engineCount = options?.engineCount ?? 1

  const thrust = FALCON9.stage1.thrustSeaLevel * throttleMin * engineCount
  const weight = (dryMass + residual) * G0
  return thrust / weight
}

// ============================================================
// 触地倾覆
// ============================================================

/**
 * 最不利倾覆轴到箭体纵轴的距离 (m)。
 *
 * 4 条腿呈方阵、跨度 18 m 指的是**对角尖到尖**，所以腿位于半径 9 m 的圆周上。
 * 支撑多边形是以这 4 点为顶点的正方形，最容易翻过去的不是"朝着某条腿"的方向
 * （力臂 9 m），而是"朝着相邻两腿连线的中点"（力臂 9/√2 = 6.36 m）。差 1.41 倍，
 * 取小的那个才是安全侧。
 *
 * 这个取法有两处外部印证（docs/07 §4）：NASA SP-2013-605 对登月舱的定义原话是
 * "the minimum overturning radius is a line perpendicular to a line connecting two
 * adjacent footpads and the center of mass"；Kim 等 2021 实算四腿着陆器两种构型的
 * 倾覆角为 41.8°（绕相邻两腿连线）与 51.7°（绕单腿方向），比值
 * `tan51.7/tan41.8 = 1.416`，即 √2。
 */
const TIP_OVER_HALF_WIDTH = FALCON9.landingLegs.span / 2 / Math.SQRT2

/**
 * 静态倾覆角 (rad)：质心铅垂线正好落在最不利倾覆轴上的临界倾角。
 * 超过它，重力本身就构成翻倒力矩，与速度无关。
 */
export function staticTipOverAngle(comHeight: number): number {
  return Math.atan2(TIP_OVER_HALF_WIDTH, Math.max(comHeight, 1e-6))
}

export interface TipOverInput {
  /** 触地瞬间总质量 (kg) */
  mass: number
  /** 质心距箭底高度 (m)，取 DerivedState.comOffset */
  comHeight: number
  /** 绕横轴的转动惯量 (kg·m²)，取 DerivedState.inertia.y */
  transverseInertia: number
  /** 触地倾斜角 (rad)，箭体纵轴与当地铅垂线的夹角 */
  tiltAngle: number
  /** 触地水平速度大小 (m/s) */
  horizontalSpeed: number
}

/**
 * 触地是否倾覆。对应 docs/02 第 6 节"或触地后倾覆力矩超限"那一句。
 *
 * ## 为什么不能用裸倾角阈值
 *
 * 文献里的倾覆判据一律是"几何角 + 水平速度"的耦合形式，横向速度是主导输入
 * （docs/07 阿波罗登月舱那条给的就是一条下沉速度—横速的耦合包线）。单看角度会
 * 在两头同时出错：小角度大横速判不出来，大角度零横速又误杀。
 *
 * ## 判据本身
 *
 * 两条，任一成立即倾覆：
 *
 * 1. **静态**：`tilt ≥ staticTipOverAngle(h)`，质心铅垂线已在支撑多边形之外。
 * 2. **能量**：把触地当作绕倾覆轴的刚性碰撞，对该轴的角动量 `L = m·v_h·h` 守恒，
 *    得转动动能 `L²/(2·I_pivot)`；把质心抬过支点需要的势垒是
 *    `m·g·R·(1 − cos(φ₀ − tilt))`，其中 `R = √(b²+h²)`、`φ₀ = atan(b/h)`。
 *    动能大于势垒即翻过去。
 *
 * `I_pivot` 用平行轴定理从横向惯量搬到倾覆轴：`I_com + m·(b² + h²)`。
 *
 * ## 三处刻意取的保守侧
 *
 * - 倾覆轴取相邻两腿连线（`TIP_OVER_HALF_WIDTH`），不取朝腿方向。
 * - 假定倾斜方向与水平速度方向一致，即两者的翻倒效应完全叠加。
 * - 不计着陆腿压溃芯（crush core）吸能与触地摩擦滑移耗散——真实箭体这两条都会
 *   吃掉一部分动能，所以本判据给出的临界横速偏小。
 *
 * ## 一处已知局限（不是保守侧）
 *
 * 本判据把箭体当作绕固定轴翻倒的刚体，四条腿同时接触。NASA SP-2013-605 的落震
 * 试验数据明确指出**最小倾覆半径方向并不等于最不利倾覆方向**——真实最不利工况
 * 牵涉各腿触地次序与压溃行程，纯几何推不出来。所以本判据在非平面触地构型下
 * **可能偏乐观**。要覆盖它需要建模四条腿的独立接触，见 docs/06 E48。
 *
 * ## 与本项目参数的实际标定值（余料 1 t，质心高 20.63 m）
 *
 * 静态倾覆角 **17.1°**（朝腿方向 23.6°）；临界水平速度：倾角 0° 时 5.25 m/s，
 * 5° 时 3.73 m/s，10° 时 2.20 m/s，16° 时 0.35 m/s。
 *
 * ⚠️ 制导推力锥上限是 20°，**已经超过**静态倾覆角 17.1°。对照 arXiv:2604.23013 的
 * 月面着陆器：倾覆角 52°、制导倾角上限 29°，刻意让制导限落在倾覆角以内。
 * 我们这里是反的，登记在 docs/06 E48。
 */
export function tipsOver(input: TipOverInput): boolean {
  const { mass, transverseInertia, tiltAngle } = input
  const b = TIP_OVER_HALF_WIDTH
  const h = Math.max(input.comHeight, 1e-6)
  const vh = Math.abs(input.horizontalSpeed)

  const phi0 = staticTipOverAngle(h)
  if (tiltAngle >= phi0) return true

  const radius = Math.hypot(b, h)
  const barrier = mass * G0 * radius * (1 - Math.cos(phi0 - tiltAngle))
  const iPivot = transverseInertia + mass * (b * b + h * h)
  if (iPivot <= 0) return false

  const angularMomentum = mass * vh * h
  const rotationalEnergy = (angularMomentum * angularMomentum) / (2 * iPivot)
  return rotationalEnergy > barrier
}

// ============================================================
// 默认配置
// ============================================================

/**
 * 姿态控制增益初值。
 *
 * 这些只是调参起点，不是整定结果——6-DOF 姿态环的实际增益需要在集成阶段
 * 结合面板滑块逐段试凑（docs/05 风险 R1）。气动下降段的增益在运行时还会
 * 按动压再做一次缩放，以保持环路带宽恒定。
 */
export function defaultGains(): ControlGains {
  return {
    attitudeKp: {
      default: 3.0,
      GRAVITY_TURN: 2.5,
      COAST: 1.0,
      FLIP: 2.0,
      BOOSTBACK: 2.5,
      ENTRY_BURN: 3.0,
      AERO_DESCENT: 4.0,
      LANDING_BURN: 6.0,
    },
    attitudeKd: {
      default: 4.0,
      GRAVITY_TURN: 5.0,
      COAST: 2.0,
      FLIP: 5.0,
      BOOSTBACK: 4.0,
      ENTRY_BURN: 5.0,
      AERO_DESCENT: 7.0,
      LANDING_BURN: 8.0,
    },
    /**
     * 气动下降段横向比例增益。
     *
     * **曾取 0.8，那是按错误的目标整定出来的**：当时以"标称工况下 ASDS 能软着陆
     * 不翻倒"划可行带 0.4~2.0 再取中点，全程没看落点。实测这个增益下 RTLS 的
     * 气动段根本不在用权能——动压从 1.9 kPa 涨到 162 kPa（80 倍），指令攻角却从
     * 10.4° 掉到 1.0°，且全程报"未饱和"，交接时落点误差还剩 435 m（docs/06 E39）。
     *
     * 原因是 `kp·e/t_go²` 这个形式下的死拍值就是 kp=2（由 e=½at² 反解），而
     * t_go 取的是到**地面**的弹道时间，气动段实际在点火高度（RTLS 约 3.7 km）
     * 就结束了。实测末段 t_go 高估剩余机动窗口约 2.2 倍，指令因此小 4.8 倍，
     * 这就是死拍值之上还要再乘一个系数的物理来源（口径问题登记为 E42）。
     *
     * 现值按**推力标定 ±2%（7 个点）全绿**划带重测，翻倒行数：
     * kp=4/5/6/7 各 2/7，**kp=8 与 10 均 0/7**，kp=12 1/7。
     * 干净带 [8, 10]，取几何中点 9：7 行全部软着陆，落点 4~7 m、触地竖直速度
     * ≤0.20 m/s、倾角 1.1~4.3°（全带最好的倾角分布），余料 1.04~1.12 t 反而
     * 高于旧增益的 0.99 t——收敛更早，末段不必再拿推力去补横向。
     *
     * ⚠️ ASDS 不在这条带的约束内：它在**任何**增益下都不稳（docs/06 E40），
     * 旧增益下那个"标称 8 m / 2.9°"是单点巧合，±1% 推力标定即双向 OUT_OF_FUEL。
     * 这个增益不该继续被那个巧合绑住。
     */
    aeroKp: 9,
    /**
     * 气动下降段横向阻尼增益，**必须为 0**。
     *
     * `computeLateralAccelCommand` 里这一项乘的是 `vLateral`——**绝对水平地速**，
     * 不是落点误差的变化率。对 RTLS 影响不大（返场时水平速度本就小），但 ASDS
     * 是下程回收：40 km 交接时水平速度 623 m/s，kd=0.1 就给出 1.56 m/s² 的横向
     * 指令，而比例项只有 0.5 m/s²——阻尼项大 3 倍，方向是"刹掉全部下程运动"。
     *
     * 后果不是落点变差，而是**提前打光水平速度、丢掉末端转向的把手**：着陆段
     * 靠倾斜箭体产生横向力，而箭体倾角相对气流就是攻角。速度矢量本身偏离垂直
     * 时（水平速度大），20° 倾角只对应几度攻角，TVC 轻松保持；水平速度被打光后
     * 速度近乎垂直，同样的 20° 倾角变成 20° 攻角，气动恢复力矩把箭体推回垂直，
     * 剩余横向偏差再也修不动。实测 kd=0.1 时 ASDS 触地倾角 14.4°（判据 5°）。
     *
     * ⚠️ 这是**缓解措施不是根治**。正确做法是让阻尼项作用于落点误差的变化率 ė
     * 而非绝对地速，届时 kd 应重新整定为非零值。见 docs/06 E36。
     */
    aeroKd: 0,
  }
}

export function defaultSimConfig(): SimConfig {
  return {
    recoveryMode: 'RTLS',
    landingEngineCount: 1,
    throttleMin: FALCON9.stage1.throttleMin,
    dryMass: FALCON9.stage1.dryMass,
    thrustScale: 1.0,
    windEnabled: false,
    windSpeed: 0,
    // 1.0 = 制导装订的风廓线与真值一致。鲁棒性验收要显式改成非 1.0，
    // 否则等于让制导开天眼，见 SimConfig.windEstimateScale 注释。
    windEstimateScale: 1,
    j2Enabled: false,
    pitchKickAngle: PHASE_TRIGGERS.pitchKickAngle,
    // 正东，即引入本参数之前写死的方向。注意 Math.cos(Math.PI/2)=6.1e-17 而非 0，
    // 会掺入一个 1e-17 量级的北向分量：解析上等价，数值上不是逐位复现（实测端到端
    // 触地速度在第 10 位有效数字起有差异）。不值得为此特判方位角，但对比基线数字时
    // 要知道这个量级的漂移是预期内的。
    launchAzimuth: Math.PI / 2,
    // 不留 null：null 回退到 SITES.droneShip 那个固定典型值，与默认弹道下程
    // 失配 178 km，用户一进界面切到 ASDS 直接跑就是 OUT_OF_FUEL（落点 178,964 m、
    // 竖速 −58.65 m/s）。改用解算过的 SITES.droneShipSolved，箭体落在驳船上
    // （落点 5.47 m，腿距上限 9 m）。
    //
    // ⚠️ 判决是 HARD_LANDING 而不是 SUCCESS，这里以前写的"开箱即 SUCCESS"已过期：
    // 落点 5.47 略过 5 m 的成功判据，而在自解算的驳船上"落点"结构上等于不动点
    // 迭代的残差。换任何解算容差都换不来稳定的 SUCCESS——真正的缺陷是 ASDS 触地
    // 横向余量接近零（docs/06 E68）。软着陆质量本身没问题：竖速 0.96、横速 0.10、
    // 倾角 3.78°、余料 998 kg。
    //
    // 见该常量注释：仅对「默认配置 + 无风」这组参数有效，改了质量/推力/风扰要
    // 重新用解算按钮求解。
    droneShipSite: SITES.droneShipSolved,
    payloadMass: FALCON9.payloadMass,
    gravityTurnTrigger: PHASE_TRIGGERS.gravityTurnTrigger,
    gains: defaultGains(),
    timeScale: 1.0,
  }
}
