/**
 * 环境与物理常数。
 * 对应 docs/01-falcon9-parameters.md 第 4 节。
 */

import { DEG } from './math'

/** 标准重力加速度 (m/s²)。用于比冲换算，是定义值而非当地重力。 */
export const G0 = 9.80665

export const EARTH = {
  /** 赤道半径 (m)，WGS-84 */
  equatorialRadius: 6_378_137,
  /** 极半径 (m)，WGS-84 */
  polarRadius: 6_356_752.314_245,
  /** 引力常数 μ = GM (m³/s²) */
  mu: 3.986_004_418e14,
  /** J2 带谐项系数 */
  j2: 1.082_63e-3,
  /** 自转角速度 (rad/s) */
  rotationRate: 7.292_115_9e-5,
} as const

/** 发射场与着陆区。坐标为大地纬经度 (deg)。 */
export const SITES = {
  /** 肯尼迪航天中心 LC-39A 发射工位 */
  launchPad: {
    name: 'LC-39A',
    latitude: 28.608_389,
    longitude: -80.604_333,
    elevation: 3,
  },
  /** 着陆区 LZ-1（CCSFS SLC-13），RTLS 目标点，距 LC-39A 约 14.8 km */
  landingZone: {
    name: 'LZ-1',
    latitude: 28.485_833,
    longitude: -80.544_444,
    elevation: 3,
  },
  /** 海上无人驳船，ASDS 目标点。下游距离随任务变化，此处取典型值 */
  droneShip: {
    name: 'ASOG',
    latitude: 28.35,
    longitude: -76.5,
    elevation: 0,
  },
} as const

/** US Standard Atmosphere 1976 的基准值与分层参数。 */
export const ATMOSPHERE = {
  /** 海平面密度 (kg/m³) */
  seaLevelDensity: 1.225,
  /** 海平面压强 (Pa) */
  seaLevelPressure: 101_325,
  /** 海平面温度 (K) */
  seaLevelTemperature: 288.15,
  /** 海平面声速 (m/s) */
  seaLevelSpeedOfSound: 340.294,
  /** 干空气比气体常数 (J/(kg·K)) */
  gasConstant: 287.052_87,
  /** 比热比 */
  gamma: 1.4,
  /** 模型有效上界 (m，几何高度)。超出后密度按指数衰减外推 */
  ceiling: 86_000,
  /**
   * 位势高度换算用的有效地球半径 (m)，US1976 定义值。
   * H = r₀·Z / (r₀ + Z)，其中 Z 为几何高度、H 为位势高度。
   */
  geopotentialRadius: 6_356_766,
  /**
   * 分层基准表：位势高度下界 (m)、温度递减率 (K/m)、层底温度 (K)、层底压强 (Pa)。
   * 数据取自 US Standard Atmosphere 1976 标准表。
   *
   * ⚠️ baseAltitude 是**位势高度**（geopotential altitude），不是几何高度。
   *    US1976 的分层与气压公式都以位势高度为自变量，这样才能把 g 当常数处理。
   *    查表前必须先用 geopotentialRadius 把几何高度转为位势高度，否则高层偏差显著：
   *    位势 71 km 对应几何 71.802 km，忽略转换等于把剖面整体错位约 800 m。
   */
  layers: [
    { baseAltitude: 0, lapseRate: -0.0065, baseTemperature: 288.15, basePressure: 101_325 },
    { baseAltitude: 11_000, lapseRate: 0.0, baseTemperature: 216.65, basePressure: 22_632.06 },
    { baseAltitude: 20_000, lapseRate: 0.001, baseTemperature: 216.65, basePressure: 5_474.889 },
    { baseAltitude: 32_000, lapseRate: 0.0028, baseTemperature: 228.65, basePressure: 868.019 },
    { baseAltitude: 47_000, lapseRate: 0.0, baseTemperature: 270.65, basePressure: 110.906 },
    { baseAltitude: 51_000, lapseRate: -0.0028, baseTemperature: 270.65, basePressure: 66.939 },
    { baseAltitude: 71_000, lapseRate: -0.002, baseTemperature: 214.65, basePressure: 3.9564 },
  ],
} as const

/**
 * 阶段转换阈值。
 *
 * 这些门限同时被 `guidance/ascent.ts`（制导律）与 `vehicle/stateMachine.ts`
 * （阶段机）消费。放在 core 层是为了避免两处各定义一份而悄悄分叉——本项目
 * 正是因为两处重复定义、且判据对象不一致，导致 PITCH_KICK 阶段永不退出、
 * 整条上升弹道卡死到燃料耗尽（详见 gravityTurnTrigger 的说明）。
 */
export const PHASE_TRIGGERS = {
  /** LIFTOFF → PITCH_KICK 的触发高度 (m)。docs/02 第 5 节 */
  pitchKickAltitude: 500,

  /**
   * Pitch kick 姿态偏置的**默认值** (rad)，`defaultSimConfig()` 的取值来源。
   * 实际生效的是 `SimConfig.pitchKickAngle`（可在参数面板整定）。
   *
   * ⚠️ docs/03 1.1 节标称 1.5°，但那个值在本模型下**转不出正确的弹道**：
   * 引力转弯速率为 `−(g/v)·cos γ`，1.5° 偏置让 γ 停在 88.5° 附近，`cos γ`
   * 极小，148 秒只能转过约 19°，MECO 时 γ=82°（几乎垂直上升）、冲到 109 km、
   * 燃料因重力损失只剩 14.8 t，回收段直接没料可用。
   *
   * 10° 是阶段 3 参数扫描的整定结果（见 docs/06 §3.2）：MECO 时 γ=36.1°、
   * 高度 63.3 km、速度 2140 m/s、余料 35.7 t，四项均落在 docs/02 标称区间。
   */
  pitchKickAngle: 10 * DEG,

  /**
   * PITCH_KICK → GRAVITY_TURN：**对地速度矢量**偏离当地竖直超过此值 (rad)。
   *
   * ⚠️ 判据对象必须是速度矢量，不能是姿态角。docs/02 的转换条件表原文写的是
   * "俯仰角偏离竖直 > 2°"，但 docs/03 规定 pitch kick 的姿态偏置固定为 1.5°——
   * 制导会把姿态一直钉在 1.5°，姿态偏离永远到不了 2°，用姿态判据必然死锁。
   *
   * 速度矢量则会自然增长过阈值。姿态固定偏置 θ 时，速度矢量偏角渐近于
   * `atan(a_T·sinθ / (a_T·cosθ − g))`——θ=1.5° 时仅 5.46°，θ=10° 时约 33.8°。
   * **阈值必须显著小于这个渐近上限**，否则趋近过程极慢甚至永不达标（阶段 3
   * 扫描中 θ=5°、阈值 10° 的组合就因此走了状态机的超时兜底）。
   *
   * 10° 是阶段 3 的整定结果，配 10° 的 pitchKickAngle（渐近上限 33.8°，
   * 阈值取其 30%）。这里是 `defaultSimConfig()` 的取值来源，实际生效的是
   * `SimConfig.gravityTurnTrigger`。
   */
  gravityTurnTrigger: 10 * DEG,
} as const

/** 仿真时序参数。物理步长与制导/控制频率的关系见 docs/04 第 5 节。 */
export const TIMING = {
  /** 物理积分固定步长 (s)。不做自适应，保证结果可复现 */
  physicsDt: 0.005,
  /** 制导周期 (Hz) */
  guidanceHz: 10,
  /** 控制周期 (Hz) */
  controlHz: 100,
  /** 遥测采样率 (Hz) */
  telemetryHz: 20,
  /** 单帧最大推进的墙钟时间 (s)，防止卡顿后仿真暴走 */
  maxFrameTime: 0.1,
} as const
