// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type {
  ActuatorState,
  DerivedState,
  FlightEvent,
  GuidanceDebug,
  TelemetrySample,
  VehicleState,
} from '@/types'
import type { DecisionEntry, TelemetryView } from '@/sim/telemetry'
import { createChartsPanel, suicideBurnSpeed } from './charts'

// ============================================================
// suicideBurnSpeed：期望值用独立算式手算（非直接复用被测函数），
// 确保"忘记减重力"这类实现错误会被测出来。
// ============================================================

describe('suicideBurnSpeed', () => {
  it('用净减速度（推力加速度 - 重力）而非推力加速度本身计算', () => {
    // 手算：thrustAccel = 845000*1*1.0/30000 = 28.16666...7 m/s²
    //       netDecel = 28.16666...7 - 9.80665 = 18.360016...7 m/s²
    //       v = sqrt(2*18.360016...7*200) ≈ 85.6972 m/s
    // 若实现误用推力加速度本身（未减重力），会得到 ≈106.1446 m/s，两者相差超过 20。
    const result = suicideBurnSpeed(200, 30_000, 1)
    expect(result).toBeCloseTo(85.6972, 3)
    expect(Math.abs(result - 106.1446)).toBeGreaterThan(15)
  })

  it('3 台发动机、不同高度与质量下同样满足净减速度公式', () => {
    // 手算：thrustAccel = 845000*3*1.0/120000 = 21.125 m/s²
    //       netDecel = 21.125 - 9.80665 = 11.31835 m/s²
    //       v = sqrt(2*11.31835*500) ≈ 106.3877 m/s
    const result = suicideBurnSpeed(500, 120_000, 3)
    expect(result).toBeCloseTo(106.3877, 3)
  })

  it('净减速度 <= 0（推力不足以克服重力）时返回 NaN', () => {
    // thrustAccel = 845000*1*1.0/300000 ≈ 2.8167 m/s² < g0，无解
    expect(Number.isNaN(suicideBurnSpeed(200, 300_000, 1))).toBe(true)
  })

  it('高度为 0 时边界速度为 0（净减速度为正的前提下）', () => {
    expect(suicideBurnSpeed(0, 30_000, 1)).toBeCloseTo(0, 6)
  })

  it('非法输入（负高度 / 非正质量 / NaN）返回 NaN', () => {
    expect(Number.isNaN(suicideBurnSpeed(-10, 30_000, 1))).toBe(true)
    expect(Number.isNaN(suicideBurnSpeed(200, 0, 1))).toBe(true)
    expect(Number.isNaN(suicideBurnSpeed(200, NaN, 1))).toBe(true)
    expect(Number.isNaN(suicideBurnSpeed(NaN, 30_000, 1))).toBe(true)
  })
})

// ============================================================
// createChartsPanel：DOM 结构与 update() 的健壮性
// ============================================================

function makeVehicleState(t: number, overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t,
    r: { x: 0, y: 0, z: 6_378_137 },
    v: { x: 0, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: 200_000,
    mRcs: 150,
    phase: 'AERO_DESCENT',
    ...overrides,
  }
}

function makeDerivedState(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 5_000,
    downrange: 1_000,
    speed: 200,
    groundSpeed: 195,
    verticalSpeed: -190,
    mach: 0.6,
    dynamicPressure: 8_000,
    axialAccel: 1.5,
    aoa: 0.02,
    mass: 30_000,
    airDensity: 0.6,
    pitch: 1.2,
    yaw: 0,
    roll: 0,
    enuPosition: { x: 0, y: 0, z: 5_000 },
    enuVelocity: { x: 0, y: 0, z: -190 },
    comOffset: 12,
    inertia: { x: 1e5, y: 1e6, z: 1e6 },
    ...overrides,
  }
}

function makeActuatorState(overrides: Partial<ActuatorState> = {}): ActuatorState {
  return {
    throttleActual: 0.7,
    enginesFiring: 1,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 1,
    ...overrides,
  }
}

const FAKE_DEBUG: GuidanceDebug = {
  tGo: 8,
  zem: 10,
  zev: 20,
  ignitionMargin: 0,
  ignitionAltitude: NaN,
  impactPointError: 5,
  saturated: [],
  iterations: 3,
  reason: '测试样本',
}

function makeSamples(count: number): TelemetrySample[] {
  const samples: TelemetrySample[] = []
  for (let i = 0; i < count; i++) {
    const t = i * 0.5
    const altitude = 5_000 - i * 20
    samples.push({
      t,
      state: makeVehicleState(t),
      derived: makeDerivedState({ altitude: Math.max(0, altitude), speed: 200 - i * 0.5 }),
      actuator: makeActuatorState({ throttleActual: 0.5 + (i % 10) / 20 }),
      debug: FAKE_DEBUG,
    })
  }
  return samples
}

function makeFakeView(samples: TelemetrySample[], events: FlightEvent[] = []): TelemetryView {
  const decisions: readonly DecisionEntry[] = []
  return {
    samples: () => samples,
    events: () => events,
    decisions: () => decisions,
    latest: () => samples[samples.length - 1] ?? null,
  }
}

describe('createChartsPanel', () => {
  it('构建出 4 张图表画布', () => {
    const panel = createChartsPanel()
    const canvases = panel.element.querySelectorAll('.ui-chart__canvas')
    expect(canvases.length).toBe(4)
  })

  it('update() 在无样本时不抛出异常', () => {
    const panel = createChartsPanel()
    expect(() => panel.update(makeFakeView([]), 1)).not.toThrow()
  })

  it('update() 在有样本、jsdom 缺少 2D 画布后端时仍不抛出异常', () => {
    const panel = createChartsPanel()
    const view = makeFakeView(makeSamples(30), [
      { t: 1, phase: 'AERO_DESCENT', label: '气动下降开始', snapshot: { altitude: 5000, speed: 200, mach: 0.6, dynamicPressure: 8000, mass: 30000 } },
    ])
    expect(() => panel.update(view, 1)).not.toThrow()
  })

  it('update() 幂等：同一快照连续多次调用不抛出异常、不重复创建画布', () => {
    const panel = createChartsPanel()
    const view = makeFakeView(makeSamples(20))
    for (let i = 0; i < 6; i++) {
      panel.update(view, 3)
    }
    expect(panel.element.querySelectorAll('.ui-chart__canvas').length).toBe(4)
  })

  it('dispose() 不抛出异常', () => {
    const panel = createChartsPanel()
    expect(() => panel.dispose()).not.toThrow()
  })
})
