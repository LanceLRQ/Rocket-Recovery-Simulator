// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { DerivedState, GuidanceCommand, GuidanceDebug, VehicleState } from '@/types'
import { createTelemetryStore } from '@/sim/telemetry'
import { createReadouts } from './readouts'

function makeVehicleState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 123.4,
    r: { x: 0, y: 0, z: 6_378_137 },
    v: { x: 100, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: 200_000,
    mRcs: 150,
    phase: 'LANDING_BURN',
    ...overrides,
  }
}

function makeDerivedState(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 15_000,
    downrange: 8_000,
    speed: 650,
    groundSpeed: 640,
    verticalSpeed: -300,
    mach: 2.1,
    dynamicPressure: 12_000,
    axialAccel: 2.5,
    aoa: 0.05,
    mass: 350_000,
    airDensity: 0.5,
    pitch: Math.PI / 2,
    yaw: 0,
    roll: 0,
    enuPosition: { x: 0, y: 0, z: 15_000 },
    enuVelocity: { x: 0, y: 0, z: -300 },
    comOffset: 15,
    inertia: { x: 1e6, y: 5e7, z: 5e7 },
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 15_000,
  }
}

function makeDebug(overrides: Partial<GuidanceDebug> = {}): GuidanceDebug {
  return {
    tGo: NaN,
    zem: NaN,
    zev: NaN,
    ignitionMargin: NaN,
    ignitionAltitude: NaN,
    impactPointError: NaN,
    saturated: [],
    iterations: 0,
    reason: '',
    ...overrides,
  }
}

function makeCommand(overrides: Partial<GuidanceCommand> = {}): GuidanceCommand {
  return {
    phase: 'LANDING_BURN',
    aCmd: { x: 0, y: 0, z: 0 },
    qCmd: { w: 1, x: 0, y: 0, z: 0 },
    engineCount: 1,
    throttle: 0.6,
    debug: makeDebug(),
    ...overrides,
  }
}

describe('createReadouts', () => {
  it('胶囊读数：SPEED / ALTITUDE / DESCENT / DOWNRANGE 四项', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    readouts.update(
      makeVehicleState(),
      makeDerivedState({ groundSpeed: 650, altitude: 15_000, verticalSpeed: -300, downrange: 8_000 }),
      makeCommand(),
      store,
    )
    const capsules = Array.from(readouts.capsuleElement.querySelectorAll('.ui-capsule'))
    expect(capsules.length).toBe(4)

    const labels = capsules.map((c) => c.querySelector('.ui-capsule__label')?.textContent)
    expect(labels).toEqual(['SPEED', 'ALTITUDE', 'DESCENT', 'DOWNRANGE'])

    const values = capsules.map((c) => c.querySelector('.ui-capsule__value')?.textContent)
    expect(values[0]).toBe('650.0')
    expect(values[1]).toBe('15.0') // km
    expect(values[2]).toBe('-300.0')
    expect(values[3]).toBe('8.0') // km
  })

  it('SPEED 胶囊用对地速度而非 ECI 惯性速度——箭体触地停稳时二者差值最能暴露参考系错误', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    // 模拟箭体已停稳：groundSpeed = 0，但 speed（ECI）仍残留卡纳维拉尔角自转牵连 ~409 m/s。
    // 若胶囊错用 derived.speed，会显示一个物理上不可能的非零"停稳速度"。
    readouts.update(makeVehicleState(), makeDerivedState({ speed: 409.1, groundSpeed: 0 }), makeCommand(), store)
    const speedValue = readouts.capsuleElement.querySelector('.ui-capsule__value')?.textContent
    expect(speedValue).toBe('0.0')
    expect(speedValue).not.toBe('409.1')
  })

  it('四只仪表的圆弧按各自量程填充，下降率读数保留符号', () => {
    const readouts = createReadouts()
    readouts.update(
      makeVehicleState(),
      makeDerivedState({ groundSpeed: 1250, altitude: -100, verticalSpeed: -125, downrange: 150_000 }),
      makeCommand(),
      createTelemetryStore(),
    )
    const dials = [...readouts.capsuleElement.querySelectorAll('.ui-capsule')]
    expect(dials.map(dial => dial.querySelector('.ui-capsule__progress')?.getAttribute('stroke-dashoffset')))
      .toEqual(['50', '100', '75', '0'])
    expect(dials.map(dial => dial.querySelector('.ui-capsule__value')?.textContent))
      .toEqual(['1250.0', '-0.1', '-125.0', '150.0'])
  })

  it('制导四项：NaN 走占位符而不是 "NaN"', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    readouts.update(makeVehicleState(), makeDerivedState(), makeCommand({ debug: makeDebug() }), store)
    const text = readouts.leftElement.textContent ?? ''
    expect(text).not.toContain('NaN')
    expect(text).toContain('—')
  })

  it('制导四项：有限值时展示 t_go / ZEM / ZEV / 减速余量', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    readouts.update(
      makeVehicleState(),
      makeDerivedState(),
      makeCommand({ debug: makeDebug({ tGo: 12.34, zem: 5.6, zev: 1.2, ignitionMargin: -3.4 }) }),
      store,
    )
    const text = readouts.leftElement.textContent ?? ''
    expect(text).toContain('12.3')
    expect(text).toContain('5.6')
    expect(text).toContain('1.2')
    expect(text).toContain('-3.4')
  })

  it('debug.saturated 非空时制导行带告警样式', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    readouts.update(
      makeVehicleState(),
      makeDerivedState(),
      makeCommand({ debug: makeDebug({ saturated: ['throttle_min'] }) }),
      store,
    )
    const alertRows = readouts.leftElement.querySelectorAll('.ui-guidance__row--alert')
    expect(alertRows.length).toBeGreaterThan(0)
  })

  it('剖面 sparkline：3 条 canvas（高度/速度/推进剂）', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    readouts.update(makeVehicleState(), makeDerivedState(), makeCommand(), store)
    const canvases = readouts.leftElement.querySelectorAll('canvas')
    expect(canvases.length).toBe(3)
  })

  it('update 在有采样数据、真实 canvas 环境下不抛异常（jsdom 无 2d 上下文时也要容错）', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    for (let i = 0; i < 50; i++) {
      store.record({
        t: i,
        state: makeVehicleState({ t: i }),
        derived: makeDerivedState({ altitude: 20_000 - i * 100 }),
        actuator: {
          throttleActual: 0.6,
          enginesFiring: 1,
          gimbalPitch: 0,
          gimbalYaw: 0,
          gridfinActual: [0, 0, 0, 0],
          rcsTorque: { x: 0, y: 0, z: 0 },
          rcsFiring: false,
          legDeployRatio: 0,
          gridfinDeployRatio: 1,
        },
        debug: makeDebug(),
      })
    }
    expect(() => readouts.update(makeVehicleState(), makeDerivedState(), makeCommand(), store)).not.toThrow()
  })

  it('update 幂等：同一快照连调两次 DOM 结果一致', () => {
    const readouts = createReadouts()
    const store = createTelemetryStore()
    const state = makeVehicleState()
    const derived = makeDerivedState()
    const command = makeCommand()
    readouts.update(state, derived, command, store)
    const firstLeft = readouts.leftElement.innerHTML
    const firstCapsule = readouts.capsuleElement.innerHTML
    readouts.update(state, derived, command, store)
    expect(readouts.leftElement.innerHTML).toBe(firstLeft)
    expect(readouts.capsuleElement.innerHTML).toBe(firstCapsule)
  })

  it('dispose 不抛异常', () => {
    const readouts = createReadouts()
    expect(() => readouts.dispose()).not.toThrow()
  })
})
