import { describe, it, expect } from 'vitest'
import type { ActuatorState, DerivedState, FlightEvent, GuidanceDebug, TelemetrySample, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { createTelemetryStore, formatDecision, MAX_DECISIONS, MAX_DECISIONS_FULL, MAX_SAMPLES } from './telemetry'

function makeState(t: number): VehicleState {
  return {
    t,
    r: V.create(6_400_000, 0, 0),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 1000,
    mRcs: 100,
    phase: 'COAST',
  }
}

function makeDerived(): DerivedState {
  return {
    altitude: 1000,
    terminalHeight: 1000,
    downrange: 0,
    speed: 0,
    groundSpeed: 0,
    verticalSpeed: 0,
    mach: 0,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 1000,
    airDensity: 1.2,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.zero(),
    enuVelocity: V.zero(),
    comOffset: 10,
    inertia: V.create(1, 1, 1),
  }
}

function makeActuator(): ActuatorState {
  return {
    throttleActual: 0,
    enginesFiring: 0,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: V.zero(),
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
  }
}

function idleDebug(): GuidanceDebug {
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
  }
}

function makeSample(t: number): TelemetrySample {
  return { t, state: makeState(t), derived: makeDerived(), actuator: makeActuator(), debug: idleDebug() }
}

function makeEvent(t: number, label: string): FlightEvent {
  return {
    t,
    phase: 'COAST',
    label,
    snapshot: { altitude: 1000, speed: 0, mach: 0, dynamicPressure: 0, mass: 1000 },
  }
}

describe('createTelemetryStore', () => {
  it('按时间截断三种数据并重建决策窗口，恢复关键帧计数', () => {
    const store = createTelemetryStore()
    for (let t = 0; t <= 300; t++) {
      store.record(makeSample(t))
      store.pushEvent(makeEvent(t, 'event'))
      store.pushDecision(formatDecision(t, 'COAST', idleDebug(), 0, 0))
    }
    store.truncateAfter(220 - 5e-10, { totalRecorded: 400, totalDecisionsRecorded: 500 })
    expect(store.latest()?.t).toBe(220)
    expect(store.events().at(-1)?.t).toBe(220)
    expect(store.allDecisions()).toHaveLength(221)
    expect(store.decisions()).toEqual(store.allDecisions().slice(-MAX_DECISIONS))
    expect(store.totalRecorded()).toBe(400)
    expect(store.totalDecisionsRecorded()).toBe(500)
    store.truncateAfter(2)
    expect(store.samples().map(sample => sample.t)).toEqual([0, 1, 2])
    expect(store.events()).toHaveLength(3)
    expect(store.decisions()).toEqual(store.allDecisions())
    expect(store.totalRecorded()).toBe(3)
    expect(store.totalDecisionsRecorded()).toBe(3)
  })

  it('新建时三条数据流均为空，累计计数也为 0', () => {
    const store = createTelemetryStore()
    expect(store.samples()).toEqual([])
    expect(store.events()).toEqual([])
    expect(store.decisions()).toEqual([])
    expect(store.allDecisions()).toEqual([])
    expect(store.totalRecorded()).toBe(0)
    expect(store.totalDecisionsRecorded()).toBe(0)
    expect(store.latest()).toBeNull()
  })

  it('单轮抽稀后点数减半，首尾时间跨度基本保持', () => {
    const store = createTelemetryStore()
    const extra = 500
    const total = MAX_SAMPLES + extra // 只触发一轮抽稀
    for (let i = 0; i < total; i++) store.record(makeSample(i * 0.05))

    const samples = store.samples()
    // 一轮抽稀后剩 1000 条，再追加 500 条未抽稀 = 1500
    expect(samples.length).toBe(MAX_SAMPLES / 2 + extra)
    // 抽稀只丢弃偶数索引，最早保留的应是原始第 2 个采样（索引 1），即 0.05s
    expect(samples[0]!.t).toBeCloseTo(0.05, 9)
    const lastT = (total - 1) * 0.05
    expect(samples[samples.length - 1]!.t).toBeCloseTo(lastT, 9)
  })

  it('多轮抽稀后点数仍有界，时间戳严格递增，最新样本不丢，且仍覆盖绝大部分时间跨度', () => {
    const store = createTelemetryStore()
    const total = MAX_SAMPLES * 3 + 17 // 触发多轮抽稀（约 5 轮）
    for (let i = 0; i < total; i++) store.record(makeSample(i * 0.05))

    const samples = store.samples()
    expect(samples.length).toBeLessThanOrEqual(MAX_SAMPLES)
    expect(samples.length).toBeGreaterThan(0)

    // 时间戳必须严格递增——抽稀不能打乱顺序或产生重复
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.t).toBeGreaterThan(samples[i - 1]!.t)
    }

    const lastT = (total - 1) * 0.05
    // 末个样本必须是最后一次 record 的那个，抽稀绝不能丢最新数据
    expect(samples[samples.length - 1]!.t).toBeCloseTo(lastT, 9)
    // 多轮抽稀会让最早的采样点随轮数向后漂移，但仍应远小于总时长的一小部分
    // （5 轮抽稀理论上首点漂移到 (2^5-1)*dt = 1.55s，远小于总时长 ~300s）
    expect(samples[0]!.t).toBeLessThan(lastT * 0.05)
  })

  it('抽稀不会丢弃最新记录的样本（latest 与最后一次 record 一致）', () => {
    const store = createTelemetryStore()
    for (let i = 0; i < MAX_SAMPLES; i++) store.record(makeSample(i))
    expect(store.latest()!.t).toBe(MAX_SAMPLES - 1)
    // 触发一次抽稀后继续记录
    store.record(makeSample(MAX_SAMPLES))
    expect(store.latest()!.t).toBe(MAX_SAMPLES)
    expect(store.samples().length).toBeLessThanOrEqual(MAX_SAMPLES)
  })

  it('events 全部保留，不做任何丢弃', () => {
    const store = createTelemetryStore()
    const count = 500
    for (let i = 0; i < count; i++) store.pushEvent(makeEvent(i, `event-${i}`))
    expect(store.events().length).toBe(count)
    expect(store.events()[0]!.label).toBe('event-0')
    expect(store.events()[count - 1]!.label).toBe(`event-${count - 1}`)
  })

  it('decisions 超过 MAX_DECISIONS 后按先进先出丢弃最旧的', () => {
    const store = createTelemetryStore()
    const total = MAX_DECISIONS + 50
    for (let i = 0; i < total; i++) {
      store.pushDecision(formatDecision(i, 'COAST', idleDebug(), 0, 0))
    }
    const decisions = store.decisions()
    expect(decisions.length).toBe(MAX_DECISIONS)
    // 最旧的 50 条（t = 0..49）应已被丢弃，第一条应是 t = 50
    expect(decisions[0]!.t).toBe(50)
    expect(decisions[decisions.length - 1]!.t).toBe(total - 1)
  })

  it('allDecisions 不受 200 条滚动窗口限制，decisions 仍保持窗口不变', () => {
    const store = createTelemetryStore()
    const total = MAX_DECISIONS + 300 // 远超滚动窗口，但远小于 MAX_DECISIONS_FULL
    for (let i = 0; i < total; i++) {
      store.pushDecision(formatDecision(i, 'COAST', idleDebug(), 0, 0))
    }
    // 决策日志面板依赖的滚动窗口语义不能变
    expect(store.decisions().length).toBe(MAX_DECISIONS)
    // 全量视图必须覆盖全程，一条都不能少
    const all = store.allDecisions()
    expect(all.length).toBe(total)
    expect(all[0]!.t).toBe(0)
    expect(all[all.length - 1]!.t).toBe(total - 1)
    expect(store.totalDecisionsRecorded()).toBe(total)
  })

  it('decisions 超过 MAX_DECISIONS_FULL 后，allDecisions 按先进先出丢弃最旧的，' + 'totalDecisionsRecorded 仍如实反映真实产生过的条数', () => {
    const store = createTelemetryStore()
    const extra = 37
    const total = MAX_DECISIONS_FULL + extra
    for (let i = 0; i < total; i++) {
      store.pushDecision(formatDecision(i, 'COAST', idleDebug(), 0, 0))
    }
    const all = store.allDecisions()
    // 兜底上限必须生效，不能无界增长
    expect(all.length).toBe(MAX_DECISIONS_FULL)
    // 最旧的 extra 条（t = 0..extra-1）应已被丢弃
    expect(all[0]!.t).toBe(extra)
    expect(all[all.length - 1]!.t).toBe(total - 1)
    // 累计计数不受截断影响，如实等于真实推送次数——
    // 消费方（导出）靠 totalDecisionsRecorded() - allDecisions().length 算出丢弃条数
    expect(store.totalDecisionsRecorded()).toBe(total)
    expect(store.totalDecisionsRecorded() - all.length).toBe(extra)
  })

  it('totalRecorded 如实反映 record() 调用次数，即便 samples() 已被抽稀变短', () => {
    const store = createTelemetryStore()
    const total = MAX_SAMPLES + 500 // 触发一轮抽稀
    for (let i = 0; i < total; i++) store.record(makeSample(i * 0.05))

    expect(store.samples().length).toBeLessThan(total) // 抽稀确实发生了
    expect(store.totalRecorded()).toBe(total) // 但累计计数不受影响
  })

  it('reset 清空全部数据流与累计计数', () => {
    const store = createTelemetryStore()
    store.record(makeSample(1))
    store.pushEvent(makeEvent(1, 'x'))
    store.pushDecision(formatDecision(1, 'COAST', idleDebug(), 0, 0))
    store.reset()
    expect(store.samples()).toEqual([])
    expect(store.events()).toEqual([])
    expect(store.decisions()).toEqual([])
    expect(store.allDecisions()).toEqual([])
    expect(store.totalRecorded()).toBe(0)
    expect(store.totalDecisionsRecorded()).toBe(0)
    expect(store.latest()).toBeNull()
  })
})

describe('formatDecision', () => {
  it('全部判据字段为 NaN 时，输出文本中不出现 "NaN"', () => {
    const entry = formatDecision(447.2, 'LANDING_BURN', idleDebug(), 0.87, 1)
    const text = entry.lines.join('\n')
    expect(text).not.toContain('NaN')
  })

  it('判据字段有效时正确格式化，且带符号量显示正负号', () => {
    const debug: GuidanceDebug = {
      tGo: 8.31,
      zem: 42.7,
      zev: 118.3,
      ignitionMargin: 0.4,
      ignitionAltitude: NaN,
      impactPointError: NaN,
      saturated: [],
      iterations: 3,
      reason: '保持当前推力剖面，横向误差收敛中',
    }
    const entry = formatDecision(447.2, 'LANDING_BURN', debug, 0.87, 1)

    expect(entry.lines[0]).toContain('T+ 447.2')
    expect(entry.lines[0]).toContain('[LANDING_BURN]')
    expect(entry.lines[0]).toContain('t_go=8.31s')
    expect(entry.lines[0]).toContain('ZEM=42.7m')
    expect(entry.lines[0]).toContain('ZEV=118.3m/s')

    const detailLine = entry.lines.find((l) => l.includes('节流'))
    expect(detailLine).toBeDefined()
    expect(detailLine).toContain('节流 87%')
    expect(detailLine).toContain('未饱和')
    expect(detailLine).toContain('+0.4 m/s')

    expect(entry.lines[entry.lines.length - 1]).toContain('→ 保持当前推力剖面，横向误差收敛中')
    expect(entry.hasSaturation).toBe(false)
  })

  it('饱和约束非空时 hasSaturation 为真，且约束名出现在文本中', () => {
    const debug: GuidanceDebug = { ...idleDebug(), saturated: ['throttle_max', 'gimbal_limit'] }
    const entry = formatDecision(10, 'LANDING_BURN', debug, 1, 1)
    expect(entry.hasSaturation).toBe(true)
    expect(entry.lines.join('\n')).toContain('throttle_max/gimbal_limit')
  })

  it('engineCount 为 0（发动机关闭）时不显示节流百分比', () => {
    const entry = formatDecision(10, 'COAST', idleDebug(), 0, 0)
    const text = entry.lines.join('\n')
    expect(text).not.toContain('节流')
    expect(text).toContain('发动机关闭')
  })

  it('若实现把 NaN 直接 toFixed 而不做跳过判断，本测试应能捕获（防自证）', () => {
    // 构造一个"仅 tGo 有效、其余均为 NaN"的场景：若实现漏判 zem/zev 中任意一个，
    // 结果文本会含 "NaN"，从而被上面的整体 not.toContain('NaN') 断言之外，
    // 这里额外精确比对第一行内容，确保不是因为其他字段掩盖了缺陷。
    const debug: GuidanceDebug = { ...idleDebug(), tGo: 5 }
    const entry = formatDecision(1, 'AERO_DESCENT', debug, 0.5, 1)
    expect(entry.lines[0]).toBe('T+ 1.0  [AERO_DESCENT]  t_go=5.00s')
  })
})
