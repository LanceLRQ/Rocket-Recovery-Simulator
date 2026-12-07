import { describe, expect, it } from 'vitest'
import { Q, V } from '@/core/math'
import { defaultAsteroidSimConfig, TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { computeAsteroidActuators, createThrusterMemory } from './thrusterAllocation'

const config = { ...defaultAsteroidSimConfig(), pwpfEnabled: false }
const spec = TIANWEN2_SPEC
const state = { q: Q.identity(), w: V.zero(), mProp: config.initialPropellantKg, sampleMassG: 0 }
const command = { aCmdInertial: V.zero(), qCmd: Q.identity(), omegaCmdInertial: V.zero(), alphaCmdInertial: V.zero() }
const axes = ['x', 'y', 'z'] as const

for (const axis of axes) {
  describe(`探测器 ${axis} 轴`, () => {
    it.each([-1, 1])('平移方向 %i 时不附带转矩', sign => {
      const force = { ...V.zero(), [axis]: sign * 12 }
      const act = computeAsteroidActuators(state, {
        ...command, aCmdInertial: V.scale(force, 1 / 1750),
      }, config, spec, createThrusterMemory(), 0.02)
      expect(V.distance(act.thrustBodyN, force)).toBeLessThan(1e-10)
      expect(V.length(act.torqueBodyNm)).toBeLessThan(1e-10)
      expect(act.massFlowKgS).toBeCloseTo(12 / (260 * 9.80665), 12)
    })

    it.each([-1, 1])('旋转方向 %i 时力偶合力为零', sign => {
      const torque = { ...V.zero(), [axis]: sign * 10 }
      const act = computeAsteroidActuators(state, {
        ...command, alphaCmdInertial: V.divComponents(torque, spec.inertia),
      }, config, spec, createThrusterMemory(), 0.02)
      expect(V.distance(act.torqueBodyNm, torque)).toBeLessThan(1e-10)
      expect(V.length(act.thrustBodyN)).toBeLessThan(1e-10)
      expect(act.massFlowKgS).toBeGreaterThan(0)
    })
  })
}

it('采样后同时执行六轴指令时按含样品质量的加速度实现合力与力矩', () => {
  const carrying = { ...state, sampleMassG: 100 }
  const force = V.create(12, -15, 8), torque = V.create(-11, 9, 18)
  const act = computeAsteroidActuators(carrying, {
    ...command, aCmdInertial: V.scale(force, 1 / 1750.1), alphaCmdInertial: V.divComponents(torque, spec.inertia),
  }, config, spec, createThrusterMemory(), 0.02)
  expect(V.distance(act.thrustBodyN, force)).toBeLessThan(1e-10)
  expect(V.distance(act.torqueBodyNm, torque)).toBeLessThan(1e-10)
})

it('旋转的探测器将惯性系的平移和角速度前馈转换到实际本体坐标', () => {
  const q = Q.fromAxisAngle(V.create(0, 0, 1), Math.PI / 2)
  const act = computeAsteroidActuators({ ...state, q, w: V.create(0, -0.005, 0) }, {
    ...command, qCmd: q, aCmdInertial: V.create(10 / 1750, 0, 0), omegaCmdInertial: V.create(0.005, 0, 0),
  }, config, spec, createThrusterMemory(), 0.02)
  expect(V.distance(act.thrustBodyN, V.create(0, -10, 0))).toBeLessThan(1e-10)
  expect(V.length(act.torqueBodyNm)).toBeLessThan(1e-10)
})

it('单轴饱和受喷口额定推力及 thrustScale 限制', () => {
  const act = computeAsteroidActuators(state, { ...command, aCmdInertial: V.create(0, 100) },
    { ...config, thrustScale: 0.5 }, spec, createThrusterMemory(), 0.02)
  expect(act.thrusterDuty.every(duty => duty >= 0 && duty <= 1)).toBe(true)
  expect(act.saturated).toBe(true)
  expect(act.thrustBodyN).toEqual(V.create(0, 25, 0))
  expect(act.torqueBodyNm).toEqual(V.zero())
})

it('PWPF 小指令以至少 20 ms 的全推力脉冲执行，累计冲量跟踪平均指令', () => {
  const memory = createThrusterMemory()
  const dt = 0.005
  let impulse = 0, consumed = 0, run = 0, pulses = 0
  for (let tick = 0; tick < 400; tick++) {
    const act = computeAsteroidActuators(state, { ...command, aCmdInertial: V.create(0, 5 / 1750) },
      { ...config, pwpfEnabled: true }, spec, memory, dt)
    expect(act.thrusterDuty.every(duty => duty === 0 || duty === 1)).toBe(true)
    if (act.firing) run++
    else if (run) {
      expect(run * dt).toBeGreaterThanOrEqual(0.02)
      run = 0
      pulses++
    }
    impulse += act.thrustBodyN.y * dt
    consumed += act.massFlowKgS * dt
  }
  expect(pulses).toBeGreaterThan(1)
  expect(Math.abs(impulse - 10)).toBeLessThanOrEqual(1)
  expect(consumed).toBeCloseTo(impulse / (260 * 9.80665), 12)
})

it('推进剂只够半个控制步时按可用余量输出，空箱时喷口全部关闭', () => {
  const demand = { ...command, aCmdInertial: V.create(0, 10, 0) }
  const dt = 0.02
  const mProp = 25 * dt / (260 * 9.80665)
  const memory = createThrusterMemory()
  const limited = computeAsteroidActuators({ ...state, mProp }, demand, config, spec, memory, dt)
  expect(limited.massFlowKgS * dt).toBeCloseTo(mProp, 14)
  expect(limited.thrustBodyN.y).toBeCloseTo(25, 12)
  const empty = computeAsteroidActuators({ ...state, mProp: 0 }, demand, config, spec, memory, dt)
  expect(empty.firing).toBe(false)
  expect(empty.massFlowKgS).toBe(0)
})
