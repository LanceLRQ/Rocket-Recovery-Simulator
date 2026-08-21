// @vitest-environment jsdom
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
import { createUi, type UiCallbacks, type UiSnapshot } from './index'

function makeVehicleState(): VehicleState {
  return {
    t: 10,
    r: { x: 0, y: 0, z: 6_378_137 },
    v: { x: 100, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: 400_000,
    mRcs: 200,
    phase: 'GRAVITY_TURN',
  }
}

function makeDerivedState(): DerivedState {
  return {
    altitude: 20_000,
    downrange: 5_000,
    speed: 900,
    groundSpeed: 890,
    verticalSpeed: 400,
    mach: 2.6,
    dynamicPressure: 15_000,
    axialAccel: 2.1,
    aoa: 0.03,
    mass: 400_000,
    airDensity: 0.4,
    pitch: 1.1,
    yaw: 0,
    roll: 0,
    enuPosition: { x: 0, y: 0, z: 20_000 },
    enuVelocity: { x: 0, y: 0, z: 400 },
    comOffset: 20,
    inertia: { x: 2e6, y: 8e7, z: 8e7 },
  }
}

function makeActuatorState(): ActuatorState {
  return {
    throttleActual: 1,
    enginesFiring: 9,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfinActual: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    rcsFiring: false,
    legDeployRatio: 0,
    gridfinDeployRatio: 0,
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

function makeFakeTelemetryView(): TelemetryView {
  const samples: TelemetrySample[] = [
    {
      t: 10,
      state: makeVehicleState(),
      derived: makeDerivedState(),
      actuator: makeActuatorState(),
      debug: FAKE_DEBUG,
    },
  ]
  const events: FlightEvent[] = []
  const decisions: DecisionEntry[] = [
    {
      t: 10,
      phase: 'GRAVITY_TURN',
      debug: FAKE_DEBUG,
      lines: ['T+ 10.0  [GRAVITY_TURN]  重力转弯阶段', '开环姿态跟踪，无饱和'],
      hasSaturation: false,
    },
  ]
  return {
    samples: () => samples,
    events: () => events,
    decisions: () => decisions,
    latest: () => samples[samples.length - 1] ?? null,
  }
}

function makeSnapshot(overrides: Partial<UiSnapshot> = {}): UiSnapshot {
  return {
    state: makeVehicleState(),
    derived: makeDerivedState(),
    actuator: makeActuatorState(),
    command: makeCommand(),
    telemetry: makeFakeTelemetryView(),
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
    onReset: vi.fn(),
    onTogglePause: vi.fn(),
    onStep: vi.fn(),
    onCameraChange: vi.fn(),
    onSolveDroneShipPlacement: vi.fn(() => ({
      site: { name: 'ASOG', latitude: 28.263, longitude: -73.468, elevation: 0 },
      residual: 33,
      iterations: 3,
      converged: true,
    })),
  }
}

describe('createUi', () => {
  it('构建出可挂载的视口元素，并把整页 DOM 装入容器', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())

    expect(container.contains(ui.viewportElement)).toBe(true)
    // 顶栏容器改名为 .ui-top（原 .ui-statusbar 现在是挂在顶栏里的子元素，
    // 承接原有的终局横幅/徽标逻辑，见 index.ts 的 createStatusBar 调用处）。
    expect(container.querySelector('.ui-top')).not.toBeNull()
    // 四张图表现在挂在工程抽屉的"图表"Tab 里（drawer.ts，D 负责），
    // 类名契约锁定不许改，跨模块合流后才能实际渲染出来。
    expect(container.querySelectorAll('.ui-chart__canvas').length).toBe(4)
  })

  it('update() 消费完整快照不抛出异常，且连续两次调用结果一致（幂等）', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    const snapshot = makeSnapshot()

    expect(() => ui.update(snapshot)).not.toThrow()
    const firstHtml = container.innerHTML
    expect(() => ui.update(snapshot)).not.toThrow()
    expect(container.innerHTML).toBe(firstHtml)
  })

  it('outcome 非 null 时终局横幅可见', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    ui.update(
      makeSnapshot({
        outcome: {
          verdict: 'CRASH',
          verticalSpeed: -40,
          horizontalSpeed: 12,
          targetMiss: 300,
          tiltAngle: 1.2,
          propellantRemaining: 0,
        },
        stopReason: 'FAILED',
      }),
    )
    const banner = container.querySelector('.ui-verdict') as HTMLElement
    expect(banner.style.display).not.toBe('none')
    expect(banner.textContent).toContain('坠毁')
  })

  it('dispose() 清空容器且不抛出异常', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    ui.update(makeSnapshot())
    expect(() => ui.dispose()).not.toThrow()
    expect(container.innerHTML).toBe('')
  })
})
