// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { ActuatorState, DerivedState, FlightOutcome, VehicleState } from '@/types'
import { STARSHIP_SPEC } from '@/vehicle/starship'
import {
  createAttitudePanel,
  createEnginePanel,
  createStatusBar,
  createTelemetryPanel,
  formatDegrees,
  formatNumber,
} from './panels'

function readRowValue(root: HTMLElement, label: string): string | null | undefined {
  const rows = Array.from(root.querySelectorAll('.ui-row'))
  const match = rows.find((row) => row.querySelector('.ui-row__label')?.textContent === label)
  return match?.querySelector('.ui-row__value')?.textContent
}

/** 读取带 tick 标尺（gauges.ts createTickScale）按标签匹配后的数值文本。 */
function readGaugeValue(root: HTMLElement, label: string): string | null | undefined {
  const gauges = Array.from(root.querySelectorAll('.ui-gauge'))
  const match = gauges.find((g) => g.querySelector('.ui-gauge__label')?.textContent === label)
  return match?.querySelector('.ui-gauge__value')?.textContent
}

function makeVehicleState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 123.4,
    r: { x: 0, y: 0, z: 6_378_137 },
    v: { x: 100, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0.1, y: 0.2, z: 0.3 },
    mProp: 200_000,
    mRcs: 150,
    phase: 'GRAVITY_TURN',
    ...overrides,
  }
}

function makeDerivedState(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 15_000,
    downrange: 8_000,
    speed: 650,
    groundSpeed: 640,
    verticalSpeed: 300,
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
    enuVelocity: { x: 0, y: 0, z: 300 },
    comOffset: 15,
    inertia: { x: 1e6, y: 5e7, z: 5e7 },
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 15_000,
  }
}

function makeActuatorState(overrides: Partial<ActuatorState> = {}): ActuatorState {
  return {
    throttleActual: 0.8,
    enginesFiring: 3,
    gimbalPitch: 0.02,
    gimbalYaw: -0.01,
    gridfinActual: [0.1, -0.1, 0.05, -0.05],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 1,
    ...overrides,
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

describe('数值格式化', () => {
  it('formatNumber 对有限数按位数格式化', () => {
    expect(formatNumber(12.345, 1)).toBe('12.3')
    expect(formatNumber(0, 0)).toBe('0')
    // 舍入到全零时不显示负号：触地瞬间高度是 −0.003 m，"−0.0" 读起来像不存在
    // 的"负高度"，实际只是舍入伪影。真正的负值仍须保留符号。
    expect(formatNumber(-0.003, 1)).toBe('0.0')
    expect(formatNumber(-0, 1)).toBe('0.0')
    expect(formatNumber(-0.06, 1)).toBe('-0.1')
    expect(formatNumber(-1.2, 1)).toBe('-1.2')
  })

  it('formatNumber 对 NaN / Infinity 显示占位符而非 "NaN" / "Infinity"', () => {
    expect(formatNumber(NaN, 1)).toBe('—')
    expect(formatNumber(Infinity, 1)).toBe('—')
    expect(formatNumber(-Infinity, 1)).toBe('—')
    expect(formatNumber(NaN)).not.toContain('NaN')
    expect(formatNumber(Infinity)).not.toContain('Infinity')
  })

  it('formatDegrees 把弧度转换为角度', () => {
    expect(formatDegrees(Math.PI / 2, 1)).toBe('90.0')
    expect(formatDegrees(Math.PI, 0)).toBe('180')
  })

  it('formatDegrees 对 NaN 显示占位符', () => {
    expect(formatDegrees(NaN)).toBe('—')
  })
})

describe('遥测面板', () => {
  it('飞船以再入计时显示 EI+mm:ss，切回旧箭型恢复秒数与单位', () => {
    const panel = createTelemetryPanel()
    panel.update(makeVehicleState({ t: 3661 }), makeDerivedState(), 'STARSHIP')
    expect(readRowValue(panel.element, '再入计时')).toBe('EI+61:01')
    expect(panel.element.querySelector('.ui-row__unit')!.textContent).toBe('')
    panel.update(makeVehicleState({ t: 3661 }), makeDerivedState(), 'FALCON9')
    expect(readRowValue(panel.element, 'T+')).toBe('3661.0')
    expect(panel.element.querySelector('.ui-row__unit')!.textContent).toBe('s')
  })
  it('渲染出关键字段的期望文本', () => {
    const panel = createTelemetryPanel()
    const state = makeVehicleState({ t: 447.2 })
    const derived = makeDerivedState({ altitude: 15_000, mach: 2.1, dynamicPressure: 12_000 })
    panel.update(state, derived)

    expect(readRowValue(panel.element, 'T+')).toBe('447.2')
    expect(readRowValue(panel.element, '高度')).toBe('15000')
    expect(readRowValue(panel.element, '马赫数')).toBe('2.10')
    // 动压面板按 kPa 显示：12000 Pa = 12.00 kPa
    expect(readRowValue(panel.element, '动压 q̄')).toBe('12.00')
  })

  it('NaN 字段显示占位符，不显示 "NaN"', () => {
    const panel = createTelemetryPanel()
    panel.update(makeVehicleState(), makeDerivedState({ mach: NaN, axialAccel: Infinity }))
    expect(readRowValue(panel.element, '马赫数')).toBe('—')
    expect(readRowValue(panel.element, '轴向过载')).toBe('—')
  })

  it('update 幂等：同一快照连调两次 DOM 结果一致', () => {
    const panel = createTelemetryPanel()
    const state = makeVehicleState()
    const derived = makeDerivedState()
    panel.update(state, derived)
    const first = panel.element.innerHTML
    panel.update(state, derived)
    expect(panel.element.innerHTML).toBe(first)
  })
})

describe('姿态面板', () => {
  it('俯仰角用带 tick 的标尺显示（doc 10 症状 3 的正解），不再是纯文本行', () => {
    const panel = createAttitudePanel()
    panel.update(makeVehicleState(), makeDerivedState({ pitch: Math.PI / 2 }))
    expect(readGaugeValue(panel.element, '俯仰')).toBe('90.0°')
  })

  it('攻角同样用带 tick 的标尺显示', () => {
    const panel = createAttitudePanel()
    panel.update(makeVehicleState(), makeDerivedState({ aoa: 0.1 }))
    expect(readGaugeValue(panel.element, '攻角')).toContain('5.7')
  })

  it('体轴角速度按度/秒显示', () => {
    const panel = createAttitudePanel()
    panel.update(makeVehicleState({ w: { x: Math.PI, y: 0, z: 0 } }), makeDerivedState())
    expect(readRowValue(panel.element, '滚转角速度')).toBe('180.0')
  })
})

describe('发动机面板', () => {
  it('飞船参数和图表共用六台展示口径，真空机始终不点亮', () => {
    const panel = createEnginePanel()
    panel.update(makeActuatorState({ enginesFiring: 3 }), STARSHIP_SPEC)
    expect(panel.element.textContent).toContain('点火 3 / 6 台（可用海平面机 3 台）')
    expect(panel.element.querySelectorAll('.ui-engine-light').length).toBe(6)
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(3)
  })
  it('按 enginesFiring 点亮对应数量的指示灯', () => {
    const panel = createEnginePanel()

    panel.update(makeActuatorState({ enginesFiring: 0 }))
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(0)

    panel.update(makeActuatorState({ enginesFiring: 1 }))
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(1)

    panel.update(makeActuatorState({ enginesFiring: 3 }))
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(3)

    panel.update(makeActuatorState({ enginesFiring: 9 }))
    expect(panel.element.querySelectorAll('.ui-engine-light--on').length).toBe(9)
  })

  it('节流用带 tick 的标尺显示 throttleActual（百分比）', () => {
    const panel = createEnginePanel()
    panel.update(makeActuatorState({ throttleActual: 0.4 }))
    expect(readGaugeValue(panel.element, '节流')).toBe('40.0%')
  })

  it('节流被夹到下限时指针转橙', () => {
    const panel = createEnginePanel()
    panel.setThrottleLimit(40)
    panel.update(makeActuatorState({ throttleActual: 0.4 }))
    const needle = panel.element.querySelector('.ui-gauge__needle') as HTMLElement
    expect(needle.classList.contains('ui-gauge__needle--alert')).toBe(true)

    panel.update(makeActuatorState({ throttleActual: 0.8 }))
    expect(needle.classList.contains('ui-gauge__needle--alert')).toBe(false)
  })

  it('RCS 喷气状态切换文本', () => {
    const panel = createEnginePanel()
    panel.update(makeActuatorState({ rcsFiring: true }))
    expect(readRowValue(panel.element, 'RCS')).toBe('喷气中')
    panel.update(makeActuatorState({ rcsFiring: false }))
    expect(readRowValue(panel.element, 'RCS')).toBe('关闭')
  })

  it('update 幂等：同一快照连调两次 DOM 结果一致', () => {
    const panel = createEnginePanel()
    const actuator = makeActuatorState()
    panel.update(actuator)
    const first = panel.element.innerHTML
    panel.update(actuator)
    expect(panel.element.innerHTML).toBe(first)
  })
})

describe('状态条', () => {
  it('outcome 为 null 时不显示终局横幅', () => {
    const bar = createStatusBar()
    bar.update({
      phase: 'GRAVITY_TURN',
      recoveryMode: 'RTLS',
      paused: false,
      atStart: false,
      outcome: null,
      stopReason: null,
    })
    const banner = bar.element.querySelector('.ui-verdict') as HTMLElement
    expect(banner.style.display).toBe('none')
  })

  it('outcome 非 null 时高亮显示 verdict', () => {
    const bar = createStatusBar()
    bar.update({
      phase: 'TOUCHDOWN',
      recoveryMode: 'ASDS',
      paused: false,
      atStart: false,
      outcome: makeOutcome({ verdict: 'SUCCESS' }),
      stopReason: 'TOUCHDOWN',
    })
    const banner = bar.element.querySelector('.ui-verdict') as HTMLElement
    expect(banner.style.display).not.toBe('none')
    expect(banner.classList.contains('ui-verdict--success')).toBe(true)
    expect(banner.textContent).toContain('成功着陆')
  })

  it('暂停状态显示徽标', () => {
    const bar = createStatusBar()
    bar.update({
      phase: 'COAST',
      recoveryMode: 'RTLS',
      paused: true,
      atStart: false,
      outcome: null,
      stopReason: null,
    })
    const badge = bar.element.querySelector('.ui-statusbar__badge--paused') as HTMLElement
    expect(badge.style.display).not.toBe('none')
    expect(badge.textContent).toBe('已暂停')
  })

  it('尚未起跑时徽标写「待发射」——页面加载即暂停，写"已暂停"会读成有人把它停了', () => {
    const bar = createStatusBar()
    bar.update({
      phase: 'PRELAUNCH',
      recoveryMode: 'RTLS',
      paused: true,
      atStart: true,
      outcome: null,
      stopReason: null,
    })
    const badge = bar.element.querySelector('.ui-statusbar__badge--paused') as HTMLElement
    expect(badge.style.display).not.toBe('none')
    expect(badge.textContent).toBe('待发射')
  })
})

it('飞船热流、热载和总过载使用独立单位显示，旧箭型隐藏', () => {
  const panel = createTelemetryPanel()
  panel.update(makeVehicleState(), makeDerivedState({ heatFlux: 250000, heatLoad: 12500000, gLoad: 2.4 }))
  expect(readRowValue(panel.element, '驻点热流')).toBe('250.00')
  expect(readRowValue(panel.element, '累计热载')).toBe('12.500')
  expect(readRowValue(panel.element, '非引力过载')).toBe('2.40')
  const row = Array.from(panel.element.querySelectorAll('.ui-row')).find((item) => item.textContent?.includes('驻点热流'))!
  expect(row.parentElement!.hidden).toBe(false)
  panel.update(makeVehicleState(), makeDerivedState())
  expect(row.parentElement!.hidden).toBe(true)
})
