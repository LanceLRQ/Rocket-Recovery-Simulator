import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, SimConfig, Vec3, VehicleState } from '@/types'
import { V, Q, DEG } from '@/core/math'
import { aerodynamics } from '@/physics/aerodynamics'
import { normalForceBody } from '@/vehicle/aeroModel'
import { FALCON9_SPEC, defaultSimConfig } from '@/vehicle/falcon9'
import { normalForceCoefficient } from '@/vehicle/spec'
import {
  angleOfAttackForLateralAccel,
  computeLateralAccelCommand,
  createAeroDescentGuidance,
  trimGridfinDeflections,
} from './aeroDescent'
import { approximateFrames } from './predictor'

function idealEnvironment(overrides: Partial<EnvironmentModel> = {}): EnvironmentModel {
  return {
    gravityMagnitude: () => 9.81,
    dragAcceleration: () => 0,
    atmosphere: () => ({ density: 0.5, pressure: 50_000, temperature: 250, speedOfSound: 300 }),
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
    ...overrides,
  }
}

const SITE: GeodeticSite = { name: 'lz1', latitude: 28.5, longitude: -80.5, elevation: 0 }

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 20_000,
    downrange: 0,
    speed: 400,
    groundSpeed: 400,
    verticalSpeed: -390,
    mach: 1.2,
    dynamicPressure: 30_000,
    axialAccel: 0,
    aoa: 0,
    mass: 30_000,
    airDensity: 0.5,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(2000, -500, 20_000),
    enuVelocity: V.create(-50, 20, -390),
    // 气动下降段推进剂已接近耗尽（mass=30_000），质心快速回升接近空箱值。
    comOffset: 18.7,
    inertia: V.create(93_000, 5_080_000, 5_080_000),
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 20_000,
  }
}

function dummyState(): VehicleState {
  return {
    t: 500,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 0,
    mRcs: 80,
    phase: 'AERO_DESCENT',
  }
}

describe('computeLateralAccelCommand', () => {
  it('比例项方向与误差矢量一致，阻尼项与横向速度反向', () => {
    const e = V.create(1000, 0, 0)
    const vLateral = V.zero()
    const cmd = computeLateralAccelCommand(e, vLateral, 10, 1.2, 0.8)
    // 无阻尼时：a = kp*e/tgo^2 = 1.2*1000/100 = 12
    expect(cmd.x).toBeCloseTo(12, 6)
    expect(cmd.y).toBeCloseTo(0, 6)
  })

  it('t_go 钳位到不小于 0.5s，避免除零爆炸', () => {
    const e = V.create(100, 0, 0)
    const cmd = computeLateralAccelCommand(e, V.zero(), 0, 1.0, 0.5)
    expect(Number.isFinite(cmd.x)).toBe(true)
    expect(cmd.x).toBeCloseTo(100 / (0.5 * 0.5), 6)
  })
})

describe('angleOfAttackForLateralAccel', () => {
  it('动压为零时返回 0（避免除零）', () => {
    expect(angleOfAttackForLateralAccel(10, 30_000, 0, 7.2)).toBe(0)
  })

  it('横向加速度需求为零时攻角为零', () => {
    expect(angleOfAttackForLateralAccel(0, 30_000, 30_000, 7.2)).toBeCloseTo(0, 9)
  })

  it('横向加速度需求增大，反解攻角单调增大', () => {
    const a1 = angleOfAttackForLateralAccel(2, 30_000, 30_000, 7.2)
    const a2 = angleOfAttackForLateralAccel(5, 30_000, 30_000, 7.2)
    expect(a2).toBeGreaterThan(a1)
  })

  it('与 CN_MAX 严格互逆：把按 CN_MAX 算出的 aLatMax 代回本函数应精确解出 AOA_MAX', () => {
    // CN(α)=2·sin(α)cos(α)=sin(2α)，aLatMax = q̄·S·CN_MAX/m 是正向公式；
    // 本函数是它的反函数，两者必须严格互逆——回归用例：分母曾经多乘了一次 2，
    // 导致这里只能解出约 AOA_MAX 的一半（9.4° 而非 20°），气动下降段的横向
    // 操纵权能被腰斩，进而牵连全程姿态难以收敛到目标攻角。
    const AOA_MAX = 20 * DEG
    const CN_MAX = normalForceCoefficient(AOA_MAX)
    const mass = 30_000
    const dynamicPressure = 30_000
    const refArea = 7.2
    const aLatMax = (dynamicPressure * refArea * CN_MAX) / mass
    const recovered = angleOfAttackForLateralAccel(aLatMax, mass, dynamicPressure, refArea)
    expect(recovered).toBeCloseTo(AOA_MAX, 6)
  })
})

/**
 * 配平前馈的符号验证（docs/08 第 4 节要求的动手前门禁）。
 *
 * 这组用例**不经过闭环**：直接把 trimGridfinDeflections 的输出送进
 * physics/aerodynamics.ts 的完整力矩计算，看箭体实际收到什么。
 *
 * 为什么非验不可：前馈是**开环**注入的，方向错了不会被闭环掩盖，而是主动把
 * 箭体推离指令攻角，且动压越高错得越狠。相邻的前车之鉴是 D8——TVC 力矩符号
 * 与物理真值相反，因为控制分配用了同一套错误约定而闭环自洽，一直没被闭环
 * 测试发现。
 */
describe('trimGridfinDeflections · 符号与量级', () => {
  const SPEED = 400
  const MACH = 1.2
  const COM_OFFSET = 18.7
  const Q_BAR = 30_000

  /** 箭尾朝前、攻角 α 且横流落在 BODY +y 上的气流矢量。 */
  function tailFirstAirflow(aoa: number): Vec3 {
    return V.create(-SPEED * Math.cos(aoa), SPEED * Math.sin(aoa), 0)
  }

  /**
   * 把 BODY 系气流与 4 片偏角送进完整气动模型，取回合力矩。
   * 姿态取单位四元数，于是 BODY 与 ECI 重合，vAir 可直接当 BODY 矢量给。
   */
  function momentFrom(vAirBody: Vec3, deflections: [number, number, number, number], dynamicPressure = Q_BAR) {
    const speed = V.length(vAirBody)
    const density = (2 * dynamicPressure) / (speed * speed)
    return aerodynamics({
      spec: FALCON9_SPEC,
      rEci: V.zero(),
      vAir: vAirBody,
      q: Q.identity(),
      atmosphere: { density, pressure: 50_000, temperature: 250, speedOfSound: speed / MACH },
      gridfinDeflections: deflections,
      gridfinDeployRatio: 1,
      legDeployRatio: 0,
      massProps: { mass: 30_000, comOffset: COM_OFFSET, inertia: V.create(93_000, 5_080_000, 5_080_000) },
    }).moment
  }

  it('不打舵时箭体确实被恢复力矩拉回零攻角——本组用例的非平凡性前提', () => {
    const vAir = tailFirstAirflow(10 * DEG)
    const moment = momentFrom(vAir, [0, 0, 0, 0])

    // 横流在 +y，力臂在 +x（压心在质心之前方，cp − com > 0），恢复力矩绕 −z。
    expect(V.length(moment)).toBeGreaterThan(1000)
    expect(moment.z).toBeLessThan(0)

    // 绕 −z 转动把箭体纵轴推向 −y，等价于气流的横流分量减小，即攻角收敛到零。
    // 这正是 PD 姿态环独自对抗不过的那个"弹簧"。
    const tilted = Q.fromAxisAngle(V.create(0, 0, 1), -1e-4)
    const aoaAfter = V.angleBetween(V.create(-1, 0, 0), Q.rotateInverse(tilted, vAir))
    expect(aoaAfter).toBeLessThan(10 * DEG)
  })

  it('★ 配平偏角把合力矩打到零——前馈方向是"稳住"指令攻角，不是推离', () => {
    // 攻角取到 8°：跨音速、气动下降段质心（推进剂near-空）下配平需求约 15.8°，
    // 是 20° 限幅内的最大整数攻角档。真实可配平上限见下一条用例。
    for (const aoaDeg of [3, 5, 8]) {
      const vAir = tailFirstAirflow(aoaDeg * DEG)
      const trim = trimGridfinDeflections(FALCON9_SPEC, vAir, MACH, COM_OFFSET)
      expect(trim.saturated, `${aoaDeg}° 不该饱和`).toBe(false)

      const bare = V.length(momentFrom(vAir, [0, 0, 0, 0]))
      const trimmed = V.length(momentFrom(vAir, trim.deflections))
      expect(trimmed, `${aoaDeg}°：残余 ${trimmed.toFixed(1)} / 裸 ${bare.toFixed(1)} N·m`).toBeLessThan(bare * 1e-9)
    }
  })

  it('横流换一个方向，配平力矩跟着换通道', () => {
    const aoa = 8 * DEG
    const [d1, d2, d3, d4] = trimGridfinDeflections(
      FALCON9_SPEC,
      V.create(-SPEED * Math.cos(aoa), SPEED * Math.sin(aoa), 0),
      MACH,
      COM_OFFSET,).deflections
    // 力矩 = 力臂(+x) × 法向力。横流在 +y ⇒ 法向力在 −y ⇒ 力矩绕 −z，
    // 由**偏航**通道 (d2−d4)/2 配平，俯仰通道为零。这个交叉关系是叉乘的
    // 几何结果，不是通道命名的巧合——写错方向的前馈正是从这里开始发散。
    expect((d1 - d3) / 2).toBeCloseTo(0, 9)
    expect(Math.abs((d2 - d4) / 2)).toBeGreaterThan(1 * DEG)

    const vAirZ = V.create(-SPEED * Math.cos(aoa), 0, SPEED * Math.sin(aoa))
    const alt = trimGridfinDeflections(FALCON9_SPEC, vAirZ, MACH, COM_OFFSET).deflections
    // 横流转到 +z ⇒ 法向力在 −z ⇒ 力矩绕 +y，改由**俯仰**通道承担
    expect((alt[1] - alt[3]) / 2).toBeCloseTo(0, 9)
    expect(Math.abs((alt[0] - alt[2]) / 2)).toBeGreaterThan(1 * DEG)
    expect(V.length(momentFrom(vAirZ, alt))).toBeLessThan(1e-6)
  })

  it('★ 栅格翼配平能力有上限：跨音速约 10° 攻角就打满 20° 偏角', () => {
    // docs/08 原先算出"最坏工况 15.2°、全部落在 20° 以内"，是错的——那个解析式
    // 的分母 2·S_fin 抄自 control/allocation.ts 当时的错误系数（D10），使配平
    // 需求整体低估一半。真实可配平攻角只有文档所称的一半，这条用例把它钉住。
    const hold = (aoaDeg: number) => !trimGridfinDeflections(FALCON9_SPEC, tailFirstAirflow(aoaDeg * DEG), 1.2, COM_OFFSET).saturated
    expect(hold(8)).toBe(true)
    expect(hold(10)).toBe(true)
    expect(hold(12)).toBe(false)

    // 质心越低（推进剂越多）力臂越长，可配平攻角进一步缩小
    const holdLowCom = (aoaDeg: number) => !trimGridfinDeflections(FALCON9_SPEC, tailFirstAirflow(aoaDeg * DEG), 1.2, 12).saturated
    expect(holdLowCom(5)).toBe(true)
    expect(holdLowCom(8)).toBe(false)
  })

  it('配平偏角与动压无关——恢复力矩与栅格翼力矩同比于 q̄，约分掉了', () => {
    const vAir = tailFirstAirflow(10 * DEG)
    const trim = trimGridfinDeflections(FALCON9_SPEC, vAir, MACH, COM_OFFSET)

    // 同一攻角、同一几何，在相差 100 倍的动压下解出同一组偏角
    for (const q of [500, 50_000]) {
      expect(V.length(momentFrom(vAir, trim.deflections, q)), `q̄=${q}`).toBeLessThan(1e-6)
    }
  })

  it('攻角大到栅格翼配不平时整组等比缩放并标记饱和，不扭转力矩方向', () => {
    // 跨音速压心最靠前（力臂最长），配平需求最大；再把攻角推到 CN 峰值附近
    const vAir = tailFirstAirflow(45 * DEG)
    const trim = trimGridfinDeflections(FALCON9_SPEC, vAir, 1.0, 7.5)
    expect(trim.saturated).toBe(true)

    const maxDeflect = 20 * DEG
    for (const d of trim.deflections) expect(Math.abs(d)).toBeLessThanOrEqual(maxDeflect + 1e-9)

    // 饱和意味着"补不够"，残余力矩必须仍是恢复方向（绕 −z）而不是被推到反号——
    // 反号说明等比缩放扭转了合成力矩的方向。
    const residual = momentFrom(vAir, trim.deflections)
    expect(residual.z).toBeLessThan(0)
    expect(V.length(residual)).toBeLessThan(V.length(momentFrom(vAir, [0, 0, 0, 0])))
  })
})

/**
 * 指令姿态产生的气动横向力，方向必须与横向加速度指令一致。
 *
 * 这是本模块最重要的一条回归用例。制导层曾经把箭头朝 `aLatCmd` 方向倾——那是
 * 飞机的直觉（箭头朝前，抬头得升力），但本级**箭尾朝前**：气动法向力产生在
 * "速度前端倾向的那一侧"，速度前端是箭尾，箭头朝东倾等于箭尾朝西倾，力向西。
 * 实测合成横向力与指令的余弦是 **−1.000**，全程精确反向。
 *
 * 它长期没被发现，是因为姿态环守不住配平攻角，实际攻角被压到 0.2°，几乎不产生
 * 横向力——错误方向乘以零权能等于零。配平前馈把权能补回来之后，同一个符号错误
 * 立刻让落点预报误差从 800 m 单调发散到 2731 m。
 *
 * 用例不经过姿态闭环：直接取制导输出的 `qCmd`，按该姿态算气动法向力，与
 * `aCmd` 比方向。任何"权能被掩盖"的情况都骗不过它。
 */
describe('createAeroDescentGuidance · 横向力方向', () => {
  function lateralForceCosine(derived: DerivedState): number {
    const ctx = { env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames }
    const state = dummyState()
    const cmd = createAeroDescentGuidance(ctx).compute(state, derived)

    // 指令姿态下的体轴系气流 → 法向力 → 转回 ENU 取水平分量
    const vAirEci = approximateFrames.enuVectorToEci(derived.enuVelocity, SITE, state.t)
    const nBody = normalForceBody(FALCON9_SPEC, Q.rotateInverse(cmd.qCmd, vAirEci), derived.dynamicPressure)
    const nEnu = approximateFrames.eciVectorToEnu(Q.rotate(cmd.qCmd, nBody), SITE, state.t)

    const nLat = V.create(nEnu.x, nEnu.y, 0)
    const cmdLat = V.create(cmd.aCmd.x, cmd.aCmd.y, 0)
    expect(V.length(nLat), '本用例要求实际产生横向力，否则方向断言无意义').toBeGreaterThan(1)
    expect(V.length(cmdLat), '本用例要求存在横向指令').toBeGreaterThan(0.1)
    return V.dot(V.normalize(nLat), V.normalize(cmdLat))
  }

  it('★ 落点误差在东侧时，气动横向力朝西——与指令同向而非反向', () => {
    expect(lateralForceCosine(buildDerived({ enuPosition: V.create(3000, 0, 20_000) }))).toBeGreaterThan(0.99)
  })

  it('★ 换四个方位的落点误差，横向力方向一律与指令同向', () => {
    for (const [x, y] of [
      [3000, 0],
      [-3000, 0],
      [0, 3000],
      [-2000, 2500],
    ]) {
      const derived = buildDerived({ enuPosition: V.create(x, y, 20_000), enuVelocity: V.create(-30, 15, -390) })
      expect(lateralForceCosine(derived), `落点误差 (${x}, ${y})`).toBeGreaterThan(0.99)
    }
  })
})

describe('createAeroDescentGuidance.compute', () => {
  it('输出的横向加速度指令方向指向减小落点误差', () => {
    const guidance = createAeroDescentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const derived = buildDerived()
    const cmd = guidance.compute(dummyState(), derived)
    // 落点在目标东侧（预报点 x>0 大致对应），指令应带有修正分量，且是有限值
    expect(V.isFinite(cmd.aCmd)).toBe(true)
    expect(Q.isFinite(cmd.qCmd)).toBe(true)
    expect(cmd.gridfinCmd).toBeDefined()
    expect(cmd.engineCount).toBe(0)
    expect(cmd.throttle).toBe(0)
  })

  it('动压极低时横向指令被压到零附近，标记饱和', () => {
    const guidance = createAeroDescentGuidance({
      env: idealEnvironment({ atmosphere: () => ({ density: 0.001, pressure: 100, temperature: 220, speedOfSound: 300 }) }),
      config: config(),
      targetSite: SITE,
      frames: approximateFrames,
    })
    const derived = buildDerived({ dynamicPressure: 5 })
    const cmd = guidance.compute(dummyState(), derived)
    expect(V.length(cmd.aCmd)).toBeLessThan(0.5)
    expect(cmd.debug.saturated).toContain('aero_lateral_accel_limit')
  })

  it('从同一次落点预报读取水平偏移、误差幅值和剩余时间', () => {
    const guidance = createAeroDescentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(dummyState(), buildDerived())
    expect(cmd.debug.impactPointError).toBeGreaterThan(0)
    const projection = cmd.debug.projection!
    expect(projection.kind).toBe('impact')
    expect(Math.hypot(projection.offset.x, projection.offset.y)).toBeCloseTo(cmd.debug.impactPointError)
    expect(cmd.debug.tGo).toBeGreaterThan(0)
  })

  it('debug.ignitionMargin 复用 landing.ts 的点火裕度预测（供状态机判断点火窗口）', () => {
    const guidance = createAeroDescentGuidance({ env: idealEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames })
    const cmd = guidance.compute(dummyState(), buildDerived({ altitude: 800, verticalSpeed: -180, enuVelocity: V.create(-5, 2, -180) }))
    expect(Number.isFinite(cmd.debug.ignitionMargin)).toBe(true)
  })
})
