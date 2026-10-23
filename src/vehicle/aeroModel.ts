/**
 * 载具气动模型：攻角、法向力、压心力矩与栅格翼控制力矩的**唯一**实现。
 *
 * 为什么住在 vehicle/ 而不是 physics/：这三层都要用同一套换算——
 *
 * - `physics/aerodynamics.ts` 正向算力与力矩；
 * - `control/allocation.ts` 反解姿态闭环需要的栅格翼偏角；
 * - `guidance/aeroDescent.ts` 反解配平前馈的偏角。
 *
 * 而 docs/04 §8 的依赖矩阵禁止 guidance/control 依赖 physics。气动系数
 * （`normalForceCoefficient` / `centerOfPressureRatio`）本就在 vehicle 层，
 * 把由它们导出的力矩模型放在同一层，三方都能合法引用。
 *
 * ⚠️ **同一个物理问题只能有一处答案。** 控制分配曾经自己写过一份
 * "单轴力臂力 = 2·q̄·S·Cl_α·arm"，比 physics 的正向模型大一倍——分配层以为
 * 自己给出了 16000 N·m，箭体实际只收到 8000 N·m，且传给 RCS 的残差按虚高值
 * 扣减，后级跟着少补（docs/06 D10）。新增调用方一律走本文件，不要再抄系数。
 */

import type { Vec3 } from '@/types'
import { V, Q, clamp, smoothstep } from '@/core/math'
import { centerOfPressureRatio, normalForceCoefficient, type VehicleSpec } from './spec'

/** 箭体 +X 轴，即箭体纵轴在 BODY 系下的固定表示。 */
export const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 }

/**
 * 攻角 (rad)：箭体纵轴（一条线，不分箭头/箭尾）与气流的夹角，折入 [0, π/2]。
 *
 * 上升段箭头迎风、再入/着陆段箭尾迎风，两种姿态下都应得到同一套小攻角物理，
 * 且 normalForceCoefficient 的细长体近似公式本身只在 [0, π/2] 内有意义。
 */
export function angleOfAttackFromBodyAirflow(vAirBody: Vec3): number {
  const rawAngle = V.angleBetween(X_AXIS, vAirBody)
  return rawAngle <= Math.PI / 2 ? rawAngle : Math.PI - rawAngle
}

/**
 * 法向力 (N，BODY 系)：**反抗**横流（气流垂直于箭体轴的速度分量），
 * 大小为 CN(α)·q̄·S_ref。
 *
 * 与横流同向意味着对侧滑做正功、凭空注入能量，且会把力矩符号整体翻转，
 * 使静稳定性反号——气动力恒为阻碍相对运动的力。
 */
export function normalForceBody(spec: VehicleSpec, vAirBody: Vec3, dynamicPressure: number): Vec3 {
  const cn = normalForceCoefficient(angleOfAttackFromBodyAirflow(vAirBody))
  const crossflowDir = V.normalize({ x: 0, y: vAirBody.y, z: vAirBody.z })
  return V.scale(crossflowDir, -cn * dynamicPressure * spec.refArea)
}

/**
 * 压心到质心的力臂 (m，BODY 系)。两者均以"距箭底"表示，沿 +X（箭底→箭头）。
 *
 * 力臂只在纵轴上有分量，意味着压心视为恰好位于纵轴上——轴向力与力臂共线，
 * 对质心不产生力矩，只有法向力参与力矩计算。
 */
export function aeroLeverArm(spec: VehicleSpec, mach: number, comOffset: number): Vec3 {
  return { x: centerOfPressureRatio(spec, mach) * spec.length - comOffset, y: 0, z: 0 }
}

/**
 * 箭体压心法向力对质心产生的力矩 (N·m，BODY 系)，**不含**栅格翼控制力矩。
 *
 * 力矩方向只取决于横流方向与力臂符号，与气流从箭头还是箭尾来无关；但"哪个
 * 方向算恢复"随姿态而反：压心在质心之后（cp − com > 0）时，箭尾朝前是恢复
 * 力矩、箭头朝前是发散力矩。这正是猎鹰 9 号必须箭尾朝前再入、而上升段只能
 * 靠 TVC 稳定的物理原因，见 aerodynamics.test.ts 的静稳定性用例组。
 */
export function bodyAeroMoment(
  spec: VehicleSpec,
  vAirBody: Vec3,
  mach: number,
  dynamicPressure: number,
  comOffset: number,
): Vec3 {
  return V.cross(aeroLeverArm(spec, mach, comOffset), normalForceBody(spec, vAirBody, dynamicPressure))
}

/**
 * 栅格翼单位偏角的力矩系数 k (N·m/rad)：力矩 = k · (dRoll, dPitch, dYaw)。
 *
 * docs/03 第 4.2 节的量级近似。按 deployRatio 线性折减：未完全展开的栅格翼
 * 气动有效面积不足，力矩贡献连续过渡，而非展开/未展开的布尔跳变。
 */
function gridfinMomentGain(spec: VehicleSpec, dynamicPressure: number, deployRatio: number): number {
  const { area, liftSlope, armFromCoM } = spec.gridFin
  return dynamicPressure * area * liftSlope * armFromCoM * deployRatio
}

/**
 * 4 片栅格翼偏角 → BODY 系控制力矩 (N·m)。四片按差动/同向组合分别产生
 * 滚转/俯仰/偏航力矩。
 *
 * ⚠️ 这是**唯一**的栅格翼力矩模型。控制分配（control/allocation.ts）与制导层
 * 的配平前馈都必须经由本函数及其逆函数换算，不得各自重写一份系数——两处
 * 曾经对"单轴力臂力"各写各的，控制分配比物理真值大了一倍（见 docs/06 D10）。
 */
export function gridfinMoment(
  spec: VehicleSpec,
  deflections: [number, number, number, number],
  dynamicPressure: number,
  deployRatio: number,
): Vec3 {
  const k = gridfinMomentGain(spec, dynamicPressure, deployRatio)
  const azimuths = spec.gridFin.azimuths
  if (azimuths === undefined) {
    const [d1, d2, d3, d4] = deflections
    return {
      x: k * ((d1 + d2 + d3 + d4) / 4),
      y: k * ((d1 - d3) / 2),
      z: k * ((d2 - d4) / 2),
    }
  }

  // 均布 N 片的通用形式（docs/13 §7.4）：片 i 位于方位角 φᵢ，滚转取各片平均，
  // 俯仰/偏航按 cos φᵢ / sin φᵢ 投影。代入 4 片 X 形（φ = 0°/90°/180°/270°）即退化
  // 成上面的原始公式。元组里超出片数的位置恒为 0，不参与求和。
  const n = azimuths.length
  let roll = 0
  let pitch = 0
  let yaw = 0
  for (let i = 0; i < n; i++) {
    const d = deflections[i]!
    roll += d
    pitch += Math.cos(azimuths[i]!) * d
    yaw += Math.sin(azimuths[i]!) * d
  }
  return { x: (k * roll) / n, y: (k * 2 * pitch) / n, z: (k * 2 * yaw) / n }
}

/**
 * `gridfinMoment` 的**精确逆**：解出产生指定力矩所需的 4 片偏角 (rad)。
 * 不做限幅——限幅策略（整组等比缩放 / 逐片钳位）由调用方按用途决定。
 */
export function gridfinDeflectionsForMoment(
  spec: VehicleSpec,
  momentBody: Vec3,
  dynamicPressure: number,
  deployRatio: number,
): [number, number, number, number] {
  const k = gridfinMomentGain(spec, dynamicPressure, deployRatio)
  if (k <= 1e-9) return [0, 0, 0, 0]
  const dRoll = momentBody.x / k
  const dPitch = momentBody.y / k
  const dYaw = momentBody.z / k
  const azimuths = spec.gridFin.azimuths
  if (azimuths === undefined) return [dRoll + dPitch, dRoll + dYaw, dRoll - dPitch, dRoll - dYaw]

  // 均布时 Σcos φ = Σsin φ = 0、Σcos² = Σsin² = n/2、Σcos·sin = 0，正向模型的逆就是
  // 逐片 δᵢ = dRoll + dPitch·cos φᵢ + dYaw·sin φᵢ（n ≥ 3 时满秩，三轴都可控）
  const out: [number, number, number, number] = [0, 0, 0, 0]
  for (let i = 0; i < azimuths.length; i++) {
    out[i] = dRoll + dPitch * Math.cos(azimuths[i]!) + dYaw * Math.sin(azimuths[i]!)
  }
  return out
}


/** 飞船在 XZ 平面上的不折叠攻角；z 符号区分瓦面 / 背风面。 */
export function starshipAirAngles(airflow: Vec3) {
  return {
    aoa: Math.atan2(Math.abs(airflow.z), airflow.x),
    beta: Math.atan2(airflow.y, Math.hypot(airflow.x, airflow.z)),
    windwardSign: airflow.z < 0 ? -1 : 1,
  }
}

/** Allen–Perkins 横流项，Mach 2..5 平滑接改进牛顿流 [近似]。 */
export function starshipNormalCoefficient(alpha: number, mach: number): number {
  const cdc = 1.2 + (1.84 - 1.2) * smoothstep(2, 5, mach)
  return Math.sin(2 * alpha) * Math.cos(alpha / 2) + .65 * cdc * (468 / 63.6) * Math.sin(alpha) ** 2
}

// 固定几何仅计算一次；襟翼角、来流和质心仍在每次正向求值时计算。
const STARSHIP_FLAP_GEOMETRY = Array.from({ length: 4 }, (_, i) => {
  const front = i < 2, side = i % 2 === 0 ? 1 : -1
  const x0 = front ? 43.5 : 1.5, x1 = front ? 51 : 13.5
  const radius = (x: number) => x <= 39.5 ? 4.5 : Math.max(.45, 4.5 * Math.sqrt(Math.max(0, 1 - ((x - 39.5) / 12.5) ** 2)))
  const r0 = radius(x0), r1 = radius(x1)
  const width0 = front ? 3.4 : 4.6, width1 = front ? 2 : 3.8
  const widthMean = (width0 + width1) / 2
  const t = (width0 / 2 + (width1 - width0) / 3) / widthMean
  const outward = (width0 ** 2 + width0 * width1 + width1 ** 2) / (6 * widthMean)
  return { front, side, hinge: V.normalize({ x: x1 - x0, y: -side * (r1 - r0), z: 0 }),
    rootX: (x0 + x1) / 2, rootY: -side * (r0 + r1) / 2,
    center: { x: (x1 - x0) * (t - .5), y: -side * ((r1 - r0) * (t - .5) + outward), z: 0 } }
})

// RK 子步与同一翻转预报会重复使用相同角度；仅缓存板面几何，质心和气动力仍逐次计算。
const STARSHIP_FLAP_POSES: { angle: number; normal: Vec3; center: Vec3 }[] = []

function starshipBody(spec: VehicleSpec, airflow: Vec3, mach: number, dynamicPressure: number, comOffset: number) {
  const direction = V.normalize(airflow)
  // 横流平面上的总夹角用于轴对称机身，显示攻角仍按 XZ 平面定义。
  const alpha = Math.atan2(Math.hypot(direction.y, direction.z), direction.x)
  const normal = V.scale(V.normalize({ x: 0, y: direction.y, z: direction.z }),
    -starshipNormalCoefficient(alpha, mach) * dynamicPressure * spec.refArea)
  const axial = { x: -Math.sign(direction.x) * 2 * direction.x ** 2 * dynamicPressure * spec.refArea, y: 0, z: 0 }
  const bodyForce = V.add(axial, normal)
  const bodyMoment = V.cross(aeroLeverArm(spec, mach, comOffset), normal)
  return { direction, bodyForce, bodyMoment }
}

function starshipFlap(spec: VehicleSpec, direction: Vec3, mach: number, dynamicPressure: number, comOffset: number, angle: number, i: number) {
  const { front, side, hinge, rootX, rootY, center: plateCenter } = STARSHIP_FLAP_GEOMETRY[i]!
  let pose = STARSHIP_FLAP_POSES[i]
  if (!pose || pose.angle !== angle) {
    const rotation = Q.fromAxisAngle(hinge, side * (Math.PI / 2 - clamp(angle, 0, Math.PI / 2)))
    pose = { angle, normal: Q.rotate(rotation, { x: 0, y: 0, z: 1 }), center: Q.rotate(rotation, plateCenter) }
    STARSHIP_FLAP_POSES[i] = pose
  }
  const normalPlate = pose.normal
  const center = V.add({ x: rootX - comOffset, y: rootY, z: 0 }, pose.center)
  const incidence = V.dot(direction, normalPlate)
  const hypersonic = smoothstep(2, 5, mach)
  const coefficient = (1 - hypersonic) * 1.2 * incidence + hypersonic * 2 * incidence * Math.abs(incidence)
  const area = front ? (spec.flaps?.frontArea ?? 0) : (spec.flaps?.aftArea ?? 0)
  const force = V.scale(normalPlate, -dynamicPressure * area * coefficient)
  return { force, moment: V.cross(center, force) }
}

/** 飞船机身与四片真实平板的唯一正向模型，全部力均反抗局部来流。 */
export function starshipAero(
  spec: VehicleSpec, airflow: Vec3, mach: number, dynamicPressure: number,
  comOffset: number, angles: [number, number, number, number],
) {
  const { direction, bodyForce, bodyMoment } = starshipBody(spec, airflow, mach, dynamicPressure, comOffset)
  let flapForce = V.zero()
  let flapMoment = V.zero()
  for (let i = 0; i < 4; i++) {
    const { force, moment } = starshipFlap(spec, direction, mach, dynamicPressure, comOffset, angles[i]!, i)
    flapForce = V.add(flapForce, force)
    flapMoment = V.add(flapMoment, moment)
  }
  return { forceBody: V.add(bodyForce, flapForce), moment: V.add(bodyMoment, flapMoment), bodyMoment, flapMoment, flapForce }
}

/** 对称再入配平：沿当前位置附近的最小角度改变量消除俯仰矩。仅供预测建表。 */
export function starshipSymmetricTrim(
  spec: VehicleSpec, alpha: number, mach: number, comOffset: number,
  current: [number, number, number, number],
): [number, number, number, number] {
  let front = (current[0] + current[1]) / 2, aft = (current[2] + current[3]) / 2
  const air = { x: Math.cos(alpha), y: 0, z: Math.sin(alpha) }
  const { direction, bodyMoment } = starshipBody(spec, air, mach, 1, comOffset)
  // 仅重算本次差分改变的襟翼，保持原四片力矩累加顺序。
  const pitch = (fm: number, am: number) => bodyMoment.y + ((((0 + fm) + fm) + am) + am)
  const flapPitch = (angle: number, index: number) => starshipFlap(spec, direction, mach, 1, comOffset, angle, index).moment.y
  for (let i = 0; i < 10; i++) {
    const fm = flapPitch(front, 0), am = flapPitch(aft, 2)
    const moment = pitch(fm, am)
    if (Math.abs(moment) < 1e-5) break
    const epsilon = .0001
    const df = (pitch(flapPitch(front + epsilon, 0), am) - pitch(flapPitch(front - epsilon, 0), am)) / (2 * epsilon)
    const da = (pitch(fm, flapPitch(aft + epsilon, 2)) - pitch(fm, flapPitch(aft - epsilon, 2))) / (2 * epsilon)
    const gain = df * df + da * da
    if (gain < 1e-12) break
    front = clamp(front - clamp(moment * df / gain, -.15, .15), 0, Math.PI / 2)
    aft = clamp(aft - clamp(moment * da / gain, -.15, .15), 0, Math.PI / 2)
  }
  return [front, front, aft, aft]
}
