/**
 * 猎鹰 9 号 Block 5 参数表。
 *
 * 唯一数据来源是 docs/01-falcon9-parameters.md，本文件不得出现该文档未记录的数值。
 * 每项的可信度分级（官方 / 遥测 / 估算 / 近似）见文档，实现时不要把工程重建值
 * 当作实测数据来解读。按箭型取值的通用公式在 `spec.ts`。
 */

import type { SimConfig, ControlGains } from '@/types'
import type { VehicleSpec } from './spec'
import { PHASE_TRIGGERS, SITES } from '@/core/constants'
import { DEG } from '@/core/math'

const MERLIN_NOZZLES = [0, 1, 2, 3, 4, 5, 6, 7, 8]
const MERLIN_THREE_ENGINE_GROUP = [0, 1, 5] // 中心机与一对对称外圈机

export const FALCON9_SPEC: VehicleSpec = {
  id: 'FALCON9',
  propellant: 'KEROSENE',
  /** 全长（含整流罩）(m) [官方]。减去一级长度即上面级堆叠段的跨度 */
  totalLength: 70,
  /** 一级长度 (m) [估算] */
  length: 42.6,
  /** 箭体直径 (m) [官方] */
  diameter: 3.66,
  /** 气动参考面积 (m²)，由直径计算 */
  refArea: 10.52,
  /** 一级推进剂质量 (kg) [估算] */
  propellantMass: 411_000,
  /** 一级干质量 (kg) [估算]，含栅格翼与着陆腿 */
  dryMass: 25_600,
  /** 没有公开的贮箱几何数据，两项都取经验值 [近似] */
  tank: { bottomOffset: 3.5, lengthRatio: 0.8 },

  engine: {
    count: 9,
    gimballedCount: 9,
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
  /** 上升 9 台；返场、再入 3 台；着陆 1 台或 3-1 模式 */
  engineCounts: [9, 3, 1],
  engineUsage: { ascent: 9, flip: 1, boostback: 3, entry: 3, landingLow: 1, landingHigh: 3 },
  firingNozzles: count => count === 3 ? MERLIN_THREE_ENGINE_GROUP : MERLIN_NOZZLES.slice(0, Math.max(0, count)),
  engineDisplay: { name: ['梅林 1D', 'Merlin 1D'], tvc: ['中心机 TVC', 'Center Engine TVC'] },
  /** Octaweb：中心 1 台 + 外圈 8 台 [官方] */
  engineLayout: [
    { radius: 0, count: 1 },
    { radius: 1, count: 8 },
  ],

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

  upperStage: {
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

  aero: {
    /**
     * 轴向阻力系数随马赫数变化 [近似]。
     * 无公开的猎鹰 9 号气动数据库，采用细长圆柱体经验曲线，跨音速峰值出现在 M≈1。
     */
    cdMach: [0.0, 0.6, 0.8, 1.0, 1.5, 2.0, 4.0, 6.0],
    cdValue: [0.85, 0.85, 1.05, 1.35, 1.2, 1.0, 0.8, 0.72],
    /**
     * 压心位置随马赫数变化 [近似]，以距箭底的距离占箭长的比例表示。
     *
     * 跨音速时压心前移约 8% 箭长，静稳定裕度剧变——这是姿态环增益必须按动压
     * 分段调度的物理原因（docs/03 第 6.2 节）。
     */
    xcpMach: [0.0, 0.8, 1.0, 1.2, 2.0, 6.0],
    xcpRatio: [0.55, 0.55, 0.63, 0.62, 0.58, 0.55],
  },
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
    vehicle: 'FALCON9',
    recoveryMode: 'RTLS',
    landingEngineCount: 1,
    throttleMin: FALCON9_SPEC.engine.throttleMin,
    dryMass: FALCON9_SPEC.dryMass,
    thrustScale: 1.0,
    atmosphereDensityScale: 1,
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
    payloadMass: FALCON9_SPEC.payloadMass,
    gravityTurnTrigger: PHASE_TRIGGERS.gravityTurnTrigger,
    // 塔臂捕获专用，猎鹰 9 号不用；取超重的标称值只为让字段有合法默认
    catchDivertOffset: 0,
    catchSwitchSpeed: 60,
    gains: defaultGains(),
    timeScale: 1.0,
  }
}
