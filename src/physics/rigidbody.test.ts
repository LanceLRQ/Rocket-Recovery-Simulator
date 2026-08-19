import { describe, it, expect } from 'vitest'
import {
  massProperties,
  computeForceMoment,
  deriveState,
  makeDerivativeFn,
  createInitialState,
} from './rigidbody'
import { gravityAcceleration, gravityMagnitude } from './gravity'
import { V, Q } from '@/core/math'
import { rk4Step } from '@/core/integrator'
import { FALCON9 } from '@/vehicle/falcon9'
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
    gridfinDeployed: false,
    ...overrides,
  }
}

describe('massProperties', () => {
  const config = defaultSimConfig()

  it('满箭与空箭质心位置有可见差异', () => {
    const full = massProperties(FALCON9.stage1.propellantMass, config)
    const empty = massProperties(0, config)
    // 贮箱底部偏移（3.5m）把满箱时推进剂柱体的自身质心拉到接近箭体中点，
    // 与空箱（纯干重壳体，质心恰在箭体中点）天然更接近，故量级比"液面从
    // 箭底算起"的简化模型要小；0.5m 仍是明显可辨的差异（约占箭长的 1.2%）。
    expect(Math.abs(full.comOffset - empty.comOffset)).toBeGreaterThan(0.5)
  })

  it('质心先随消耗下沉、后回升，空箱质心高于满箱质心——液面下降与干重占比上升两种效应此消彼长', () => {
    const samples = 100
    const offsets: number[] = []
    for (let i = 0; i <= samples; i++) {
      offsets.push(massProperties((FALCON9.stage1.propellantMass * i) / samples, config).comOffset)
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
    const full = massProperties(FALCON9.stage1.propellantMass, config)
    const empty = massProperties(0, config)
    expect(full.inertia.y).toBeGreaterThan(empty.inertia.y * 1.5)
    expect(full.mass).toBeGreaterThan(empty.mass)
  })

  it('滚转惯量远小于横向惯量', () => {
    const mid = massProperties(FALCON9.stage1.propellantMass * 0.5, config)
    expect(mid.inertia.x).toBeLessThan(mid.inertia.y * 0.1)
  })

  it('总质量恒等于干重加推进剂余量', () => {
    const mProp = 200_000
    const result = massProperties(mProp, config)
    expect(result.mass).toBeCloseTo(config.dryMass + mProp, 6)
  })
})

describe('computeForceMoment', () => {
  const config = defaultSimConfig()

  it('推进剂耗尽时推力归零，只剩重力与气动力', () => {
    const state = createInitialState(config)
    const depleted: VehicleState = { ...state, mProp: 0 }
    const actuator = idleActuator({ throttleActual: 1, enginesFiring: 9 })

    const result = computeForceMoment(depleted, actuator, config)
    const mass = massProperties(0, config).mass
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
    expect(derived.mass).toBeCloseTo(config.dryMass + FALCON9.stage1.propellantMass, 3)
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
    const mass = massProperties(state.mProp, config).mass
    const expectedTwr = (FALCON9.stage1.thrustSeaLevel * 9) / (mass * 9.80665)
    expect(firing.axialAccel).toBeCloseTo(expectedTwr, 1)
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
