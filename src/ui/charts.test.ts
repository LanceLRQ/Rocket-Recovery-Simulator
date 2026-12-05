// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { STARSHIP_SPEC } from '@/vehicle/starship'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import type {
  ActuatorState,
  DerivedState,
  FlightEvent,
  GuidanceDebug,
  TelemetrySample,
  VehicleState,
} from '@/types'
import type { DecisionEntry, TelemetryView } from '@/sim/telemetry'
import { createChartsPanel, speedAltitudeSeries, suicideBurnSpeed } from './charts'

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
    const result = suicideBurnSpeed(FALCON9_SPEC, 200, 30_000, 1)
    expect(result).toBeCloseTo(85.6972, 3)
    expect(Math.abs(result - 106.1446)).toBeGreaterThan(15)
  })

  it('3 台发动机、不同高度与质量下同样满足净减速度公式', () => {
    // 手算：thrustAccel = 845000*3*1.0/120000 = 21.125 m/s²
    //       netDecel = 21.125 - 9.80665 = 11.31835 m/s²
    //       v = sqrt(2*11.31835*500) ≈ 106.3877 m/s
    const result = suicideBurnSpeed(FALCON9_SPEC, 500, 120_000, 3)
    expect(result).toBeCloseTo(106.3877, 3)
  })

  it('净减速度 <= 0（推力不足以克服重力）时返回 NaN', () => {
    // thrustAccel = 845000*1*1.0/300000 ≈ 2.8167 m/s² < g0，无解
    expect(Number.isNaN(suicideBurnSpeed(FALCON9_SPEC, 200, 300_000, 1))).toBe(true)
  })

  it('高度为 0 时边界速度为 0（净减速度为正的前提下）', () => {
    expect(suicideBurnSpeed(FALCON9_SPEC, 0, 30_000, 1)).toBeCloseTo(0, 6)
  })

  it('非法输入（负高度 / 非正质量 / NaN）返回 NaN', () => {
    expect(Number.isNaN(suicideBurnSpeed(FALCON9_SPEC, -10, 30_000, 1))).toBe(true)
    expect(Number.isNaN(suicideBurnSpeed(FALCON9_SPEC, 200, 0, 1))).toBe(true)
    expect(Number.isNaN(suicideBurnSpeed(FALCON9_SPEC, 200, NaN, 1))).toBe(true)
    expect(Number.isNaN(suicideBurnSpeed(FALCON9_SPEC, NaN, 30_000, 1))).toBe(true)
  })
})

// ============================================================
// speedAltitudeSeries：参考系与切触关系
//
// 这两条测试守的是 docs/06 D12：弹道一侧曾误用 `derived.speed`（ECI 惯性
// 速度）去对 `suicideBurnSpeed` 解出的当地速度，两者不同参考系。它没被任何
// 既有测试拦住，因为 jsdom 无 2D 画布后端、绘制整体是 no-op——所以断言必须
// 落在纯函数返回的数据序列上，而不是画布上。
// ============================================================

describe('speedAltitudeSeries', () => {
  it('弹道取对地速度而非 ECI 惯性速度', () => {
    // 两者差 400 m/s，量级远大于任何数值噪声：误用 ECI 会立刻被测出。
    const samples = [
      makeSample(0, { altitude: 1_000, speed: 600, groundSpeed: 200 }),
      makeSample(1, { altitude: 500, speed: 550, groundSpeed: 150 }),
    ]
    const series = speedAltitudeSeries(FALCON9_SPEC, samples, 1)
    expect(series.trajectory.map((p) => p.speed)).toEqual([200, 150])
  })

  it('速度域按对地速度定标，不被 ECI 速度撑大', () => {
    const samples = [makeSample(0, { altitude: 1_000, speed: 2_000, groundSpeed: 100 })]
    const [, vMax] = speedAltitudeSeries(FALCON9_SPEC, samples, 1).speedDomain
    expect(vMax).toBeLessThan(200)
  })

  it('非负高度和速度的域从零起，顶部保留 6% 留白', () => {
    const samples = [makeSample(0, { altitude: 2_000, groundSpeed: 300 })]
    const { altitudeDomain, speedDomain } = speedAltitudeSeries(FALCON9_SPEC, samples, 1)
    expect(altitudeDomain).toEqual([0, 2120])
    expect(speedDomain).toEqual([0, 318])
  })

  it('零值域保留绘图空间，真实负高度按样本下界留白', () => {
    const samples = [makeSample(0, { altitude: 0, groundSpeed: 0 })]
    const { altitudeDomain, speedDomain } = speedAltitudeSeries(FALCON9_SPEC, samples, 1)
    expect(altitudeDomain).toEqual([0, 1])
    expect(speedDomain).toEqual([0, 1])
    const belowGround = [...samples, makeSample(1, { altitude: -10, groundSpeed: 0 })]
    expect(speedAltitudeSeries(FALCON9_SPEC, belowGround, 1).altitudeDomain).toEqual([-10.6, 0.6])
  })

  it('边界曲线沿高度域采样，且落在净减速度有解的高度上', () => {
    const samples = [makeSample(0, { altitude: 2_000, groundSpeed: 300 })]
    const series = speedAltitudeSeries(FALCON9_SPEC, samples, 1, 8)
    expect(series.boundary.length).toBeGreaterThan(0)
    for (const p of series.boundary) {
      expect(p.altitude).toBeGreaterThanOrEqual(0)
      expect(Number.isFinite(p.speed)).toBe(true)
      expect(p.speed).toBeCloseTo(suicideBurnSpeed(FALCON9_SPEC, p.altitude, 30_000, 1), 6)
    }
  })

  it('恒推力减速的理想 hoverslam 弹道与边界处处重合（切触关系成立）', () => {
    // 构造一条正好贴着边界的下降：v(h) = sqrt(2·a_net·h)，a_net 用与
    // suicideBurnSpeed 相同的净减速度定义。质量固定，避免边界随质量漂移。
    const mass = 30_000
    const thrustAccel = (845_000 * 1 * 1.0) / mass
    const netDecel = thrustAccel - 9.80665
    const samples = [2_000, 1_500, 1_000, 500, 100, 0].map((h, i) =>
      makeSample(i, { altitude: h, groundSpeed: Math.sqrt(2 * netDecel * h), mass }),
    )
    const series = speedAltitudeSeries(FALCON9_SPEC, samples, 1)
    for (const p of series.trajectory) {
      const boundary = suicideBurnSpeed(FALCON9_SPEC, p.altitude, mass, 1)
      expect(Math.abs(p.speed - boundary)).toBeLessThan(1e-6)
    }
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
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 5_000,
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

/** 单个遥测样本，只关心 derived 里的几个字段，其余走默认值。 */
function makeSample(t: number, derived: Partial<DerivedState>): TelemetrySample {
  return {
    t,
    state: makeVehicleState(t),
    derived: makeDerivedState(derived),
    actuator: makeActuatorState(),
    debug: FAKE_DEBUG,
  }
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
    allDecisions: () => decisions,
    totalRecorded: () => samples.length,
    totalDecisionsRecorded: () => decisions.length,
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
    expect(() => panel.update(makeFakeView([]), 1, FALCON9_SPEC)).not.toThrow()
  })

  it('update() 在有样本、jsdom 缺少 2D 画布后端时仍不抛出异常', () => {
    const panel = createChartsPanel()
    const view = makeFakeView(makeSamples(30), [
      { t: 1, phase: 'AERO_DESCENT', label: '气动下降开始', snapshot: { altitude: 5000, speed: 200, mach: 0.6, dynamicPressure: 8000, mass: 30000 } },
    ])
    expect(() => panel.update(view, 1, FALCON9_SPEC)).not.toThrow()
  })

  it('update() 幂等：同一快照连续多次调用不抛出异常、不重复创建画布', () => {
    const panel = createChartsPanel()
    const view = makeFakeView(makeSamples(20))
    for (let i = 0; i < 6; i++) {
      panel.update(view, 3, FALCON9_SPEC)
    }
    expect(panel.element.querySelectorAll('.ui-chart__canvas').length).toBe(4)
  })

  it('dispose() 不抛出异常', () => {
    const panel = createChartsPanel()
    expect(() => panel.dispose()).not.toThrow()
  })
})

it('四张核心曲线始终显示，飞船的两张再入曲线默认收起', () => {
  const panel = createChartsPanel()
  const samples = makeSamples(20).map((sample) => ({ ...sample, derived: { ...sample.derived, heatFlux: 200000, gLoad: 2 } }))
  panel.update(makeFakeView(samples), 1, STARSHIP_SPEC)
  expect(panel.element.querySelectorAll('.ui-chart__canvas').length).toBe(6)
  expect(panel.element.querySelector('details')?.open).toBe(false)
  expect(panel.element.textContent).toContain('热流')
  expect(panel.element.textContent).toContain('非引力过载')
  panel.update(makeFakeView(samples), 1, FALCON9_SPEC)
  expect(panel.element.querySelectorAll('.ui-chart__canvas').length).toBe(4)
})

it('热流与过载曲线标注实际峰值，非负物理量刻度从零起', () => {
  const fillText = vi.fn()
  const ctx = new Proxy({ fillText }, { get(target, key) { return key in target ? target[key as keyof typeof target] : vi.fn() } })
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  try {
    const panel = createChartsPanel()
    const samples = makeSamples(3).map((sample, index) => ({ ...sample, derived: { ...sample.derived,
      dynamicPressure: 22000, heatFlux: [100000, 300000, 200000][index], gLoad: [1, 2, 3][index],
    } }))
    panel.update(makeFakeView(samples), 1, STARSHIP_SPEC)
    panel.element.querySelector('details')!.open = true
    panel.update(makeFakeView(samples), 1, STARSHIP_SPEC, true)
    const labels = fillText.mock.calls.map((call) => String(call[0]))
    expect(labels.some((label) => label.includes('峰值 300.00 kW/m²'))).toBe(true)
    expect(labels.some((label) => label.includes('峰值 3.00 g'))).toBe(true)
    expect(labels).toEqual(expect.arrayContaining(['0m', '0m/s', '0kPa']))
    expect(labels.filter(label => label === '0.0')).toHaveLength(2)
    expect(labels.filter(label => label.startsWith('-'))).toEqual([])
  } finally {
    spy.mockRestore()
  }
})

it('3× 屏幕上的工程曲线以 2× 像素尺寸绘制', () => {
  vi.stubGlobal('devicePixelRatio', 3)
  const setTransform = vi.fn()
  const ctx = new Proxy({ setTransform }, { get: (target, key) => key === 'setTransform' ? target.setTransform : vi.fn() })
  const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const panel = createChartsPanel()
  onTestFinished(() => { panel.dispose(); canvasContext.mockRestore(); vi.unstubAllGlobals() })
  panel.update(makeFakeView(makeSamples(3)), 1, FALCON9_SPEC, true)
  for (const canvas of panel.element.querySelectorAll('canvas')) {
    expect([canvas.width, canvas.height]).toEqual([560, 280])
  }
  expect(setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
})
