// @vitest-environment jsdom
/**
 * 工程抽屉的结构与行为测试。
 *
 * 抽屉本身不产生新的数值逻辑——图表/决策日志/参数编辑器/遥测三面板都是
 * 原样承载别的模块，这里只验三件事：Tab 结构与切换是否只是 CSS 显隐
 * （不重建已挂载模块的 DOM，尤其是 charts 的 canvas），update() 是否把
 * 快照正确转发给了各个子面板，以及驳船解算按钮通路是否还在。
 */

import { describe, expect, it, vi } from 'vitest'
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
  return {
    state: makeVehicleState(),
    derived: makeDerivedState(),
    actuator: makeActuatorState(),
    command: makeCommand(),
    telemetry: makeTelemetryView(),
    outcome: null,
    stopReason: null,
    paused: false,
    config: defaultSimConfig(),
    ...overrides,
  }
}

function makeCallbacks(): UiCallbacks {
  return {
    onConfigChange: vi.fn(),
    onMissionChange: vi.fn(),
    onReset: vi.fn(),
    onTogglePause: vi.fn(),
    onStep: vi.fn(),
    onCameraChange: vi.fn(),
    onNightModeChange: vi.fn(),
    onExportRun: vi.fn(),
    onSolveDroneShipPlacement: vi.fn(() => ({
      site: { name: 'ASOG', latitude: 28.263, longitude: -73.468, elevation: 0 },
      residual: 33,
      iterations: 3,
      converged: true,
      stalled: false,
    })),
  }
}

/** 按可见文案定位遥测/姿态/发动机面板里的一行，取其数值文本。 */
function readRowValue(root: HTMLElement, label: string): string | null | undefined {
  const rows = Array.from(root.querySelectorAll('.ui-row'))
  const match = rows.find((row) => row.querySelector('.ui-row__label')?.textContent === label)
  return match?.querySelector('.ui-row__value')?.textContent
}

describe('工程抽屉 · 结构', () => {
  it('四个 Tab 按两位数字编号', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const tabs = Array.from(drawer.element.querySelectorAll('.ui-drawer__tab')).map((t) => t.textContent)
    expect(tabs).toEqual(['01 图表', '02 参数', '03 设置', '04 打靶'])
  })

  it('默认打开图表 Tab；charts 的 4 张画布与决策日志都原样承载', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    expect(drawer.element.querySelectorAll('.ui-chart__canvas').length).toBe(4)
    expect(drawer.element.querySelector('.ui-decisionlog')).not.toBeNull()

    const panes = Array.from(drawer.element.querySelectorAll('.ui-drawer__pane'))
    expect(panes[0]?.classList.contains('ui-drawer__pane--active')).toBe(true)
    expect(panes[1]?.classList.contains('ui-drawer__pane--active')).toBe(false)
    expect(panes[2]?.classList.contains('ui-drawer__pane--active')).toBe(false)
    expect(panes[3]?.classList.contains('ui-drawer__pane--active')).toBe(false)
  })

  it('图表 Tab 展示记录条数并转发单次飞行导出', () => {
    const callbacks = makeCallbacks()
    const drawer = createDrawer(defaultSimConfig(), callbacks)
    const snapshot = makeSnapshot()
    drawer.update({ ...snapshot, telemetry: {
      ...snapshot.telemetry,
      totalRecorded: () => 2400,
      totalDecisionsRecorded: () => 1200,
    } })
    const section = drawer.element.querySelector('.ui-drawer__telemetry-export')!
    expect(section.textContent).toContain('采样 2400 · 决策 1200')
    const buttons = [...section.querySelectorAll('button')]
    for (const button of buttons) button.click()
    expect(callbacks.onExportRun).toHaveBeenNthCalledWith(1, 'json')
    expect(callbacks.onExportRun).toHaveBeenNthCalledWith(2, 'samples-csv')
    expect(callbacks.onExportRun).toHaveBeenNthCalledWith(3, 'decisions-csv')
    drawer.dispose()
  })

  it('设置 Tab 原样承载参数编辑器，驳船布放解算按钮仍在', () => {
    const drawer = createDrawer({ ...defaultSimConfig(), recoveryMode: 'ASDS' }, makeCallbacks())
    const settingsPane = drawer.element.querySelectorAll('.ui-drawer__pane')[2] as HTMLElement
    const button = Array.from(settingsPane.querySelectorAll('button')).find(
      (b) => b.textContent === '按弹道解算位置',
    )
    expect(button).not.toBeUndefined()
  })
})

describe('工程抽屉 · Tab 切换是 CSS 显隐，不是重建', () => {
  it('切到参数 Tab 后图表画布节点引用不变（没有被销毁重建）', () => {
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

  it('切回图表 Tab 后决策日志的滚动容器节点引用不变', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const scrollerBefore = drawer.element.querySelector('.ui-decisionlog__scroller')

    const tabs = Array.from(drawer.element.querySelectorAll('.ui-drawer__tab')) as HTMLButtonElement[]
    tabs[2]!.click()
    tabs[0]!.click()

    const scrollerAfter = drawer.element.querySelector('.ui-decisionlog__scroller')
    expect(scrollerAfter).toBe(scrollerBefore)
  })
})

describe('工程抽屉 · update() 转发快照', () => {
  it('只刷新可见 Tab，切换和展开时立即补刷最新快照', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const tabs = drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')
    const lit = () => drawer.element.querySelector('.ui-engine-matrix')!.querySelectorAll('.ui-engine-light--on').length

    drawer.update(makeSnapshot({
      derived: makeDerivedState({ altitude: 12000 }),
      actuator: makeActuatorState({ enginesFiring: 9 }),
    }))
    expect(lit()).toBe(9)
    expect(readRowValue(drawer.element, '高度')).toBe('—')

    tabs[1].click()
    expect(readRowValue(drawer.element, '高度')).toBe('12000')
    tabs[2].click()
    drawer.update(makeSnapshot({
      derived: makeDerivedState({ altitude: 15000 }),
      actuator: makeActuatorState({ enginesFiring: 1 }),
    }))
    expect(lit()).toBe(9)
    expect(readRowValue(drawer.element, '高度')).toBe('12000')

    drawer.setOpen(false)
    tabs[0].click()
    drawer.update(makeSnapshot({ actuator: makeActuatorState({ enginesFiring: 3 }) }))
    expect(lit()).toBe(9)
    drawer.setOpen(true)
    expect(lit()).toBe(3)
  })

  it('参数 Tab 的遥测/姿态/发动机行反映快照数值', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    drawer.update(makeSnapshot({ derived: makeDerivedState({ altitude: 15_000, mach: 2.1 }) }))

    expect(readRowValue(drawer.element, '高度')).toBe('15000')
    expect(readRowValue(drawer.element, '马赫数')).toBe('2.10')
  })

  it('NaN 字段显示占位符而非 "NaN"——遥测/姿态/发动机行都走 formatNumber/formatDegrees', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    drawer.update(
      makeSnapshot({
        derived: makeDerivedState({ mach: NaN, axialAccel: Infinity }),
      }),
    )

    expect(readRowValue(drawer.element, '马赫数')).toBe('—')
    expect(readRowValue(drawer.element, '轴向过载')).toBe('—')
  })

  it('RCS 喷气状态文本随快照切换', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    drawer.update(makeSnapshot({ actuator: makeActuatorState({ rcsFiring: true }) }))
    expect(readRowValue(drawer.element, 'RCS')).toBe('喷气中')
    drawer.update(makeSnapshot({ actuator: makeActuatorState({ rcsFiring: false }) }))
    expect(readRowValue(drawer.element, 'RCS')).toBe('关闭')
  })

  it('update() 幂等：同一快照连调两次，抽屉整体 DOM 结果一致', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const snapshot = makeSnapshot()
    drawer.update(snapshot)
    const first = drawer.element.innerHTML
    drawer.update(snapshot)
    expect(drawer.element.innerHTML).toBe(first)
  })

  it('节流下限改变时才重建节流标尺限值（不是每帧重建）', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.element.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    drawer.update(makeSnapshot({ config: { ...defaultSimConfig(), throttleMin: 0.4 } }))
    // 同一限值再调用一次：不应产生第二条限值标签。
    drawer.update(makeSnapshot({ config: { ...defaultSimConfig(), throttleMin: 0.4 } }))
    expect(drawer.element.querySelectorAll('.ui-gauge__limit-label').length).toBe(1)

    drawer.update(makeSnapshot({ config: { ...defaultSimConfig(), throttleMin: 0.5 } }))
    expect(drawer.element.querySelectorAll('.ui-gauge__limit-label').length).toBe(1)
    expect(drawer.element.querySelector('.ui-gauge__limit-label')?.textContent).toContain('50')
  })
})

describe('工程抽屉 · 发动机工作示意图', () => {
  it('挂在图表 Tab 里，排在四联图表与决策日志之间', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const chartsPane = drawer.element.querySelectorAll('.ui-drawer__pane')[0] as HTMLElement
    const matrix = chartsPane.querySelector('.ui-engine-matrix')
    expect(matrix).not.toBeNull()

    // 顺序：图表 → 发动机 → 决策日志。用 compareDocumentPosition 判先后，
    // 比数 childNodes 索引更抗后续插入其他面板。
    const engineSection = matrix!.closest('.ui-panel')!
    const chartsSection = chartsPane.querySelector('.ui-charts')!
    const logSection = chartsPane.querySelector('.ui-decisionlog')!
    expect(chartsSection.compareDocumentPosition(engineSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(engineSection.compareDocumentPosition(logSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('update() 把 actuator 转发过去：点亮灯数与点火台数一致', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    const chartsPane = drawer.element.querySelectorAll('.ui-drawer__pane')[0] as HTMLElement

    drawer.update(makeSnapshot({ actuator: makeActuatorState({ enginesFiring: 9 }) }))
    expect(chartsPane.querySelectorAll('.ui-engine-light--on').length).toBe(9)

    drawer.update(makeSnapshot({ actuator: makeActuatorState({ enginesFiring: 1 }) }))
    expect(chartsPane.querySelectorAll('.ui-engine-light--on').length).toBe(1)
  })
})

describe('工程抽屉 · 决策日志展开钩子', () => {
  it('不传 hooks 时不渲染展开按钮', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    expect(drawer.element.querySelector('.ui-decisionlog__expand')).toBeNull()
  })

  it('传了 onExpandDecisionLog 时按钮出现，点击回传给装配层', () => {
    const onExpandDecisionLog = vi.fn()
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks(), { onExpandDecisionLog })
    const button = drawer.element.querySelector<HTMLButtonElement>('.ui-decisionlog__expand')
    expect(button).not.toBeNull()

    button!.click()
    expect(onExpandDecisionLog).toHaveBeenCalledOnce()
  })
})

describe('工程抽屉 · dispose', () => {
  it('不抛出异常', () => {
    const drawer = createDrawer(defaultSimConfig(), makeCallbacks())
    drawer.update(makeSnapshot())
    expect(() => drawer.dispose()).not.toThrow()
  })
})
