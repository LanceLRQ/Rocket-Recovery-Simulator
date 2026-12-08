/**
 * 箭型参数接口与按箭型取值的通用模型（docs/13 §4.2）。
 *
 * 各层通过 `vehicleSpec(config.vehicle)` 拿到当前箭型，不再直接引用某一个箭型的
 * 常量。本文件只放**与箭型无关的公式**；具体数值在各箭型自己的文件里
 * （`falcon9.ts` …），每个数值的来源与可信度分级见对应文档。
 *
 * ⚠️ 函数体是从 `falcon9.ts` 原样搬来的，只替换了取值来源。改动任何运算顺序都会
 * 让猎鹰 9 号金标准（`sim/golden.test.ts`）逐位失配。
 */

import type { EngineCount, VehicleId } from '@/types'
import type { BilingualText } from '@/i18n'
import { G0, ATMOSPHERE } from '@/core/constants'
import { interpolateTable } from '@/core/math'
import { FALCON9_SPEC } from './falcon9'
import { FALCON_HEAVY_SPEC } from './falconHeavy'
import { STARSHIP_SPEC } from './starship'
import { SUPER_HEAVY_SPEC } from './superHeavy'
import { ZHUQUE3_SPEC } from './zhuque3'
import { CZ10B_SPEC } from './cz10b'
import { NEW_GLENN_SPEC } from './newGlenn'
import { NEW_SHEPARD_SPEC } from './newShepard'

export interface EngineSpec {
  /** 总台数 */
  count: number
  /**
   * 可摆动的台数。点火台数超过它时只有这么多台参与 TVC（超重外环 20 台固定），
   * 其余推力沿箭体轴线。猎鹰 9 号全部可摆。
   */
  gimballedCount: number
  /** 可摆动喷口在布局中的索引。未指定时按布局顺序取前 gimballedCount 台。 */
  gimballedNozzles?: readonly number[]
  /** 单台海平面推力 (N) */
  thrustSeaLevel: number
  /** 单台真空推力 (N) */
  thrustVacuum: number
  /** 海平面比冲 (s) */
  ispSeaLevel: number
  /** 真空比冲 (s) */
  ispVacuum: number
  throttleMin: number
  throttleMax: number
  /** TVC 万向节最大摆角 (rad) */
  gimbalMax: number
  /** TVC 摆动速率上限 (rad/s) */
  gimbalRate: number
  /** 节流一阶滞后时间常数 (s) */
  throttleTau: number
  /** 节流变化率上限 (1/s) */
  throttleRate: number
  /** TVC 一阶滞后时间常数 (s) */
  gimbalTau: number
  /** 点火到达到节流下限推力的时间 (s) */
  ignitionDelay: number
  /** 关机后推力衰减到零的时间 (s) */
  shutdownDelay: number
}

export interface GridFinSpec {
  count: number
  /** 单片参考面积 (m²) */
  area: number
  /** 最大偏转角 (rad) */
  maxDeflect: number
  /** 作动速率上限 (rad/s) */
  rate: number
  /** 到质心的力臂 (m) */
  armFromCoM: number
  /** 展开耗时 (s) */
  deployDuration: number
  /** 升力线斜率 (1/rad) */
  liftSlope: number
  /**
   * 展开后单片的阻力系数（以单片面积为参考）。阻力沿来流方向，不沿箭体轴线。
   *
   * 猎鹰 9 号的栅格翼小（单片 1.8 m²），这份阻力已含在箭体阻力表里，不填。超重 3 片
   * 合计 60 m²，与箭体截面同量级，必须单列：折进箭体轴向系数会让轴向力在攻角下的
   * 侧分量压过法向力，气动下降段的转向方向整个反过来（docs/13 §7.4）。
   */
  dragCoefficient?: number
  /**
   * 各片在箭体横截面内的方位角 (rad)，自 BODY +Y 轴起向 +Z 量。
   *
   * 不填表示猎鹰 9 号的 4 片 X 形布局，走 `vehicle/aeroModel.ts` 里的原始公式；
   * 填了就按均布 N 片的通用分配（docs/13 §7.4）。两条路径在 4 片时数学等价，
   * 但运算次序不同，猎鹰 9 号保留原公式才能逐位复现金标准。
   */
  azimuths?: readonly number[]
}

export interface RcsSpec {
  /** 单组推力 (N) */
  thrustPerCluster: number
  /** 推进剂装载量 (kg) */
  propellantMass: number
  /** 比冲 (s) */
  isp: number
  /** 姿态死区 (rad) */
  deadband: number
  /** 到质心的力臂 (m) */
  armFromCoM: number
}

export interface LandingLegSpec {
  count: number
  /** 展开跨度，对角尖到尖 (m) */
  span: number
  /** 展开耗时 (s) */
  deployDuration: number
  /** 展开后附加阻力系数增量 */
  extraDragCoefficient: number
}

/** 上面级（猎鹰 9 号为二级）：上升段压在本箭体上，分离后不参与动力学。 */
export interface UpperStageSpec {
  thrustVacuum: number
  ispVacuum: number
  propellantMass: number
  dryMass: number
}

/** 各飞行段的点火台数，取值必须在 `engineCounts` 里。 */
export interface EngineUsage {
  ascent: number
  /** 级间分离后的翻转机动：少量机低节流点火，借 TVC 出力矩 */
  flip: number
  boostback: number
  entry: number
  /** 着陆段末段台数（猎鹰 1 台、超重 3 台） */
  landingLow: number
  /** 着陆段高速段台数（猎鹰 3 台、超重 13 台） */
  landingHigh: number
}

/** 气动系数表：按马赫数线性插值，横坐标升序。 */
export interface AeroTableSpec {
  cdMach: readonly number[]
  cdValue: readonly number[]
  /** 相对细长体基准的法向力倍率，与 cdMach 共用马赫数节点。 */
  cnScale?: readonly number[]
  /** 压心位置，以距箭底的距离占箭长的比例表示 */
  xcpMach: readonly number[]
  xcpRatio: readonly number[]
}

export interface VehicleVariantMeta {
  readonly id: string
  readonly label: BilingualText
  readonly totalLength: number
  readonly fairingLength?: number
}

export type PropellantType = 'KEROSENE' | 'METHANE' | 'HYDROGEN'

export interface VehicleSpec {
  id: VehicleId
  readonly propellant: PropellantType
  defaultVariant?: string
  variants?: readonly VehicleVariantMeta[]
  /** 全长（含上面级）(m)。减去本箭体长度即上面级堆叠段的跨度 */
  totalLength: number
  /** 本箭体长度 (m) */
  length: number
  diameter: number
  /** 整流罩外径 (m)。 */
  fairingDiameter?: number
  /** 气动参考面积 (m²) */
  refArea: number
  /** 主推进剂质量 (kg) */
  propellantMass: number
  /** 干质量 (kg) */
  dryMass: number
  /** 贮箱布局：质心与惯量模型的几何输入（`physics/rigidbody.ts::massProperties`） */
  tank: {
    /** 贮箱底部距箭底的偏移 (m)：箭底留给发动机与推力结构 */
    bottomOffset: number
    /** 贮箱跨度占箭长比例：顶部留给级间段等安装段 */
    lengthRatio: number
  }
  engine: EngineSpec
  /** 合法的点火台数（不含 0），从多到少 */
  engineCounts: readonly number[]
  engineUsage: EngineUsage
  /** 型号和用途，按机盘喷口索引排列。 */
  engineNozzles?: readonly { code: string; model: string; gimballed: boolean; restartable: boolean; role: BilingualText }[]
  /** 点火台数与喷口索引的对应关系，供尾焰和仪表消费。 */
  firingNozzles(count: EngineCount): readonly number[]
  engineDisplay: {
    name: BilingualText
    tvc: BilingualText
    sequence?: string
    /** 可点火喷口只是布局的一部分时，显示该组的名称。 */
    activeGroup?: BilingualText
  }
  /**
   * 发动机排布，供界面示意图使用：由内到外各环的相对半径（0 = 中心，1 = 最外环）与台数。
   * 台次按环序编号，与 `firingNozzles` 和渲染层尾焰挂点使用同一套索引。
   * angleOffset 为从图示正上方顺时针量取的偏角（rad），缺省为 0。
   */
  engineLayout: readonly { radius: number; count: number; angleOffset?: number; label?: BilingualText }[]
  gridFin: GridFinSpec
  /** 飞船四片襟翼的作动速率与单片面积，均为工程近似。 */
  flaps?: { rate: number; frontArea: number; aftArea: number }
  rcs: RcsSpec
  landingLegs: LandingLegSpec
  dragBrakes?: { count: number; extraDragCoefficient: number; deployDuration: number }
  hooks?: { count: number; span: number; height: number; deployDuration: number }
  upperStage: UpperStageSpec
  /** 整流罩与载荷的合计质量 (kg)，分离时随上面级一并移除 */
  payloadMass: number
  aero: AeroTableSpec
  /** 捕获销距箭底的高度 (m)，塔臂捕获的箭型才有（docs/13 §3.2） */
  catchPinHeight?: number
}

const SPECS: Record<VehicleId, VehicleSpec> = {
  STARSHIP: STARSHIP_SPEC,
  FALCON9: FALCON9_SPEC,
  FALCON_HEAVY: FALCON_HEAVY_SPEC,
  SUPER_HEAVY: SUPER_HEAVY_SPEC,
  zhuque3: ZHUQUE3_SPEC,
  CZ10B: CZ10B_SPEC,
  NEW_GLENN: NEW_GLENN_SPEC,
  NEW_SHEPARD: NEW_SHEPARD_SPEC,
}

export function vehicleSpec(id: VehicleId): VehicleSpec {
  return SPECS[id]
}

/** 当前点火组内实际参与 TVC 的发动机台数。 */
export function activeGimballedCount(spec: VehicleSpec, engineCount: number): number {
  const { gimballedNozzles, gimballedCount } = spec.engine
  if (gimballedNozzles === undefined) return Math.min(engineCount, gimballedCount)
  let count = 0
  for (const nozzle of spec.firingNozzles(engineCount)) {
    if (gimballedNozzles.includes(nozzle)) count++
  }
  return count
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
export function engineThrust(spec: VehicleSpec, ambientPressure: number, thrustScale = 1.0): number {
  const ratio = pressureRatio(ambientPressure)
  const { thrustVacuum, thrustSeaLevel } = spec.engine
  return (thrustVacuum - (thrustVacuum - thrustSeaLevel) * ratio) * thrustScale
}

/** 单台发动机在给定环境压强下的比冲 (s)。 */
export function engineIsp(spec: VehicleSpec, ambientPressure: number): number {
  const ratio = pressureRatio(ambientPressure)
  const { ispVacuum, ispSeaLevel } = spec.engine
  return ispVacuum - (ispVacuum - ispSeaLevel) * ratio
}

/** 推进剂质量流率 (kg/s)。 */
export function massFlowRate(thrust: number, isp: number): number {
  if (isp <= 0) return 0
  return thrust / (isp * G0)
}

/** 点火台数是否合法（0 = 全部关机）。 */
export function isValidEngineCount(spec: VehicleSpec, count: number): boolean {
  return count === 0 || spec.engineCounts.includes(count)
}

/**
 * 着陆时刻的最小推重比。
 *
 * 猎鹰 9 号单台机结果恒大于 1，意味着一级物理上无法悬停，减速必须一路减到触地
 * 瞬间速度恰好归零，着陆点火时刻因而存在唯一解（docs/01 第 5.1 节）。其他箭型
 * 不一定如此，见 docs/13 §3.6。
 */
export function minLandingTWR(
  spec: VehicleSpec,
  options?: {
    dryMass?: number
    residualPropellant?: number
    throttleMin?: number
    engineCount?: number
  },
): number {
  const dryMass = options?.dryMass ?? spec.dryMass
  const residual = options?.residualPropellant ?? 2_000
  const throttleMin = options?.throttleMin ?? spec.engine.throttleMin
  const engineCount = options?.engineCount ?? 1

  const thrust = spec.engine.thrustSeaLevel * throttleMin * engineCount
  const weight = (dryMass + residual) * G0
  return thrust / weight
}

/** RCS 单轴最大力矩 (N·m)：单组推力 × 力臂。 */
export function rcsMaxTorquePerAxis(spec: VehicleSpec): number {
  return spec.rcs.thrustPerCluster * spec.rcs.armFromCoM
}

// ============================================================
// 气动系数
// ============================================================

/** 轴向阻力系数随马赫数变化。 */
export function dragCoefficient(spec: VehicleSpec, mach: number): number {
  return interpolateTable(spec.aero.cdMach, spec.aero.cdValue, mach)
}

export function normalForceScale(spec: VehicleSpec, mach: number): number {
  const { cdMach, cnScale } = spec.aero
  return cnScale ? interpolateTable(cdMach, cnScale, mach) : 1
}

/** 压心位置随马赫数变化，以距箭底的距离占箭长的比例表示。 */
export function centerOfPressureRatio(spec: VehicleSpec, mach: number): number {
  return interpolateTable(spec.aero.xcpMach, spec.aero.xcpRatio, mach)
}

/** 法向力系数，细长体理论近似：CN ≈ 2·sin(α)·cos(α)。 */
export function normalForceCoefficient(aoa: number): number {
  return 2.0 * Math.sin(aoa) * Math.cos(aoa)
}

// ============================================================
// 触地倾覆
// ============================================================

/**
 * 最不利倾覆轴到箭体纵轴的距离 (m)。
 *
 * 4 条腿呈方阵、跨度指的是**对角尖到尖**，所以腿位于半径 span/2 的圆周上。
 * 支撑多边形是以这 4 点为顶点的正方形，最容易翻过去的不是"朝着某条腿"的方向
 * （力臂 span/2），而是"朝着相邻两腿连线的中点"（力臂 span/2/√2）。差 1.41 倍，
 * 取小的那个才是安全侧。
 *
 * 这个取法有两处外部印证（docs/07 §4）：NASA SP-2013-605 对登月舱的定义原话是
 * "the minimum overturning radius is a line perpendicular to a line connecting two
 * adjacent footpads and the center of mass"；Kim 等 2021 实算四腿着陆器两种构型的
 * 倾覆角为 41.8°（绕相邻两腿连线）与 51.7°（绕单腿方向），比值
 * `tan51.7/tan41.8 = 1.416`，即 √2。
 */
function tipOverHalfWidth(spec: VehicleSpec): number {
  const { count } = spec.landingLegs
  if (count === 4) return spec.landingLegs.span / 2 / Math.SQRT2
  if (count >= 3) return (spec.landingLegs.span / 2) * Math.cos(Math.PI / count)
  return spec.landingLegs.span / 2 / Math.SQRT2
}

/**
 * 静态倾覆角 (rad)：质心铅垂线正好落在最不利倾覆轴上的临界倾角。
 * 超过它，重力本身就构成翻倒力矩，与速度无关。
 */
export function staticTipOverAngle(spec: VehicleSpec, comHeight: number): number {
  return Math.atan2(tipOverHalfWidth(spec), Math.max(comHeight, 1e-6))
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
 * - 倾覆轴取相邻两腿连线（`tipOverHalfWidth`），不取朝腿方向。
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
 * ## 与猎鹰 9 号参数的实际标定值（余料 1 t，质心高 20.63 m）
 *
 * 静态倾覆角 **17.1°**（朝腿方向 23.6°）；临界水平速度：倾角 0° 时 5.25 m/s，
 * 5° 时 3.73 m/s，10° 时 2.20 m/s，16° 时 0.35 m/s。
 *
 * ⚠️ 制导推力锥上限是 20°，**已经超过**静态倾覆角 17.1°。对照 arXiv:2604.23013 的
 * 月面着陆器：倾覆角 52°、制导倾角上限 29°，刻意让制导限落在倾覆角以内。
 * 我们这里是反的，登记在 docs/06 E48。
 */
export function tipsOver(spec: VehicleSpec, input: TipOverInput): boolean {
  const { mass, transverseInertia, tiltAngle } = input
  const b = tipOverHalfWidth(spec)
  const h = Math.max(input.comHeight, 1e-6)
  const vh = Math.abs(input.horizontalSpeed)

  const phi0 = staticTipOverAngle(spec, h)
  if (tiltAngle >= phi0) return true

  const radius = Math.hypot(b, h)
  const barrier = mass * G0 * radius * (1 - Math.cos(phi0 - tiltAngle))
  const iPivot = transverseInertia + mass * (b * b + h * h)
  if (iPivot <= 0) return false

  const angularMomentum = mass * vh * h
  const rotationalEnergy = (angularMomentum * angularMomentum) / (2 * iPivot)
  return rotationalEnergy > barrier
}
