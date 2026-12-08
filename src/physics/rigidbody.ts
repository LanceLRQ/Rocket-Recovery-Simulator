/**
 * 6-DOF 刚体动力学：质量特性、合力合力矩、状态导数。
 *
 * 变质量处理：质量、质心与转动惯量随推进剂消耗实时变化。无公开数据，
 * 采用变截面细长体近似——均质圆柱壳（干重）叠加随液面下降的推进剂柱体。
 */

import type {
  VehicleState,
  DerivedState,
  ActuatorState,
  ForceMoment,
  MassProperties,
  SimConfig,
  GeodeticSite,
  Vec3,
  Phase,
} from '@/types'
import type { DerivativeFn } from '@/core/integrator'
import { V, Q, clamp } from '@/core/math'
import { activeGimballedCount, engineThrust, engineIsp, massFlowRate, vehicleSpec, type VehicleSpec } from '@/vehicle/spec'
import { rcsMassFlowRate } from '@/vehicle/rcs'
import { stagnationHeatFlux } from './heating'
import { G0 } from '@/core/constants'
import { NET_GANTRY } from '@/core/netGeometry'
import { launchSiteFor, surfaceElevationOf } from '@/core/sites'
import {
  enuVectorToEci,
  altitudeOf,
  localUp,
  siteEciPosition,
  siteEciVelocity,
  eciToEnu,
  eciVectorToEnu,
  airRelativeVelocity,
  groundRange,
} from './frames'
import { atmosphereAt, windAt } from './atmosphere'
import { gravityAcceleration } from './gravity'
import { aerodynamics } from './aerodynamics'

/** 箭体 +X 轴，即箭体纵轴在 BODY 系下的固定表示。 */
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 }

/**
 * MECO 前二级仍附着在一级上，动力学必须把它算进去；SEPARATION 及以后二级已分离。
 * 前 5 个阶段与 docs/02-flight-profile.md 的上升段划分一致。
 *
 * 超重的 `HOT_STAGING` 也算附着：飞船在箭体相连时点火，这一段结束才把上面级质量
 * 移除（docs/13 §7.3）。飞船推力不进入助推器动力学，二级仍按"只当质量"处理。
 */
const UPPER_STAGE_ATTACHED_PHASES: ReadonlySet<Phase> = new Set<Phase>([
  'PRELAUNCH',
  'LIFTOFF',
  'PITCH_KICK',
  'GRAVITY_TURN',
  'MECO',
  'HOT_STAGING',
])

/**
 * 二级 + 整流罩/载荷的合计质量 (kg)：4,000 + 107,500 + 载荷。上升段作为附加质量
 * 整体叠加，分离后归零。
 *
 * 载荷取自 `config.payloadMass` 而非 `spec.payloadMass`——它是区分任务剖面的
 * 主要物理旋钮（轻载荷才回得来，重载荷只能走 ASDS），必须可调；`spec.payloadMass`
 * 退化为默认值。
 */
function upperStageMassOf(spec: VehicleSpec, config: SimConfig): number {
  return spec.upperStage.dryMass + spec.upperStage.propellantMass + config.payloadMass
}

/** 二级堆叠段跨度 (m)：全箭长减一级长度，占据箭底以上 [length, totalLength] 区间。 */
function upperStageSpanOf(spec: VehicleSpec): number {
  return spec.totalLength - spec.length
}

/**
 * 当前质量特性。
 * 推进剂液面下降会同时改变总质量、质心位置与转动惯量——三者必须一致地更新，
 * 否则力矩计算与角加速度会对不上。
 *
 * 一级干重按均质薄壁圆柱壳处理，跨一级全长；一级推进剂按实心圆柱处理，占据贮箱段
 * [PROPELLANT_TANK_BOTTOM_OFFSET, PROPELLANT_TANK_BOTTOM_OFFSET + propHeight]，
 * 液面下降即 propHeight 随剩余量线性缩短。
 *
 * 质心随消耗量并非单调：贮箱段本身位于箭体中下部，燃烧初期液面下降把质心往下拉；
 * 但推进剂占总质量的比重同时在下降，干重壳体（质心在箭体中部、更高）的权重相对
 * 上升，快烧完时又把质心往上拉回——空箱质心因此高于满箱质心，中间存在一个真实的
 * 极小值。这是两种效应此消彼长的直接结果，不是数值伪影。
 *
 * MECO 前二级 + 整流罩/载荷仍压在一级上（UPPER_STAGE_ATTACHED_PHASES），必须叠加
 * 其质量与几何，否则少算 126,500 kg（占起飞总质量 22.5%），加速度偏大约 29%，
 * 整条上升弹道跑偏——这正是本函数曾经的契约缺陷。二级几何按均质实心圆柱处理，
 * 堆叠在一级顶部（UPPER_STAGE_SPAN、UPPER_STAGE_COM_OWN），共用一级直径（没有
 * 整流罩单独的几何数据）。SEPARATION 及以后二级已分离，不再叠加。
 *
 * ⚠️ 参数表（一级干重 25,600 + 一级满推进剂 411,000 + 二级/载荷 126,500）相加得
 * 起飞总质量 563,100 kg，起飞推重比（9 台海平面推力 / 起飞重量）实算约 1.377；
 * 而 docs/01-falcon9-parameters.md 记录的官方起飞质量是 549,054 kg（差 2.5%），
 * 官方推重比说法为 1.41。这是因为参数表各分项本身都标注为 [估算] 级，各自独立
 * 取值、并不保证相加后对上官方总量——以参数表为准保持内部自洽，不要为了凑官方
 * 总质量去反向调整参数表里的分项数值。验收时起飞推重比取 1.3~1.5 区间。
 */
export function massProperties(mProp: number, config: SimConfig, phase: Phase): MassProperties {
  const spec = vehicleSpec(config.vehicle)
  const { length, diameter, propellantMass: propellantMassFull } = spec
  const dryMass = config.dryMass
  const radius = diameter / 2
  const tankLength = length * spec.tank.lengthRatio
  const upperStageSpan = upperStageSpanOf(spec)
  // 二级堆叠段自身质心，距箭底 (m)：段起点 + 半跨
  const upperStageComOwn = length + upperStageSpan / 2

  const propMass = clamp(mProp, 0, propellantMassFull)
  const fillFraction = propellantMassFull > 0 ? propMass / propellantMassFull : 0
  const propHeight = fillFraction * tankLength

  const upperStageMass = UPPER_STAGE_ATTACHED_PHASES.has(phase) ? upperStageMassOf(spec, config) : 0

  const totalMass = dryMass + propMass + upperStageMass
  const dryComOwn = length / 2
  const propComOwn = spec.tank.bottomOffset + propHeight / 2
  const comOffset =
    totalMass > 0
      ? (dryMass * dryComOwn + propMass * propComOwn + upperStageMass * upperStageComOwn) / totalMass
      : 0

  // 薄壁圆柱壳（一级干重）：绕自身轴 I = M·R²，绕过质心横轴 I = M·(R²/2 + L²/12)
  const dryAxis = dryMass * radius * radius
  const dryTransverseOwn = dryMass * (radius * radius / 2 + (length * length) / 12)
  const dryTransverse = dryTransverseOwn + dryMass * (dryComOwn - comOffset) ** 2

  // 实心圆柱（一级推进剂，充满截面）：绕自身轴 I = ½MR²，绕过质心横轴 I = M·(3R²+h²)/12
  const propAxis = 0.5 * propMass * radius * radius
  const propTransverseOwn = propMass > 0 ? (propMass * (3 * radius * radius + propHeight * propHeight)) / 12 : 0
  const propTransverse = propTransverseOwn + propMass * (propComOwn - comOffset) ** 2

  // 实心圆柱（二级 + 整流罩/载荷，均质近似）：公式同上，跨度取 UPPER_STAGE_SPAN
  const upperAxis = 0.5 * upperStageMass * radius * radius
  const upperTransverseOwn =
    upperStageMass > 0 ? (upperStageMass * (3 * radius * radius + upperStageSpan * upperStageSpan)) / 12 : 0
  const upperTransverse = upperTransverseOwn + upperStageMass * (upperStageComOwn - comOffset) ** 2

  return {
    mass: totalMass,
    comOffset,
    inertia: {
      x: dryAxis + propAxis + upperAxis,
      y: dryTransverse + propTransverse + upperTransverse,
      z: dryTransverse + propTransverse + upperTransverse,
    },
  }
}

/** 站点无关的当地 East/North/Up 基向量（在 ECI 系下），用于风场与姿态角提取。 */
function localEnuBasis(rEci: Vec3): { east: Vec3; north: Vec3; up: Vec3 } {
  const up = localUp(rEci)
  // East = normalize(Ẑ × up)：与 frames.ts 内部的站点基向量构造在方向上完全等价
  // （见该文件 siteEcefBasis 推导），差别只在于这里以箭体当前位置为原点，而非
  // 固定站点——风场与姿态角都需要"箭体所在处"的当地水平面，不是某个远处站点的。
  const east = V.normalize(V.cross({ x: 0, y: 0, z: 1 }, up))
  const north = V.cross(up, east)
  return { east, north, up }
}

/** 风矢量（ENU）转换到 ECI 系，转换基准取箭体当前位置的当地水平面。 */
export function windEciAt(rEci: Vec3, altitude: number, config: SimConfig): Vec3 {
  const wind = windAt(altitude, config)
  if (wind.x === 0 && wind.y === 0 && wind.z === 0) return V.zero()
  const { east, north, up } = localEnuBasis(rEci)
  return V.add(V.add(V.scale(east, wind.x), V.scale(north, wind.y)), V.scale(up, wind.z))
}

/** TVC 摆角对应的推力方向（BODY 系）：先绕 Y 轴摆俯仰，再绕 Z 轴摆偏航。 */
function tvcThrustDirection(gimbalPitch: number, gimbalYaw: number): Vec3 {
  const pitchQ = Q.fromAxisAngle({ x: 0, y: 1, z: 0 }, gimbalPitch)
  const yawQ = Q.fromAxisAngle({ x: 0, y: 0, z: 1 }, gimbalYaw)
  return Q.rotate(Q.multiply(yawQ, pitchQ), X_AXIS)
}

/** 推力（BODY 系），推进剂耗尽或未点火时恒为零矢量。 */
export function computeThrust(
  state: VehicleState,
  actuator: ActuatorState,
  config: SimConfig,
  ambientPressure: number,
): { forceBody: Vec3; magnitude: number } {
  if (state.mProp <= 0 || actuator.enginesFiring <= 0 || actuator.throttleActual <= 0) {
    return { forceBody: V.zero(), magnitude: 0 }
  }
  const spec = vehicleSpec(config.vehicle)
  const perEngineThrust = engineThrust(spec, ambientPressure, config.thrustScale)
  const magnitude = perEngineThrust * actuator.enginesFiring * actuator.throttleActual
  const dirBody = tvcThrustDirection(actuator.gimbalPitch, actuator.gimbalYaw)
  const gimballed = activeGimballedCount(spec, actuator.enginesFiring)
  if (gimballed === actuator.enginesFiring) return { forceBody: V.scale(dirBody, magnitude), magnitude }
  // 只有可摆动的点火喷口随 TVC 偏转，固定机沿箭体轴线提供推力。
  const gimballedThrust = perEngineThrust * gimballed * actuator.throttleActual
  const forceBody = V.add(V.scale(dirBody, gimballedThrust), V.scale(X_AXIS, magnitude - gimballedThrust))
  return { forceBody, magnitude }
}

/**
 * 合力合力矩与推进剂消耗率的共用计算核心。
 * computeForceMoment、deriveState、makeDerivativeFn 都需要大气/质量特性/推力
 * 这些中间量，合并成一次计算避免重复求值，也保证三者口径完全一致。
 *
 * 额外返回 nonGravityForce（推力 + 气动力，ECI 系，不含重力）——这正是
 * 加速度计能感受到的比力，deriveState 的 axialAccel 靠它投影到箭轴得到。
 */
function stateDynamics(state: VehicleState, actuator: ActuatorState, config: SimConfig) {
  const spec = vehicleSpec(config.vehicle)
  const altitude = altitudeOf(state.r)
  const atmosphere = atmosphereAt(altitude, config.atmosphereDensityScale ?? 1)
  const massProps = massProperties(state.mProp, config, state.phase)

  const gravityForce = V.scale(gravityAcceleration(state.r, config.j2Enabled), massProps.mass)

  const thrust = computeThrust(state, actuator, config, atmosphere.pressure)
  const thrustForceEci = Q.rotate(state.q, thrust.forceBody)
  // 万向节力臂沿箭体纵轴，r × F 结构上不可能产生滚转分量（docs/03 第 7 节）。
  //
  // 力臂从质心指向箭底万向节，即 r = (−comOffset, 0, 0)，展开 τ = r × F：
  //   τ_x = r_y·F_z − r_z·F_y = 0
  //   τ_y = r_z·F_x − r_x·F_z = +comOffset·F_z
  //   τ_z = r_x·F_y − r_y·F_x = −comOffset·F_y
  // 物理核对：箭体竖直、推力偏向 BODY +Z → 箭底被推向 +Z → 箭头往 −Z 倒 →
  // 绕 +Y 轴转，τ_y > 0，与 +comOffset·F_z 一致。
  const tvcMoment: Vec3 = {
    x: 0,
    y: massProps.comOffset * thrust.forceBody.z,
    z: -massProps.comOffset * thrust.forceBody.y,
  }

  const windEci = windEciAt(state.r, altitude, config)
  const vAir = airRelativeVelocity(state.r, state.v, windEci)
  const aero = aerodynamics({
    spec,
    rEci: state.r,
    vAir,
    q: state.q,
    atmosphere,
    gridfinDeflections: actuator.gridfinActual,
    flapActual: actuator.flapActual,
    gridfinDeployRatio: actuator.gridfinDeployRatio,
    legDeployRatio: actuator.legDeployRatio,
    dragBrakeDeploy: actuator.dragBrakeDeploy,
    massProps,
  })

  const nonGravityForce = V.add(thrustForceEci, aero.force)
  const force = V.add(gravityForce, nonGravityForce)
  const moment = V.add(V.add(tvcMoment, actuator.rcsTorque), aero.moment)

  const dmProp = thrust.magnitude > 0 ? -massFlowRate(thrust.magnitude, engineIsp(spec, atmosphere.pressure)) : 0
  const dmRcs = -rcsMassFlowRate(spec, actuator.rcsTorque)

  return {
    forceMoment: { force, moment } as ForceMoment,
    dmProp,
    dmRcs,
    nonGravityForce,
    vAir,
    altitude,
    atmosphere,
    massProps,
    aero,
  }
}

/**
 * 合力与合力矩。
 * 力在 ECI 系（推力 + 重力 + 气动），力矩在 BODY 系（TVC + 栅格翼 + RCS + 气动）。
 */
export function computeForceMoment(
  state: VehicleState,
  actuator: ActuatorState,
  config: SimConfig,
): ForceMoment {
  return stateDynamics(state, actuator, config).forceMoment
}

/**
 * 由状态向量计算全部派生量。
 * 制导与 UI 都消费这里的结果，避免各自重复推导导致口径不一致。
 *
 * axialAccel 是加速度计读数口径：箭体纵轴上的非引力比力（推力 + 气动力，
 * 不含重力——重力不作用在结构上，加速度计感受不到）除以质量、再除以 G0。
 * 发射台静止未点火时应约为 0；满推起飞时应接近当前推重比。
 * guidance/ascent.ts 的 Max-Q 预报器按"总轴向过载"读取这个字段，
 * 因此必须含推力分量，不能只是气动轴向近似。
 */
export function deriveState(
  state: VehicleState,
  actuator: ActuatorState,
  config: SimConfig,
  targetSite: GeodeticSite,
): DerivedState {
  const { altitude, atmosphere, massProps, aero, nonGravityForce, vAir } = stateDynamics(state, actuator, config)

  const groundVelocityEci = airRelativeVelocity(state.r, state.v, V.zero())
  const up = localUp(state.r)
  const xAxisEci = Q.rotate(state.q, X_AXIS)

  // downrange 的语义是"距发射场"，与 targetSite（RTLS/ASDS 目标点）是两个不同的站点。
  const downrange = groundRange(state.r, siteEciPosition(launchSiteFor(config), state.t))
  const speed = V.length(state.v)
  const groundSpeed = V.length(groundVelocityEci)
  const verticalSpeed = V.dot(groundVelocityEci, up)
  const axialAccel = V.dot(nonGravityForce, xAxisEci) / massProps.mass / G0

  const { east, north } = localEnuBasis(state.r)

  const pitch = Math.asin(clamp(V.dot(xAxisEci, up), -1, 1))
  const horizontal = V.rejectFrom(xAxisEci, up)
  const yaw = Math.atan2(V.dot(horizontal, east), V.dot(horizontal, north))

  // roll 参考方向取"当地垂直投影到与箭轴垂直的平面"；箭体接近竖直时该投影退化，
  // 改用正北方向兜底（发射台上竖直姿态正是这种退化情形）。
  const bodyZEci = Q.rotate(state.q, { x: 0, y: 0, z: 1 })
  const axisNearlyVertical = Math.abs(V.dot(up, xAxisEci)) > 0.999
  const rollReference = V.normalize(V.rejectFrom(axisNearlyVertical ? north : up, xAxisEci))
  const bodyZProjected = V.normalize(V.rejectFrom(bodyZEci, xAxisEci))
  const roll = Math.atan2(
    V.dot(xAxisEci, V.cross(rollReference, bodyZProjected)),
    V.dot(rollReference, bodyZProjected),
  )

  const enuPosition = eciToEnu(state.r, targetSite, state.t)
  // 触地判据（stateMachine.evaluateTouchdown）用 enuVelocity 的水平分量判断是否
  // 静止，必须先扣除地球自转牵连，否则落地静止的箭体也会读出数百 m/s 的假速度。
  const enuVelocity = eciVectorToEnu(groundVelocityEci, targetSite, state.t)

  return {
    ...(config.vehicle === 'STARSHIP' && actuator.flapActual ? { flapAngles: [...actuator.flapActual] as [number, number, number, number] } : {}),
    ...(config.vehicle === 'STARSHIP' ? {
      heatFlux: stagnationHeatFlux(atmosphere.density, V.length(vAir)),
      heatLoad: 0,
      gLoad: V.length(nonGravityForce) / massProps.mass / G0,
    } : {}),
    altitude,
    terminalHeight: config.recoveryMode === 'NET_CATCH'
      ? altitude - surfaceElevationOf(targetSite) - (NET_GANTRY.netPlaneHeight - vehicleSpec(config.vehicle).hooks!.height)
      : altitude - surfaceElevationOf(targetSite),
    downrange,
    speed,
    groundSpeed,
    verticalSpeed,
    mach: aero.mach,
    dynamicPressure: aero.dynamicPressure,
    axialAccel,
    aoa: aero.aoa,
    ...(aero.bodyAirflow ? { bodyAirflow: aero.bodyAirflow, beta: aero.beta, windwardSign: aero.windwardSign } : {}),
    mass: massProps.mass,
    airDensity: atmosphere.density,
    pitch,
    yaw,
    roll,
    enuPosition,
    enuVelocity,
    localEnuFrame: {
      nose: { x: V.dot(xAxisEci, east), y: V.dot(xAxisEci, north), z: V.dot(xAxisEci, up) },
      belly: { x: V.dot(bodyZEci, east), y: V.dot(bodyZEci, north), z: V.dot(bodyZEci, up) },
      up: { x: 0, y: 0, z: 1 },
    },
    targetEnuFrame: {
      nose: eciVectorToEnu(xAxisEci, targetSite, state.t),
      belly: eciVectorToEnu(bodyZEci, targetSite, state.t),
      up: eciVectorToEnu(up, targetSite, state.t),
    },
    // 直接复用 stateDynamics 已算好的质量特性，不重算——重算会与力矩计算用的
    // massProps 口径不一致，这正是 comOffset/inertia 曾经缺失时的债务成因。
    comOffset: massProps.comOffset,
    inertia: massProps.inertia,
  }
}

/**
 * 构造供积分器使用的导数函数。
 *
 * 执行机构状态在一个积分步内视为常量——控制频率 100 Hz 高于物理步长 200 Hz 的
 * 一半，这个近似带来的误差远小于气动模型本身的不确定度。
 */
export function makeDerivativeFn(actuator: ActuatorState, config: SimConfig): DerivativeFn {
  return (state: VehicleState) => {
    const { forceMoment, dmProp, dmRcs, massProps } = stateDynamics(state, actuator, config)

    const dr = state.v
    const dv = V.scale(forceMoment.force, 1 / massProps.mass)
    const dq = Q.derivative(state.q, state.w)

    // ω̇ = I⁻¹(τ − ω × Iω)，惯量取对角近似（主轴系），故除法按分量进行。
    const iOmega = V.mulComponents(massProps.inertia, state.w)
    const gyroTerm = V.cross(state.w, iOmega)
    const dw = V.divComponents(V.sub(forceMoment.moment, gyroTerm), massProps.inertia)

    return { dr, dv, dq, dw, dmProp, dmRcs }
  }
}

/** 构造发射台上的初始状态：静止、竖直、满推进剂。 */
export function createInitialState(config: SimConfig): VehicleState {
  const spec = vehicleSpec(config.vehicle)
  if (config.vehicle === 'STARSHIP') {
    if (config.recoveryMode !== 'TOWER_CATCH' || !config.entryInterface) throw new Error('飞船需要塔臂捕获任务与 EI 初态')
    const mProp = config.initialPropellantMass ?? spec.propellantMass
    if (!Number.isFinite(mProp) || mProp < 0 || mProp > spec.propellantMass) {
      throw new Error(`飞船初始推进剂必须为 0～${spec.propellantMass} kg`)
    }
    const ei = config.entryInterface
    const site = { name: '再入界面', latitude: ei.latitude, longitude: ei.longitude, elevation: ei.altitude }
    const r = siteEciPosition(site, 0)
    const direction = (elevation: number) => enuVectorToEci({
      x: Math.cos(elevation) * Math.sin(ei.heading),
      y: Math.cos(elevation) * Math.cos(ei.heading),
      z: Math.sin(elevation),
    }, site, 0)
    const v = V.scale(direction(ei.flightPathAngle), ei.speed)
    // 速度和航迹角属于惯性系；攻角与迎风面按扣除大气自转后的来流定义。
    const airflow = V.normalize(airRelativeVelocity(r, v, V.zero()))
    const liftUp = V.normalize(V.rejectFrom(localUp(r), airflow))
    const axis = V.add(V.scale(airflow, Math.cos(ei.angleOfAttack)), V.scale(liftUp, Math.sin(ei.angleOfAttack)))
    const windward = V.normalize(V.rejectFrom(airflow, axis))
    const aligned = Q.fromVectors(X_AXIS, axis)
    const z = Q.rotate(aligned, { x: 0, y: 0, z: 1 })
    const roll = Math.atan2(V.dot(axis, V.cross(z, windward)), V.dot(z, windward))
    const q = Q.multiply(Q.fromAxisAngle(axis, roll), aligned)
    return { t: 0, r, v, q, w: V.zero(), mProp, mRcs: spec.rcs.propellantMass, phase: 'HYPERSONIC_ENTRY' }
  }
  const site = launchSiteFor(config)
  const t = 0
  const r = siteEciPosition(site, t)
  // "静止"是相对地面——ECI 系下仍有地球自转带来的牵连速度。
  const v = siteEciVelocity(site, t)
  const q = Q.fromVectors(X_AXIS, localUp(r))

  return {
    t,
    r,
    v,
    q,
    w: V.zero(),
    mProp: spec.propellantMass,
    mRcs: spec.rcs.propellantMass,
    phase: 'PRELAUNCH',
  }
}
