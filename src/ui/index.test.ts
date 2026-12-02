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
import { starshipCatchConfig } from '@/vehicle/starship'
import { createUi, type UiCallbacks, type UiSnapshot } from './index'

it('飞船从 EI 起跑，顶部阶段仅计五段并且遥测采用 EI 时钟', () => {
  const root = document.createElement('div')
  const config = starshipCatchConfig()
  const ui = createUi(root, config, makeCallbacks())
  ui.update(makeSnapshot({ config, paused: true,
    state: { ...makeVehicleState(), t: 0, phase: 'HYPERSONIC_ENTRY' } }))
  expect(root.textContent).toContain('PHASE 1/5')
  expect(root.querySelector('.ui-controlbar__play')!.textContent).toBe('▶ 开始')
  expect(root.querySelector('.ui-statusbar__badge--paused')!.textContent).toBe('待再入')
  expect(root.textContent).toContain('EI+00:00')
  expect(root.querySelector('.ui-arc__clock-time')!.textContent).toBe('EI+00:00')
  ui.update(makeSnapshot({ config, state: { ...makeVehicleState(), t: 1042, phase: 'LANDING_BURN' } }))
  expect(root.textContent).toContain('PHASE 4/5')
  expect(root.textContent).toContain('EI+17:22')
  ui.update(makeSnapshot({ config, state: { ...makeVehicleState(), t: 1077, phase: 'TOUCHDOWN' } }))
  expect(root.textContent).toContain('PHASE —/5')
  expect(root.textContent).not.toContain('PHASE 5/5')
  ui.dispose()
})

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
    terminalHeight: 20_000,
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
    allDecisions: () => decisions,
    totalRecorded: () => samples.length,
    totalDecisionsRecorded: () => decisions.length,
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

describe('createUi', () => {
  it('构建出可挂载的视口元素，并把整页 DOM 装入容器', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())

    expect(container.contains(ui.viewportElement)).toBe(true)
    // 顶栏容器改名为 .ui-top（原 .ui-statusbar 现在是挂在顶栏里的子元素，
    // 承接原有的终局横幅/徽标逻辑，见 index.ts 的 createStatusBar 调用处）。
    expect(container.querySelector('.ui-top')).not.toBeNull()
    expect(container.querySelector('h1.ui-top__mission')?.textContent).toBe('FALCON 9 · BOOSTER RECOVERY')
    expect(container.querySelector<HTMLElement>('.ui-root')?.dataset.drawer).toBe('open')
    // 四张图表现在挂在工程抽屉的"图表"Tab 里（drawer.ts，D 负责），
    // 类名契约锁定不许改，跨模块合流后才能实际渲染出来。
    expect(container.querySelectorAll('.ui-chart__canvas').length).toBe(4)
  })

  it.each([['arc', 'S', 'open'], ['drawer', 'E', 'closed']])(
    '窄屏下 %s 的点击和快捷键同步折叠状态', (panel, key, initial) => {
      const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
      const container = document.createElement('div')
      const ui = createUi(container, defaultSimConfig(), makeCallbacks())
      width.mockRestore()
      const root = container.querySelector<HTMLElement>('.ui-root')!
      const button = root.querySelector<HTMLButtonElement>(`[aria-keyshortcuts="${key}"]`)!
      expect(root.dataset[panel]).toBe(initial)
      expect(button.getAttribute('aria-pressed')).toBe(String(initial === 'open'))

      button.click()
      expect(root.dataset[panel]).toBe(initial === 'open' ? 'closed' : 'open')
      expect(button.getAttribute('aria-pressed')).toBe(String(initial === 'closed'))
      if (panel === 'arc') expect(root.querySelector('.ui-arc--collapsed')).not.toBeNull()
      else expect(root.querySelector('.ui-drawer')?.hasAttribute('inert')).toBe(false)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: key.toLowerCase() }))
      expect(root.dataset[panel]).toBe(initial)
      expect(button.getAttribute('aria-pressed')).toBe(String(initial === 'open'))
      if (panel === 'arc') expect(root.querySelector('.ui-arc--collapsed')).toBeNull()
      else expect(root.querySelector('.ui-drawer')?.hasAttribute('inert')).toBe(true)
      ui.dispose()
    },
  )

  it('窄屏抽屉打开时用最近快照同步图表', () => {
    const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    width.mockRestore()
    const drawerButton = container.querySelector<HTMLButtonElement>('[aria-keyshortcuts="E"]')!
    const lit = () => container.querySelector('.ui-engine-matrix')!.querySelectorAll('.ui-engine-light--on').length

    ui.update(makeSnapshot({ actuator: { ...makeActuatorState(), enginesFiring: 3 } }))
    expect(lit()).toBe(0)
    drawerButton.click()
    expect(lit()).toBe(3)
    ui.dispose()
  })

  it('FPS 在收到帧率前隐藏，收到帧率后显示在顶栏', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    const fps = container.querySelector<HTMLElement>('.ui-top .ui-top__fps')!
    expect(fps.hidden).toBe(true)
    ui.setFps(60)
    expect(fps.hidden).toBe(false)
    expect(fps.textContent).toBe('60 FPS')
    ui.dispose()
  })

  it('窄屏通过顶栏打靶键展开抽屉并选中第四个 Tab', () => {
    const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    width.mockRestore()
    const drawer = container.querySelector('.ui-drawer')!
    expect(drawer.hasAttribute('inert')).toBe(true)
    const action = [...container.querySelectorAll<HTMLButtonElement>('.ui-top button')]
      .find(button => button.textContent === '打靶')!
    action.click()
    expect(drawer.hasAttribute('inert')).toBe(false)
    expect(document.activeElement?.textContent).toBe('04 打靶')
    expect(drawer.querySelector('.ui-drawer__tab--active')?.textContent).toBe('04 打靶')
    expect(drawer.querySelector('.ui-drawer__pane--active .ui-monte-carlo')).not.toBeNull()
    ui.dispose()
    container.remove()
  })

  it('直接在顶栏选择导出格式，操作后收起选项', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const callbacks = makeCallbacks()
    const ui = createUi(container, defaultSimConfig(), callbacks)
    const exportMenu = container.querySelector<HTMLDetailsElement>('.ui-top details')!
    const summary = exportMenu.querySelector('summary')!
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    summary.dispatchEvent(space)
    expect(space.defaultPrevented).toBe(false)
    expect(callbacks.onTogglePause).not.toHaveBeenCalled()
    for (const button of exportMenu.querySelectorAll('button')) {
      exportMenu.open = true
      button.click()
      expect(exportMenu.open).toBe(false)
      expect(document.activeElement).toBe(summary)
    }
    expect(vi.mocked(callbacks.onExportRun).mock.calls).toEqual([
      ['json'], ['samples-csv'], ['decisions-csv'],
    ])
    ui.dispose()
    container.remove()
  })

  it('顶栏和设置使用同一套任务，切换时保留当前倍速', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    const ui = createUi(container, defaultSimConfig(), callbacks)
    ui.update(makeSnapshot({ config: { ...defaultSimConfig(), timeScale: 4 } }))
    const top = container.querySelector<HTMLSelectElement>('.ui-top select')!
    expect(top.value).toBe('F9_RTLS')
    top.value = 'SHIP_CATCH'
    top.dispatchEvent(new Event('change'))
    expect(callbacks.onMissionChange).toHaveBeenCalledExactlyOnceWith({ ...starshipCatchConfig(), timeScale: 4 })
    const settings = container.querySelector<HTMLSelectElement>('.ui-paramEditor select')!
    expect(settings.value).toBe('SHIP_CATCH')
    settings.value = 'F9_ASDS'
    settings.dispatchEvent(new Event('change'))
    expect(top.value).toBe('F9_ASDS')
    expect(callbacks.onMissionChange).toHaveBeenCalledTimes(2)
    ui.dispose()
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

  it('广播层机位按键组点击：高亮切换、抽屉下拉同步，onCameraChange 只调用一次', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    createUi(container, defaultSimConfig(), callbacks)

    const button = container.querySelector<HTMLButtonElement>('.ui-camerabar__button[data-mode="ORBIT"]')
    expect(button).not.toBeNull()
    button!.click()

    expect(callbacks.onCameraChange).toHaveBeenCalledTimes(1)
    expect(callbacks.onCameraChange).toHaveBeenCalledWith('ORBIT')
    expect(button!.classList.contains('ui-button--active')).toBe(true)

    const select = container.querySelector<HTMLSelectElement>('.ui-paramEditor__cameraSelect')
    expect(select?.value).toBe('ORBIT')
  })

  it('数字键 1~5 切机位；输入框聚焦时按既有守卫不响应', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    createUi(container, defaultSimConfig(), callbacks)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }))
    expect(callbacks.onCameraChange).toHaveBeenCalledTimes(1)
    expect(callbacks.onCameraChange).toHaveBeenCalledWith('ORBIT')

    vi.mocked(callbacks.onCameraChange).mockClear()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true }))
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()
    document.body.removeChild(input)
  })

  it('抽屉下拉切机位后同步按键组高亮，onCameraChange 只调用一次（防回环）', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    createUi(container, defaultSimConfig(), callbacks)

    const select = container.querySelector<HTMLSelectElement>('.ui-paramEditor__cameraSelect')
    expect(select).not.toBeNull()
    select!.value = 'PAD'
    select!.dispatchEvent(new Event('change'))

    expect(callbacks.onCameraChange).toHaveBeenCalledTimes(1)
    expect(callbacks.onCameraChange).toHaveBeenCalledWith('PAD')

    const button = container.querySelector<HTMLButtonElement>('.ui-camerabar__button[data-mode="PAD"]')
    expect(button?.classList.contains('ui-button--active')).toBe(true)
  })
})

describe('createUi · 决策日志弹层', () => {
  /** 按可见文案在弹层里找按钮。 */
  function findButton(root: ParentNode, text: string): HTMLButtonElement | undefined {
    return Array.from(root.querySelectorAll('button')).find((b) => b.textContent === text)
  }

  it('弹层挂在 .ui-root 直下，而不在抽屉子树里', () => {
    // 这不是洁癖：弹层是 position:fixed，而 .ui-drawer 折叠时带
    // transform: translateX(100%)。带 transform 的祖先会成为 fixed 元素的包含块，
    // 一旦把弹层挂进抽屉，用户按 E 收起抽屉时弹层会跟着整体平移出屏幕。
    const container = document.createElement('div')
    createUi(container, defaultSimConfig(), makeCallbacks())

    const modal = container.querySelector('.ui-decisionlog-modal')
    expect(modal).not.toBeNull()
    expect(modal!.parentElement?.classList.contains('ui-root')).toBe(true)
    expect(container.querySelector('.ui-drawer')?.contains(modal!)).toBe(false)
  })

  it('L 键开、再按 L 关；抽屉里的展开按钮也能开', () => {
    const container = document.createElement('div')
    createUi(container, defaultSimConfig(), makeCallbacks())
    const modal = container.querySelector('.ui-decisionlog-modal')!

    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(false)

    container.querySelector<HTMLButtonElement>('.ui-decisionlog__expand')!.click()
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(true)
  })

  it('弹层开着时其余快捷键不响应——读日志时按空格不该把仿真放出去', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    createUi(container, defaultSimConfig(), callbacks)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }))

    expect(callbacks.onTogglePause).not.toHaveBeenCalled()
    expect(callbacks.onReset).not.toHaveBeenCalled()
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  })

  it('三个导出按钮各自把对应的 kind 回传给装配层', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    createUi(container, defaultSimConfig(), callbacks)
    const modal = container.querySelector('.ui-decisionlog-modal')!

    findButton(modal, '导出 JSON 全量')!.click()
    findButton(modal, '导出采样 CSV')!.click()
    findButton(modal, '导出决策 CSV')!.click()

    expect(vi.mocked(callbacks.onExportRun).mock.calls.map((c) => c[0])).toEqual([
      'json',
      'samples-csv',
      'decisions-csv',
    ])
  })

  it('弹层拿的是全量决策，不是抽屉小面板那 200 条滚动窗口', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    const modal = container.querySelector('.ui-decisionlog-modal')!

    // 默认那份假视图的 decisions/allDecisions 是同一个数组，两路读起来没区别。
    // 这里让两者条数不同，才能验出 update() 读的到底是哪一路。
    const windowed: DecisionEntry[] = [
      { t: 9, phase: 'GRAVITY_TURN', debug: FAKE_DEBUG, lines: ['窗口内那条'], hasSaturation: false },
    ]
    const full: DecisionEntry[] = [
      { t: 1, phase: 'GRAVITY_TURN', debug: FAKE_DEBUG, lines: ['已滚出窗口的更早一条'], hasSaturation: false },
      ...windowed,
    ]
    const view: TelemetryView = {
      ...makeFakeTelemetryView(),
      decisions: () => windowed,
      allDecisions: () => full,
      totalDecisionsRecorded: () => full.length,
    }

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    ui.update(makeSnapshot({ telemetry: view }))

    expect(modal.textContent).toContain('共 2 条')
    expect(modal.textContent).toContain('已滚出窗口的更早一条')
    ui.dispose()
  })
})
