// @vitest-environment jsdom
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import type {
  ActuatorState,
  DerivedState,
  FlightEvent,
  GuidanceCommand,
  GuidanceDebug,
  TelemetrySample,
  VehicleState,
} from '@/types'
import type { DecisionEntry, TelemetryView } from '@/sim/telemetry'
import { defaultSimConfig } from '@/vehicle/falcon9'
import type { UiCallbacks, UiSnapshot } from './index'
import { createDrawer } from './drawer'
import { refreshLocalized } from './localizedDom'

beforeEach(() => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  return () => { context.mockRestore() }
})

function makeVehicleState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 123.4,
    r: { x: 0, y: 0, z: 6_378_137 },
    v: { x: 100, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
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
    pitch: Math.PI / 4,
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

const FAKE_DEBUG: GuidanceDebug = {
  tGo: NaN,
  zem: NaN,
  zev: NaN,
  ignitionMargin: NaN,
  ignitionAltitude: NaN,
  impactPointError: NaN,
  saturated: [],
  iterations: 0,
  reason: '上升段无制导决策',
}

function makeCommand(): GuidanceCommand {
  return {
    phase: 'GRAVITY_TURN',
    aCmd: { x: 0, y: 0, z: 0 },
    qCmd: { w: 1, x: 0, y: 0, z: 0 },
    engineCount: 9,
    throttle: 1,
    debug: FAKE_DEBUG,
  }
}

function makeTelemetryView(overrides: Partial<TelemetryView> = {}): TelemetryView {
  const sample: TelemetrySample = {
    t: 123.4,
    state: makeVehicleState(),
    derived: makeDerivedState(),
    actuator: makeActuatorState(),
    debug: FAKE_DEBUG,
  }
  const samples: TelemetrySample[] = [sample]
  const events: FlightEvent[] = []
  const decisions: DecisionEntry[] = [
    {
      t: 123.4,
      phase: 'GRAVITY_TURN',
      debug: FAKE_DEBUG,
      lines: ['T+ 123.4  [GRAVITY_TURN]  重力转弯阶段'],
      hasSaturation: false,
    },
  ]
  return {
    samples: () => samples,
    events: () => events,
    decisions: () => decisions,
    allDecisions: () => decisions,
    totalRecorded: () => samples.length,
    totalDecisionsRecorded: () => decisions.length,
    latest: () => samples[samples.length - 1] ?? null,
    ...overrides,
  }
}

function makeSnapshot(overrides: Partial<UiSnapshot> = {}): UiSnapshot {
  const state = overrides.state ?? makeVehicleState()
  return {
    state,
    missionTimeS: state.t,
    derived: makeDerivedState(),
    actuator: makeActuatorState(),
    command: makeCommand(),
    telemetry: makeTelemetryView(),
    outcome: null,
    stopReason: null,
    paused: false,
    config: defaultSimConfig(),
    thrustN: 1_000_000,
    initialFuel: { mProp: 411_000, mRcs: 200 },
    alarms: [],
    ...overrides,
  }
}

function makeCallbacks(): UiCallbacks {
  return {
    onTimeScaleChange: vi.fn(),
    onReset: vi.fn(),
    onRewindTo: vi.fn(),
    onTogglePause: vi.fn(),
    onStep: vi.fn(),
    onCameraChange: vi.fn(),
    onNightModeChange: vi.fn(),
    onExportRun: vi.fn(),
  }
}

/** 按可见文案定位遥测/姿态/发动机面板里的一行，取其数值文本。 */
function readRowValue(root: HTMLElement, label: string): string | null | undefined {
  const rows = Array.from(root.querySelectorAll('.ui-row'))
  const match = rows.find((row) => row.querySelector('.ui-row__label')?.textContent === label)
  return match?.querySelector('.ui-row__value')?.textContent
}

describe('工程抽屉 · 结构', () => {
  it('分页在中英文界面使用工程数据面板名称', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    onTestFinished(() => { drawer.dispose(); resetLocaleForTests() })
    const tablist = drawer.element.querySelector('[role="tablist"]')!
    expect(tablist.getAttribute('aria-label')).toBe('工程数据面板')
    setLocale('en')
    refreshLocalized(drawer.element)
    expect(tablist.getAttribute('aria-label')).toBe('Engineering Panel')
    expect([...tablist.querySelectorAll('button')].map(tab => tab.textContent)).toEqual(['Propulsion', 'Guidance', 'Charts', 'Settings'])
  })

  it('四个 Tab 按优先级展示动力、制导、图表和运行设置', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const tabs = [...drawer.element.querySelectorAll('[role="tab"]')]
    expect(tabs.map(tab => tab.textContent)).toEqual(['动力燃料', '制导算法', '飞行图表', '运行设置'])

    const [power, guidance, charts, timeline] = [...drawer.element.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
    expect(power.hidden).toBe(false)
    expect(power.querySelector('.ui-engine-matrix')).not.toBeNull()
    expect(power.querySelector('.ui-chart__canvas')).toBeNull()
    expect(guidance.hidden).toBe(true)
    const titles = (pane: HTMLElement) => [...pane.querySelectorAll('.ui-panel__title')].map(title => title.textContent)
    expect(titles(guidance)).toEqual(['制导观测', '姿态与气动面'])
    expect(guidance.querySelector('.ui-decisionlog')).toBeNull()
    expect(charts.querySelectorAll('.ui-chart__canvas')).toHaveLength(4)
    expect(titles(charts)).toEqual(['核心曲线', '飞行遥测导出'])
    expect(titles(timeline)).toEqual(['时间线闹钟', '画面与声音设置'])
    expect(timeline.querySelector('.ui-panel.ui-alarm')).not.toBeNull()
    expect(drawer.element.querySelector('.ui-monte-carlo')).toBeNull()
    expect(drawer.element.querySelectorAll('[role="tabpanel"]:not([hidden])')).toHaveLength(1)
    expect(power.querySelector('input, select')).toBeNull()
    expect(guidance.querySelector('input, select')).toBeNull()
  })

  it('方向键切换焦点和可见面板，并从最后一项回到第一项', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    document.body.append(drawer.element)
    const tabs = drawer.element.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tabs[0].focus()
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(tabs[3])
    expect(tabs[3].getAttribute('aria-selected')).toBe('true')
    expect(tabs[0].tabIndex).toBe(-1)
    expect(drawer.element.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe(tabs[3].getAttribute('aria-controls'))
    drawer.element.remove()
    drawer.dispose()
  })

  it('图表 Tab 展示记录条数并转发单次飞行导出', () => {
    const callbacks = makeCallbacks()
    const drawer = createDrawer(defaultSimConfig(), callbacks)
    onTestFinished(() => { drawer.dispose(); resetLocaleForTests() })
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[2].click()
    const snapshot = makeSnapshot()
    drawer.update({ ...snapshot, telemetry: {
      ...snapshot.telemetry,
      totalRecorded: () => 2400,
      totalDecisionsRecorded: () => 1200,
    } })
    const section = drawer.element.querySelector('.ui-drawer__telemetry-export')!
    expect(section.textContent).toContain('采样 2400 · 决策 1200')
    const buttons = [...section.querySelectorAll('button')]
    expect(buttons.map(button => button.textContent)).toEqual(['JSON', '采样 CSV', '决策 CSV'])
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['导出 JSON 全量', '导出采样 CSV', '导出决策 CSV'])
    for (const button of buttons) button.click()
    expect(callbacks.onExportRun).toHaveBeenNthCalledWith(1, 'json')
    expect(callbacks.onExportRun).toHaveBeenNthCalledWith(2, 'samples-csv')
    expect(callbacks.onExportRun).toHaveBeenNthCalledWith(3, 'decisions-csv')
    setLocale('en')
    refreshLocalized(drawer.element)
    drawer.refreshLocale()
    expect(section.textContent).toContain('Samples 2400 · Decisions 1200')
    expect(buttons.map(button => button.textContent)).toEqual(['JSON', 'Samples', 'Decisions'])
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['Export JSON', 'Export Samples CSV', 'Export Decision Log'])
  })

  it('模拟设置提供五项画面控制和两项声音控制', () => {
    const drawer = createDrawer({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, makeCallbacks())
    const settingsPane = drawer.element.querySelector('.ui-paramEditor')!
    expect([...settingsPane.querySelectorAll('.ui-field__label')].map(label => label.textContent)).toEqual([
      '相机视角', '渲染画质', '夜间模式', '镜头微震', '熏黑涂装（彩蛋）', '发动机音效', '音效音量',
    ])
    expect(settingsPane.querySelectorAll('label.ui-paramEditor__toggle input[type="checkbox"]')).toHaveLength(4)
    expect(settingsPane.querySelector('input[role="switch"]')).not.toBeNull()
    expect(settingsPane.querySelector('input[type="range"]')).not.toBeNull()
    expect(settingsPane.querySelector('button, input[type="number"]')).toBeNull()
    drawer.dispose()
  })
})

describe('工程抽屉 · Tab 切换是 CSS 显隐，不是重建', () => {
  it('切换 Tab 保留图表画布节点', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const canvasesBefore = Array.from(drawer.element.querySelectorAll('.ui-chart__canvas'))

    const tabs = Array.from(drawer.element.querySelectorAll('.ui-drawer__tab')) as HTMLButtonElement[]
    tabs[1]!.click()

    const panes = Array.from(drawer.element.querySelectorAll('.ui-drawer__pane'))
    expect(panes[0]?.classList.contains('ui-drawer__pane--active')).toBe(false)
    expect(panes[1]?.classList.contains('ui-drawer__pane--active')).toBe(true)

    const canvasesAfter = Array.from(drawer.element.querySelectorAll('.ui-chart__canvas'))
    expect(canvasesAfter).toEqual(canvasesBefore)
  })

  it('切换 Tab 保留制导观测卡片', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const tabs = drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')
    tabs[1].click()
    const guidance = drawer.element.querySelector('.ui-guidance')
    expect(guidance).not.toBeNull()
    tabs[2].click()
    tabs[1].click()
    expect(drawer.element.querySelector('.ui-guidance')).toBe(guidance)
  })
})

describe('工程抽屉 · update() 转发快照', () => {
  it('只刷新可见 Tab，切换和展开时立即补刷最新快照', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const tabs = drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')
    const lit = () => drawer.element.querySelector('.ui-engine-matrix')!.querySelectorAll('.ui-engine-light--on').length

    drawer.update(makeSnapshot({
      derived: makeDerivedState({ dynamicPressure: 12000 }),
      actuator: makeActuatorState({ enginesFiring: 9 }),
    }))
    expect(lit()).toBe(9)
    expect(readRowValue(drawer.element, '动压 q')).toBe('—')

    tabs[1].click()
    expect(readRowValue(drawer.element, '动压 q')).toBe('12.00')
    tabs[2].click()
    drawer.update(makeSnapshot({
      derived: makeDerivedState({ dynamicPressure: 15000 }),
      actuator: makeActuatorState({ enginesFiring: 1 }),
    }))
    expect(lit()).toBe(9)
    expect(readRowValue(drawer.element, '动压 q')).toBe('12.00')

    drawer.setOpen(false)
    tabs[0].click()
    drawer.update(makeSnapshot({ actuator: makeActuatorState({ enginesFiring: 3 }) }))
    expect(lit()).toBe(9)
    drawer.setOpen(true)
    expect(lit()).toBe(3)
  })

  it('姿态面板以两位小数展示动压和马赫数，非有限值显示占位符', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    const observations = drawer.element.querySelector<HTMLElement>('.ui-observations')!
    expect([...observations.querySelectorAll('.ui-row__label')].map(label => label.textContent)).toEqual(['偏航', '滚转', '动压 q', '马赫数'])
    drawer.update(makeSnapshot({ derived: makeDerivedState({ dynamicPressure: 12345, mach: 2.126 }) }))
    expect(readRowValue(observations, '动压 q')).toBe('12.35')
    expect(readRowValue(observations, '马赫数')).toBe('2.13')
    expect([...observations.querySelectorAll('.ui-row__unit')].map(unit => unit.textContent)).toEqual(['°', '°', 'kPa', 'Ma'])
    drawer.update(makeSnapshot({ derived: makeDerivedState({ dynamicPressure: NaN, mach: Infinity }) }))
    expect(readRowValue(observations, '动压 q')).toBe('—')
    expect(readRowValue(observations, '马赫数')).toBe('—')
  })

  it('动力 Tab 显示推进剂按初始装载的余量与 RCS 状态', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.update(makeSnapshot({
      state: makeVehicleState({ mProp: 10_000, mRcs: 5 }),
      initialFuel: { mProp: 20_000, mRcs: 50 },
      actuator: makeActuatorState({ rcsFiring: true }),
    }))
    expect(drawer.element.querySelector('[data-fuel="main"]')?.textContent).toContain('50.0%')
    expect(drawer.element.querySelector('[data-fuel="rcs"]')?.textContent).toContain('10.0%')
    expect(drawer.element.querySelector('.ui-enginediagram__rcs-status')?.textContent).toContain('喷气中')
  })

  it('update() 幂等：同一快照连调两次，抽屉整体 DOM 结果一致', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const snapshot = makeSnapshot()
    drawer.update(snapshot)
    const first = drawer.element.innerHTML
    drawer.update(snapshot)
    expect(drawer.element.innerHTML).toBe(first)
  })

})

describe('工程抽屉 · 决策日志展开钩子', () => {
  it('不传 hooks 时不渲染日志快捷按钮', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    expect(drawer.element.querySelector('.ui-guidance__log-btn')).toBeNull()
  })

  it('制导观测标题栏的日志快捷按钮点击回传给装配层', () => {
    const onExpandDecisionLog = vi.fn()
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks(), { onExpandDecisionLog })
    onTestFinished(() => { drawer.dispose(); resetLocaleForTests() })
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    const header = drawer.element.querySelector('.ui-guidance h2')!.parentElement!
    const button = header.querySelector<HTMLButtonElement>('.ui-guidance__log-btn')!
    expect(button?.getAttribute('aria-label')).toBe('打开算法决策日志')
    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    expect(button.getAttribute('aria-keyshortcuts')).toBe('L')

    button.click()
    expect(onExpandDecisionLog).toHaveBeenCalledOnce()
    setLocale('en')
    refreshLocalized(drawer.element)
    expect(button.getAttribute('aria-label')).toBe('Open Guidance Decision Log')
  })
})

describe('工程抽屉 · dispose', () => {
  it('不抛出异常', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.update(makeSnapshot())
    expect(() => drawer.dispose()).not.toThrow()
  })
})
