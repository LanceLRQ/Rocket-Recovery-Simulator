/**
 * 环境与物理常数。
 * 对应 docs/01-falcon9-parameters.md 第 4 节。
 */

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
