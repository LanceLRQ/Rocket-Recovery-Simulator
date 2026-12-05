/**
 * 超重助推器 V3（Block 3）参数表与默认配置。
 *
 * 唯一数据来源是 docs/13 §3（2026-10 查阅），本文件不得出现该文档未记录的数值；
 * 可信度分级（官方 / 遥测 / 估算 / 近似）见文档。按箭型取值的通用公式在 `spec.ts`。
 */

import type { ControlGains, SimConfig } from '@/types'
import type { VehicleSpec } from './spec'
import { BOOSTER_CATCH_PIN_HEIGHT, PHASE_TRIGGERS } from '@/core/constants'
import { DEG } from '@/core/math'

const RAPTOR_NOZZLES = Array.from({ length: 33 }, (_, i) => i)

export const SUPER_HEAVY_SPEC: VehicleSpec = {
  id: 'SUPER_HEAVY',
  propellant: 'METHANE',
  /** 全长（含飞船）(m) [估算]，V3 */
  totalLength: 124.4,
  /** 助推器长度 (m) [估算] */
  length: 72.3,
  /** 直径 (m) [官方] */
  diameter: 9.0,
  /** 参考面积 (m²)，π·4.5² */
  refArea: 63.6,
  /** 推进剂 (kg) [估算]，V3 发布报道 */
  propellantMass: 3_650_000,
  /** 干质量 (kg) [估算]，可调 200~300 t */
  dryMass: 250_000,
  /** 没有公开的贮箱几何，取经验值 [近似]：箭底 6 m 是推力结构，顶部留给热分离环 */
  tank: { bottomOffset: 6, lengthRatio: 0.8 },

  engine: {
    count: 33,
    /** 中心 3 台 + 中环 10 台可摆，外环 20 台固定 [估算] */
    gimballedCount: 13,
    /** 单台海平面推力 (N) [估算]，250 tf */
    thrustSeaLevel: 2_452_000,
    /** 单台真空推力 (N) [估算]，海平面推力 × 350/327 */
    thrustVacuum: 2_624_000,
    /** 海平面比冲 (s) [估算] */
    ispSeaLevel: 327,
    /** 真空比冲 (s) [估算] */
    ispVacuum: 350,
    /** 节流下限 [估算]，Raptor 系列口径 */
    throttleMin: 0.4,
    throttleMax: 1.0,
    /** TVC 万向节最大摆角 (rad) [近似] */
    gimbalMax: 15 * DEG,
    /** TVC 摆动速率上限 (rad/s) [近似]：满行程 ±15° 约 2 s，与猎鹰 9 号 ±5° 约 2 s 同比 */
    gimbalRate: 15 * DEG,
    /** 节流一阶滞后时间常数 (s) [近似]，同猎鹰 9 号 */
    throttleTau: 0.15,
    /** 节流变化率上限 (1/s) [近似]，同猎鹰 9 号 */
    throttleRate: 1.0,
    /** TVC 一阶滞后时间常数 (s) [近似]，同猎鹰 9 号 */
    gimbalTau: 0.05,
    /** 点火到达到节流下限推力的时间 (s) [近似]：全流量分级燃烧启动比 Merlin 慢 */
    ignitionDelay: 0.8,
    /** 关机后推力衰减到零的时间 (s) [近似] */
    shutdownDelay: 0.3,
  },
  /** 上升 33 台；返场、着陆高速段 13 台（中心 3 + 中环 10）；翻转与着陆末段中心 3 台 */
  engineCounts: [33, 13, 3],
  engineUsage: { ascent: 33, flip: 3, boostback: 13, entry: 13, landingLow: 3, landingHigh: 13 },
  firingNozzles: count => RAPTOR_NOZZLES.slice(0, Math.max(0, count)),
  engineDisplay: { name: ['猛禽 · 三环', 'Raptor · Three Rings'], tvc: ['内、中环 TVC', 'Inner & Middle Ring TVC'] },
  /** 中心 3 / 中环 10 / 外环 20 [官方]，半径和偏角与渲染层尾部模型对齐。 */
  engineLayout: [
    { radius: 1.1 / 3.9, count: 3, angleOffset: Math.PI },
    { radius: 2.6 / 3.9, count: 10, angleOffset: Math.PI / 2 },
    { radius: 1, count: 20, angleOffset: Math.PI / 2 + Math.PI / 20 },
  ],

  gridFin: {
    /** V3 改为 3 片 [官方] */
    count: 3,
    /** 单片参考面积 (m²) [近似] */
    area: 20,
    /** 最大偏转角 (rad) [近似] */
    maxDeflect: 25 * DEG,
    /** 作动速率上限 (rad/s) [近似] */
    rate: 20 * DEG,
    /** 到质心的力臂 (m) [近似]：栅格翼在箭顶约 68 m 处，着陆段质心约 30 m */
    armFromCoM: 38,
    /** V3 栅格翼不折叠，这里只是分离后解锁作动器的时间 (s) [近似] */
    deployDuration: 0.5,
    /** 升力线斜率 (1/rad) [近似]，同猎鹰 9 号 */
    liftSlope: 2.5,
    /** 单片阻力系数 [近似]：栅格翼格栅迎风，按翼面积取约 1.3 */
    dragCoefficient: 1.3,
    /** 120° 等分 [官方]，与渲染层 superHeavy.ts 的布置一致 */
    azimuths: [90 * DEG, 210 * DEG, 330 * DEG],
  },

  rcs: {
    /** 单组推力 (N) [近似]，箱内气枕气体推力器 */
    thrustPerCluster: 4_000,
    /** 可用气体量 (kg) [近似] */
    propellantMass: 2_000,
    /** 比冲 (s) [近似]，温热气枕气体 */
    isp: 70,
    /** 姿态死区 (rad) [近似] */
    deadband: 0.5 * DEG,
    /** 到质心的力臂 (m) [近似] */
    armFromCoM: 32,
  },

  /**
   * 超重没有着陆腿。捕获失败落到台面或地面时按"裙边直接着地"判倾覆：
   * 支撑跨度取箭体直径。
   */
  landingLegs: {
    count: 0,
    span: 9.0,
    deployDuration: 1,
    extraDragCoefficient: 0,
  },

  /** 上面级即飞船 V3（docs/13 §3.3）：只当作上升段质量，热分离后不参与动力学 */
  upperStage: {
    /** 3 台海平面机 + 3 台真空机的真空推力合计 (N) [估算] */
    thrustVacuum: 3 * 2_624_000 + 3 * 2_980_000,
    /** 真空比冲 (s) [估算]，取真空机 */
    ispVacuum: 380,
    /** 满载推进剂 (kg) [估算] */
    propellantMass: 1_600_000,
    /** 干质量 (kg) [估算]，可调 100~150 t */
    dryMass: 120_000,
  },

  /** 飞船载荷 (kg) [估算] */
  payloadMass: 20_000,

  aero: {
    /**
     * 箭体轴向阻力系数 [近似]：沿用猎鹰 9 号的细长体曲线乘 1.1——33 台发动机的钝底
     * 比猎鹰 9 台更钝。栅格翼的阻力另算（`gridFin.dragCoefficient`），展开后再加约
     * 1.2（折到箭体参考面积）。
     *
     * 只用这条细长体曲线时超重的弹道系数是猎鹰的两倍多，40 km 以上几乎不减速，实测
     * 10 km 处仍有 1.1~1.2 km/s、动压 300~490 kPa，着陆点火根本刹不住。加上栅格翼阻力
     * 后 1 km 处竖速约 280 m/s，与 Flight 5 着陆点火时的量级一致。
     */
    cdMach: [0.0, 0.6, 0.8, 1.0, 1.5, 2.0, 4.0, 6.0],
    cdValue: [0.95, 0.95, 1.15, 1.5, 1.3, 1.1, 0.9, 0.8],
    /** 压心位置 [近似]：长径比 8（猎鹰 11.6），同一条曲线略整体前移 */
    xcpMach: [0.0, 0.8, 1.0, 1.2, 2.0, 6.0],
    xcpRatio: [0.56, 0.56, 0.63, 0.62, 0.58, 0.56],
  },

  /** 栅格翼下方捕获销的承力面距箭底高度 (m) [近似] */
  catchPinHeight: BOOSTER_CATCH_PIN_HEIGHT,
}

/**
 * 姿态控制增益：除着陆点火外同猎鹰 9 号的调参起点（角加速度口径，与惯量无关）。
 *
 * 着陆点火走减速曲线机动律（control/index.ts），这里的 Kd 是其中角速度环的增益：取 3 而
 * 不是猎鹰的 8——摆动速率 15°/s 跟不上那么快的角速度环，摆角在 ±15° 两端来回打满，
 * 实测末段横向振荡；2~4 是扫描出的平台。
 */
export function superHeavyGains(): ControlGains {
  return {
    attitudeKp: {
      default: 3.0,
      GRAVITY_TURN: 2.5,
      COAST: 1.0,
      FLIP: 2.0,
      BOOSTBACK: 2.5,
      AERO_DESCENT: 4.0,
      LANDING_BURN: 6.0,
    },
    attitudeKd: {
      default: 4.0,
      GRAVITY_TURN: 5.0,
      COAST: 2.0,
      FLIP: 5.0,
      BOOSTBACK: 4.0,
      AERO_DESCENT: 7.0,
      LANDING_BURN: 3.0,
    },
    aeroKp: 9,
    aeroKd: 0,
  }
}

/** 超重塔臂捕获任务的默认配置（docs/13 §7）。 */
export function superHeavyCatchConfig(): SimConfig {
  return {
    vehicle: 'SUPER_HEAVY',
    recoveryMode: 'TOWER_CATCH',
    // 3 = 两档模式：高速段 13 台、低于切换速度后中心 3 台（docs/13 §7.5）
    landingEngineCount: 3,
    throttleMin: SUPER_HEAVY_SPEC.engine.throttleMin,
    dryMass: SUPER_HEAVY_SPEC.dryMass,
    thrustScale: 1.0,
    windEnabled: false,
    windSpeed: 0,
    windEstimateScale: 1,
    j2Enabled: false,
    /**
     * 程序转弯偏置 [近似]：比猎鹰 9 号的 10° 压平得多。10° 时 MECO 竖速约 1.1 km/s，
     * 返场后远地点飞到 170~185 km，下降段比 Flight 5 长两分钟以上；18° 时着陆点火与捕获
     * 时刻落进参考时间线 ±20%（docs/13 §7.10），代价是 MECO 高度只有约 40 km。
     */
    pitchKickAngle: 18 * DEG,
    /** 东偏南出湾 [近似]，docs/13 §3.5 */
    launchAzimuth: 97 * DEG,
    droneShipSite: null,
    payloadMass: SUPER_HEAVY_SPEC.payloadMass,
    gravityTurnTrigger: PHASE_TRIGGERS.gravityTurnTrigger,
    /** 偏置横移距离 [近似]，docs/13 §7.6.4 */
    catchDivertOffset: 25,
    catchSwitchSpeed: 60,
    gains: superHeavyGains(),
    timeScale: 1.0,
  }
}
