/**
 * 全局接口契约。
 *
 * 这是 physics / vehicle / guidance / control / render / ui 各层之间的唯一协议。
 * 对应 docs/04-architecture.md 第 4 节。
 *
 * ⚠️ 各模块实现时严格遵守本文件的定义，不得擅自扩展或修改。
 *    如发现契约缺陷，报告给上层统一变更，避免并行开发的产出无法拼装。
 */

// ============================================================
// 基础数学类型
// ============================================================

/** 三维矢量。语义随使用场景而定（ECI / ENU / BODY），由调用方保证坐标系一致。 */
export interface Vec3 {
  x: number
  y: number
  z: number
}

/** 单位四元数，标量在前。约定表示 BODY → 参考系 的旋转。 */
export interface Quat {
  w: number
  x: number
  y: number
  z: number
}

/** 3×3 矩阵，行主序。用于惯量张量与坐标变换。 */
export interface Mat3 {
  /** 长度固定为 9，行主序：[m00,m01,m02, m10,m11,m12, m20,m21,m22] */
  e: number[]
}

// ============================================================
// 飞行阶段与模式
// ============================================================

export type CelestialBodyId = 'EARTH' | 'MOON' | 'MARS' | 'ASTEROID_2016HO3'
export type MissionDomain = 'EARTH_ROCKET' | 'ASTEROID_SAMPLING' | 'LUNAR_LANDING' | 'MARS_EDL'
export type HudPreset = 'EARTH_ROCKET' | 'ASTEROID_SAMPLING' | 'LUNAR_LANDING' | 'MARS_EDL'

/** 飞行阶段。状态机定义见 docs/02-flight-profile.md 第 4 节。 */
export type Phase =
  | 'PRELAUNCH'
  | 'LIFTOFF'
  | 'PITCH_KICK'
  | 'GRAVITY_TURN'
  | 'BECO'
  | 'MECO'
  /** 超重：飞船在箭体相连时点火，随后上面级质量移除（docs/13 §7.3） */
  | 'HOT_STAGING'
  | 'SEPARATION'
  | 'FLIP'
  | 'BOOSTBACK'
  | 'COAST'
  | 'ENTRY_BURN'
  | 'AERO_DESCENT'
  | 'HYPERSONIC_ENTRY'
  | 'BELLY_FLOP'
  | 'LANDING_FLIP'
  | 'LANDING_BURN'
  | 'LEG_DEPLOY'
  | 'TOUCHDOWN'
  /** 捕获终局：挂载点锁扣后，箭体随捕获机构缓冲。 */
  | 'CATCH'
  | 'FAILED'

/** 全部阶段的有序列表，供 UI 时间线与增益表遍历使用。 */
export const PHASES: readonly Phase[] = [
  'PRELAUNCH',
  'LIFTOFF',
  'PITCH_KICK',
  'GRAVITY_TURN',
  'BECO',
  'MECO',
  'HOT_STAGING',
  'SEPARATION',
  'FLIP',
  'BOOSTBACK',
  'COAST',
  'ENTRY_BURN',
  'AERO_DESCENT',
  'HYPERSONIC_ENTRY',
  'BELLY_FLOP',
  'LANDING_FLIP',
  'LANDING_BURN',
  'LEG_DEPLOY',
  'TOUCHDOWN',
  'CATCH',
  'FAILED',
] as const

/** 回收剖面：返回发射场、驳船着陆、塔臂捕获或驳船网捕。 */
export type RecoveryMode = 'RTLS' | 'ASDS' | 'TOWER_CATCH' | 'NET_CATCH'

/** 箭型。参数见 `vehicle/spec.ts::vehicleSpec`。 */
export type VehicleId = 'FALCON9' | 'FALCON_HEAVY' | 'SUPER_HEAVY' | 'STARSHIP' | 'zhuque3' | 'CZ10B' | 'NEW_GLENN' | 'NEW_SHEPARD'

/**
 * 任务 = 箭型 + 回收方式（docs/13 §4.1）。UI 只暴露这几个组合，默认配置见
 * `vehicle/missions.ts::missionConfig`。
 */
export type MissionId = 'F9_RTLS' | 'F9_ASDS' | 'FH_TRIPLE' | 'FH_EXPENDABLE_CORE' | 'FH_TRIPLE_ASDS' | 'FH_DUAL_ASDS_EXPENDABLE' | 'SH_CATCH' | 'SHIP_CATCH' | 'ZQ3_DOWNRANGE' | 'ZQ3_RTLS' | 'CZ10B_NET_CATCH' | 'NG_ASDS' | 'NS_SUBORBITAL'

export type HoverLandingStage = 'APPROACH_3ENG' | 'HOVER_TRANSLATE' | 'FINAL_DESCENT'

/**
 * 点火台数，0 表示关机。合法取值随箭型而定（`VehicleSpec.engineCounts`），
 * 由 `vehicle/engine.ts::updateEngine` 在入口校验。
 */
export type EngineCount = number

export type BoosterId = 'core' | 'sideLeft' | 'sideRight'
export type FocusTarget = BoosterId | 'twin'

export type CompanionFocusTarget = 'booster' | 'capsule'
export type CompanionPhase = 'ATTACHED' | 'COASTING' | 'DROGUE_DESCENT' | 'MAIN_CHUTE_DESCENT' | 'RETRO_CUSHION' | 'TOUCHDOWN'

export interface CompanionChuteVisual {
  readonly id: string
  readonly canopyCount: number
  readonly inflation: number
}

export interface CompanionSnapshot {
  readonly phase: CompanionPhase
  /** 舱底位置、速度与 BODY → ECI 姿态。 */
  readonly state: Readonly<Pick<VehicleState, 't' | 'r' | 'v' | 'q'>>
  readonly enuPosition: Vec3
  readonly enuVelocity: Vec3
  readonly enuFrame: NonNullable<DerivedState['targetEnuFrame']>
  readonly altitudeM: number
  readonly altitudeAglM: number
  readonly speedMs: number
  readonly verticalSpeedMs: number
  readonly mach: number
  readonly dynamicPressurePa: number
  readonly chuteState: readonly CompanionChuteVisual[]
  readonly retroActive: boolean
  readonly outcome: FlightOutcome | null
  readonly distanceFromPadM: number
}

export interface BoosterWorldPose {
  readonly worldEnuPosition: Vec3
  readonly worldEnuVelocity: Vec3
  readonly worldEnuFrame: NonNullable<DerivedState['targetEnuFrame']>
}

export interface CoupledAscentSnapshot {
  readonly state: VehicleState
  readonly massProperties: MassProperties
  readonly coreProp: number
  readonly sideLeftProp: number
  readonly sideRightProp: number
  readonly actuators: Readonly<Record<BoosterId, ActuatorState>>
}

export type MultiFlightOutcome = Readonly<Record<BoosterId, FlightOutcome>>

export type HeavySideRecoveryMode = 'RTLS' | 'ASDS'
export type HeavyCoreRecoveryMode = 'ASDS' | 'EXPENDABLE'

/** 触地判定结果。判定标准见 docs/02-flight-profile.md 第 6 节。 */
export type TouchdownVerdict =
  | 'SUCCESS'
  | 'EXPENDED'
  | 'HARD_LANDING'
  | 'CRASH'
  | 'MISSED_TARGET'
  | 'TIPPED_OVER'
  | 'OUT_OF_FUEL'

/** 塔臂或网系捕获的判决，按严重程度排序。 */
export type CatchVerdict =
  | 'CAUGHT'
  /** 夹住了，但下沉速度、横速或倾角超出缓冲能力 */
  | 'HARD_CATCH'
  /** 到达捕获面时没夹住，箭体继续下落 */
  | 'MISSED_ARMS'
  /** 夹臂闭合过程中扫到箭体 */
  | 'ARM_STRIKE'
  | 'TOWER_STRIKE'
  | 'OUT_OF_FUEL'

export type FlightVerdict = TouchdownVerdict | CatchVerdict

// ============================================================
// 载具状态
// ============================================================

/**
 * 积分状态向量。这是动力学唯一的真值来源，其余量全部由它派生。
 * 位置与速度在 ECI 系，姿态四元数表示 BODY → ECI。
 */
export interface VehicleState {
  /** 任务时间 T+ (s) */
  t: number
  /** ECI 位置 (m) */
  r: Vec3
  /** ECI 速度 (m/s) */
  v: Vec3
  /** 姿态四元数 BODY → ECI */
  q: Quat
  /**
   * 体系角速度 (rad/s)。
   *
   * **分量语义固定为 x = 滚转、y = 俯仰、z = 偏航**（BODY 系 +X 指箭头）。
   * 全项目一致：`control/allocation.ts` 按 `torqueCmd.y → gimbalPitch`、
   * `torqueCmd.z → gimbalYaw` 分配，`vehicle/gridfin.ts` 的力矩反解同此约定。
   * 力矩类的 Vec3（`ActuatorCommand.rcsTorque`、`ForceMoment.moment`）分量
   * 语义与此相同。
   */
  w: Vec3
  /** 主推进剂余量 (kg) */
  mProp: number
  /** RCS 氮气余量 (kg) */
  mRcs: number
  /** 当前飞行阶段 */
  phase: Phase
}

/** 最近一次连续物理步的起点，供同步绘制期间只读。 */
export interface RenderInterpolation {
  readonly state: VehicleState
  readonly derived: DerivedState
  readonly alpha: number
  readonly companion?: CompanionSnapshot | null
}

export type CameraMode = 'CHASE' | 'ONBOARD' | 'PAD' | 'ORBIT' | 'SPLIT' | 'TOWER' | 'ENTRY' | 'SHOWCASE'
  | 'DIRECTOR' | 'TWIN_PAD' | 'TRI_SPLIT'

export type TriSplitLayout = 'hero-two' | 'triple-col'

interface ViewportSlotBounds {
  readonly role: 'main' | 'pip' | 'tri-hero' | 'tri-left' | 'tri-core' | 'tri-right'
  /** CSS 像素，原点在画布左上角。 */
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly swappable?: boolean
}

export type ViewportSlotInfo = ViewportSlotBounds & (
  | { readonly boosterId: FocusTarget; readonly companionTarget?: never }
  | { readonly boosterId?: never; readonly companionTarget: CompanionFocusTarget }
)

/** 空间音频所需的听者与箭底位姿，使用渲染世界坐标。 */
export interface AudioListenerPose {
  readonly cameraMode: CameraMode
  readonly cameraPosition: Readonly<Vec3>
  readonly cameraRight: Readonly<Vec3>
  readonly cameraVelocity: Readonly<Vec3>
  readonly nozzlePosition: Readonly<Vec3>
  readonly exhaustDirection: Readonly<Vec3>
  readonly rocketVelocity: Readonly<Vec3>
  readonly groundClearanceM: number
}

/**
 * 由 VehicleState 派生的量，每个物理步重算。
 * 制导与 UI 都消费这里的数据，避免各自重复推导。
 */
export interface DerivedState {
  /** 触地约束使用的 ENU 地面高度与支腿压缩量 (m)。 */
  groundContact?: { surfaceY: number; compression: number; upright: boolean }
  /** 飞船驻点热流 (W/m²)，仅遥测，不参与失效判决。 */
  heatFlux?: number
  /** 从本次 EI 初态开始积分的累计热载 (J/m²)。 */
  heatLoad?: number
  /** 非引力比力的模 (g)，包含推力与气动力。 */
  gLoad?: number
  /** 飞船的 BODY 相对大气速度，供共享气动模型与控制分配使用。 */
  bodyAirflow?: Vec3
  /** 实际襟翼角度，供再入预测从当前配平支路续算。 */
  flapAngles?: [number, number, number, number]
  beta?: number
  windwardSign?: number
  /** 海拔高度 (m MSL) */
  altitude: number
  /** 相对目标接触面的净空 (m AGL)，用于点火预报和终末制导。捕获任务量到捕获面。 */
  terminalHeight: number
  /** 地面航程，距发射场的地表距离 (m) */
  downrange: number
  /** ECI 惯性速度大小 (m/s) */
  speed: number
  /** 相对地面（含自转牵连）的速度大小 (m/s) */
  groundSpeed: number
  /** 垂直速度，向上为正 (m/s) */
  verticalSpeed: number
  /** 马赫数 */
  mach: number
  /** 动压 q̄ (Pa) */
  dynamicPressure: number
  /** 轴向过载 (g) */
  axialAccel: number
  /** 攻角 (rad) */
  aoa: number
  /** 当前总质量 (kg) */
  mass: number
  /** 大气密度 (kg/m³) */
  airDensity: number
  /**
   * 俯仰角 (rad)：箭体纵轴（指向箭头一端）相对当地水平面的**仰角**。
   * 0 = 水平，+π/2 = 垂直向上，−π/2 = 垂直向下。
   */
  pitch: number
  /**
   * 偏航角 (rad)：箭体纵轴在当地水平面内的**罗盘方位角**。
   * 0 = 指向正北，+π/2 = 指向正东（自北顺时针为正）。
   */
  yaw: number
  /** 滚转角 (rad)：绕箭体纵轴的转角，自箭尾朝箭头看去顺时针为正。 */
  roll: number
  /**
   * 相对目标着陆点的 ENU 位置 (m)。
   * **分量语义固定为 x = East（东）、y = North（北）、z = Up（上）**，
   * 全项目一致，渲染层与制导层都依赖这个约定。
   */
  enuPosition: Vec3
  /** 相对目标着陆点的 ENU 速度 (m/s)，分量语义同 enuPosition。 */
  enuVelocity: Vec3
  /** 箭体真实姿态的当地 ENU 表示（无极点奇点，发射台垂直对齐）；演示数据可省略。 */
  localEnuFrame?: { nose: Vec3; belly: Vec3; up: Vec3 }
  /** 真实姿态的目标站点 ENU 表示（用于与目标捕获塔/拦阻网严格对齐）；演示数据可省略。 */
  targetEnuFrame?: { nose: Vec3; belly: Vec3; up: Vec3 }
  /**
   * 质心距箭底的距离 (m)。
   *
   * 控制层必须用这个真实值而非"半箭长"之类的固定近似：质心随推进剂消耗在
   * 7~21 m 之间大幅变化且非单调（见 physics/rigidbody.ts 的 massProperties
   * 注释），取固定值会让 TVC 力臂差到一倍，等效于姿态环增益翻倍。
   */
  comOffset: number
  /** 主惯量 (kg·m²)：x 为绕箭体轴的滚转惯量，y/z 为横向惯量。理由同 comOffset。 */
  inertia: Vec3
}

// ============================================================
// 制导输出
// ============================================================

/** 制导器每周期的输出。控制层消费此结构。 */
export interface GuidanceCommand {
  phase: Phase
  /** 期望加速度矢量（ENU 系，m/s²） */
  aCmd: Vec3
  /** 期望姿态四元数 BODY → ECI */
  qCmd: Quat
  /** 期望角速度/角加速度，ECI系；控制器转到实际BODY系。 */
  omegaCmdEci?: Vec3
  alphaCmdEci?: Vec3
  /** 期望点火台数。0 表示关机 */
  engineCount: EngineCount
  /** 期望节流 [throttleMin, 1]，关机时为 0 */
  throttle: number
  /** 4 片栅格翼期望偏角 (rad)，仅气动段有效 */
  gridfinCmd?: [number, number, number, number]
  deployDragBrakes?: boolean
  /** 算法内部状态，供决策日志面板展示 */
  debug: GuidanceDebug
}

/**
 * 制导算法的内部状态快照。
 * 这是"算法决策可视化"的数据源，字段含义见 docs/03 第 9 节。
 */
export interface GuidanceDebug {
  hoverLandingStage?: HoverLandingStage
  /** 新格伦当前水平瞄准点，相对甲板中心的 ENU 偏移 (m)。 */
  hoverLandingAimpoint?: Pick<Vec3, 'x' | 'y'>
  /** 预报终点相对着陆点/塔臂的 ENU 水平偏移 (m)，仅用于观测。 */
  projection?: {
    kind: 'impact' | 'zem' | 'flip' | 'capture'
    offset: Pick<Vec3, 'x' | 'y'>
    converged?: boolean
  }
  /** 翻转预报；aimOffset 为相对下落瞄准点的 ENU 偏置 (m)，altitude 为 NaN 表示无有效点火解。 */
  flipPrediction?: { altitude: number; duration: number; residual: number; aimOffset?: Vec3; iterations: number; elapsedMs: number }
  /** 飞船再入预测校正诊断；倾侧单位 rad，误差单位 m。 */
  entryPrediction?: { bank: number; targetBank: number; along: number; cross: number; steps: number; reachable: boolean }
  /** 当前制导段的剩余时间估计 (s)，无预报时为 NaN。 */
  tGo: number
  /** 零控脱靶量幅值 (m) */
  zem: number
  /** 零控速度差幅值 (m/s) */
  zev: number
  /**
   * ★ 当前若立即全推力点火，预测的触地残余速度 (m/s)。
   * 负值表示有减速余量，向正值穿越零点给出 suicide burn 的点火参考。
   */
  ignitionMargin: number
  /**
   * ★ 着陆燃烧点火高度 (m AGL)，量到目标接触面。飞船翻转阶段使用翻转解的海拔 (m MSL)。
   *
   * **这是点火判据应当消费的量，`ignitionMargin` 不是。** 两者由同一次
   * `solveIgnitionAltitude` 给出，但作为阈值判据的数值条件天差地别：裕度对高度的
   * 灵敏度实测 3~4 (m/s)/m，10 Hz 制导周期在 450 m/s 下程跨 45 m 高度，于是裕度
   * 每周期跳数十 m/s（实测相邻两周期 −19.8 → +63.6，跳了 83 m/s）——用固定阈值截
   * 这样一条陡曲线，只能"要么晚一大截、要么早一大截"。而高度每周期只变 45 m、
   * 点火高度约 1200 m，相对误差小两个量级，是平滑穿越。
   *
   * 窗口尚不可解时为 NaN（例如推进剂已耗尽）。
   */
  ignitionAltitude: number
  /** 落点预报误差 (m)，boostback 与气动下降段有效 */
  impactPointError: number
  /** 本周期饱和的约束名，如 ['throttle_max', 'gimbal_limit'] */
  saturated: string[]
  /** 本周期数值求解的迭代次数，用于监控实时性 */
  iterations: number
  /** 人类可读的决策理由，直接显示在决策日志面板 */
  reason: string
  /** English text for replaying the same decision in either locale. */
  reasonEn?: string
}

// ============================================================
// 控制与执行机构
// ============================================================

/** 控制器输出的执行机构指令（尚未经过作动器动力学）。 */
export interface ActuatorCommand {
  /** 期望节流 [0, 1] */
  throttle: number
  /** 期望点火台数 */
  engineCount: EngineCount
  /** TVC 俯仰摆角指令 (rad) */
  gimbalPitch: number
  /** TVC 偏航摆角指令 (rad) */
  gimbalYaw: number
  /** 4 片栅格翼偏角指令 (rad) */
  gridfin: [number, number, number, number]
  /** 飞船襟翼目标角 [0, π/2]，经真实速率限幅后参与物理。 */
  flap?: [number, number, number, number]
  /** RCS 期望力矩（体系，N·m） */
  rcsTorque: Vec3
  /** 栅格翼展开指令。级间分离后置真，与 deployLegs 同构 */
  deployGridfins: boolean
  /** 着陆腿展开指令 */
  deployLegs: boolean
  /** 捕获挂钩展开指令。 */
  deployHooks?: boolean
  deployDragBrakes?: boolean
}

/** 执行机构的实际状态（经一阶滞后与速率限幅后），直接参与力/力矩计算。 */
export interface ActuatorState {
  /** 实际节流 [0, 1] */
  throttleActual: number
  /** 实际点火台数。与 ActuatorCommand.engineCount / GuidanceCommand.engineCount 同域 */
  enginesFiring: EngineCount
  /** TVC 实际俯仰摆角 (rad)，限 ±5° */
  gimbalPitch: number
  /** TVC 实际偏航摆角 (rad) */
  gimbalYaw: number
  /** 4 片栅格翼实际偏角 (rad) */
  gridfinActual: [number, number, number, number]
  /** 本步 RCS 实际产生的力矩（体系，N·m） */
  rcsTorque: Vec3
  /** RCS 是否正在喷气（供渲染与氮气消耗使用） */
  rcsFiring: boolean
  /** 着陆腿展开比例 [0, 1] */
  legDeployRatio: number
  /** 捕获挂钩展开比例，0 为贴壁收拢，1 为完全伸出。 */
  hookDeployRatio?: number
  /** 气动减速板展开比例 [0, 1]。 */
  dragBrakeDeploy?: number
  /**
   * 栅格翼展开比例 [0, 1]，与 legDeployRatio 同构。
   *
   * 用连续量而非布尔：渲染层需要展开动画，气动层需要按展开程度渐进放开
   * 栅格翼的力矩贡献。发射台上恒为 0，级间分离后按 deployDuration 线性展开。
   */
  gridfinDeployRatio: number
  /**
   * 飞船 4 片襟翼实际偏角 (rad)，[前左, 前右, 后左, 后右]，0 = 向背风面收拢、
   * π/2 = 垂直展开（docs/13 §3.3）。只有飞船有襟翼，其余箭型不填；P3 接入襟翼
   * 作动器后由仿真给出。
   */
  flapActual?: [number, number, number, number]
}

// ============================================================
// 物理量
// ============================================================

/** 合力与合力矩。力在 ECI 系，力矩在 BODY 系。 */
export interface ForceMoment {
  /** ECI 系合力 (N) */
  force: Vec3
  /** BODY 系合力矩 (N·m) */
  moment: Vec3
}

/** 质量特性。随推进剂消耗实时更新。 */
export interface MassProperties {
  /** 总质量 (kg) */
  mass: number
  /** 质心距箭底的距离 (m) */
  comOffset: number
  /** 主惯量 (kg·m²)：x 为绕箭体轴的滚转惯量，y/z 为横向惯量 */
  inertia: Vec3
}

/** 地面站点的大地坐标。发射场、着陆区、驳船都用它描述。 */
export interface GeodeticSite {
  readonly name: string
  /** 纬度 (deg)，北为正 */
  readonly latitude: number
  /** 经度 (deg)，东为正 */
  readonly longitude: number
  /** 站点 ENU 原点的海拔 (m MSL) */
  readonly elevation: number
  /** 接触面海拔 (m MSL)，缺省与站点原点等高。 */
  readonly surfaceElevation?: number
  /** 已标定站点的简化制导预报沿用原有零位，见 `core/sites.ts`。 */
  readonly legacyPredictionDatum?: true
}

export interface Site extends GeodeticSite {
  readonly biome: 'coastal' | 'gobi_desert' | 'west_texas_desert'
  readonly padShape?: 'circle' | 'square' | 'ship' | 'tower'
  /** 圆坪半径、方坪半边长、船舶半宽或塔台半宽 (m)。 */
  readonly padHalfSize?: number
}

/**
 * 环境模型的最小接口。
 *
 * 制导层的弹道预报器通过它访问重力与阻力，而不直接依赖 physics 的具体实现。
 * 这样做有两个好处：制导算法可以在理想环境（无阻力、常重力）下用解析解验证；
 * 制导与物理两层能够独立开发与替换。
 */
export interface EnvironmentModel {
  /** 给定海拔的重力加速度大小 (m/s²)，恒为正 */
  gravityMagnitude(altitude: number): number
  /**
   * 给定海拔、速率与质量下的阻力加速度大小 (m/s²)，恒为正，方向与速度相反。
   * 供一维快速预报使用，不考虑姿态与攻角。
   */
  dragAcceleration(altitude: number, speed: number, mass: number, dragBrakeDeploy?: number): number
  /** 给定海拔的大气状态 */
  atmosphere(altitude: number): AtmosphereState
  /**
   * 给定海拔的风矢量 (m/s，ENU 系)。无风时返回零矢量。
   *
   * ⚠️ **这是制导层"装订"的风廓线，不是真值。** `EnvironmentModel` 的唯一消费者
   * 是制导层（物理层的 `makeDerivativeFn` 直接从 `SimConfig` 取真风），这个分离
   * 是刻意的：真实的猎鹰 9 号靠发射前的探空气球测风并装订进制导，装订值与实际
   * 风场之间必然有偏差，`SimConfig.windEstimateScale` 就是用来注入这个偏差的。
   * 让制导直接读真值会把鲁棒性验收变成自证。
   *
   * ⚠️ 补上这一项之前，制导预报器**完全不建模风**，后果不是精度略差而是**闭环
   * 消不掉的偏置**：预报器按惯性速度算阻力，实际箭体却被风推着走，误差每周期
   * 重新产生。实测地面风 15 m/s 时点火时刻制导"以为"落点误差 59 m、实际 115 m，
   * 比值在 8~15 m/s 各档稳定在 1.5~2.0——这个稳定的比值正是未建模偏置的指纹，
   * 而不是控制增益没整定好。详见 docs/06 E47。
   */
  wind(altitude: number): Vec3
}

/** 大气状态。 */
export interface AtmosphereState {
  /** 密度 (kg/m³) */
  density: number
  /** 压强 (Pa) */
  pressure: number
  /** 温度 (K) */
  temperature: number
  /** 声速 (m/s) */
  speedOfSound: number
}

// ============================================================
// 仿真配置
// ============================================================

/** 姿态控制增益。按阶段调度，缺省项回退到 default。 */
export interface ControlGains {
  /** 姿态比例增益，按阶段查表 */
  attitudeKp: Partial<Record<Phase, number>> & { default: number }
  /** 姿态微分增益，按阶段查表 */
  attitudeKd: Partial<Record<Phase, number>> & { default: number }
  /** 气动下降段落点误差比例增益 */
  aeroKp: number
  /** 气动下降段横向速度阻尼增益 */
  aeroKd: number
}

/**
 * 星舰基地发射塔的机构状态（docs/13 §6.2）：sim 层按仿真时间推进，渲染层只读。
 * 几何常量见 `core/constants.ts::TOWER`。
 */
export interface CatchMechanismState {
  /** 单臂张开角 (rad)：0 = 闭合，`TOWER.armMaxOpenAngle` = 全开 */
  armOpenAngle: number
  /** 滑车高度：夹臂导轨承力面离地 (m) */
  carriageHeight: number
  /** 加注臂摆角 (rad)：0 = 伸向箭体，π/2 = 收回贴塔 */
  quickDisconnectAngle: number
}

export type NetCatchStage = 'STANDBY' | 'TRACKING' | 'CINCHING' | 'TENSIONED' | 'DAMPING' | 'SUSPENDED' | 'FAILED'

/** 驳船网系机构的仿真快照。 */
export interface NetCatchMechanismState {
  /** 网系收紧与悬吊阶段。 */
  stage: NetCatchStage
  /** 钢索收紧比例 [0, 1]，开口边长见 NET_GANTRY。 */
  cinchRatio: number
  /** 井字框中心相对甲板中心的水平 ENU 偏移 (m)。 */
  netCenterOffset: { x: number; y: number }
  /** 捕获面中央当前离甲板高度 (m)。 */
  netHeight: number
  /** 锁扣后捕获点的垂直下沉量 (m)。 */
  hookDrop: number
  /** 角柱液压滑车同步下移量 (m)。 */
  carriageDrop: number
  /** 钢索张力相对静载的比例 [0, 1.5]。 */
  tensionRatio: number
  /** 悬吊钟摆在两个方向上的角位移 (rad)。 */
  pendulumPitch: number
  pendulumRoll: number
  /** 四个捕获挂钩已锁扣钢索。 */
  hookEngaged: boolean
  /** 从触网开始的缓冲时间 (s)。 */
  settleElapsed: number
}

/** 仿真配置。 */
export interface SimConfig {
  /** 重型猎鹰捆绑期间芯级的节流比例，标称 0.50。 */
  coreBucketThrottle?: number
  heavySideMode?: HeavySideRecoveryMode
  heavyCoreMode?: HeavyCoreRecoveryMode
  sideDroneShipLeftSite?: GeodeticSite | null
  sideDroneShipRightSite?: GeodeticSite | null
  sideAscentPropellantReserve?: number
  sideEntryBurnAltitude?: number
  sideEntryTargetSpeed?: number
  sideEntryMaxBurnDuration?: number
  /** 飞船 EI 初始着陆推进剂 (kg)，0～贮箱容量；缺省满箱，仅初始化/重跑消费。 */
  initialPropellantMass?: number
  /** EI 初态，角度为 rad，经纬度为度（docs/13 §8.1）。 */
  entryInterface?: {
    latitude: number
    longitude: number
    altitude: number
    speed: number
    flightPathAngle: number
    heading: number
    angleOfAttack: number
  }
  /** 箭型 */
  vehicle: VehicleId
  /** 箭型构型标识，缺省使用规格的默认构型。 */
  variantId?: string
  /** 启动仿真前的墙钟倒计时 (s)，缺省沿用箭型默认值，0 直接启动。 */
  countdownDurationS?: number
  /** 回收剖面 */
  recoveryMode: RecoveryMode
  /** 自定义发射工位，缺省沿用箭型默认站点。 */
  launchSite?: Site
  /** 自定义回收目标，优先于剖面默认站点和 `droneShipSite`。 */
  targetSite?: Site
  /** 着陆点火使用的发动机台数（1 或 3-1 模式） */
  landingEngineCount: 1 | 3
  /** 节流下限，0.40 或 0.57，见 docs/01 第 2.1 节的两种说法 */
  throttleMin: number
  /** 一级干质量 (kg)，公开数据有争议，开放调节 */
  dryMass: number
  /** 推力偏差系数，用于鲁棒性测试，标称 1.0 */
  thrustScale: number
  /** 大气密度与压强倍率，缺省 1，兼容旧配置。 */
  atmosphereDensityScale?: number
  /** 是否启用风场扰动 */
  windEnabled: boolean
  /** 地面风速 (m/s)。这是**真值**，物理层直接消费 */
  windSpeed: number
  /**
   * 制导装订的风廓线相对真值的倍率，标称 1.0（装订准确）。
   *
   * 真实的猎鹰 9 号靠发射前探空气球测风并装订进制导，装订值与飞行时的实际
   * 风场之间必然有偏差。这个系数就是那份偏差：物理层永远按 `windSpeed` 施加
   * 真风，制导层的 `EnvironmentModel.wind` 拿到的是 `windSpeed × 本系数`。
   *
   * ⚠️ **鲁棒性验收必须用非 1.0 的值跑一遍**。取 1.0 等于让制导开天眼——
   * 那样测出来的"风扰 15 m/s 达标"只证明了实现自洽，没证明抗扰能力。
   * 0 表示制导完全不知道有风（补这条通路之前的行为）。
   */
  windEstimateScale: number
  /** 是否启用 J2 摄动 */
  j2Enabled: boolean
  /**
   * Pitch kick 姿态偏置 (rad)。docs/03 1.1 节标称 1.5°。
   *
   * **这是上升段弹道形状的主控参数**：引力转弯的转弯速率是 `−(g/v)·cos γ`，
   * γ 越接近 90°（弹道越竖直）转得越慢。偏置越大，速度矢量越早离开竖直，
   * 转弯越快、弹道越平、MECO 时水平速度占比越高。
   */
  pitchKickAngle: number
  /**
   * 发射方位角 (rad)，正北为 0、顺时针为正（正东 = π/2），标准航向约定。
   *
   * **决定弹道往哪个方向飞**，是与 `pitchKickAngle`（决定弹道多平）正交的另一个
   * 自由度。此前实现把 pitch kick 方向写死为正东，等价于本参数恒为 π/2——那不是
   * "默认值"，是模型里根本没有这个自由度，导致回收目标点只能靠"碰巧在正东"来
   * 够到（`SITES.droneShip` 固定经度 −76.5 造成的数百公里下程失配即源于此）。
   *
   * 只在 PITCH_KICK 阶段注入一次：引力转弯此后沿相对气流速度方向飞，方位由那次
   * 初始扰动确定并保持，不需要逐周期再控。
   */
  launchAzimuth: number
  /** 回收剖面要求一级在主机关机时至少保留的主推进剂 (kg)。 */
  ascentPropellantReserve?: number
  /** 下降段再入点火的海拔门限 (m)。 */
  entryBurnAltitude?: number
  /** 再入燃烧的 40 km 参考高度限速 (m/s)。 */
  entryTargetSpeed?: number
  /** 再入燃烧最长允许时长 (s)，缺省 40 s（重型猎鹰高能芯级可放宽）。 */
  entryMaxBurnDuration?: number
  /**
   * ASDS 驳船站点。`null` 表示用 `SITES.droneShip` 的固定典型值兜底。
   *
   * 真实任务是**按当次弹道去布放驳船**，不是让箭去够一个固定坐标——把它写死是
   * 建模错误而非可调参数。`SITES.droneShip` 固定在经度 −76.5（下程 402 km）时，
   * 箭落在驳船以东 297.8 km、南 5.9 km：偏差 99% 是下程失配，横向只有 6 km。用
   * `sim/droneShipPlacement.ts::solveDroneShipSite` 解出来的位置在下程约 699 km，
   * 正好落在真实 GTO 任务的 600~700 km 布放带内。
   *
   * `defaultSimConfig()` 不再把这个字段留 `null`：那样默认配置切到 ASDS 直接跑
   * 就是 OUT_OF_FUEL（下程失配 178 km），用户一进界面就会看到失败。现在默认值
   * 是解算过的 `SITES.droneShipSolved`（见该常量注释），只对「默认配置 + 无风」
   * 这组参数有效。`null` 这个回退路径本身没变语义，仍然存在——改了质量/推力/风扰
   * 后没有重新解算就传 `null`，或直接复用 `droneShipSolved` 但已经不匹配当前
   * 参数，都会退回或撞上失配的旧问题，需要调用方（UI、验收测试）显式重新解一次
   * 再填进来。
   */
  droneShipSite: GeodeticSite | null
  /**
   * 载荷质量 (kg)，默认 `VehicleSpec.payloadMass`。
   *
   * **区分两种回收剖面的主要物理旋钮**：载荷越重，上升段同样的推进剂能换到的
   * 速度越低、一级能留给回收的余料越少，重载荷任务因此只能走 ASDS。真实猎鹰 9 号
   * 的 RTLS/ASDS 之分正是由载荷决定的，不是操作偏好。
   */
  payloadMass: number
  /**
   * PITCH_KICK → GRAVITY_TURN 的退出阈值 (rad)：对地速度矢量偏离当地竖直的角度。
   *
   * ⚠️ **必须小于 pitchKickAngle 对应的渐近偏角**，否则该阶段永不退出。
   * 姿态固定偏置 θ 时，速度矢量偏角渐近于 `atan(a_T·sinθ / (a_T·cosθ − g))`——
   * θ=1.5° 时仅 5.46°，θ=10° 时约 33.8°。状态机另有超时兜底防止配错时死锁，
   * 但那只是安全网，不是让你依赖的东西。
   */
  gravityTurnTrigger: number
  /**
   * 塔臂捕获末段偏置横移距离 (m)：着陆段前半程先瞄准捕获点外侧、背离塔面这么远
   * 的偏置点，确认状态健康后再横移进夹臂（docs/13 §7.6.4）。0 = 关闭。
   * 只有 `TOWER_CATCH` 用。
   */
  catchDivertOffset: number
  /**
   * 塔臂捕获着陆段从高档台数切到低档台数的速度 (m/s)（docs/13 §7.5，超重 13 → 3）。
   * 只有 `TOWER_CATCH` 用。
   */
  catchSwitchSpeed: number
  /** 姿态控制增益表 */
  gains: ControlGains
  /** 仿真倍速 [0.25, 16] */
  timeScale: number
}

// ============================================================
// 遥测
// ============================================================

/** 单次遥测采样。20 Hz 记录，供图表与轨迹使用。 */
export interface TelemetrySample {
  t: number
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  debug: GuidanceDebug
}

/** 阶段切换等关键事件的快照，用于与标称时间线做验收比对。 */
export interface FlightEvent {
  t: number
  phase: Phase
  companionPhase?: CompanionPhase
  /** 事件标签，如 'Max-Q' / 'MECO' / 'Landing Burn Ignition' */
  label: string
  snapshot: {
    altitude: number
    speed: number
    mach: number
    dynamicPressure: number
    mass: number
  }
}

/** 仿真终局结果。 */
export interface FlightOutcome {
  verdict: FlightVerdict
  /** 触地垂直速度 (m/s) */
  verticalSpeed: number
  /** 触地水平速度 (m/s) */
  horizontalSpeed: number
  /** 距目标点的水平偏差 (m) */
  targetMiss: number
  /** 触地时箭体倾斜角 (rad) */
  tiltAngle: number
  /** 剩余推进剂 (kg) */
  propellantRemaining: number
  /**
   * 塔臂捕获时捕获销相对夹臂的偏差 (m)：`closing` 沿夹臂闭合方向（横跨两臂），
   * `alongArm` 沿臂长方向（指离塔面为正）。只有塔臂捕获有。
   */
  catchOffset?: { closing: number; alongArm: number }
}
