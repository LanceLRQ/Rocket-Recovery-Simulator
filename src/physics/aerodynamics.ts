/**
 * 气动力与气动力矩。
 *
 * 气动系数表在各箭型参数里（猎鹰 9 号见 vehicle/falcon9.ts，细长圆柱体经验曲线，标记为工程近似）。
 * 力矩由压心与质心的力臂产生——跨音速时压心前移约 8% 箭长，静稳定裕度剧变，
 * 这是姿态环增益必须按动压调度的物理来源。
 *
 * 攻角、法向力、压心力臂与栅格翼力矩的换算都在 `vehicle/aeroModel.ts`：
 * 控制分配与制导层的配平前馈要用同一套模型，而 docs/04 §8 禁止它们依赖 physics。
 * 本文件只负责把这些分量组装成完整的力与力矩。
 */

import type { Quat, AtmosphereState, MassProperties, Vec3 } from '@/types'
import { V, Q } from '@/core/math'
import { dragCoefficient, type VehicleSpec } from '@/vehicle/spec'
import {
  starshipAero,
  starshipAirAngles,
  X_AXIS,
  aeroLeverArm,
  angleOfAttackFromBodyAirflow,
  gridfinMoment,
  normalForceBody,
} from '@/vehicle/aeroModel'
import { atmosphereAt } from './atmosphere'

export interface AeroInput {
  /** 箭型：参考面积、气动系数表、栅格翼与着陆腿参数 */
  spec: VehicleSpec
  /** ECI 位置 (m) */
  rEci: Vec3
  /** 相对大气的速度 (m/s，ECI 系)，已扣除自转牵连与风 */
  vAir: Vec3
  /** 姿态四元数 BODY → ECI */
  q: Quat
  /** 当前大气状态 */
  atmosphere: AtmosphereState
  /** 4 片栅格翼实际偏角 (rad) */
  gridfinDeflections: [number, number, number, number]
  /** 栅格翼展开比例 [0,1]。控制力矩按此比例连续缩放，未展开完成时气动能力按比例折减 */
  gridfinDeployRatio: number
  /** 着陆腿展开比例 [0,1]，影响阻力系数 */
  legDeployRatio: number
  dragBrakeDeploy?: number
  /** 飞船四片襟翼实际角度 */
  flapActual?: [number, number, number, number]
  /** 当前质量特性，力矩计算需要质心位置 */
  massProps: MassProperties
}

export interface AeroResult {
  /** 飞船 BODY 来流与不折叠攻角的附加信息 */
  bodyAirflow?: Vec3
  beta?: number
  windwardSign?: number
  /** 气动合力 (N，ECI 系) */
  force: Vec3
  /** 气动合力矩 (N·m，BODY 系)，含箭体压心力矩与栅格翼控制力矩 */
  moment: Vec3
  /** 攻角 (rad) */
  aoa: number
  /** 马赫数 */
  mach: number
  /** 动压 (Pa) */
  dynamicPressure: number
}

/** 完整的气动力与力矩计算。 */
export function aerodynamics(input: AeroInput): AeroResult {
  // rEci 在完整气动模型里未使用——密度/声速已经通过 atmosphere 传入，
  // 位置只在气动之外的重力等模块里需要，这里保留字段只为满足 AeroInput 的通用契约。
  const { spec, vAir, q, atmosphere, gridfinDeflections, gridfinDeployRatio, legDeployRatio, massProps } = input

  const speed = V.length(vAir)
  const mach = atmosphere.speedOfSound > 0 ? speed / atmosphere.speedOfSound : 0
  const dynamicPressure = 0.5 * atmosphere.density * speed * speed

  // 转到 BODY 系计算攻角与力的分解，比在 ECI 系里维护箭体轴指向更直接。
  const vAirBody = Q.rotateInverse(q, vAir)

  const aoa = angleOfAttackFromBodyAirflow(vAirBody)

  if (spec.flaps) {
    const result = starshipAero(spec, vAirBody, mach, dynamicPressure, massProps.comOffset,
      input.flapActual ?? [0, 0, 0, 0])
    return { force: Q.rotate(q, result.forceBody), moment: result.moment, mach, dynamicPressure,
      bodyAirflow: vAirBody, ...starshipAirAngles(vAirBody) }
  }

  const legDrag = legDeployRatio * spec.landingLegs.extraDragCoefficient
  let cdTotal = dragCoefficient(spec, mach) + legDrag
  if (spec.dragBrakes) cdTotal += spec.dragBrakes.extraDragCoefficient * (input.dragBrakeDeploy ?? 0)

  // 轴向力沿箭体轴，方向与轴向相对气流分量相反（阻碍箭体沿轴向的运动，
  // 无论箭头还是箭尾在前）。
  const axialSign = vAirBody.x >= 0 ? 1 : -1
  const axialForceBody = V.scale(X_AXIS, -axialSign * cdTotal * dynamicPressure * spec.refArea)

  const normalForce = normalForceBody(spec, vAirBody, dynamicPressure, mach)
  const forceBody = V.add(axialForceBody, normalForce)
  let force = Q.rotate(q, forceBody)
  const finDrag = gridfinDragArea(spec) * gridfinDeployRatio * dynamicPressure
  if (finDrag > 0 && speed > 1e-9) force = V.add(force, V.scale(vAir, -finDrag / speed))

  let moment = V.cross(aeroLeverArm(spec, mach, massProps.comOffset), normalForce)
  if (gridfinDeployRatio > 0) {
    const finMoment = gridfinMoment(spec, gridfinDeflections, dynamicPressure, gridfinDeployRatio)
    moment = V.add(moment, finMoment)
    if (spec.id === 'NEW_SHEPARD') {
      // 尾翼位于质心下方，r = (-arm, 0, 0)，偏转同时产生横向力和控制力矩。
      const arm = spec.gridFin.armFromCoM
      force = V.add(force, Q.rotate(q, V.create(0, -finMoment.z / arm, finMoment.y / arm)))
    }
  }

  return { force, moment, aoa, mach, dynamicPressure }
}

/**
 * 展开后栅格翼的阻力面积 (m²)：片数 × 单片面积 × 单片阻力系数。阻力沿来流方向，
 * 不随攻角分解到箭体轴上（见 `GridFinSpec.dragCoefficient`）。猎鹰 9 号为 0。
 */
function gridfinDragArea(spec: VehicleSpec): number {
  const { dragCoefficient: cd, count, area } = spec.gridFin
  return cd === undefined ? 0 : cd * count * area
}

/**
 * 一维阻力加速度大小 (m/s²)，恒为正，方向与速度相反。
 *
 * 供制导层的快速预报器使用（EnvironmentModel.dragAcceleration）——
 * suicide burn 点火判据与落点预报每周期要跑数百步积分，用不起完整的
 * 姿态相关气动计算，这里按零攻角的纯轴向阻力估算。
 */
export function dragAcceleration(
  spec: VehicleSpec,
  altitude: number,
  speed: number,
  mass: number,
  densityScale = 1,
  precomputedAtmosphere?: AtmosphereState,
  dragBrakeDeploy = 0,
): number {
  if (mass <= 0 || speed <= 0) return 0
  const atmosphere = precomputedAtmosphere ?? atmosphereAt(altitude, densityScale)
  const mach = atmosphere.speedOfSound > 0 ? speed / atmosphere.speedOfSound : 0
  const dynamicPressure = 0.5 * atmosphere.density * speed * speed
  let cd = dragCoefficient(spec, mach)
  if (spec.dragBrakes) cd += spec.dragBrakes.extraDragCoefficient * dragBrakeDeploy
  const dragForce = cd * dynamicPressure * spec.refArea
  // 制导层的预报只用于分离之后，按栅格翼已展开算
  const finDragArea = gridfinDragArea(spec)
  if (finDragArea > 0) return (dragForce + finDragArea * dynamicPressure) / mass
  return dragForce / mass
}
