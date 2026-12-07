/**
 * 环境与物理常数。
 * 对应 docs/01-falcon9-parameters.md 第 4 节。
 */

import type { Site } from '@/types'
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

/** 3D 布景与落点散点图共用的着陆坪和驳船甲板尺寸。 */
export const RECOVERY_GEOMETRY = { padRadiusM: 43, deckLengthM: 90, deckWidthM: 50 } as const

/** 发射场与着陆区。坐标为大地纬经度 (deg)。 */
export const SITES = {
  /** 肯尼迪航天中心 LC-39A 发射工位 */
  launchPad: {
    name: 'LC-39A',
    latitude: 28.608_389,
    longitude: -80.604_333,
    elevation: 3,
    // 台面压紧量到 3 m，离台后的坠地判据沿用卡角任务的海平面标定。
    surfaceElevation: 0,
    biome: 'coastal',
  },
  /** 着陆区 LZ-1（CCSFS SLC-13），RTLS 目标点，距 LC-39A 约 14.8 km */
  landingZone: {
    name: 'LZ-1',
    latitude: 28.485_833,
    longitude: -80.544_444,
    elevation: 3,
    // 名义海拔用于 ENU，触地与简化预报沿用 E56 的既有标定。
    surfaceElevation: 0,
    legacyPredictionDatum: true,
    biome: 'coastal',
    padShape: 'circle',
    padHalfSize: RECOVERY_GEOMETRY.padRadiusM,
  },
  landingZone2: {
    name: 'LZ-2',
    latitude: 28.488_25,
    longitude: -80.546_15,
    elevation: 3,
    surfaceElevation: 0,
    legacyPredictionDatum: true,
    biome: 'coastal',
    padShape: 'circle',
    padHalfSize: RECOVERY_GEOMETRY.padRadiusM,
  },
  /**
   * 海上无人驳船，ASDS 目标点。下游距离随任务变化，此处取典型值。
   *
   * ⚠️ 不要把这个值当成 `defaultSimConfig()` 的落点——它只用于两处：
   * `sim/droneShipPlacement.ts` 的解算迭代起点（seed），以及
   * `droneShipPlacement.test.ts` 里证明解算器有效的"未解算基线"
   * （固定在此坐标时下程失配 178 km，OUT_OF_FUEL）。默认配置实际用的是
   * 下面的 `droneShipSolved`。
   */
  droneShip: {
    name: 'ASOG',
    latitude: 28.35,
    longitude: -76.5,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  /**
   * `defaultSimConfig()`（默认质量、推力、增益，`windEnabled: false`）配合
   * ASDS 剖面时，`sim/droneShipPlacement.ts::solveDroneShipSite` 按其默认参数
   * （容差 100 m）解出的驳船位置。取代 `droneShip` 那个固定典型值——固定值
   * 下程失配 178 km，触地判决 OUT_OF_FUEL。
   *
   * 实测（ENTRY_BURN 改为消费制导关机动作之后重测，气动段提前约 15 s 接管）：
   *
   *   落点 3.87 m · 竖速 0.95 m/s · 横速 1.10 m/s · 倾角 3.65° · 余料 1018 kg
   *   判决 **HARD_LANDING**
   *
   * ⚠️ **判决不是 SUCCESS**，别把这当成解算器没解好。卡住它的判据换过一次：
   * 气动段提前接管之前是落点（5.47 m 略过 5 m 门限、横速只有 0.10），之后落点
   * 收到 3.87 m 达标了，横速却涨到 1.10 越过 1 m/s 门限。两版都差一步，差的
   * 不是同一步——真正的缺陷是 ASDS 触地横向余量本就接近零（docs/06 E53、E68）。
   *
   * ⚠️ **坐标本身已经失配，且收紧容差救不回来。** `solveDroneShipSite` 把驳船
   * 挪到箭体落点上，所以"落点偏差"在结构上等于该不动点迭代的残差（见
   * `droneShipPlacement.ts` 的注释）。气动段提前接管后落点跟随目标点的增益逼近 1，
   * 迭代不再收敛，实测：
   *
   *   容差 100 / 30 m  → 1 次迭代即"收敛"，残差 20.50 m
   *   容差 10 / 5 / 3 / 1 m → 20 次全部未收敛，残差停在 14.26 m
   *
   * 也就是说这个不动点迭代对当前弹道已经失效，不是多迭代几次的问题。上面那组
   * 触地实测走的是本坐标（固定目标点），它量的才是制导精度本身——同口径对比
   * 提前接管前后是 5.47 → 3.87 m。**这里保留原坐标不动**：换成迭代产物只会
   * 把一个不收敛过程的中间值固化下来。
   *
   * ⚠️ 这只是「默认配置 + 无风」这一组参数的解，不是物理常数。改质量、推力、
   * 增益或叠加风扰之后这个点会失配，需要用面板上的解算按钮重新解算，不能
   * 继续假设这个坐标仍然可用。
   */
  droneShipSolved: {
    name: 'ASOG (solved)',
    latitude: 28.360_389_725_745_385,
    longitude: -74.673_279_701_183_72,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  /** 重型猎鹰标称无风配置的中心芯级海上驳船解算坐标（下程 ~1015 km，三箭均判 SUCCESS）。 */
  fhDroneShipSolved: {
    name: 'OCISLY (solved)',
    latitude: 27.979_043_540_777_198,
    longitude: -70.267_129_573_699_98,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  /** 重型猎鹰三船海上回收（FH_TRIPLE_ASDS）标称无风解算坐标（双侧 ASOG/JRTI 下程 ~860 km + 芯级 OCISLY 下程 ~1060 km，三箭均判 SUCCESS）。 */
  fhSideShipLeftSolved: {
    name: 'ASOG (solved)',
    latitude: 28.105_544_506_799_504,
    longitude: -71.798_888_348_778_28,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  fhSideShipRightSolved: {
    name: 'JRTI (solved)',
    latitude: 28.186_997_733_017_193,
    longitude: -71.835_037_180_455_06,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  /** 双侧海上回收、芯级弃用构型的标称无风船位。 */
  fhDualAsdsSideShipLeftSolved: {
    name: 'ASOG (solved)',
    latitude: 28.24364433741961,
    longitude: -73.23464187369422,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  fhDualAsdsSideShipRightSolved: {
    name: 'JRTI (solved)',
    latitude: 28.313463316026763,
    longitude: -73.267599181856,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  fhTripleAsdsCoreShipSolved: {
    name: 'OCISLY (solved)',
    latitude: 27.925_913_107_515_7,
    longitude: -69.797_350_521_859_54,
    elevation: 0,
    biome: 'coastal',
    padShape: 'ship',
    padHalfSize: RECOVERY_GEOMETRY.deckWidthM / 2,
  },
  /**
   * 星舰基地 2 号轨道发射台（OLP-2），超重 / 飞船任务的发射兼捕获工位（docs/13 §3.5）。
   * [估算] Launch Library 数据（2026-10 查阅），不确定度约数百米，不影响仿真机理。
   */
  starbase: {
    name: 'OLP-2',
    latitude: 25.996_77,
    longitude: -97.157_99,
    elevation: 2,
    biome: 'coastal',
    padShape: 'tower',
    padHalfSize: 6,
  },
} as const satisfies Record<string, Site>

/** 双坪中点，供三枚箭共享渲染 ENU 坐标。 */
export const FH_WORLD_ORIGIN = {
  name: 'LZ-1 / LZ-2',
  latitude: (SITES.landingZone.latitude + SITES.landingZone2.latitude) / 2,
  longitude: (SITES.landingZone.longitude + SITES.landingZone2.longitude) / 2,
  elevation: (SITES.landingZone.elevation + SITES.landingZone2.elevation) / 2,
  biome: 'coastal',
} as const satisfies Site

/** 捕获销平底承力面距箭底的高度 (m) [近似]，车辆规格与模型共用。 */
export const BOOSTER_CATCH_PIN_HEIGHT = 66.8
export const SHIP_CATCH_PIN_HEIGHT = 42.8
/** 捕获后液压缓冲的下沉行程 (m) 和时长 (s) [近似]。 */
export const CATCH_SETTLE_STROKE_M = 0.8
export const CATCH_SETTLE_TIME_S = 1.2
const STARBASE_CATCH_PLANE_HEIGHT = 35

/**
 * 星舰基地发射塔与夹臂的几何（docs/13 §3.4，除塔高外全部 [近似]）。sim 层的夹臂
 * 运动学与 render 层的塔架建模共用这一份，所以放在 core 层。
 *
 * 坐标约定：以发射台中心（箭体轴线）为原点，塔在北侧；夹臂根部铰接在滑车上、
 * 绕竖直轴水平摆动，闭合时两臂平行伸向箭体轴线。
 */
export const TOWER = {
  /** 塔高 (m) [估算]，Starbase 发射塔（Wikipedia，2026-10 查阅） */
  height: 146,
  /** 塔身方形截面边长 (m) */
  width: 12,
  /** 塔面（朝发射台一侧）到箭体轴线的水平距离 (m) */
  faceToAxis: 22,
  /** 发射台台面离地高度 (m)：起飞时箭底所在高度 */
  mountTopHeight: 20,
  /** 夹臂长度 (m)：从铰点到臂端 */
  armLength: 30,
  /** 夹臂截面：宽 × 含导轨的总高 (m) */
  armWidth: 1.6,
  armDepth: 2.4,
  catchRailWidth: 0.5,
  catchRailHeight: 0.3,
  /** 闭合时两臂内侧间隙 (m)：箭体直径 9 m + 两侧各 0.3 m 缓冲 */
  armClosedGap: 9.6,
  /** 单臂最大张开角 (rad)：臂端在箭体轴线处的内侧间隙由 9.6 m 张到约 26 m */
  armMaxOpenAngle: (22 * Math.PI) / 180,
  /** 全开到全合所需时间 (s) */
  armCloseTime: 3.0,
  /** 滑车升降速度 (m/s) */
  carriageSpeed: 1.0,
  /** 滑车可达高度范围（导轨承力面离地，m） */
  carriageMinHeight: 25,
  carriageMaxHeight: 135,
  /** 捕获超重时导轨顶面离地高度 (m)，101.8 = 35 + 66.8 */
  boosterCatchHeight: STARBASE_CATCH_PLANE_HEIGHT + BOOSTER_CATCH_PIN_HEIGHT,
  /**
   * 捕获面离地高度 (m)：捕获瞬间箭底所在高度 = 导轨顶面 − 捕获销距箭底高度。
   * 超重 101.8 − 66.8 = 35，飞船 77.8 − 42.8 = 35。
   */
  catchPlaneHeight: STARBASE_CATCH_PLANE_HEIGHT,
} as const

/**
 * 星舰基地的两个派生站点：同一处经纬度，高程分别取发射台台面与捕获面。
 *
 * 仿真用站点高程表达"箭底在这里时离海平面多高"：起飞时箭底坐在 20 m 高的台面上，
 * 捕获时箭底停在 35 m 高的捕获面上。把这两个高度折进站点高程，ENU 原点就自然
 * 落在捕获面上，着陆制导的 ZEM/ZEV 与点火判据不用改（docs/13 §7.6.1）。
 * 渲染层用同一个捕获站点当 ENU 原点，布景与箭体才对得齐。
 */
export const STARBASE_SITES = {
  mount: { ...SITES.starbase, name: 'OLP-2 台面', elevation: SITES.starbase.elevation + TOWER.mountTopHeight },
  catch: { ...SITES.starbase, name: 'OLP-2 捕获面', elevation: SITES.starbase.elevation + TOWER.catchPlaneHeight, legacyPredictionDatum: true },
} as const satisfies Record<string, Site>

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

/**
 * 再入减速的目标速度 (m/s)，按回收模式区分。ENTRY_BURN 烧到 40 km 参考高度处
 * 的速度低于此值即关机。
 *
 * ⚠️ **这个值有三个消费者，必须共用同一个源**：
 *   1. `guidance/entry.ts` —— 反解燃烧时长的目标
 *   2. `vehicle/stateMachine.ts` —— ENTRY_BURN → AERO_DESCENT 的出门判据
 *   3. `guidance/ascent.ts` —— MECO 回收燃料预算里再入段那一项的 Δv 需求
 *
 * 三处曾各自硬编码一份。后果不是"多写两遍"这种整洁性问题，而是**改任何一处都会
 * 让预算与实际燃烧脱钩**：只调 1&2 会让箭体烧得比 MECO 时留的燃料更多，下游着陆
 * 段被饿死；只调 3 会让 MECO 多留燃料却没人去花。阶段 4 排查 ASDS 时正因为只改了
 * 1 就得出"加深再入燃烧会烧穿燃料"的结论，把一条真正有效的改进方向误判为死路
 * （docs/06 E40）。
 *
 * ASDS 取 370 而非 RTLS 的 1000：ASDS 不做返场燃烧，上升段烧得更透，穿越 70 km 时
 * 水平速度约 1,794 m/s（RTLS 仅 289）。再入段少减一点速，剩下的水平速度就得由气动段
 * 和着陆燃烧去消化，而这两段的横向权能都被 20° 推力锥卡死——箭体只能一路斜着推，
 * 触地时仍压着十几度的倾角。实测把这个值从 1100 压到 370，着陆点火时的水平速度从
 * 100 m/s 降到 33（RTLS 同期 41），触地倾角 11.3° → 4.8°，落点偏差 70 m → 4.6 m，
 * ASDS 首次拿到 SUCCESS。
 *
 * ⚠️ **370 是按推力扰动选的，不是按标称最优选的**。标称可行带是 [330, 370]，几何
 * 带心 350；但推力 −1% 时 350 会翻倒（6.5°）而 370 仍是 SUCCESS（4.6°），370 是
 * 唯一在 0.99 与 1.00 双双达标的取值。再往下（330）标称落点最好（3.1 m），推力 −2%
 * 却直接烧干——那是个孤立幸运点。
 *
 * ⚠️ 这个方向不能无限压低：再入烧得越深，MECO 时要留的预算越大，触地余料越少。
 * 实测 370 在标称推力下余料 971 kg，每降 1% 推力损失约 350 kg，−3% 即耗尽。ASDS
 * 整体的推力裕度只有约 ±2%（RTLS 是 ±3% 推力叠加 ±5% 干重），这是剖面本身的性质
 * ——真实的 ASDS 任务正是运力吃紧到做不了 RTLS 才走海上回收。要再拓宽裕度得动
 * `guidance/ascent.ts` 的 `MECO_MARGIN_FRACTION`，那是另一件事，见 docs/06 E40。
 */
export const ENTRY_TARGET_SPEED = {
  RTLS: 1_000,
  ASDS: 370,
  NET_CATCH: 1050,
  // 超重不打再入点火（docs/13 §7.4）：目标速度取 +∞，再入 Δv 预算与燃烧时长都自然为 0
  TOWER_CATCH: Number.POSITIVE_INFINITY,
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
  minTimeScale: 0.25,
  maxTimeScale: 16,
} as const
