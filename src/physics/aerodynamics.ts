/**
 * 气动力与气动力矩。
 *
 * 气动系数来自 vehicle/falcon9.ts（细长圆柱体经验曲线，标记为工程近似）。
 * 力矩由压心与质心的力臂产生——跨音速时压心前移约 8% 箭长，静稳定裕度剧变，
 * 这是姿态环增益必须按动压调度的物理来源。
 *
 * ⚠️ 本文件是阶段 0 锁定的签名骨架，函数体由阶段 1A 填充。
 *    实现时只删除 `void` 行与 `throw`，不要改动签名。
 */

import type { Vec3, Quat, AtmosphereState, MassProperties } from '@/types'
import { V, Q } from '@/core/math'
import { FALCON9, dragCoefficient, centerOfPressureRatio, normalForceCoefficient } from '@/vehicle/falcon9'
import { atmosphereAt } from './atmosphere'

export interface AeroInput {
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
  /** 当前质量特性，力矩计算需要质心位置 */
  massProps: MassProperties
}

export interface AeroResult {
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

/** 箭体 +X 轴，即箭体纵轴在 BODY 系下的固定表示。 */
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 }

/** 完整的气动力与力矩计算。 */
export function aerodynamics(input: AeroInput): AeroResult {
  // rEci 在完整气动模型里未使用——密度/声速已经通过 atmosphere 传入，
  // 位置只在气动之外的重力等模块里需要，这里保留字段只为满足 AeroInput 的通用契约。
  const { vAir, q, atmosphere, gridfinDeflections, gridfinDeployRatio, legDeployRatio, massProps } = input

  const speed = V.length(vAir)
  const mach = atmosphere.speedOfSound > 0 ? speed / atmosphere.speedOfSound : 0
  const dynamicPressure = 0.5 * atmosphere.density * speed * speed

  // 转到 BODY 系计算攻角与力的分解，比在 ECI 系里维护箭体轴指向更直接。
  const vAirBody = Q.rotateInverse(q, vAir)

  // 攻角定义为箭体纵轴（一条线，不分箭头/箭尾）与气流的夹角，折入 [0, π/2]：
  // 上升段箭头迎风、再入/着陆段箭尾迎风，两种姿态下都应得到同一套小攻角物理，
  // 且 normalForceCoefficient 的细长体近似公式本身只在 [0, π/2] 内有意义。
  const rawAngle = V.angleBetween(X_AXIS, vAirBody)
  const aoa = rawAngle <= Math.PI / 2 ? rawAngle : Math.PI - rawAngle

  const refArea = FALCON9.stage1.refArea
  const legDrag = legDeployRatio * FALCON9.landingLegs.extraDragCoefficient
  const cdTotal = dragCoefficient(mach) + legDrag
  const cn = normalForceCoefficient(aoa)

  // 轴向力沿箭体轴，方向与轴向相对气流分量相反（阻碍箭体沿轴向的运动，
  // 无论箭头还是箭尾在前）。
  const axialSign = vAirBody.x >= 0 ? 1 : -1
  const axialForceBody = V.scale(X_AXIS, -axialSign * cdTotal * dynamicPressure * refArea)

  // 法向力**反抗**横流（气流垂直于箭体轴的速度分量），与上面的轴向力同理——
  // 气动力恒为阻碍相对运动的力，绝不能与横流同向：同向意味着对侧滑做正功、
  // 凭空注入能量，且会把力矩符号整体翻转，使静稳定性反号。
  //
  // 力矩方向只取决于横流方向与力臂符号，与气流从箭头还是箭尾来无关；但"哪个
  // 方向算恢复"随姿态而反：压心在质心之后（cp − com > 0）时，箭尾朝前是恢复
  // 力矩、箭头朝前是发散力矩。这正是猎鹰 9 号必须箭尾朝前再入、而上升段只能
  // 靠 TVC 稳定的物理原因，见 aerodynamics.test.ts 的静稳定性用例组。
  const crossflowBody: Vec3 = { x: 0, y: vAirBody.y, z: vAirBody.z }
  const crossflowDir = V.normalize(crossflowBody)
  const normalForceBody = V.scale(crossflowDir, -cn * dynamicPressure * refArea)

  const forceBody = V.add(axialForceBody, normalForceBody)
  const force = Q.rotate(q, forceBody)

  // 压心、质心均以"距箭底"表示，沿 +X（箭底→箭头）方向。力臂只在此轴上有分量，
  // 意味着压心视为恰好位于纵轴上——轴向力与力臂共线，对质心不产生力矩，
  // 只有法向力分量参与力矩计算。
  const cpOffset = centerOfPressureRatio(mach) * FALCON9.stage1.length
  const leverArm: Vec3 = { x: cpOffset - massProps.comOffset, y: 0, z: 0 }
  let moment = V.cross(leverArm, normalForceBody)

  if (gridfinDeployRatio > 0) {
    const [d1, d2, d3, d4] = gridfinDeflections
    const dPitch = (d1 - d3) / 2
    const dYaw = (d2 - d4) / 2
    const dRoll = (d1 + d2 + d3 + d4) / 4
    // docs/03 第 4.2 节的反解关系式，量级近似：单位偏角的力矩取
    // q̄·S·Cl_α·armFromCoM，四片按差动/同向组合分别产生俯仰/偏航/滚转力矩。
    // 按 gridfinDeployRatio 线性折减：未完全展开的栅格翼气动有效面积不足，
    // 力矩贡献连续过渡，而非展开/未展开的布尔跳变。
    const k =
      dynamicPressure * FALCON9.gridFin.area * FALCON9.gridFin.liftSlope * FALCON9.gridFin.armFromCoM * gridfinDeployRatio
    moment = V.add(moment, { x: k * dRoll, y: k * dPitch, z: k * dYaw })
  }

  return { force, moment, aoa, mach, dynamicPressure }
}

/**
 * 一维阻力加速度大小 (m/s²)，恒为正，方向与速度相反。
 *
 * 供制导层的快速预报器使用（EnvironmentModel.dragAcceleration）——
 * suicide burn 点火判据与落点预报每周期要跑数百步积分，用不起完整的
 * 姿态相关气动计算，这里按零攻角的纯轴向阻力估算。
 */
export function dragAcceleration(altitude: number, speed: number, mass: number): number {
  if (mass <= 0 || speed <= 0) return 0
  const atmosphere = atmosphereAt(altitude)
  const mach = atmosphere.speedOfSound > 0 ? speed / atmosphere.speedOfSound : 0
  const dynamicPressure = 0.5 * atmosphere.density * speed * speed
  const dragForce = dragCoefficient(mach) * dynamicPressure * FALCON9.stage1.refArea
  return dragForce / mass
}
