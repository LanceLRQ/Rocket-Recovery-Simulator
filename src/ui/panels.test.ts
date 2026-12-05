// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import type { ActuatorState, DerivedState, FlightOutcome } from '@/types'
import { STARSHIP_SPEC } from '@/vehicle/starship'
import {
  createAttitudePanel,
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

it.each([
  ['CAUGHT', '网系软捕获', 'Net Caught'],
  ['HARD_CATCH', '网系硬捕获', 'Hard Net Catch'],
  ['MISSED_ARMS', '未入网', 'Missed Net'],
  ['TOWER_STRIKE', '撞击龙门架', 'Gantry Strike'],
] as const)('网系结果 %s 使用双语网系判定与对应终局指标', (verdict, zh, en) => {
  onTestFinished(resetLocaleForTests)
  const panel = createStatusBar()
  const caught = verdict === 'CAUGHT' || verdict === 'HARD_CATCH'
  const stopReason = caught ? 'CATCH' : 'TOUCHDOWN'
  const outcome = makeOutcome({
    verdict,
    catchOffset: verdict === 'TOWER_STRIKE' ? undefined : { closing: 0.32, alongArm: -0.18 },
  })
  const data = { vehicle: 'CZ10B', recoveryMode: 'NET_CATCH', phase: stopReason, paused: true, atStart: false, stopReason, outcome } as const
  if (caught) {
    panel.update({ ...data, stopReason: null, outcome: null })
    expect(panel.element.querySelector('.ui-statusbar__phase')?.textContent).toContain('悬吊缓冲')
  }
  panel.update(data)
  expect(panel.element.querySelector('.ui-verdict__title')?.textContent).toBe(zh)
  if (caught) expect(panel.element.querySelector('.ui-statusbar__phase')?.textContent).toContain('已稳定悬吊')
  setLocale('en')
  panel.update(data)
  expect(panel.element.querySelector('.ui-verdict__title')?.textContent).toBe(en)
  expect(panel.element.querySelector('.ui-verdict__detail')?.textContent)
    .toContain(verdict === 'TOWER_STRIKE' ? 'Target Offset 3.1 m' : 'Hook North Offset -0.18 m')
})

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
  it('以 m、m/s、kPa 显示四项飞行读数', () => {
    const panel = createTelemetryPanel()
    panel.update(makeDerivedState({ altitude: 15_000, groundSpeed: 640, verticalSpeed: -300, dynamicPressure: 12_000 }))
    expect(readRowValue(panel.element, '高度')).toBe('15000')
    expect(readRowValue(panel.element, '对地速度')).toBe('640.0')
    expect(readRowValue(panel.element, '垂直速度')).toBe('-300.0')
    expect(readRowValue(panel.element, '动压 q')).toBe('12.00')
  })

  it('无效字段显示占位符，重复快照保持幂等', () => {
    const panel = createTelemetryPanel()
    const derived = makeDerivedState({ groundSpeed: NaN, dynamicPressure: Infinity })
    panel.update(derived)
    expect(readRowValue(panel.element, '对地速度')).toBe('—')
    expect(readRowValue(panel.element, '动压 q')).toBe('—')
    const first = panel.element.innerHTML
    panel.update(derived)
    expect(panel.element.innerHTML).toBe(first)
  })
})

describe('姿态面板', () => {
  it('俯仰与攻角使用刻度，回显偏航及滚转', () => {
    const panel = createAttitudePanel()
    panel.update(makeDerivedState({ pitch: Math.PI / 2, aoa: 0.1, yaw: -Math.PI / 2, roll: Math.PI }), makeActuatorState())
    expect(readGaugeValue(panel.element, '俯仰')).toBe('90.0°')
    expect(readGaugeValue(panel.element, '攻角')).toContain('5.7')
    expect(readRowValue(panel.element, '偏航')).toBe('-90.0')
    expect(readRowValue(panel.element, '滚转')).toBe('180.0')
  })

  it('按箭型呈现实际的着陆腿、栅格翼或襟翼状态', () => {
    const panel = createAttitudePanel()
    const visible = () => Array.from(panel.element.querySelectorAll('.ui-row:not([hidden]) .ui-row__label'))
      .map(row => row.textContent)
    panel.update(makeDerivedState(), makeActuatorState({ legDeployRatio: 0.75, gridfinDeployRatio: 0.5 }))
    expect(visible()).toContain('着陆腿')
    expect(visible()).toContain('栅格翼展开')
    expect(visible()).not.toContain('襟翼偏角')
    expect(readRowValue(panel.element, '着陆腿')).toBe('75')
    expect(readRowValue(panel.element, '栅格翼展开')).toBe('50')

    panel.update(makeDerivedState(), makeActuatorState({ flapActual: [0, Math.PI / 4, Math.PI / 2, 0] }), STARSHIP_SPEC)
    expect(visible()).toContain('襟翼偏角')
    expect(visible()).not.toContain('着陆腿')
    expect(visible()).not.toContain('栅格翼展开')
    expect(readRowValue(panel.element, '襟翼偏角')).toBe('0 / 45 / 90 / 0')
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

  it.each([
    ['SUCCESS', 'success', '成功着陆'],
    ['HARD_LANDING', 'hard', '硬着陆'],
    ['CRASH', 'fail', '坠毁'],
    ['CAUGHT', 'success', '塔臂捕获成功'],
    ['HARD_CATCH', 'hard', '硬捕获'],
  ] as const)('按 %s 的严重程度显示着陆或捕获播报', (verdict, severity, title) => {
    const bar = createStatusBar()
    bar.update({
      phase: 'TOUCHDOWN',
      recoveryMode: 'ASDS',
      paused: false,
      atStart: false,
      outcome: makeOutcome({ verdict }),
      stopReason: 'TOUCHDOWN',
    })
    const banner = bar.element.querySelector('.ui-verdict') as HTMLElement
    expect(banner.style.display).not.toBe('none')
    expect(banner.className).toBe(`ui-verdict ui-verdict--${severity}`)
    expect(banner.querySelector('.ui-verdict__title')?.textContent).toContain(title)
    expect(banner.querySelectorAll('.ui-verdict__detail strong').length).toBeGreaterThan(0)
  })

  it('仅在终局提供快捷操作，切换语言时保留按钮和焦点', () => {
    onTestFinished(resetLocaleForTests)
    const onRetry = vi.fn()
    const onRewindLast = vi.fn()
    const onReturnHome = vi.fn()
    const bar = createStatusBar({ onRetry, onRewindLast, onReturnHome })
    document.body.appendChild(bar.element)
    onTestFinished(() => bar.element.remove())
    const flight = { phase: 'TOUCHDOWN', recoveryMode: 'RTLS', paused: true, atStart: false, flightTimeS: 20 } as const
    bar.update({ ...flight, outcome: null, stopReason: null })
    expect((bar.element.querySelector('.ui-verdict') as HTMLElement).style.display).toBe('none')

    const result = { ...flight, outcome: makeOutcome(), stopReason: 'TOUCHDOWN' } as const
    bar.update(result)
    const row = bar.element.querySelector<HTMLElement>('.ui-verdict__actions')!
    const buttons = [...row.querySelectorAll<HTMLButtonElement>('button:not([hidden])')]
    expect(row.hidden).toBe(false)
    expect(buttons.map(button => button.textContent)).toEqual(['重飞一次', '回看 -15s', '换任务'])
    expect(buttons.every(button => button.type === 'button' && button.firstElementChild?.getAttribute('aria-hidden') === 'true')).toBe(true)
    buttons.forEach(button => button.click())
    for (const callback of [onRetry, onRewindLast, onReturnHome]) expect(callback).toHaveBeenCalledExactlyOnceWith()

    buttons[1]!.focus()
    setLocale('en')
    bar.update(result)
    expect([...row.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Retry', 'Replay -15s', 'Lobby'])
    expect(row.closest('.ui-verdict')?.textContent).not.toMatch(/\p{Script=Han}/u)
    expect(document.activeElement).toBe(buttons[1])
  })

  it.each([undefined, 0, 1])('飞行时间为 %s 时隐藏回看和空操作行', flightTimeS => {
    const data = { phase: 'FAILED', recoveryMode: 'RTLS', paused: true, atStart: false, outcome: makeOutcome({ verdict: 'CRASH' }), stopReason: 'FAILED', flightTimeS } as const
    const bar = createStatusBar({ onRewindLast() {} })
    bar.update(data)
    const row = bar.element.querySelector<HTMLElement>('.ui-verdict__actions')!
    expect(row.hidden).toBe(true)
    expect(row.querySelector('button:not([hidden])')).toBeNull()
    bar.update({ ...data, flightTimeS: 1.01 })
    expect(row.hidden).toBe(false)
    expect(row.querySelector('button:not([hidden])')?.textContent).toBe('回看 -15s')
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

  it('尚未起跑时也显示已暂停徽标，并随语言切换', () => {
    onTestFinished(resetLocaleForTests)
    const bar = createStatusBar()
    const ready = {
      phase: 'PRELAUNCH',
      recoveryMode: 'RTLS',
      paused: true,
      atStart: true,
      outcome: null,
      stopReason: null,
    } as const
    bar.update(ready)
    const badge = bar.element.querySelector('.ui-statusbar__badge--paused') as HTMLElement
    expect(badge.style.display).not.toBe('none')
    expect(badge.textContent).toBe('已暂停')
    setLocale('en')
    bar.update(ready)
    expect(badge.textContent).toBe('Paused')
  })
})
