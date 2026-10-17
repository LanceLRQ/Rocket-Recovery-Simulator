import { describe, it, expect } from 'vitest'
import type { ActuatorState, DerivedState, FlightEvent, FlightOutcome, GuidanceDebug, TelemetrySample, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createTelemetryStore, formatDecision, MAX_DECISIONS_FULL, MAX_SAMPLES } from './telemetry'
import { buildDecisionsCsv, buildExportBaseName, buildRunExportJson, buildSamplesCsv, type RunExportInput } from './exportRun'

// ============================================================
// 复用 telemetry.test.ts 的构造风格：本模块不 mock TelemetryView，
// 直接跑真实 createTelemetryStore()，这样"导出的到底是不是真实数据流"
// 这件事不会因为 mock 写错而自证。
// ============================================================

function makeState(t: number): VehicleState {
  return {
    t,
    r: V.create(6_400_000, 0, 0),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 1000,
    mRcs: 100,
    phase: 'AERO_DESCENT',
  }
}

function makeDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 1234.5,
    downrange: 0,
    speed: 0,
    groundSpeed: 87.654,
    verticalSpeed: -42.321,
    mach: 0.913,
    dynamicPressure: 5000.4,
    axialAccel: 0,
    aoa: 0,
    mass: 123456.78,
    airDensity: 1.2,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.zero(),
    enuVelocity: V.create(3, 4, -1), // hypot(3,4) = 5，便于断言 horizontalSpeed
    comOffset: 10,
    inertia: V.create(1, 1, 1),
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 1234.5,
  }
}

function makeActuator(overrides: Partial<ActuatorState> = {}): ActuatorState {
  return {
    throttleActual: 0.61234,
    enginesFiring: 1,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: V.zero(),
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
    ...overrides,
  }
}

function idleDebug(overrides: Partial<GuidanceDebug> = {}): GuidanceDebug {
  return {
    tGo: NaN,
    zem: NaN,
    zev: NaN,
    ignitionMargin: NaN,
    ignitionAltitude: NaN,
    impactPointError: NaN,
    saturated: [],
    iterations: 0,
    reason: '待发射',
    ...overrides,
  }
}

function makeSample(t: number, overrides: { derived?: Partial<DerivedState>; actuator?: Partial<ActuatorState> } = {}): TelemetrySample {
  return {
    t,
    state: makeState(t),
    derived: makeDerived(overrides.derived),
    actuator: makeActuator(overrides.actuator),
    debug: idleDebug(),
  }
}

function makeEvent(t: number, label: string): FlightEvent {
  return {
    t,
    phase: 'AERO_DESCENT',
    label,
    snapshot: { altitude: 1000, speed: 0, mach: 0, dynamicPressure: 0, mass: 1000 },
  }
}

function makeOutcome(overrides: Partial<FlightOutcome> = {}): FlightOutcome {
  return {
    verdict: 'SUCCESS',
    verticalSpeed: -1.2,
    horizontalSpeed: 0.5,
    targetMiss: 3.1,
    tiltAngle: 0.02,
    propellantRemaining: 1_500,
    ...overrides,
  }
}

/**
 * 极简 RFC 4180 解析器，只供测试验证转义是否可逆——不引入第三方 CSV 库。
 * 支持：引号包裹字段、内部双引号翻倍、字段内嵌逗号/换行。
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i++
        continue
      }
      field += ch
      i++
      continue
    }
    if (ch === '"') {
      inQuotes = true
      i++
      continue
    }
    if (ch === ',') {
      row.push(field)
      field = ''
      i++
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      i++
      continue
    }
    field += ch
    i++
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function baseInput(overrides: Partial<RunExportInput> = {}): RunExportInput {
  return {
    view: createTelemetryStore(),
    config: defaultSimConfig(),
    outcome: null,
    exportedAt: '2026-08-26T16:15:59.000Z',
    ...overrides,
  }
}

describe('buildSamplesCsv', () => {
  it('空数据时只返回表头，不抛异常', () => {
    const view = createTelemetryStore()
    const text = buildSamplesCsv(view)
    const rows = parseCsv(text)
    expect(rows.length).toBe(1)
    expect(rows[0]).toEqual([
      't',
      'altitude',
      'groundSpeed',
      'verticalSpeed',
      'horizontalSpeed',
      'mass',
      'throttle',
      'enginesFiring',
      'dynamicPressure',
      'mach',
      'heatFlux_W_m2',
      'heatLoad_J_m2',
      'gLoad_g',
    ])
  })

  it('热环境列保留 SI 量纲，旧箭型缺失值为空', () => {
    const view = createTelemetryStore()
    view.record(makeSample(1, { derived: { heatFlux: 123456.7, heatLoad: 12345678.9, gLoad: 2.345 } }))
    view.record(makeSample(2))
    const rows = parseCsv(buildSamplesCsv(view))
    expect(rows[1]!.slice(-3)).toEqual(['123456.7', '12345678.9', '2.345'])
    expect(rows[2]!.slice(-3)).toEqual(['', '', ''])
  })

  it('每行列数与表头一致，horizontalSpeed 按 hypot(enuVelocity.x, enuVelocity.y) 计算', () => {
    const view = createTelemetryStore()
    view.record(makeSample(12.345))
    const rows = parseCsv(buildSamplesCsv(view))
    expect(rows.length).toBe(2)
    const [header, data] = rows
    expect(data!.length).toBe(header!.length)

    const col = (name: string) => data![header!.indexOf(name)]!
    expect(Number(col('horizontalSpeed'))).toBeCloseTo(5, 6) // hypot(3,4) = 5
    expect(Number(col('altitude'))).toBeCloseTo(1234.5, 1)
    expect(Number(col('throttle'))).toBeCloseTo(0.6123, 4)
    expect(col('enginesFiring')).toBe('1')
  })

  it('数值不残留浮点噪声，四舍五入到 0 时不输出负号', () => {
    const view = createTelemetryStore()
    view.record(
      makeSample(0, {
        derived: { enuVelocity: V.create(-0.00001, 0, 0), verticalSpeed: -0.0000001 },
      }),
    )
    const rows = parseCsv(buildSamplesCsv(view))
    const [header, data] = rows
    const col = (name: string) => data![header!.indexOf(name)]!
    expect(col('horizontalSpeed')).not.toMatch(/^-/)
    expect(col('verticalSpeed')).not.toMatch(/^-/)
  })
})

describe('buildDecisionsCsv', () => {
  it('空数据时只返回表头，不抛异常', () => {
    const view = createTelemetryStore()
    const rows = parseCsv(buildDecisionsCsv(view))
    expect(rows.length).toBe(1)
    expect(rows[0]).toEqual([
      't',
      'phase',
      'tGo',
      'zem',
      'zev',
      'ignitionMargin',
      'ignitionAltitude',
      'impactPointError',
      'saturated',
      'iterations',
      'reason',
    ])
  })

  it('NaN 判据字段输出为空单元格，而不是字符串 "NaN"', () => {
    const view = createTelemetryStore()
    view.pushDecision(formatDecision(10, 'COAST', idleDebug(), 0, 0))
    const rows = parseCsv(buildDecisionsCsv(view))
    const [header, data] = rows
    const col = (name: string) => data![header!.indexOf(name)]!
    expect(col('tGo')).toBe('')
    expect(col('zem')).toBe('')
    expect(col('zev')).toBe('')
    expect(col('ignitionMargin')).toBe('')
    expect(col('ignitionAltitude')).toBe('')
    expect(col('impactPointError')).toBe('')
    expect(buildDecisionsCsv(view)).not.toContain('NaN')
  })

  it('saturated 用 | 连接', () => {
    const view = createTelemetryStore()
    view.pushDecision(formatDecision(10, 'LANDING_BURN', idleDebug({ saturated: ['throttle_max', 'gimbal_limit'] }), 1, 1))
    const rows = parseCsv(buildDecisionsCsv(view))
    const [header, data] = rows
    const col = (name: string) => data![header!.indexOf(name)]!
    expect(col('saturated')).toBe('throttle_max|gimbal_limit')
  })

  it('reason 含逗号/引号/换行时按 RFC 4180 转义，能被标准解析还原为原值', () => {
    const view = createTelemetryStore()
    const reason = '转向修正, 触发 "节流饱和"\n下一周期继续收敛'
    view.pushDecision(formatDecision(10, 'LANDING_BURN', idleDebug({ reason }), 1, 1))
    const text = buildDecisionsCsv(view)
    const rows = parseCsv(text)
    const [header, data] = rows
    const col = (name: string) => data![header!.indexOf(name)]!
    expect(col('reason')).toBe(reason)
    // 转义本身要符合 RFC 4180：含特殊字符的字段必须被双引号包裹，内部引号翻倍，
    // 直接在原始文本里核对转义结果（不经过 parseCsv，避免测试和实现共用同一套解析逻辑自证）
    expect(text).toContain('0,"转向修正, 触发 ""节流饱和""\n下一周期继续收敛"')
  })
})

describe('buildRunExportJson', () => {
  it('空数据时 meta 各计数为 0，不抛异常，且是合法 JSON', () => {
    const text = buildRunExportJson(baseInput())
    const doc = JSON.parse(text)
    expect(doc.meta.samples.totalRecorded).toBe(0)
    expect(doc.meta.samples.exported).toBe(0)
    expect(doc.meta.samples.decimated).toBe(false)
    expect(doc.meta.samples.decimationRatio).toBe(1)
    expect(doc.meta.decisions.totalRecorded).toBe(0)
    expect(doc.meta.decisions.exported).toBe(0)
    expect(doc.meta.decisions.truncated).toBe(false)
    expect(doc.meta.decisions.dropped).toBe(0)
    expect(doc.samples).toEqual([])
    expect(doc.decisions).toEqual([])
    expect(doc.outcome).toBeNull()
  })

  it('触发过 2:1 抽稀时，meta 如实标注 totalRecorded 与 exported 的差异', () => {
    const view = createTelemetryStore()
    const extra = 300
    const total = MAX_SAMPLES + extra
    for (let i = 0; i < total; i++) view.record(makeSample(i * 0.05))

    const doc = JSON.parse(buildRunExportJson(baseInput({ view })))
    expect(doc.meta.samples.totalRecorded).toBe(total)
    expect(doc.meta.samples.exported).toBe(view.samples().length)
    expect(doc.meta.samples.exported).toBeLessThan(total)
    expect(doc.meta.samples.decimated).toBe(true)
    expect(doc.meta.samples.decimationRatio).toBeCloseTo(total / view.samples().length, 6)
  })

  it('决策超过 MAX_DECISIONS_FULL 时，meta 能看出发生了 FIFO 丢弃', () => {
    const view = createTelemetryStore()
    const extra = 42
    const total = MAX_DECISIONS_FULL + extra
    for (let i = 0; i < total; i++) view.pushDecision(formatDecision(i, 'COAST', idleDebug(), 0, 0))

    const doc = JSON.parse(buildRunExportJson(baseInput({ view })))
    expect(doc.meta.decisions.totalRecorded).toBe(total)
    expect(doc.meta.decisions.exported).toBe(MAX_DECISIONS_FULL)
    expect(doc.meta.decisions.truncated).toBe(true)
    expect(doc.meta.decisions.dropped).toBe(extra)
  })

  it('NaN 判据字段经 JSON.stringify 变成 null（默认行为，可接受）', () => {
    const view = createTelemetryStore()
    view.pushDecision(formatDecision(1, 'COAST', idleDebug(), 0, 0))
    const doc = JSON.parse(buildRunExportJson(baseInput({ view })))
    expect(doc.decisions[0].debug.tGo).toBeNull()
  })

  it('outcome 与 events 原样透传', () => {
    const view = createTelemetryStore()
    view.pushEvent(makeEvent(1, 'Max-Q'))
    const outcome = makeOutcome()
    const doc = JSON.parse(buildRunExportJson(baseInput({ view, outcome })))
    expect(doc.events[0].label).toBe('Max-Q')
    expect(doc.outcome.verdict).toBe('SUCCESS')
  })
})

describe('buildExportBaseName', () => {
  it('按 falcon9-{回收模式}-T{秒}s-{yyyyMMdd}-{HHmmss}Z 生成，不含扩展名', () => {
    const view = createTelemetryStore()
    view.record(makeSample(569.4))
    const name = buildExportBaseName(
      baseInput({ view, config: { ...defaultSimConfig(), recoveryMode: 'ASDS' }, exportedAt: '2026-08-26T16:15:59.000Z' }),
    )
    expect(name).toBe('falcon9-ASDS-T569s-20260826-161559Z')
    expect(name).not.toContain('.')
  })

  it('无采样数据时 T 部分为 0，不抛异常', () => {
    const name = buildExportBaseName(baseInput({ config: { ...defaultSimConfig(), recoveryMode: 'RTLS' } }))
    expect(name).toBe('falcon9-RTLS-T0s-20260826-161559Z')
  })
})
