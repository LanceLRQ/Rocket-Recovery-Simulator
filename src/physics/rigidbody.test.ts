import { describe, it, expect } from 'vitest'
import {
  massProperties,
  computeForceMoment,
  computeThrust,
  deriveState,
  makeDerivativeFn,
  createInitialState,
} from './rigidbody'
import { starshipCatchConfig } from '@/vehicle/starship'
import { superHeavyCatchConfig } from '@/vehicle/superHeavy'
import { zhuque3Config } from '@/vehicle/zhuque3'
import { cz10bConfig } from '@/vehicle/cz10b'
import { eciVectorToEnu, localUp } from './frames'
import { targetSiteFor } from '@/core/sites'
import { gravityAcceleration, gravityMagnitude } from './gravity'
import { V, Q } from '@/core/math'
import { rk4Step } from '@/core/integrator'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import { SITES, TIMING } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import type { ActuatorState, SimConfig, VehicleState } from '@/types'

function idleActuator(overrides: Partial<ActuatorState> = {}): ActuatorState {
  return {
    throttleActual: 0,
    enginesFiring: 0,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
    ...overrides,
  }
}

// 以下几条测试关注一级干重 + 推进剂本身的质量特性曲线，与上面级是否附着无关，
// 统一取 SEPARATION（上面级已分离，massProperties 不叠加）以保持原有物理意涵不变。
describe('massProperties（一级自身，SEPARATION 阶段，不含上面级）', () => {
  const config = defaultSimConfig()
  const phase = 'SEPARATION'

  it('满箭与空箭质心位置有可见差异', () => {
    const full = massProperties(FALCON9_SPEC.propellantMass, config, phase)
    const empty = massProperties(0, config, phase)
    // 贮箱底部偏移（3.5m）把满箱时推进剂柱体的自身质心拉到接近箭体中点，
    // 与空箱（纯干重壳体，质心恰在箭体中点）天然更接近，故量级比"液面从
    // 箭底算起"的简化模型要小；0.5m 仍是明显可辨的差异（约占箭长的 1.2%）。
    expect(Math.abs(full.comOffset - empty.comOffset)).toBeGreaterThan(0.5)
  })

  it('质心先随消耗下沉、后回升，空箱质心高于满箱质心——液面下降与干重占比上升两种效应此消彼长', () => {
    const samples = 100
    const offsets: number[] = []
    for (let i = 0; i <= samples; i++) {
      offsets.push(massProperties((FALCON9_SPEC.propellantMass * i) / samples, config, phase).comOffset)
    }
    const emptyOffset = offsets[0]!
    const fullOffset = offsets[samples]!
    expect(emptyOffset).toBeGreaterThan(fullOffset)

    let minIndex = 0
    for (let i = 1; i < offsets.length; i++) {
      if (offsets[i]! < offsets[minIndex]!) minIndex = i
    }
    // 极小值必须落在内部（既非满箱也非空箱），且明显低于两端——证明这是一条
    // 真实的先降后升曲线，不是单调曲线，也不是数值噪声
    expect(minIndex).toBeGreaterThan(0)
    expect(minIndex).toBeLessThan(samples)
    expect(offsets[minIndex]!).toBeLessThan(fullOffset - 0.5)
    expect(offsets[minIndex]!).toBeLessThan(emptyOffset - 0.5)
  })

  it('满箭与空箭转动惯量差异显著', () => {
    const full = massProperties(FALCON9_SPEC.propellantMass, config, phase)
    const empty = massProperties(0, config, phase)
    expect(full.inertia.y).toBeGreaterThan(empty.inertia.y * 1.5)
    expect(full.mass).toBeGreaterThan(empty.mass)
  })

  it('滚转惯量远小于横向惯量', () => {
    const mid = massProperties(FALCON9_SPEC.propellantMass * 0.5, config, phase)
    expect(mid.inertia.x).toBeLessThan(mid.inertia.y * 0.1)
  })

  it('总质量恒等于干重加推进剂余量', () => {
    const mProp = 200_000
    const result = massProperties(mProp, config, phase)
    expect(result.mass).toBeCloseTo(config.dryMass + mProp, 6)
  })
})

describe('massProperties（上面级叠加，按阶段门控）', () => {
  const config = defaultSimConfig()
  const fullProp = FALCON9_SPEC.propellantMass

  it('PRELAUNCH/LIFTOFF 阶段满推进剂时总质量为 563,100 kg（含上面级）', () => {
    const prelaunch = massProperties(fullProp, config, 'PRELAUNCH')
    const liftoff = massProperties(fullProp, config, 'LIFTOFF')
    expect(prelaunch.mass).toBeCloseTo(563_100, 3)
    expect(liftoff.mass).toBeCloseTo(563_100, 3)
  })

  it('SEPARATION 阶段同样推进剂量下总质量为 436,600 kg（上面级已分离）', () => {
    const separated = massProperties(fullProp, config, 'SEPARATION')
    expect(separated.mass).toBeCloseTo(436_600, 3)
  })

  it('PITCH_KICK / GRAVITY_TURN / MECO 同样叠加上面级质量', () => {
    for (const phase of ['PITCH_KICK', 'GRAVITY_TURN', 'MECO'] as const) {
      expect(massProperties(fullProp, config, phase).mass).toBeCloseTo(563_100, 3)
    }
  })

  it('叠加上面级会把质心显著上移——同一 mProp 下上升段质心高于分离后质心', () => {
    const ascending = massProperties(fullProp, config, 'GRAVITY_TURN')
    const separated = massProperties(fullProp, config, 'SEPARATION')
    // 上面级自身质心（56.3m）远高于一级满箱状态下的合成质心，叠加后必然显著拉高整体质心；
    // 用"显著"（>5m）而非任意小差值，避免退化成对浮点误差的断言。
    expect(ascending.comOffset).toBeGreaterThan(separated.comOffset + 5)
  })

  it('起飞总质量对应的推重比落在验收区间 1.3~1.5', () => {
    const mass = massProperties(fullProp, config, 'PRELAUNCH').mass
    const thrust = FALCON9_SPEC.engine.thrustSeaLevel * FALCON9_SPEC.engine.count
    const twr = thrust / (mass * 9.80665)
    expect(twr).toBeGreaterThan(1.3)
    expect(twr).toBeLessThan(1.5)
  })
})

describe('computeForceMoment', () => {
  const config = defaultSimConfig()

  it('推进剂耗尽时推力归零，只剩重力与气动力', () => {
    const state = createInitialState(config)
    const depleted: VehicleState = { ...state, mProp: 0 }
    const actuator = idleActuator({ throttleActual: 1, enginesFiring: 9 })

    const result = computeForceMoment(depleted, actuator, config)
    const mass = massProperties(0, config, depleted.phase).mass
    const gravityForce = V.scale(gravityAcceleration(depleted.r, config.j2Enabled), mass)

    // 无推力时合力应与纯重力矢量一致（发射台附近气动力可忽略）
    expect(V.length(V.sub(result.force, gravityForce))).toBeLessThan(1)
  })

  it('TVC 万向节结构上无法产生滚转力矩', () => {
    const state = createInitialState(config)
    const actuator = idleActuator({
      throttleActual: 1,
      enginesFiring: 9,
      gimbalPitch: 3 * (Math.PI / 180),
      gimbalYaw: -2 * (Math.PI / 180),
    })
    const result = computeForceMoment(state, actuator, config)
    expect(result.moment.x).toBeCloseTo(0, 6)
  })

  it('长十乙三机着陆时两台固定机只产生轴向推力', () => {
    const config = cz10bConfig('NET_CATCH')
    const state = createInitialState(config)
    const actuator = idleActuator({ enginesFiring: 3, throttleActual: 0.6, gimbalPitch: 0.07, gimbalYaw: -0.05 })
    const high = computeThrust(state, actuator, config, 101_325)
    const low = computeThrust(state, { ...actuator, enginesFiring: 1 }, config, 101_325)
    expect(high.forceBody.y).toBe(low.forceBody.y)
    expect(high.forceBody.z).toBe(low.forceBody.z)
    expect(high.forceBody.x - low.forceBody.x).toBeCloseTo(2 * low.magnitude)
  })

  /**
   * TVC 力矩的**物理真值**方向，与控制层的约定无关。
   *
   * 这组断言是 D8 的回归保护：旧实现里 τ_y/τ_z 两个分量都反号，而控制层
   * 反解摆角时带了同一个反号，闭环自洽、弹道正确，只有渲染出来的喷管往
   * 反方向摆。要抓住这类"两处错误互相抵消"，只能脱开控制层单独验物理层。
   */
  describe('TVC 力矩方向（τ = r × F，r 从质心指向箭底万向节）', () => {
    /** TVC 力矩（合力矩已在 BODY 系；发射台静止时 RCS 与气动力矩均为零）。 */
    function tvcMomentBody(gimbalPitch: number, gimbalYaw: number): { y: number; z: number } {
      const state = createInitialState(config)
      const actuator = idleActuator({ throttleActual: 1, enginesFiring: 9, gimbalPitch, gimbalYaw })
      const moment = computeForceMoment(state, actuator, config).moment
      return { y: moment.y, z: moment.z }
    }

    const deg3 = 3 * (Math.PI / 180)

    it('绕 +Y 正摆俯仰使推力偏向 BODY −Z，力矩因此为负（箭头往 +Z 倒）', () => {
      // 摆角 +θ 令推力方向 = (cosθ, 0, −sinθ)，F_z < 0，τ_y = +arm·F_z < 0
      expect(tvcMomentBody(deg3, 0).y).toBeLessThan(0)
    })

    it('反向摆俯仰得到反号力矩，量值相同', () => {
      const pos = tvcMomentBody(deg3, 0).y
      const neg = tvcMomentBody(-deg3, 0).y
      expect(neg).toBeCloseTo(-pos, 6)
    })

    it('绕 +Z 正摆偏航使推力偏向 BODY +Y，力矩因此为负', () => {
      // 摆角 +ψ 令推力方向 = (cosψ, sinψ, 0)，F_y > 0，τ_z = −arm·F_y < 0
      expect(tvcMomentBody(0, deg3).z).toBeLessThan(0)
    })

    it('力矩量值等于 arm · F · sinθ，力臂用真实质心-箭底距离', () => {
      const state = createInitialState(config)
      const props = massProperties(state.mProp, config, state.phase)
      // 全推力沿箭轴的量值：摆角只改方向不改大小，可用零摆角时的合力矩为零反推，
      // 这里直接按海平面推力算，与 computeThrust 同口径。
      const thrustMagnitude = 9 * FALCON9_SPEC.engine.thrustSeaLevel * config.thrustScale

      const expected = props.comOffset * thrustMagnitude * Math.sin(deg3)
      // 相对容差 1e-3：海平面推力随环境压强有微小修正，量级核对到千分之一即可
      expect(Math.abs(tvcMomentBody(deg3, 0).y)).toBeGreaterThan(expected * 0.99)
      expect(Math.abs(tvcMomentBody(deg3, 0).y)).toBeLessThan(expected * 1.01)
    })
  })

  it('RCS 力矩直接叠加到合力矩', () => {
    const state = createInitialState(config)
    const rcsTorque = { x: 50, y: 0, z: 0 }
    const actuator = idleActuator({ rcsTorque, rcsFiring: true })
    const result = computeForceMoment(state, actuator, config)
    expect(result.moment.x).toBeCloseTo(50, 3)
  })
})

describe('deriveState', () => {
  const config = defaultSimConfig()

  it('发射台初始状态：高度接近场地海拔，箭体接近竖直', () => {
    const state = createInitialState(config)
    const derived = deriveState(state, idleActuator(), config, SITES.landingZone)

    expect(derived.altitude).toBeCloseTo(SITES.launchPad.elevation, 0)
    expect(derived.pitch).toBeCloseTo(Math.PI / 2, 3)
    // PRELAUNCH 阶段上面级仍附着，总质量须含二级 + 整流罩/载荷
    const upperStageMass = FALCON9_SPEC.upperStage.dryMass + FALCON9_SPEC.upperStage.propellantMass + FALCON9_SPEC.payloadMass
    expect(derived.mass).toBeCloseTo(config.dryMass + FALCON9_SPEC.propellantMass + upperStageMass, 3)
    expect(derived.comOffset).toBeGreaterThan(0)
    expect(derived.inertia.y).toBeGreaterThan(0)
  })

  it('地面静止：groundSpeed 接近零，ECI speed 接近自转牵连速度', () => {
    const state = createInitialState(config)
    const derived = deriveState(state, idleActuator(), config, SITES.landingZone)

    expect(derived.groundSpeed).toBeLessThan(1e-6)
    expect(derived.speed).toBeGreaterThan(400) // 该纬度自转线速度量级
  })

  it('axialAccel 是加速度计口径：未点火时约为 0，满推时接近当前推重比', () => {
    const state = createInitialState(config)

    const idle = deriveState(state, idleActuator(), config, SITES.landingZone)
    expect(Math.abs(idle.axialAccel)).toBeLessThan(0.01)

    const firing = deriveState(state, idleActuator({ throttleActual: 1, enginesFiring: 9 }), config, SITES.landingZone)
    const mass = massProperties(state.mProp, config, state.phase).mass
    const expectedTwr = (FALCON9_SPEC.engine.thrustSeaLevel * 9) / (mass * 9.80665)
    expect(firing.axialAccel).toBeCloseTo(expectedTwr, 1)
  })

  it('comOffset/inertia 直接复用 massProperties 的输出，口径必须完全一致（不得独立重算）', () => {
    const state = createInitialState(config)
    const derived = deriveState(state, idleActuator(), config, SITES.landingZone)
    const expected = massProperties(state.mProp, config, state.phase)
    expect(derived.comOffset).toBe(expected.comOffset)
    expect(derived.inertia).toEqual(expected.inertia)
  })
})

describe('真空自由落体与解析解一致', () => {
  it('高轨道处（无气动力、无推力）加速度与 gravityMagnitude 一致', () => {
    const config = defaultSimConfig()
    const state = createInitialState(config)
    const highAltitudeR = V.scale(V.normalize(state.r), V.length(state.r) + 500_000)
    const highState: VehicleState = { ...state, r: highAltitudeR, v: V.zero(), w: V.zero() }

    const derive = makeDerivativeFn(idleActuator(), config)
    const deriv = derive(highState)

    const expectedAccel = gravityAcceleration(highAltitudeR, config.j2Enabled)
    expect(V.length(deriv.dv)).toBeCloseTo(V.length(expectedAccel), 4)

    // 方向指向地心
    const dirToCenter = V.normalize(V.negate(highAltitudeR))
    const dirAccel = V.normalize(deriv.dv)
    expect(V.dot(dirToCenter, dirAccel)).toBeGreaterThan(0.999)
  })

  it('自由落体 1 秒的位移与 ½gt² 解析解一致（忽略地球曲率的短时近似）', () => {
    const config = defaultSimConfig()
    const state = createInitialState(config)
    const highAltitudeR = V.scale(V.normalize(state.r), V.length(state.r) + 500_000)
    let s: VehicleState = { ...state, r: highAltitudeR, v: V.zero(), w: V.zero(), t: 0 }

    const derive = makeDerivativeFn(idleActuator(), config)
    const dt = 0.01
    const steps = 100
    for (let i = 0; i < steps; i++) s = rk4Step(s, dt, derive)

    const fallen = V.length(highAltitudeR) - V.length(s.r)
    const g = gravityMagnitude(500_000 + SITES.launchPad.elevation)
    const analytic = 0.5 * g * (dt * steps) ** 2
    expect(fallen).toBeCloseTo(analytic, 1)
  })
})

describe('集成测试：9 台机满推垂直上升 10 秒', () => {
  it('高度上升、质量下降、轴向过载落在 1.2~2.0 g', () => {
    const config: SimConfig = defaultSimConfig()
    const actuator = idleActuator({ throttleActual: 1, enginesFiring: 9 })

    const initial = createInitialState(config)

    // 过载（g 表读数）是加速度计口径：只感受非重力的外力（推力 + 气动力）。
    const derivedInitial = deriveState(initial, actuator, config, SITES.landingZone)
    expect(derivedInitial.axialAccel).toBeGreaterThan(1.2)
    expect(derivedInitial.axialAccel).toBeLessThan(2.0)

    const derive = makeDerivativeFn(actuator, config)
    let state = initial
    const dt = TIMING.physicsDt
    const steps = Math.round(10 / dt)
    for (let i = 0; i < steps; i++) state = rk4Step(state, dt, derive)

    const derivedFinal = deriveState(state, actuator, config, SITES.landingZone)
    expect(derivedFinal.altitude).toBeGreaterThan(SITES.launchPad.elevation + 10)
    expect(state.mProp).toBeLessThan(initial.mProp)
    expect(Q.isFinite(state.q)).toBe(true)
    expect(V.isFinite(state.r)).toBe(true)
    expect(V.isFinite(state.v)).toBe(true)
  })
})


it.each([
  defaultSimConfig(), superHeavyCatchConfig(), starshipCatchConfig(), zhuque3Config('RTLS'), cz10bConfig('NET_CATCH'),
])('$vehicle 的真实姿态与当地竖直转换到目标站点 ENU', config => {
  const target = targetSiteFor(config)
  const state = createInitialState(config)
  const { targetEnuFrame } = deriveState(state, idleActuator(), config, target)
  expect(targetEnuFrame).toEqual({
    nose: eciVectorToEnu(Q.rotate(state.q, { x: 1, y: 0, z: 0 }), target, state.t),
    belly: eciVectorToEnu(Q.rotate(state.q, { x: 0, y: 0, z: 1 }), target, state.t),
    up: eciVectorToEnu(localUp(state.r), target, state.t),
  })
  if (config.vehicle === 'STARSHIP') expect(Math.abs(targetEnuFrame!.up.x)).toBeGreaterThan(0.5)
})
