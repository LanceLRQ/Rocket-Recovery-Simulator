import type { MissionId, Phase } from '@/types'

/** 标称任务时间（秒），供事件轴与闹钟共用。 */
export const MISSION_MILESTONE_TIMES = {
  /**
   * RTLS 标称 T+ (s)。
   *
   * 来源：`runFlight(defaultSimConfig())`（`defaultSimConfig()` 见
   * `src/vehicle/falcon9.ts`：`recoveryMode: 'RTLS'`，即引擎默认整定，未加风扰）。
   * 判决 SUCCESS，终止于 TOUCHDOWN。
   *
   * 最近一次重测：ENTRY_BURN 改为消费制导层的关机动作之后。**AERO_DESCENT 前移
   * 20.30 s**（488.80 → 468.50）——这一项独自越过了 ±15 s 容差，正是回归测试该报
   * 红的情形：主发动机早在 t=468.50（h=57.8 km）就关了，旧判据却要等高度掉到
   * 40 km 才转阶段，那 20 秒里发动机关着、气动段制导也还没接管。其余节点变化
   * 在 0.01~0.02 s（LANDING_BURN 527.45 → 527.44、TOUCHDOWN 547.63 → 547.61），
   * 触地判决仍是 SUCCESS，落点 1.18 → 0.89 m、倾角 2.25° → 2.01°。
   * 旧值：127.5 / 150.31 / 458.07 / 488.8 / 527.45 / 547.63。
   *
   * LIFTOFF 记 0 是 T+0 的惯例记法，状态机实际相变在 t=0.005（第一个物理步）。
   */
  F9_RTLS: {
    LIFTOFF: 0,
    MECO: 127.5,
    BOOSTBACK: 150.31,
    COAST: 181.6,
    ENTRY_BURN: 458.07,
    AERO_DESCENT: 468.5,
    LANDING_BURN: 527.44,
    TOUCHDOWN: 547.61,
  },

  /**
   * ASDS 标称 T+ (s)。
   *
   * 来源同上，`defaultSimConfig()` 改 `recoveryMode: 'ASDS'`。`droneShipSite`
   * 走 `SITES.droneShipSolved`（解算过的驳船位置，见 `src/core/constants.ts`
   * 注释）——固定典型值 `SITES.droneShip` 下程失配 178 km，会让默认配置一进
   * ASDS 就 OUT_OF_FUEL。
   *
   * ⚠️ **本剖面的判决是 HARD_LANDING，不是 SUCCESS**（这里以前写的是 SUCCESS，
   * 已过期）。触地实测：落点 3.87 m、竖速 0.95 m/s、横速 1.10 m/s、倾角 3.65°、
   * 余料 1018 kg——卡的是横速 1.10 越过成功判据要求的 1 m/s。详见
   * `SITES.droneShipSolved` 的注释与 docs/06 E68。**弧上的标称节点与判决无关**，
   * 这份表照样有效。
   *
   * 最近一次重测：ENTRY_BURN 改为消费制导层的关机动作之后。**AERO_DESCENT 前移
   * 14.88 s**（478.18 → 463.30，理由同 RTLS 那份表），其余节点变化 0.04~0.11 s。
   * 触地指标同时有增有减：落点 5.47 → 3.87 m（气动段多出近 15 s 修正窗口），
   * 横速 0.10 → 1.10 m/s（同一个窗口也让横向速度积累更多），判决仍是 HARD_LANDING
   * 但卡住它的判据从落点换成了横速。
   * 旧值：131.76 / 432.55 / 478.18 / 554.38 / 569.0。
   */
  F9_ASDS: {
    LIFTOFF: 0,
    MECO: 131.76,
    COAST: 154.57,
    ENTRY_BURN: 432.55,
    AERO_DESCENT: 463.3,
    LANDING_BURN: 554.42,
    TOUCHDOWN: 568.89,
  },

  /**
   * 超重塔臂捕获标称 T+ (s)。
   *
   * 来源：`superHeavyCatchConfig()`（`src/vehicle/superHeavy.ts`，未加风扰）跑一次完整
   * 仿真。判决 CAUGHT：偏差 0.28 m、竖速 0.69 m/s、横速 0.06 m/s，捕获时余料 32.6 t；
   * 捕获后滑车执行 1.2 s 的液压缓冲，再原位锁止。
   */
  SH_CATCH: {
    LIFTOFF: 0,
    MECO: 125.56,
    HOT_STAGING: 132.57,
    BOOSTBACK: 152.41,
    COAST: 190,
    AERO_DESCENT: 419.35,
    LANDING_BURN: 461.33,
    CATCH: 496.19,
  },

  /**
   * 默认 120 t 飞船真实 EI 全程快照（`starshipCatchConfig()`，未加风扰）。
   * 判决 CAUGHT：偏差 0.037 m、竖速 0.73 m/s、横速 0.06 m/s、余料 1.640 t；
   * 捕获后的液压缓冲与超重共用同一时长。
   */
  SHIP_CATCH: {
    HYPERSONIC_ENTRY: 0,
    BELLY_FLOP: 847.59,
    LANDING_FLIP: 1051.61,
    LANDING_BURN: 1056.7,
    CATCH: 1086.82,
  },

  /** 朱雀三号双场坪的标称无风仿真，两个剖面均判定 SUCCESS。 */
  ZQ3_DOWNRANGE: {
    LIFTOFF: 0,
    MECO: 130.41,
    COAST: 153.76,
    ENTRY_BURN: 352.79,
    AERO_DESCENT: 389.8,
    LANDING_BURN: 502.62,
    TOUCHDOWN: 539.85,
  },
  ZQ3_RTLS: {
    LIFTOFF: 0,
    MECO: 126.6,
    BOOSTBACK: 149.9,
    COAST: 193.2,
    ENTRY_BURN: 410.16,
    AERO_DESCENT: 422.8,
    LANDING_BURN: 476.26,
    TOUCHDOWN: 509.51,
  },
  /** 领航者标称无风仿真，CATCH 时挂钩锁扣，随后缓冲 8.5 s。 */
  CZ10B_NET_CATCH: {
    LIFTOFF: 0,
    PITCH_KICK: 22.07,
    GRAVITY_TURN: 52.735,
    MECO: 164.575,
    SEPARATION: 168.585,
    FLIP: 168.59,
    COAST: 186.955,
    ENTRY_BURN: 405.61,
    AERO_DESCENT: 453.285,
    LANDING_BURN: 513.255,
    CATCH: 538.95,
  },
  /** 重型猎鹰芯级一次性构型标称无风仿真（双侧 LZ-1/LZ-2 均判 SUCCESS，芯级按计划弃用 EXPENDED）。 */
  FH_EXPENDABLE_CORE: {
    LIFTOFF: 0,
    PITCH_KICK: 13.23,
    GRAVITY_TURN: 22.72,
    BECO: 123.7,
    MECO: 175.13,
    SEPARATION: 179.14,
    COAST: 179.15,
    ENTRY_BURN: 515.11,
    AERO_DESCENT: 529.5,
    LANDING_BURN: 578.38,
    LEG_DEPLOY: 587.11,
    TOUCHDOWN: 599.7,
  },
  /** 无风双船：MECO、分离与滑行取芯级，翻转与各回收节点取最后触地的 ASOG 侧箭。 */
  FH_DUAL_ASDS_EXPENDABLE: {
    LIFTOFF: 0,
    PITCH_KICK: 13.32,
    GRAVITY_TURN: 21.43,
    BECO: 128.60,
    FLIP: 132.61,
    MECO: 176.335,
    SEPARATION: 180.345,
    COAST: 180.35,
    ENTRY_BURN: 480.045,
    AERO_DESCENT: 524.035,
    LANDING_BURN: 641.60,
    LEG_DEPLOY: 644.87,
    TOUCHDOWN: 656.34,
  },
  /** 重型猎鹰三船全海上回收标称无风仿真（双侧 ASOG/JRTI + 芯级 OCISLY 三箭均判 SUCCESS）。 */
  FH_TRIPLE_ASDS: {
    LIFTOFF: 0,
    PITCH_KICK: 13.21,
    GRAVITY_TURN: 21.37,
    BECO: 129.7,
    MECO: 142.8,
    SEPARATION: 146.81,
    FLIP: 146.81,
    COAST: 166.05,
    ENTRY_BURN: 586.72,
    AERO_DESCENT: 645.96,
    LANDING_BURN: 732.98,
    LEG_DEPLOY: 738.81,
    TOUCHDOWN: 751.48,
  },
  /** 重型猎鹰三箭全回收标称无风仿真（双侧 LZ-1/LZ-2 + 芯级 OCISLY 均判 SUCCESS）。 */
  FH_TRIPLE: {
    LIFTOFF: 0,
    PITCH_KICK: 13.12,
    GRAVITY_TURN: 21.3,
    BECO: 121.6,
    MECO: 142.2,
    SEPARATION: 146.21,
    FLIP: 146.21,
    COAST: 165.41,
    ENTRY_BURN: 582.54,
    AERO_DESCENT: 636.36,
    LANDING_BURN: 724.39,
    LEG_DEPLOY: 729.24,
    TOUCHDOWN: 741.53,
  },
  /** Jacklyn 标称无风闭环试飞，三机船舷外减速后切单机边缓降边侧移进甲板。 */
  NG_ASDS: {
    LIFTOFF: 0,
    PITCH_KICK: 21.005,
    GRAVITY_TURN: 54.785,
    MECO: 180.225,
    SEPARATION: 184.235,
    FLIP: 184.24,
    COAST: 203.88,
    ENTRY_BURN: 464.95,
    AERO_DESCENT: 481.75,
    LANDING_BURN: 509.875,
    LEG_DEPLOY: 558.4,
    TOUCHDOWN: 578.235,
  },
  /** Corn Ranch 标称无风，推进模块先落坪，任务继续到载人舱触地。 */
  NS_SUBORBITAL: {
    LIFTOFF: 0,
    PITCH_KICK: 17.190,
    GRAVITY_TURN: 22.000,
    MECO: 136.605,
    SEPARATION: 146.615,
    COAST: 146.620,
    AERO_DESCENT: 364.455,
    LANDING_BURN: 476.470,
    LEG_DEPLOY: 494.075,
    TOUCHDOWN: 498.745,
  },
} as const satisfies Record<MissionId, Partial<Record<Phase, number>>>

/** 与推进模块里程碑取自同一次无风飞行。 */
export const NS_DRAG_BRAKES_TIME_S = 382.300
export const NS_COMPANION_MILESTONE_TIMES = {
  DROGUE_DESCENT: 482.440,
  MAIN_CHUTE_DESCENT: 514.315,
  RETRO_CUSHION: 659.090,
  TOUCHDOWN: 659.345,
} as const
