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
import { V, clamp, smoothstep } from '@/core/math'
import { centerOfPressureRatio, normalForceCoefficient, normalForceScale, type VehicleSpec } from './spec'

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
export function normalForceBody(spec: VehicleSpec, vAirBody: Vec3, dynamicPressure: number, mach = 0): Vec3 {
  const cn = normalForceCoefficient(angleOfAttackFromBodyAirflow(vAirBody)) * normalForceScale(spec, mach)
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
  return V.cross(aeroLeverArm(spec, mach, comOffset), normalForceBody(spec, vAirBody, dynamicPressure, mach))
}

/**
 * 栅格翼单位偏角的力矩系数 k (N·m/rad)：力矩 = k · (dRoll, dPitch, dYaw)。
 *
 * docs/03 第 4.2 节的量级近似。按 deployRatio 线性折减：未完全展开的栅格翼
 * 气动有效面积不足，力矩贡献连续过渡，而非展开/未展开的布尔跳变。
 */
function gridfinMomentGain(spec: VehicleSpec, dynamicPressure: number, deployRatio: number): number {
  const { area, liftSlope, armFromCoM } = spec.gridFin
  const momentPerFin = dynamicPressure * area * liftSlope * armFromCoM * deployRatio
  // 新谢泼德的差动偏角取两片尾翼平均，两片尾翼的同向横力在下方同时贡献力矩。
  return spec.id === 'NEW_SHEPARD' ? 2 * momentPerFin : momentPerFin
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
  // Q.fromAxisAngle 会再次归一化铰轴，这一步只依赖固定几何。
  const hinge = V.normalize({ x: x1 - x0, y: -side * (r1 - r0), z: 0 })
  return { front, side, hinge: V.normalize(hinge),
    rootX: (x0 + x1) / 2, rootY: -side * (r0 + r1) / 2,
    center: { x: (x1 - x0) * (t - .5), y: -side * ((r1 - r0) * (t - .5) + outward), z: 0 } }
})

// 机身在横流方向上的有符号力。
function bodyNormal(spec: VehicleSpec, x: number, y: number, z: number, mach: number, pressure: number) {
  return -starshipNormalCoefficient(Math.atan2(Math.hypot(y, z), x), mach) * pressure * spec.refArea
}

type FlapAngles = [number, number, number, number]
type AeroMoments = { bodyMoment: Vec3; flapMoment: Vec3; moment: Vec3; flapForce: Vec3 }

function flapHalfAngle(index: number, angle: number) {
  return STARSHIP_FLAP_GEOMETRY[index]!.side * (Math.PI / 2 - clamp(angle, 0, Math.PI / 2)) * .5
}

/** 高度求解期间四片舵角固定，预计算四片板面法向 (nx, ny, nz) 写入调用方缓冲（12 槽），避免步内重复旋转与多态反优化。 */
export function prepareStarshipFlapNormals(angles: FlapAngles, out = new Float64Array(12)): Float64Array {
  for (let i = 0; i < 4; i++) {
    const { hinge } = STARSHIP_FLAP_GEOMETRY[i]!
    const half = flapHalfAngle(i, angles[i]!)
    const sin = Math.sin(half), w = Math.cos(half)
    const qx = hinge.x * sin, qy = hinge.y * sin
    const tx = 2 * qy, ty = -2 * qx
    const base = i * 3
    out[base] = tx * w
    out[base + 1] = ty * w
    out[base + 2] = 1 + (qx * ty - qy * tx)
  }
  return out
}

// 仅需配平时返回单片俯仰矩。正向模型按原顺序累加力，可选地同时累加三个力矩分量。
function starshipFlap(
  index: number, angle: number, x: number, y: number, z: number, hypersonic: number,
  pressureArea: number, comOffset: number, force?: Vec3, moment?: Vec3,
) {
  const { hinge, center, rootX, rootY } = STARSHIP_FLAP_GEOMETRY[index]!
  const half = flapHalfAngle(index, angle)
  const sin = Math.sin(half), w = Math.cos(half)
  const qx = hinge.x * sin, qy = hinge.y * sin
  // Q.rotate 的 t = 2(q × v)。板面法向初始为 +Z，板心初始在 XY 平面。
  const tx = 2 * qy, ty = -2 * qx
  const nx = tx * w, ny = ty * w, nz = 1 + (qx * ty - qy * tx)
  const incidence = x * nx + y * ny + z * nz
  const coefficient = (1 - hypersonic) * 1.2 * incidence + hypersonic * 2 * incidence * Math.abs(incidence)
  const magnitude = pressureArea * coefficient
  const fx = nx * magnitude, fy = ny * magnitude, fz = nz * magnitude
  if (force) {
    force.x += fx; force.y += fy; force.z += fz
    if (!moment) return 0
  }
  const tz = 2 * (qx * center.y - qy * center.x)
  const cx = rootX - comOffset + (center.x + qy * tz), cz = tz * w
  const pitch = cz * fx - cx * fz
  if (moment) {
    const cy = rootY + (center.y - qx * tz)
    moment.x += cy * fz - cz * fy
    moment.y += pitch
    moment.z += cx * fy - cy * fx
  }
  return pitch
}

function accumulateStarshipAero(
  spec: VehicleSpec, airX: number, airY: number, airZ: number, mach: number,
  pressure: number, comOffset: number, angles: FlapAngles, out: Vec3, moments?: AeroMoments,
) {
  const length = Math.sqrt(airX * airX + airY * airY + airZ * airZ)
  const x = length < 1e-12 ? 0 : airX / length
  const y = length < 1e-12 ? 0 : airY / length
  const z = length < 1e-12 ? 0 : airZ / length
  const crossflow = Math.sqrt(y * y + z * z)
  const normal = bodyNormal(spec, x, y, z, mach, pressure)
  const bodyY = (crossflow < 1e-12 ? 0 : y / crossflow) * normal
  const bodyZ = (crossflow < 1e-12 ? 0 : z / crossflow) * normal
  const bodyX = -Math.sign(x) * 2 * x ** 2 * pressure * spec.refArea
  const hypersonic = smoothstep(2, 5, mach)
  const front = -pressure * (spec.flaps?.frontArea ?? 0), aft = -pressure * (spec.flaps?.aftArea ?? 0)
  const flapForce = moments?.flapForce ?? out
  flapForce.x = 0; flapForce.y = 0; flapForce.z = 0
  for (let i = 0; i < 4; i++) {
    starshipFlap(i, angles[i]!, x, y, z, hypersonic, i < 2 ? front : aft, comOffset, flapForce, moments?.flapMoment)
  }
  out.x = bodyX + flapForce.x; out.y = bodyY + flapForce.y; out.z = bodyZ + flapForce.z
  if (moments) {
    const lever = centerOfPressureRatio(spec, mach) * spec.length - comOffset
    moments.bodyMoment.y = -lever * bodyZ; moments.bodyMoment.z = lever * bodyY
    moments.moment.x = moments.flapMoment.x
    moments.moment.y = moments.bodyMoment.y + moments.flapMoment.y
    moments.moment.z = moments.bodyMoment.z + moments.flapMoment.z
  }
  return out
}

/** 预测器仅取合力，写入调用方提供的矢量（单态接受舵角数组）。 */
export function starshipAeroForceBody(
  spec: VehicleSpec, airX: number, airY: number, airZ: number, mach: number,
  dynamicPressure: number, comOffset: number, angles: FlapAngles, out: Vec3,
) {
  return accumulateStarshipAero(spec, airX, airY, airZ, mach, dynamicPressure, comOffset, angles, out)
}

/** 固定舵角下复用预计算法向求合力，供翻转高度求解器单态热路径使用。 */
export function starshipAeroForceBodyPrecomputed(
  spec: VehicleSpec, airX: number, airY: number, airZ: number, mach: number,
  pressure: number, normals: Float64Array, out: Vec3,
) {
  const length = Math.sqrt(airX * airX + airY * airY + airZ * airZ)
  const x = length < 1e-12 ? 0 : airX / length
  const y = length < 1e-12 ? 0 : airY / length
  const z = length < 1e-12 ? 0 : airZ / length
  const crossflow = Math.sqrt(y * y + z * z)
  const normal = bodyNormal(spec, x, y, z, mach, pressure)
  let fx = -Math.sign(x) * 2 * x * x * pressure * spec.refArea
  let fy = (crossflow < 1e-12 ? 0 : y / crossflow) * normal
  let fz = (crossflow < 1e-12 ? 0 : z / crossflow) * normal
  const hypersonic = smoothstep(2, 5, mach)
  const front = -pressure * (spec.flaps?.frontArea ?? 0), aft = -pressure * (spec.flaps?.aftArea ?? 0)
  for (let i = 0; i < 4; i++) {
    const base = i * 3
    const nx = normals[base]!, ny = normals[base + 1]!, nz = normals[base + 2]!
    const incidence = x * nx + y * ny + z * nz
    const coefficient = (1 - hypersonic) * 1.2 * incidence + hypersonic * 2 * incidence * Math.abs(incidence)
    const magnitude = (i < 2 ? front : aft) * coefficient
    fx += nx * magnitude; fy += ny * magnitude; fz += nz * magnitude
  }
  out.x = fx; out.y = fy; out.z = fz
  return out
}

/** 飞船机身与四片真实平板的唯一正向模型，全部力均反抗局部来流。 */
export function starshipAero(
  spec: VehicleSpec, airflow: Vec3, mach: number, dynamicPressure: number,
  comOffset: number, angles: FlapAngles,
) {
  const result = { forceBody: V.zero(), moment: V.zero(), bodyMoment: V.zero(), flapMoment: V.zero(), flapForce: V.zero() }
  accumulateStarshipAero(spec, airflow.x, airflow.y, airflow.z, mach, dynamicPressure, comOffset, angles, result.forceBody, result)
  return result
}

export const STARSHIP_FLAP_FRONT_CENTER_WEIGHT = 6
export const STARSHIP_FLAP_NEUTRAL_ANGLE = Math.PI / 4

/** 规范对称配平：消除俯仰矩，同时沿零空间最小化与 allocateFlaps 同源的居中代价。 */
export function starshipSymmetricTrim(
  spec: VehicleSpec, alpha: number, mach: number, comOffset: number,
  _current?: [number, number, number, number],
): [number, number, number, number] {
  return starshipSymmetricTrimInto(spec, alpha, mach, comOffset, [0, 0, 0, 0])
}

function symmetricPitch(body: number, front: number, aft: number) {
  return body + ((((0 + front) + front) + aft) + aft)
}

// 对称纵平面 (y=0) 单片襟翼的俯仰矩与精确解析导数 d(pitch)/d(angle)，供配平迭代零分配复用。
const trimOut = { pitch: 0, dPitch: 0 }
function starshipFlapPitchAndDerivative(
  index: number, angle: number, x: number, z: number, hypersonic: number,
  pressureArea: number, comOffset: number,
) {
  const { side, hinge, center, rootX } = STARSHIP_FLAP_GEOMETRY[index]!
  const half = side * (Math.PI / 2 - clamp(angle, 0, Math.PI / 2)) * .5
  const s = Math.sin(half), w = Math.cos(half)
  const dh = -.5 * side
  const ds = w * dh, dw = -s * dh
  const qx = hinge.x * s, qy = hinge.y * s
  const dqx = hinge.x * ds, dqy = hinge.y * ds
  const tx = 2 * qy, ty = -2 * qx
  const dtx = 2 * dqy, dty = -2 * dqx
  const nx = tx * w, nz = 1 + (qx * ty - qy * tx)
  const dnx = dtx * w + tx * dw
  const dnz = dqx * ty + qx * dty - dqy * tx - qy * dtx
  const incidence = x * nx + z * nz
  const dInc = x * dnx + z * dnz
  const absInc = Math.abs(incidence)
  const coefficient = (1 - hypersonic) * 1.2 * incidence + hypersonic * 2 * incidence * absInc
  const dCoeff = ((1 - hypersonic) * 1.2 + hypersonic * 4 * absInc) * dInc
  const magnitude = pressureArea * coefficient
  const dMag = pressureArea * dCoeff
  const fx = nx * magnitude, fz = nz * magnitude
  const dfx = dnx * magnitude + nx * dMag, dfz = dnz * magnitude + nz * dMag
  const tz = 2 * (qx * center.y - qy * center.x)
  const dtz = 2 * (dqx * center.y - dqy * center.x)
  const cx = rootX - comOffset + (center.x + qy * tz), cz = tz * w
  const dcx = dqy * tz + qy * dtz, dcz = dtz * w + tz * dw
  trimOut.pitch = cz * fx - cx * fz
  trimOut.dPitch = dcz * fx + cz * dfx - dcx * fz - cx * dfz
}

function solveSymmetricTrim(
  initFront: number, initAft: number, x: number, z: number, hypersonic: number,
  frontArea: number, aftArea: number, comOffset: number, bodyPitch: number, angles: FlapAngles,
): number {
  const wf = STARSHIP_FLAP_FRONT_CENTER_WEIGHT
  let front = clamp(initFront, 0, Math.PI / 2), aft = clamp(initAft, 0, Math.PI / 2)
  let prevG = NaN, prevT = 0
  for (let i = 0; i < 40; i++) {
    starshipFlapPitchAndDerivative(0, front, x, z, hypersonic, frontArea, comOffset)
    const fm = trimOut.pitch, df = 2 * trimOut.dPitch
    starshipFlapPitchAndDerivative(2, aft, x, z, hypersonic, aftArea, comOffset)
    const am = trimOut.pitch, da = 2 * trimOut.dPitch
    const moment = symmetricPitch(bodyPitch, fm, am)
    const gain = df * df + da * da
    // 导数退化（例如 90° 攻角全收拢奇异点）返回 Infinity，触发外部回退到中立角初值重解。
    if (gain < 1e-12) {
      angles[0] = angles[1] = front; angles[2] = angles[3] = aft
      return Infinity
    }
    let df0 = -moment * df / gain
    let da0 = -moment * da / gain
    const newtonMax = Math.max(Math.abs(df0), Math.abs(da0))
    if (newtonMax > .2) {
      const s = .2 / newtonMax
      df0 *= s; da0 *= s
    }
    // 沿一维切线零空间 (da, -df) 最小化同源二次居中代价 wf·(f-π/4)² + (a-π/4)²。
    // 用相邻步割线斜率自动吸收约束流形曲率（避免固定无阻尼步长在最优解两侧振荡），收敛后仅需数步即可到机器精度。
    let dFront = df0, dAft = da0
    if (i < 32 && newtonMax < .12) {
      const denom = wf * da * da + df * df
      const g = wf * (front + df0 - STARSHIP_FLAP_NEUTRAL_ANGLE) * da - (aft + da0 - STARSHIP_FLAP_NEUTRAL_ANGLE) * df
      let effDenom = denom * 1.8
      if (!Number.isNaN(prevG) && Math.abs(prevT) > 1e-12) {
        const secant = (g - prevG) / prevT
        if (secant > .25 * denom && secant < 20 * denom) effDenom = secant
      }
      let t = effDenom > 1e-12 ? -g / effDenom : 0
      // 若沿零空间会撞硬边界，先把 t 钳在可行切线段内，保证边界点仍优先消俯仰矩。
      let tMin = -Infinity, tMax = Infinity
      if (Math.abs(da) > 1e-12) {
        const a = (0 - (front + df0)) / da, b = (Math.PI / 2 - (front + df0)) / da
        tMin = Math.max(tMin, Math.min(a, b)); tMax = Math.min(tMax, Math.max(a, b))
      }
      if (Math.abs(df) > 1e-12) {
        const a = ((aft + da0) - Math.PI / 2) / df, b = (aft + da0) / df
        tMin = Math.max(tMin, Math.min(a, b)); tMax = Math.min(tMax, Math.max(a, b))
      }
      t = tMin <= tMax ? clamp(t, tMin, tMax) : 0
      const nullMax = Math.max(Math.abs(t * da), Math.abs(t * df))
      if (nullMax > .15) t *= .15 / nullMax
      prevG = g; prevT = t
      dFront += t * da; dAft -= t * df
    } else {
      prevG = NaN; prevT = 0
    }
    const nextFront = clamp(front + dFront, 0, Math.PI / 2)
    const nextAft = clamp(aft + dAft, 0, Math.PI / 2)
    const moved = Math.max(Math.abs(nextFront - front), Math.abs(nextAft - aft))
    front = nextFront; aft = nextAft
    if ((Math.abs(moment) < 1e-6 && moved < 1e-9) || (moved === 0 && (i >= 32 || newtonMax >= .12))) {
      angles[0] = angles[1] = front; angles[2] = angles[3] = aft
      return moment
    }
  }
  // 达到迭代上限时按最终角度重算残差，避免拿更新前的旧残差误判热启动回退。
  starshipFlapPitchAndDerivative(0, front, x, z, hypersonic, frontArea, comOffset)
  const fmFinal = trimOut.pitch
  starshipFlapPitchAndDerivative(2, aft, x, z, hypersonic, aftArea, comOffset)
  angles[0] = angles[1] = front; angles[2] = angles[3] = aft
  return symmetricPitch(bodyPitch, fmFinal, trimOut.pitch)
}

/** 写入预测器自己的角度缓冲，懒建气动表时无需为每个节点分配数组。支持可选邻近节点热启动种子。 */
export function starshipSymmetricTrimInto(
  spec: VehicleSpec, alpha: number, mach: number, comOffset: number, angles: FlapAngles,
  seedFront = STARSHIP_FLAP_NEUTRAL_ANGLE, seedAft = STARSHIP_FLAP_NEUTRAL_ANGLE,
): FlapAngles {
  const cos = Math.cos(alpha), sin = Math.sin(alpha), length = Math.sqrt(cos * cos + sin * sin)
  const x = cos / length, z = sin / length
  const normalZ = (Math.abs(z) < 1e-12 ? 0 : z / Math.abs(z)) * bodyNormal(spec, x, 0, z, mach, 1)
  const bodyPitch = -(centerOfPressureRatio(spec, mach) * spec.length - comOffset) * normalZ
  const hypersonic = smoothstep(2, 5, mach)
  const frontArea = -(spec.flaps?.frontArea ?? 0), aftArea = -(spec.flaps?.aftArea ?? 0)
  const lastMoment = solveSymmetricTrim(seedFront, seedAft, x, z, hypersonic, frontArea, aftArea, comOffset, bodyPitch, angles)
  if (Math.abs(lastMoment) > 1e-5 && (seedFront !== STARSHIP_FLAP_NEUTRAL_ANGLE || seedAft !== STARSHIP_FLAP_NEUTRAL_ANGLE)) {
    solveSymmetricTrim(STARSHIP_FLAP_NEUTRAL_ANGLE, STARSHIP_FLAP_NEUTRAL_ANGLE, x, z, hypersonic, frontArea, aftArea, comOffset, bodyPitch, angles)
  }
  return angles
}
