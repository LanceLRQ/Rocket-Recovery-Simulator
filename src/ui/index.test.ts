// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  ActuatorState,
  DerivedState,
  FlightEvent,
  GuidanceCommand,
  GuidanceDebug,
  MissionId,
  Phase,
  TelemetrySample,
  VehicleState,
} from '@/types'
import { resetLocaleForTests } from '@/i18n'
import { createKeybindings } from '@/app/keybindings'
import { computeMonteCarloSummary, type MonteCarloProgress, type MonteCarloResult, type MonteCarloRunResult } from '@/sim/monteCarlo'
import type { DecisionEntry, TelemetryView } from '@/sim/telemetry'
import { createSimulation } from '@/sim/simulation'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { missionConfig } from '@/vehicle/missions'
import { starshipCatchConfig } from '@/vehicle/starship'
import { createUi, type UiCallbacks, type UiSnapshot } from './index'

beforeEach(() => {
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  return () => { context.mockRestore() }
})

it('抽屉和独立弹窗共用暗色细滚动条，底部控制条仍隐藏滚动条', () => {
  const css = readFileSync('src/ui/ui.css', 'utf8')
  const root = css.match(/:root\s*\{([^}]*)}/)?.[1]
  expect(root).toContain('color-scheme: dark;')
  expect(root).toContain('--scrollbar-thumb: #435268;')
  expect(root).toContain('--scrollbar-thumb-hover: #586c89;')
  expect(root).toContain('--scrollbar-track: #111822;')
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  onTestFinished(() => style.remove())
  const rules = Array.from(style.sheet!.cssRules)
  const fallback = rules.find(rule => 'conditionText' in rule &&
    rule.conditionText === 'not selector(::-webkit-scrollbar)') as CSSSupportsRule
  expect(fallback.cssRules[0]!.cssText).toContain('scrollbar-width: thin;')
  expect(fallback.cssRules[0]!.cssText).toContain('scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);')
  const selectors = ['.ui-root', '.ui-root *', '.ui-info-modal', '.ui-info-modal *']
  const styles = rules.filter((rule): rule is CSSStyleRule => 'selectorText' in rule)
  expect(styles.some(rule => rule.style.getPropertyValue('scrollbar-color'))).toBe(false)
  for (const [pseudo, declarations] of [
    ['::-webkit-scrollbar', ['width: 6px;', 'height: 6px;']],
    ['::-webkit-scrollbar-track', ['background: var(--scrollbar-track);', 'border-radius: 999px;']],
    ['::-webkit-scrollbar-thumb', ['background: var(--scrollbar-thumb);', 'border-radius: 999px;']],
    ['::-webkit-scrollbar-thumb:hover', ['background: var(--scrollbar-thumb-hover);']],
    ['::-webkit-scrollbar-corner', ['background: var(--scrollbar-track);']],
  ] as const) {
    for (const scope of selectors) {
      const rule = styles.find(rule => rule.selectorText.split(/,\s*/).includes(scope + pseudo))
      for (const declaration of declarations) expect(rule?.style.cssText).toContain(declaration)
    }
  }
  expect(css.match(/\.ui-overlay-bottom\s*\{([^}]*)}/)?.[1]).toContain('scrollbar-width: none;')
  expect(css).toMatch(/\.ui-overlay-bottom::-webkit-scrollbar\s*\{\s*display: none;/)
})

describe('广播界面样式', () => {
  let container: HTMLDivElement

  beforeEach(() => {
    const style = document.createElement('style')
    style.textContent = ['eventArc.css', 'ui.css'].map(name => readFileSync(`src/ui/${name}`, 'utf8')).join('\n')
    document.head.append(style)
    container = document.createElement('div')
    document.body.append(container)
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    onTestFinished(() => {
      ui.dispose()
      container.remove()
      style.remove()
    })
  })

  it('终局栏操作组随内容占位，空间不足时允许换行', () => {
    const verdict = getComputedStyle(container.querySelector('.ui-verdict')!)
    const actions = getComputedStyle(container.querySelector('.ui-verdict__actions')!)

    expect(actions.flex).toMatch(/^0 [01] auto$/)
    expect(actions.flexWrap).toBe('wrap')
    expect(verdict.flexWrap).toBe('wrap')
    expect(verdict.alignItems).toBe('center')
    expect(verdict.pointerEvents).toBe('none')
    expect(actions.pointerEvents).toBe('auto')
  })

  it('深色操作按钮使用钛蓝幽灵令牌，顶栏和底栏的透明按钮无阴影', () => {
    for (const selector of ['.ui-verdict__actions .ui-button', '.ui-arc__confirm', '.ui-arc__close']) {
      const action = getComputedStyle(container.querySelector(selector)!)
      expect(action.background, selector).toBe('var(--btn-surface)')
      expect(action.color, selector).toBe('var(--btn-ink)')
      expect(action.boxShadow, selector).toMatch(/0 1px 4px/)
    }

    for (const selector of ['.ui-top__actions > .ui-button', '.ui-overlay-bottom .ui-controlbar__play']) {
      const style = getComputedStyle(container.querySelector(selector)!)
      expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)')
      expect(style.color).toBe('var(--ink-2)')
      expect(style.boxShadow || 'none').toBe('none')
    }
  })
})

it('飞船从 EI 起跑，顶部阶段仅计五段并且遥测采用 EI 时钟', () => {
  const root = document.createElement('div')
  const config = starshipCatchConfig()
  const ui = createUi(root, config, makeCallbacks())
  onTestFinished(() => ui.dispose())
  ui.update(makeSnapshot({ config, paused: true,
    state: { ...makeVehicleState(), t: 0, phase: 'HYPERSONIC_ENTRY' } }))
  expect(root.textContent).toContain('PHASE 1/5')
  expect(root.querySelector('.ui-controlbar__play')!.textContent).toBe('开始')
  expect(root.querySelector('.ui-statusbar__badge--paused')!.textContent).toBe('已暂停')
  expect(root.textContent).toContain('EI+00:00')
  expect(root.querySelector('.ui-arc__clock-time')!.textContent).toBe('EI+00:00')
  ui.update(makeSnapshot({ config, state: { ...makeVehicleState(), t: 1042, phase: 'LANDING_BURN' } }))
  expect(root.textContent).toContain('PHASE 4/5')
  expect(root.textContent).toContain('EI+17:22')
  ui.update(makeSnapshot({ config, state: { ...makeVehicleState(), t: 1077, phase: 'TOUCHDOWN' } }))
  expect(root.textContent).toContain('PHASE —/5')
  expect(root.textContent).not.toContain('PHASE 5/5')
})

it('顶栏图标、M 键、工程面板开关和音量滑块共享声音状态', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const onAudioMutedChange = vi.fn()
  const onAudioVolumeChange = vi.fn()
  const ui = createUi(root, defaultSimConfig(), { ...makeCallbacks(), onAudioMutedChange, onAudioVolumeChange })
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(() => { ui.dispose(); root.remove(); resetLocaleForTests() })
  const toggle = root.querySelector<HTMLButtonElement>('.ui-top__actions > .ui-top__audio')!
  const enabled = root.querySelector<HTMLInputElement>('.ui-paramEditor input[role="switch"]')!
  const volume = root.querySelector<HTMLInputElement>('.ui-paramEditor input[type="range"]')!
  const key = (target: EventTarget = window, repeat = false) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', repeat, bubbles: true }))

  expect(toggle).not.toBeNull()
  expect(toggle.getAttribute('aria-keyshortcuts')).toBe('M')
  expect(toggle.getAttribute('aria-label')).toBe('声音开关')
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  expect(enabled.checked).toBe(true)
  expect([volume.min, volume.max, volume.step, volume.value]).toEqual(['0', '100', '5', '75'])
  const soundIcon = toggle.firstElementChild
  toggle.click()
  expect(toggle.getAttribute('aria-pressed')).toBe('true')
  expect(toggle.firstElementChild).not.toBe(soundIcon)
  expect(enabled.checked).toBe(false)
  expect(onAudioMutedChange).toHaveBeenLastCalledWith(true)
  key(volume)
  key(window, true)
  expect(onAudioMutedChange).toHaveBeenCalledOnce()
  key()
  expect(toggle.firstElementChild).toBe(soundIcon)
  expect(enabled.checked).toBe(true)
  expect(onAudioMutedChange).toHaveBeenLastCalledWith(false)
  enabled.click()
  expect(toggle.getAttribute('aria-pressed')).toBe('true')
  expect(onAudioMutedChange).toHaveBeenLastCalledWith(true)
  volume.value = '35'
  volume.dispatchEvent(new Event('input'))
  expect(onAudioVolumeChange).toHaveBeenLastCalledWith(0.35)
  expect(volume.getAttribute('aria-valuetext')).toBe('35%')
  expect(enabled.checked).toBe(false)

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
  key()
  expect(onAudioMutedChange).toHaveBeenCalledTimes(3)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
  root.querySelector<HTMLButtonElement>('.ui-top .ui-lang-toggle')!.click()
  expect(toggle.getAttribute('aria-label')).toBe('Toggle Sound')
  expect(root.querySelector('.ui-paramEditor h2')?.textContent).toBe('View & Audio Settings')
  expect(volume.value).toBe('35')
})

const ascent = ['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'] as const
const legRecovery = ['COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN'] as const
const rtls = [...ascent, 'SEPARATION', 'FLIP', 'BOOSTBACK', ...legRecovery] as const
const downrange = [...ascent, 'SEPARATION', 'FLIP', ...legRecovery] as const

it.each([
  ['F9_RTLS', rtls],
  ['ZQ3_RTLS', rtls],
  ['F9_ASDS', downrange],
  ['ZQ3_DOWNRANGE', downrange],
  ['NG_ASDS', downrange],
  ['CZ10B_NET_CATCH', [...ascent, 'SEPARATION', 'FLIP', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH']],
  ['SH_CATCH', [...ascent, 'HOT_STAGING', 'FLIP', 'BOOSTBACK', 'COAST', 'AERO_DESCENT', 'LANDING_BURN', 'CATCH']],
  ['SHIP_CATCH', ['HYPERSONIC_ENTRY', 'BELLY_FLOP', 'LANDING_FLIP', 'LANDING_BURN', 'CATCH']],
] as const satisfies readonly (readonly [MissionId, readonly Phase[]])[])('%s 顶栏按完整任务顺序编号，异常态显示破折号', (mission, phases) => {
  const root = document.createElement('div')
  const ui = createUi(root, defaultSimConfig(), makeCallbacks())
  onTestFinished(() => ui.dispose())
  const config = missionConfig(mission)
  for (const [index, phase] of phases.entries()) {
    ui.update(makeSnapshot({ config, state: { ...makeVehicleState(), phase } }))
    expect(root.textContent).toContain(`PHASE ${index + 1}/${phases.length}`)
  }
  ui.update(makeSnapshot({ config, state: { ...makeVehicleState(), phase: 'FAILED' } }))
  expect(root.textContent).toContain(`PHASE —/${phases.length}`)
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
  const state = overrides.state ?? makeVehicleState()
  return {
    state,
    missionTimeS: state.t,
    derived: makeDerivedState(),
    actuator: makeActuatorState(),
    command: makeCommand(),
    telemetry: makeFakeTelemetryView(),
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

it('新谢泼德独立显示导播、双目标选择和画中画互换', () => {
  const container = document.body.appendChild(document.createElement('div'))
  const config = missionConfig('NS_SUBORBITAL')
  const simulation = createSimulation(config)
  const onCompanionFocusChange = vi.fn()
  const onSwapDirectorPip = vi.fn()
  const ui = createUi(container, config, { ...makeCallbacks(), onCompanionFocusChange, onSwapDirectorPip })
  onTestFinished(() => { ui.dispose(); container.remove() })
  ui.setView('SIMULATION')
  ui.setCameraMode(MISSION_MODULES.NEW_SHEPARD.defaultCamera)
  const capsule = simulation.companion!
  const companion = { capsule, focusTarget: 'booster', viewportSlots: [] } as const
  ui.update(makeSnapshot({ config, companion }))
  const bar = container.querySelector('.ui-booster-bar--companion')!
  const booster = bar.querySelector<HTMLButtonElement>('[data-target="booster"]')!
  const crew = bar.querySelector<HTMLButtonElement>('[data-target="capsule"]')!
  expect(booster.textContent).toContain('推进模块')
  expect(crew.textContent).toContain('载人舱')
  expect(crew.disabled).toBe(true)
  const cameraBar = container.querySelector('.ui-camerabar')!
  expect(cameraBar.querySelector('[data-mode="DIRECTOR"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(cameraBar.querySelector<HTMLButtonElement>('[data-mode="TWIN_PAD"]')?.hidden).toBe(true)
  ui.update(makeSnapshot({ config, companion: {
    ...companion, capsule: { ...capsule, phase: 'MAIN_CHUTE_DESCENT', altitudeM: 1500 },
    viewportSlots: [{ role: 'pip', companionTarget: 'capsule', left: 760, top: 16, width: 370, height: 210 }],
  } }))
  expect(crew.disabled).toBe(false)
  expect(crew.textContent).toContain('主伞下降')
  expect(crew.textContent).toContain('1.5 km')
  crew.click()
  expect(onCompanionFocusChange).toHaveBeenCalledWith('capsule')
  const pip = container.querySelector<HTMLButtonElement>('.ui-viewport-slot__swap')!
  expect(pip.getAttribute('aria-label')).toBe('切换主副画面')
  pip.click()
  expect(onSwapDirectorPip).toHaveBeenCalledOnce()
  ui.applyConfig(missionConfig('F9_RTLS'))
  expect(container.querySelector('.ui-booster-bar--companion')).toBeNull()
  expect(container.querySelector('.ui-viewport-slot[data-role="pip"]')).toBeNull()
  expect(cameraBar.querySelector('[data-mode="DIRECTOR"]')).toBeNull()
})

it('WebGL 上下文丢失时显示本地化恢复提示，恢复后隐藏并移走刷新按钮上的焦点', async () => {
  const container = document.body.appendChild(document.createElement('div'))
  const { setLocale, resetLocaleForTests } = await import('@/i18n')
  const ui = createUi(container, defaultSimConfig(), makeCallbacks())
  onTestFinished(() => { ui.dispose(); container.remove(); resetLocaleForTests() })
  const banner = container.querySelector<HTMLElement>('.ui-context-recovery')!
  const status = banner.querySelector('[role="status"]')!
  const refresh = banner.querySelector('button')!
  expect(refresh.hidden).toBe(true)
  expect(status.textContent).toBe('')

  ui.setContextLost(true)
  expect(refresh.hidden).toBe(false)
  expect(status.textContent).toBe('3D 渲染上下文已暂停，正在尝试恢复或请刷新页面')
  expect(refresh.textContent).toBe('刷新页面')

  setLocale('en')
  expect(status.textContent).toBe('3D rendering context lost. Attempting recovery or refresh to continue')
  expect(refresh.textContent).toBe('Refresh')
  expect(banner.textContent).not.toMatch(/\p{Script=Han}/u)
  refresh.focus()
  ui.setContextLost(false)
  expect(refresh.hidden).toBe(true)
  expect(status.textContent).toBe('')
  expect(document.activeElement).toBe(ui.viewportElement)
})

it('大厅与模拟器即时切换语言，保留整备输入、打开的指南和飞行快照', async () => {
  const container = document.body.appendChild(document.createElement('div'))
  const config = defaultSimConfig()
  const callbacks = makeCallbacks()
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config),
    vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
      onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); container.remove() })
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => container.querySelector<T>(selector)!
  const lobbyToggle = find<HTMLButtonElement>('.home-lobby .ui-lang-toggle')
  expect(lobbyToggle?.textContent).toBe('EN')
  const { setLocale, resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)

  find<HTMLButtonElement>('.lobby-select').click()
  const mass = find<HTMLInputElement>('[data-param="dryMass"] input')
  mass.value = '21000'
  find<HTMLButtonElement>('[data-param="dryMass"] button').click()
  const parameterHelp = find('.lobby-help')
  expect(parameterHelp.textContent).toContain('干质量')
  const advanced = find<HTMLDetailsElement>('.lobby-group[open], details.lobby-group')
  advanced.open = true
  expect(lobbyToggle.getAttribute('aria-label')).toBe('Switch to English')
  lobbyToggle.click()
  expect(lobbyToggle.textContent).toBe('ZH')
  expect(lobbyToggle.getAttribute('aria-label')).toBe('Switch to Chinese')
  expect(document.documentElement.lang).toBe('en')
  expect(document.title).toBe('TouchdownLab — Spacecraft Landing & Recovery Simulator')
  expect(find('.lobby-title__sr').textContent).toBe('TouchdownLab')
  expect(find('.lobby-horizon').textContent).toContain('Cape Canaveral LC-39A')
  expect(find('.lobby-setup__title').textContent).toBe('Falcon 9')
  expect(find('.lobby-setup').textContent).not.toMatch(/\p{Script=Han}/u)
  expect(find('[data-vehicle="zhuque3"] .lobby-vehicle__manufacturer').textContent).toBe('LandSpace')
  expect(find('svg[data-country="CN"]').getAttribute('aria-label')).toBe('Chinese flag')
  expect(find('[data-mission="F9_RTLS"]').textContent).toBe('RTLS')
  expect(find('[data-param="dryMass"] label').textContent).toBe('Dry Mass')
  expect(find('[data-param="dryMass"] input')).toBe(mass)
  expect(mass.value).toBe('21000')
  expect(advanced.open).toBe(true)
  expect(parameterHelp.hidden).toBe(false)
  expect(parameterHelp.textContent).toContain('Dry Mass')

  ui.setView('SIMULATION')
  ui.setCameraMode('ORBIT')
  ui.update(makeSnapshot({ paused: true }))
  const topToggle = find<HTMLButtonElement>('.ui-top .ui-lang-toggle')
  const play = find<HTMLButtonElement>('.ui-controlbar__play')
  expect(find('.ui-top__return').textContent).toBe('Lobby')
  expect(find('.ui-top__return svg')).not.toBeNull()
  expect(find('.ui-statusbar__phase').textContent).toContain('Gravity Turn')
  expect(play.textContent).toBe('Resume')
  expect(find('.ui-controlbar__scale-label svg')).not.toBeNull()
  expect(find('.ui-camerabar').getAttribute('aria-label')).toBe('Camera')
  expect([...container.querySelectorAll('.ui-camerabar__button')].map(node => node.textContent)).toEqual(['Chase(1)', 'Onboard(2)'])
  expect([...container.querySelectorAll('.ui-controlhud__cameras button')].map(node => node.textContent)).toEqual([
    'Chase(1)', 'Onboard(2)', 'Pad(3)', 'Orbit(4)', 'Split(5)', 'Tower(6)', 'Entry(7)',
  ])
  expect(find('.ui-drawer [role="tab"]').textContent).toBe('Propulsion')
  expect(find('.ui-enginediagram').textContent).toContain('Total Thrust')
  const helpButton = find<HTMLButtonElement>('.ui-top__help')
  helpButton.click()
  const guide = find<HTMLDialogElement>('.ui-help-modal')
  expect(guide.open).toBe(true)
  expect(guide.querySelector('h2')?.textContent).toBe('Guide')
  guide.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(guide.open).toBe(true)
  expect(guide.querySelector('h2')?.textContent).toBe('操作指南')
  guide.querySelector<HTMLButtonElement>('.ui-info-modal__close')!.click()

  topToggle.click()
  expect(play.textContent).toBe('Resume')
  topToggle.click()
  expect(find('.ui-statusbar__phase').textContent).toContain('重力转弯')
  expect(play.textContent).toBe('继续')
  expect(find('.ui-controlbar__scale-label svg')).not.toBeNull()
  expect(find('.ui-camerabar').getAttribute('aria-label')).toBe('机位')
  expect(find('.ui-controlhud__cameras [aria-pressed="true"]').textContent).toBe('环绕(4)')
  expect([...container.querySelectorAll('.ui-camerabar__button')].map(node => node.textContent)).toEqual(['跟随(1)', '箭载(2)'])
  expect(find('.ui-drawer [role="tab"]').textContent).toBe('动力燃料')
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  expect(callbacks.onTogglePause).not.toHaveBeenCalled()
  expect(callbacks.onReset).not.toHaveBeenCalled()

  ui.dispose()
  setLocale('en')
  expect(topToggle.textContent).toBe('EN')
})

it('打开的工具菜单和参数摘要切换语言后保持原样', async () => {
  const { resetLocaleForTests } = await import('@/i18n')
  const container = document.createElement('div')
  const config = starshipCatchConfig()
  const ui = createUi(container, config, makeCallbacks(), {
    model: missionLobbyModel(config),
    vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
      onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); resetLocaleForTests() })
  ui.setView('SIMULATION')
  const tools = container.querySelector<HTMLDetailsElement>('.ui-top__tools')!
  tools.open = true
  container.querySelector<HTMLButtonElement>('.ui-top .ui-lang-toggle')!.click()
  expect(tools.open).toBe(true)
  expect([...tools.querySelectorAll('.ui-top__tools-options > button[aria-haspopup="dialog"]')].map(button => button.textContent))
    .toEqual(['Parameters', 'Monte Carlo', 'Decision Log', 'Keybindings'])
  expect(tools.textContent).toContain('Export Decision Log')
  tools.querySelector<HTMLButtonElement>('.ui-top__keybindings')!.click()
  const helpDialog = container.querySelector<HTMLDialogElement>('.ui-help-modal')!
  expect(helpDialog.open).toBe(true)
  expect(helpDialog.querySelector('[data-help-tab="keyboard"]')?.getAttribute('aria-selected')).toBe('true')
  helpDialog.querySelector<HTMLButtonElement>('.ui-info-modal__close')!.click()
  expect(helpDialog.open).toBe(false)
  tools.querySelector<HTMLButtonElement>('.ui-top__summary')!.click()

  const summary = container.querySelector<HTMLDialogElement>('.ui-param-summary')!
  expect(summary.open).toBe(true)
  expect(summary.textContent).toContain('EI Altitude')
  expect(summary.querySelector('.ui-param-summary__body')!.textContent).not.toMatch(/\p{Script=Han}/u)
  summary.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(summary.open).toBe(true)
  expect(summary.textContent).toContain('EI 高度')
})

describe('HUD 显隐与快捷键', () => {
  function mountHud(atHome = false) {
    const container = document.body.appendChild(document.createElement('div'))
    const callbacks = makeCallbacks()
    const trajectoryChanged = vi.fn()
    callbacks.onTrajectoryVisibleChange = trajectoryChanged
    const config = defaultSimConfig()
    const ui = createUi(container, config, callbacks, atHome ? {
      model: missionLobbyModel(config),
      vehicles: Object.values(MISSION_MODULES),
      callbacks: {
        onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
        onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
      },
    } : undefined)
    onTestFinished(() => { ui.dispose(); container.remove() })
    const root = container.querySelector<HTMLElement>('.ui-root')!
    const menu = root.querySelector<HTMLDetailsElement>('.ui-top__hud')!
    const check = (name: string) => menu.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
    const press = (key: string, init?: KeyboardEventInit) => {
      const target = document.activeElement ?? window
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
    }
    return { root, menu, check, press, callbacks, ui, trajectoryChanged }
  }

  it.each([
    ['bottomControls', '.ui-overlay-bottom', 'B'],
    ['eventArc', '.ui-arcbar', 's'],
    ['drawer', '.ui-drawer', 'E'],
    ['topBar', '.ui-top', 't'],
  ])('菜单可独立显隐 %s，且与对应快捷键同步', (module, selector, key) => {
    const { root, menu, check, press } = mountHud()
    const layer = root.querySelector<HTMLElement>(selector)!
    const isHidden = () => (module === 'drawer' || module === 'topBar') ? layer.hasAttribute('inert') : layer.hidden
    expect(menu.querySelector('summary svg')).not.toBeNull()
    expect(menu.querySelector('summary')?.getAttribute('aria-label')).toBe('HUD 显隐设置')
    menu.querySelector('summary')!.click()
    expect(menu.open).toBe(true)
    expect(check(module).checked).toBe(true)
    check(module).click()
    expect(isHidden()).toBe(true)
    expect(check(module).checked).toBe(false)
    expect(menu.querySelectorAll('input:checked')).toHaveLength(6)
    press(key)
    expect(isHidden()).toBe(false)
    expect(check(module).checked).toBe(true)
    if (key === 'E') {
      expect(root.querySelector('button[aria-keyshortcuts="E"]')?.getAttribute('aria-pressed')).toBe('true')
    }
  })

  it('极简角标默认关闭，并随纯净画面及返回大厅自动开闭', () => {
    const { root, check, press, ui } = mountHud(true)
    const overlay = root.querySelector<HTMLElement>('.ui-corner-hud')!
    const corner = check('cornerOverlay')
    ui.setView('SIMULATION')
    expect(corner.checked).toBe(false)
    expect(overlay.hidden).toBe(true)

    press('H')
    expect(corner.checked).toBe(true)
    expect(overlay.hidden).toBe(false)
    press('H')
    expect(corner.checked).toBe(false)
    expect(overlay.hidden).toBe(true)

    press('H')
    ui.setView('HOME')
    expect(root.dataset.cleanHud).toBe('false')
    expect(corner.checked).toBe(false)
    ui.setView('SIMULATION')
    expect(overlay.hidden).toBe(true)
    press('H')
    expect(overlay.hidden).toBe(false)
  })

  it('HUD 菜单手动开启后保留极简角标，纯净画面按钮可覆盖选择', () => {
    const { root, check, press, ui } = mountHud()
    const overlay = root.querySelector<HTMLElement>('.ui-corner-hud')
    const corner = check('cornerOverlay')
    expect(corner?.checked).toBe(false)
    expect(overlay?.hidden).toBe(true)
    ui.update(makeSnapshot())
    corner.click()
    expect(overlay?.hidden).toBe(false)
    expect(overlay?.textContent).toContain('890.0')

    press('H')
    expect(root.dataset.cleanHud).toBe('true')
    expect(overlay?.hidden).toBe(false)
    const controls = root.querySelector<HTMLElement>('.ui-clean-controls')!
    const toggle = controls.querySelector<HTMLButtonElement>('[aria-pressed]')!
    const restore = controls.querySelector<HTMLButtonElement>('button:not([aria-pressed])')!
    expect(controls.hidden).toBe(false)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    toggle.click()
    expect(corner.checked).toBe(false)
    expect(overlay?.hidden).toBe(true)
    restore.click()
    press('H')
    expect(overlay?.hidden).toBe(true)
    toggle.click()
    expect(overlay?.hidden).toBe(false)
    restore.click()
    expect(root.dataset.cleanHud).toBe('false')
    expect(controls.hidden).toBe(true)
    expect(corner.checked).toBe(true)
    ui.setView('HOME')
    ui.setView('SIMULATION')
    expect(overlay?.hidden).toBe(false)
    corner.click()
    expect(overlay?.hidden).toBe(true)
  })

  it('HUD 菜单与工程数据面板使用新的中英文名称', async () => {
    const { setLocale, resetLocaleForTests } = await import('@/i18n')
    const { root, menu } = mountHud()
    onTestFinished(resetLocaleForTests)
    const labels = () => [...menu.querySelectorAll('label span')].map(node => node.textContent)
    const clean = menu.querySelector('button[aria-keyshortcuts="H"]')!
    const drawerLabels = () => ['.ui-top__drawer', 'aside.ui-drawer', '.ui-drawer__close']
      .map(selector => root.querySelector(selector)?.getAttribute('aria-label'))
    expect(clean.textContent).toBe('纯净画面(H)')
    expect(labels()).toEqual([
      '顶部状态栏(T)', '制导遥测(G)', '飞行控制(F)', '播放与机位栏(B)', '飞行进度与仪表(S)',
      '发射倒计时', '工程数据面板(E)', '画面网格装饰', '极简角标', '节点与加速提示', '飞行轨道线',
    ])
    expect(drawerLabels()).toEqual(['工程数据面板', '工程数据面板', '关闭数据面板'])
    const notifyToggle = menu.querySelector<HTMLInputElement>('input[name="notifications"]')!
    const toast = root.querySelector<HTMLElement>('.ui-alarm-toast')!
    expect(notifyToggle.checked).toBe(true)
    expect(toast.hidden).toBe(false)
    notifyToggle.click()
    expect(toast.hidden).toBe(true)
    notifyToggle.click()
    expect(toast.hidden).toBe(false)
    setLocale('en')
    expect(clean.textContent).toBe('Clean View(H)')
    expect(labels()).toEqual([
      'Top Status Bar(T)', 'Guidance Telemetry(G)', 'Flight Controls(F)', 'Playback & Cameras(B)', 'Mission Arc & Gauges(S)',
      'Launch Countdown', 'Engineering Panel(E)', 'Grid Overlay', 'Minimal Corner HUD', 'Warp & Alarm Alerts', 'Flight Trajectory',
    ])
    expect(drawerLabels()).toEqual(['Engineering Panel', 'Engineering Panel', 'Close Engineering Panel'])
  })

  it('暂停待机时显示双语启动胶囊，倒计时暂停时保留时间和跳过按钮', async () => {
    const { setLocale, resetLocaleForTests } = await import('@/i18n')
    const { root, callbacks, press, ui } = mountHud(true)
    onTestFinished(resetLocaleForTests)
    const prompt = root.querySelector<HTMLButtonElement>('.ui-launch-prompt')!
    const countdown = root.querySelector<HTMLElement>('.ui-countdown')!
    const badge = root.querySelector<HTMLElement>('.ui-statusbar__badge--paused')!
    const live = root.querySelector<HTMLElement>('.ui-top__live')!
    const skip = countdown.querySelector('button')!
    callbacks.onSkipCountdown = vi.fn()
    const ready = makeSnapshot({ paused: true, state: { ...makeVehicleState(), t: 0, phase: 'PRELAUNCH' } })
    ui.update(ready)
    expect(prompt.hidden).toBe(true)
    ui.setView('SIMULATION', true)
    expect(document.activeElement).toBe(ui.viewportElement)
    ui.update(ready)
    expect(prompt.hidden).toBe(false)
    expect(prompt.type).toBe('button')
    expect(prompt.querySelector('kbd')?.textContent).toBe('Space')
    const promptCopy = () => [...prompt.children].map(node => node.textContent)
    expect(promptCopy()).toEqual(['按 Space 键开始模拟', '轻触此处或点击“开始”启动模拟'])
    expect(badge.textContent).toBe('已暂停')
    expect(live.hidden).toBe(true)
    press(' ')
    prompt.click()
    expect(callbacks.onTogglePause).toHaveBeenCalledTimes(2)

    ui.update({ ...ready, countdownRemainingS: 2.4 })
    expect(prompt.hidden).toBe(true)
    expect(badge.style.display).toBe('none')
    ui.update({ ...ready, countdownRemainingS: 2.4, countdownPaused: true })
    expect(prompt.hidden).toBe(true)
    expect(countdown.dataset.paused).toBe('true')
    expect(countdown.textContent).toContain('T-00:03')
    expect(countdown.textContent).toContain('已暂停')
    expect(countdown.hasAttribute('inert')).toBe(false)
    expect(skip.hidden).toBe(false)
    skip.click()
    expect(callbacks.onSkipCountdown).toHaveBeenCalledOnce()
    expect(live.hidden).toBe(true)

    setLocale('en')
    expect(promptCopy()).toEqual(['Press Space to start', 'Tap here or press Start'])
    expect(badge.textContent).toBe('Paused')
    expect(countdown.textContent).toContain('PAUSED')
    ui.update(ready)
    expect(root.querySelector('.ui-controlbar__play')?.textContent).toBe('Start')
    ui.setView('HOME')
    expect(prompt.hidden).toBe(true)
  })

  it('纯净操作栏 3 秒收起，鼠标只在右上角热区唤起，悬停和聚焦保留展开', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { root, ui, press } = mountHud()
    const controls = root.querySelector<HTMLElement>('.ui-clean-controls')!
    const revealed = () => controls.dataset.revealed
    vi.spyOn(ui.viewportElement, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 60, 1000, 600))
    const move = (clientX: number, clientY: number, pointerType = 'mouse') => {
      window.dispatchEvent(new PointerEvent('pointermove', { pointerType, clientX, clientY }))
    }
    press('H')
    expect(revealed()).toBe('true')
    vi.advanceTimersByTime(2999)
    expect(revealed()).toBe('true')
    vi.advanceTimersByTime(1)
    expect(revealed()).toBe('false')
    expect(controls.hasAttribute('inert')).toBe(true)
    move(809, 148)
    move(810, 149)
    move(1031, 61)
    move(1030, 59)
    move(810, 148, 'pen')
    expect(revealed()).toBe('false')
    move(810, 148)
    vi.advanceTimersByTime(4000)
    expect(revealed()).toBe('true')
    controls.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
    move(400, 300)
    vi.advanceTimersByTime(4000)
    expect(revealed()).toBe('true')
    controls.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))
    const corner = controls.querySelector('button')!
    corner.focus()
    vi.advanceTimersByTime(4000)
    expect(revealed()).toBe('true')
    ui.viewportElement.focus()
    vi.advanceTimersByTime(3000)
    expect(revealed()).toBe('false')
  })

  it('触屏仅接受单指短点，拖回原位、多指、长按和取消均不切换操作栏', () => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
    const { root, ui, press } = mountHud()
    const controls = root.querySelector<HTMLElement>('.ui-clean-controls')!
    const revealed = () => controls.dataset.revealed
    const canvas = ui.viewportElement.appendChild(document.createElement('canvas'))
    const touch = (type: string, x = 100, pointerId = 1, timeStamp = 0) => {
      const event = new PointerEvent(`pointer${type}`, {
        pointerType: 'touch', pointerId, isPrimary: pointerId === 1, clientX: x, clientY: 100, bubbles: true,
      })
      Object.defineProperty(event, 'timeStamp', { value: timeStamp })
      canvas.dispatchEvent(event)
    }
    press('H')
    vi.advanceTimersByTime(3000)
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse' }))
    expect(revealed()).toBe('false')
    touch('down')
    touch('move', 111)
    touch('up')
    expect(revealed()).toBe('false')
    touch('down')
    touch('down', 140, 2)
    touch('up', 140, 2)
    touch('up')
    expect(revealed()).toBe('false')
    touch('down')
    touch('up', 100, 1, 351)
    expect(revealed()).toBe('false')
    touch('down')
    touch('cancel')
    touch('up')
    expect(revealed()).toBe('false')
    touch('down')
    touch('up', 110, 1, 350)
    expect(revealed()).toBe('true')
    const corner = controls.querySelector('button')!
    touch('down')
    corner.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', pointerId: 2, bubbles: true }))
    touch('up')
    expect(revealed()).toBe('true')

    vi.advanceTimersByTime(2500)
    corner.focus()
    corner.dispatchEvent(new PointerEvent('click', { pointerType: 'touch', bubbles: true }))
    vi.advanceTimersByTime(2999)
    expect(revealed()).toBe('true')
    vi.advanceTimersByTime(1)
    expect(revealed()).toBe('false')
    touch('down')
    touch('up')
    expect(revealed()).toBe('true')
    touch('down')
    touch('up')
    expect(revealed()).toBe('false')
  })

  it('恢复 HUD、返回大厅和卸载时清理操作栏的计时与手势监听', () => {
    vi.useFakeTimers()
    const schedule = vi.spyOn(window, 'setTimeout')
    const cancel = vi.spyOn(window, 'clearTimeout')
    onTestFinished(() => { schedule.mockRestore(); cancel.mockRestore(); vi.useRealTimers() })
    const { root, ui, press } = mountHud()
    const controls = root.querySelector<HTMLElement>('.ui-clean-controls')!
    const move = () => window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse' }))
    const enterCleanView = () => {
      const before = schedule.mock.calls.length
      press('H')
      const timer = schedule.mock.calls.slice(before).findIndex(([, delay]) => delay === 3000)
      expect(timer).toBeGreaterThanOrEqual(0)
      return schedule.mock.results[before + timer].value
    }
    let timer = enterCleanView()
    press('H')
    expect(controls.hidden).toBe(true)
    expect(cancel).toHaveBeenCalledWith(timer)
    move()
    expect(controls.dataset.revealed).toBe('false')

    timer = enterCleanView()
    ui.setView('HOME')
    expect(controls.hidden).toBe(true)
    expect(cancel).toHaveBeenCalledWith(timer)
    ui.setView('SIMULATION')
    timer = enterCleanView()
    ui.dispose()
    move()
    expect(controls.dataset.revealed).toBe('false')
    expect(cancel).toHaveBeenCalledWith(timer)
  })

  it('飞行轨道线默认开启，切换时通知渲染器，纯净画面沿用勾选状态', () => {
    const { check, press, trajectoryChanged } = mountHud()
    const trajectory = check('trajectory')
    expect(trajectory?.labels?.[0]?.textContent).toBe('飞行轨道线')
    expect(trajectory.checked).toBe(true)
    expect(trajectoryChanged.mock.calls).toEqual([[true]])
    trajectory.click()
    press('H')
    press('H')
    expect(trajectory.checked).toBe(false)
    expect(trajectoryChanged.mock.calls).toEqual([[true], [false]])
    trajectory.click()
    expect(trajectoryChanged.mock.calls).toEqual([[true], [false], [true]])
  })

  it('仪表折叠按钮同步展开状态并保留事件轴和任务时钟', () => {
    const { root, ui } = mountHud()
    ui.update(makeSnapshot())
    const toggle = root.querySelector<HTMLButtonElement>('.ui-instruments-collapse')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    const row = root.querySelector<HTMLElement>('.ui-arcbar__instruments')!
    expect(toggle?.getAttribute('aria-controls')).toBe(row.id)
    toggle!.click()
    expect(root.dataset.instrumentsCollapsed).toBe('true')
    expect(toggle!.getAttribute('aria-expanded')).toBe('false')
    expect(root.querySelector('.ui-arc__clock-time')?.textContent).toBe('T+00:00:10')
    toggle!.click()
    expect(root.dataset.instrumentsCollapsed).toBe('false')
    expect(toggle!.getAttribute('aria-expanded')).toBe('true')
  })

  it('首页和模拟器默认隐藏网格与扫描线，切换页面时沿用 HUD 勾选', () => {
    const { root, menu, check, ui } = mountHud(true)
    const backdrop = root.querySelector<HTMLElement>('.ui-backdrop')!
    expect(backdrop.hidden).toBe(true)
    ui.setView('SIMULATION')
    expect(backdrop.hidden).toBe(true)
    expect(check('backdrop').checked).toBe(false)

    menu.querySelector('summary')!.click()
    check('backdrop').click()
    expect(backdrop.hidden).toBe(false)
    ui.setView('HOME')
    expect(backdrop.hidden).toBe(false)
    ui.setView('SIMULATION')
    check('backdrop').click()
    ui.setView('HOME')
    expect(backdrop.hidden).toBe(true)
  })

  it('倒计时在顶栏下方单行显示，依次排列状态、时间和跳过按钮', () => {
    const { root, ui } = mountHud()
    ui.update(makeSnapshot({ countdownRemainingS: 2.6 }))
    const countdown = root.querySelector<HTMLElement>('.ui-countdown')!
    expect(countdown.parentElement).toBe(root)
    expect(countdown.closest('.ui-broadcast-footer')).toBeNull()
    expect(countdown.dataset.active).toBe('true')
    expect([...countdown.querySelectorAll('.ui-countdown__stage, strong, button')].map(node => node.textContent))
      .toEqual(['点火建压', 'T-00:03', '跳过'])
    expect(countdown.querySelector('button')?.getAttribute('aria-label')).toBe('跳过倒计时')

    const css = readFileSync('src/ui/ui.css', 'utf8')
    const layout = css.match(/\.ui-countdown\s*\{([^}]*)}/s)?.[1]
    expect(layout).toContain('top: 66px')
    expect(layout).toContain('left: calc((100% - var(--hud-inset)) / 2)')
    expect(layout).toContain('flex-direction: row')
    expect(layout).toContain('flex-wrap: nowrap')
    expect(layout).toContain('white-space: nowrap')
    expect(css).toMatch(/\.ui-countdown\[data-active='true'\]:not\(\[hidden\]\) \{ display: inline-flex; \}/)
  })

  it('HUD 菜单可单独隐藏倒计时条，底部时间轴继续更新', () => {
    const { root, menu, ui, check } = mountHud()
    const countdown = root.querySelector<HTMLElement>('.ui-countdown')!
    const timeline = root.querySelector<HTMLElement>('.ui-arcbar')!
    const countdownCheck = check('countdown')
    ui.update(makeSnapshot({ countdownRemainingS: 5401 }))
    expect(countdownCheck?.checked).toBe(true)
    expect(countdown.querySelector('strong')?.textContent).toBe('T-01:30:01')
    expect(countdown.hidden).toBe(false)
    menu.querySelector('summary')!.click()
    countdownCheck.click()
    ui.update(makeSnapshot({ countdownRemainingS: 5400 }))
    expect(countdown.hidden).toBe(true)
    expect(countdown.hasAttribute('inert')).toBe(true)
    expect(timeline.hidden).toBe(false)
    expect(timeline.querySelector('.ui-arc__clock-time')?.textContent).toBe('T-01:30:00')

    countdownCheck.click()
    expect(countdown.hidden).toBe(false)
    expect(countdown.hasAttribute('inert')).toBe(false)
    expect(countdown.querySelector('strong')?.textContent).toBe('T-01:30:00')
  })

  it('H 即时隐藏所有叠层，淡出提示后再按 H 恢复先前各项显隐', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { root, ui, check, press } = mountHud()
    const countdown = root.querySelector<HTMLElement>('.ui-countdown')!
    press('g')
    press('e')
    check('backdrop').click()
    ui.update(makeSnapshot({ countdownRemainingS: 4 }))

    press('H')
    const layers = [...root.querySelectorAll<HTMLElement>('.ui-simulation-layer, .ui-backdrop')]
    expect(layers).toHaveLength(9)
    expect(layers.every(layer => layer.hidden && layer.hasAttribute('inert'))).toBe(true)
    expect(ui.viewportElement.hidden).toBe(false)
    expect(ui.viewportElement.hasAttribute('inert')).toBe(false)
    const hint = root.querySelector<HTMLElement>('.ui-clean-hint')!
    expect(hint.textContent).toBe('纯净画面 · 按 H 或点击右上角恢复')
    expect(hint.dataset.visible).toBe('true')
    press('h', { repeat: true })
    press('s')
    press('e')
    ui.update(makeSnapshot({ countdownRemainingS: 2 }))
    expect(countdown.hidden && countdown.hasAttribute('inert')).toBe(true)

    vi.advanceTimersByTime(2500)
    expect(hint.dataset.visible).toBe('false')
    press('h')
    expect(check('leftTelemetry').checked).toBe(true)
    expect(check('drawer').checked).toBe(false)
    expect(check('backdrop').checked).toBe(true)
    expect(check('eventArc').checked).toBe(true)
    expect(root.querySelector<HTMLElement>('.ui-overlay-left')?.hidden).toBe(false)
    expect(root.querySelector('.ui-drawer')?.hasAttribute('inert')).toBe(true)
    expect(root.querySelector<HTMLElement>('.ui-backdrop')?.hidden).toBe(false)
    expect(root.querySelector<HTMLElement>('.ui-top')?.hidden).toBe(false)
    expect(root.querySelector<HTMLElement>('.ui-overlay-bottom')?.hidden).toBe(false)
    expect(root.querySelector<HTMLElement>('.ui-arcbar')?.hidden).toBe(false)
    expect(countdown.hidden || countdown.hasAttribute('inert')).toBe(false)
  })

  it('菜单可以启动纯净画面，单独关闭顶栏后也能用 H 找回入口', () => {
    const { root, menu, check, press } = mountHud()
    const top = root.querySelector<HTMLElement>('.ui-top')!
    press('g')
    press('s')
    check('topBar').click()
    expect(root.dataset.topbar).toBe('hidden')
    expect(top.dataset.autoHide).toBe('true')
    expect(top.dataset.revealed).toBe('false')
    expect(top.hasAttribute('inert')).toBe(true)
    press('h')
    expect(root.dataset.topbar).toBe('visible')
    expect(top.dataset.autoHide).toBeUndefined()
    expect(top.hasAttribute('inert')).toBe(false)
    expect(check('leftTelemetry').checked).toBe(true)
    expect(root.querySelector<HTMLElement>('.ui-arcbar')?.hidden).toBe(true)
    expect(root.querySelector('.ui-drawer')?.hasAttribute('inert')).toBe(false)

    menu.querySelector('summary')!.click()
    menu.querySelector<HTMLButtonElement>('[aria-keyshortcuts="H"]')!.click()
    expect(top.hidden).toBe(true)
    expect(menu.open).toBe(false)
    press('h')
    expect(top.hidden).toBe(false)
    expect(check('leftTelemetry').checked).toBe(true)
  })

  it('隐藏顶栏后支持桌面顶部热区滑出、移动端轻点视口呼出与定时收回', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { root, menu, check, ui } = mountHud()
    const top = root.querySelector<HTMLElement>('.ui-top')!
    vi.spyOn(ui.viewportElement, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720, x: 0, y: 0, toJSON: () => ({}),
    })

    check('topBar').click()
    expect(root.dataset.topbar).toBe('hidden')
    expect(top.dataset.autoHide).toBe('true')
    expect(top.dataset.revealed).toBe('false')
    expect(top.hasAttribute('inert')).toBe(true)

    // 桌面鼠标移入顶部热区呼出顶栏
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: 600, clientY: 20, buttons: 0 }))
    expect(top.dataset.revealed).toBe('true')
    expect(top.hasAttribute('inert')).toBe(false)

    // 展开 HUD 菜单时不会自动收回
    menu.querySelector('summary')!.click()
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: 600, clientY: 300, buttons: 0 }))
    vi.advanceTimersByTime(4000)
    expect(top.dataset.revealed).toBe('true')

    // 关闭菜单且鼠标不在顶栏时，3 秒后自动收回
    menu.open = false
    menu.dispatchEvent(new Event('toggle'))
    vi.advanceTimersByTime(2999)
    expect(top.dataset.revealed).toBe('true')
    vi.advanceTimersByTime(1)
    expect(top.dataset.revealed).toBe('false')
    expect(top.hasAttribute('inert')).toBe(true)

    // 移动端轻点 3D 视口呼出顶栏，3 秒后自动收回
    ui.viewportElement.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 200, clientY: 300 }))
    ui.viewportElement.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 202, clientY: 301 }))
    expect(top.dataset.revealed).toBe('true')
    expect(top.hasAttribute('inert')).toBe(false)
    vi.advanceTimersByTime(3000)
    expect(top.dataset.revealed).toBe('false')
    expect(top.hasAttribute('inert')).toBe(true)

    // 再次轻点可切换显隐，且拖拽镜头不会误触
    ui.viewportElement.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, pointerId: 2, clientX: 200, clientY: 300 }))
    ui.viewportElement.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', isPrimary: true, pointerId: 2, clientX: 260, clientY: 300 }))
    ui.viewportElement.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', isPrimary: true, pointerId: 2, clientX: 260, clientY: 300 }))
    expect(top.dataset.revealed).toBe('false')
  })

  it('HUD 复选框聚焦时，Esc 收起菜单并把焦点还给 HUD 入口', () => {
    const { menu, check, press } = mountHud()
    const trigger = menu.querySelector('summary')!
    trigger.click()
    check('leftTelemetry').focus()
    expect(menu.open).toBe(true)
    press('Escape')
    expect(menu.open).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('工具菜单支持点击外部和 Esc 收起，Esc 将焦点还给入口', () => {
    const { root, press, ui, callbacks } = mountHud()
    const popover = root.querySelector<HTMLDetailsElement>('.ui-top__tools')!
    const trigger = popover.querySelector('summary')!
    trigger.click()
    expect(popover.open).toBe(true)
    ui.viewportElement.click()
    expect(popover.open).toBe(false)

    trigger.click()
    popover.querySelector<HTMLButtonElement>('button:not([hidden])')!.focus()
    press('c')
    press('C', { shiftKey: true })
    press('3')
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()
    press('Escape')
    expect(popover.open).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('制导遥测默认隐藏，图层、G 键、移动工具和关闭按钮共用显隐状态', () => {
    const { root, check, press, ui } = mountHud()
    const left = root.querySelector<HTMLElement>('.ui-overlay-left')!
    const readouts = left.querySelector<HTMLElement>('.ui-readouts-left')!
    const visible = check('leftTelemetry')
    const close = left.querySelector<HTMLButtonElement>('.ui-overlay-left__close')!
    const mobile = root.querySelector<HTMLButtonElement>('.ui-top__mobile-guidance')!
    expect(root.querySelector('.ui-overlay-left__toggle')).toBeNull()
    expect(visible.checked).toBe(false)
    expect(left.hidden).toBe(true)
    expect(mobile.getAttribute('aria-expanded')).toBe('false')
    expect(close.getAttribute('aria-label')).toBe('关闭制导遥测')
    expect(close.getAttribute('aria-keyshortcuts')).toBe('G')

    visible.click()
    expect(left.hidden).toBe(false)
    expect(readouts.hidden).toBe(false)
    ui.update(makeSnapshot({ command: { ...makeCommand(), debug: { ...FAKE_DEBUG, tGo: 12 } } }))
    expect(readouts.querySelector('.ui-guidance__value')?.textContent).toBe('12.0')
    expect(readouts.querySelectorAll('canvas')).toHaveLength(3)
    press('g')
    expect(left.hidden).toBe(true)
    expect(visible.checked).toBe(false)
    press('g')
    expect(left.hidden).toBe(false)
    expect(readouts.hidden).toBe(false)
    close.click()
    expect(left.hidden).toBe(true)
    expect(visible.checked).toBe(false)
    mobile.click()
    expect(left.hidden).toBe(false)
    expect(readouts.hidden).toBe(false)
    expect(visible.checked).toBe(true)
    expect(mobile.getAttribute('aria-expanded')).toBe('true')
    mobile.click()
    expect(left.hidden).toBe(true)
    expect(visible.checked).toBe(false)
  })

  it('飞行控制锚定左侧，制导遥测锚定右侧并在导播画中画出现时顺移到下方', () => {
    const uiCss = readFileSync('src/ui/ui.css', 'utf8')
    const controlCss = readFileSync('src/ui/controlHud.css', 'utf8')
    const controlBlock = controlCss.match(/\.ui-controlhud\s*\{([^}]*)}/s)?.[1] ?? ''
    const guidanceBlock = uiCss.match(/\.ui-overlay-left\s*\{([^}]*)}/s)?.[1] ?? ''
    expect(controlBlock).toContain('left: max(18px, var(--safe-left))')
    expect(controlBlock).not.toContain('right:')
    expect(guidanceBlock).toContain('position: absolute')
    expect(guidanceBlock).toContain('top: var(--top-controls-top)')
    expect(guidanceBlock).toContain('right: max(calc(var(--hud-inset) + 16px), var(--safe-right))')
    expect(uiCss).toMatch(/\.ui-root:has\(\.ui-viewport-slot\[data-role='pip'\]\)\s+\.ui-overlay-left\s*\{\s*top:\s*calc\(var\(--fh-pip-bottom,\s*var\(--top-controls-top\)\)\s*\+\s*10px\);/s)
    expect(uiCss).not.toMatch(/\.ui-root:has\(\.ui-viewport-slot\[data-role='pip'\]\)\s+\.ui-controlhud/)
  })

  it('底部转播带包含两翼仪表与中间事件轴，由 S 键统一显隐', () => {
    const { root, menu, press, ui } = mountHud()
    ui.update(makeSnapshot())
    const tools = root.querySelector('.ui-top__tools-options')!
    expect(tools.querySelector('[aria-keyshortcuts="S"]')).toBeNull()
    expect(tools.querySelector('.ui-top__mobile-guidance')?.nextElementSibling?.textContent).toBe('打靶')
    expect(menu.querySelector('[aria-keyshortcuts="S"]')).toBe(menu.querySelector('input[name="eventArc"]'))
    const arcbar = root.querySelector<HTMLElement>('.ui-arcbar')!
    expect(arcbar.firstElementChild?.classList.contains('ui-arc')).toBe(true)
    expect(arcbar.querySelector('.ui-arcbar__instruments-content')?.children).toHaveLength(2)
    expect(arcbar.querySelector('.ui-arcbar__instruments .ui-telemetry-readouts')).not.toBeNull()
    expect(arcbar.querySelector('.ui-broadcast-engine__count')?.textContent).toBe('9/9')
    expect(root.querySelector('.ui-overlay-bottom + .ui-arcbar')).toBe(arcbar)
    expect(root.querySelector('.ui-overlay-bottom details')).toBeNull()
    press('s')
    expect(arcbar.hidden).toBe(true)
    expect(root.querySelector<HTMLElement>('.ui-overlay-bottom')?.hidden).toBe(false)
    press('s')
    expect(arcbar.hidden).toBe(false)
  })

  it.each(['input', 'textarea', 'select'])('%s 聚焦时保留输入并忽略字母快捷键', tag => {
    const { root, menu, press, callbacks } = mountHud()
    const field = root.appendChild(document.createElement(tag))
    field.focus()
    expect(document.activeElement).toBe(field)
    for (const key of ['h', 'G', 'F', 'b', 'S', 'e', 'T', 'r', 'L', 'c', '4']) press(key)
    expect(menu.querySelectorAll('input:checked')).toHaveLength(7)
    expect(root.querySelector<HTMLElement>('.ui-top')?.hidden).toBe(false)
    expect(root.querySelector('.ui-decisionlog-modal--open')).toBeNull()
    expect(callbacks.onReset).not.toHaveBeenCalled()
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  })

  it('纯净画面期间仍支持飞行控制与全部七个机位', () => {
    const { press, callbacks } = mountHud()
    press('h')
    press(' ')
    press('ArrowRight')
    expect(callbacks.onStep).not.toHaveBeenCalled()
    press('.')
    press('R')
    const confirmation = document.querySelector<HTMLDialogElement>('.ui-reset-confirm')!
    expect(confirmation.open).toBe(true)
    expect(callbacks.onReset).not.toHaveBeenCalled()
    press('Escape')
    expect(confirmation.open).toBe(false)
    expect(callbacks.onReset).not.toHaveBeenCalled()
    press('R')
    press('c')
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()
    press('Enter')
    expect(confirmation.open).toBe(false)
    for (const key of '1234567') press(key)
    press('c')
    press('C', { shiftKey: true })
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
    expect(callbacks.onStep).toHaveBeenCalledOnce()
    expect(callbacks.onReset).toHaveBeenCalledOnce()
    expect(vi.mocked(callbacks.onCameraChange).mock.calls).toEqual([
      ['CHASE'], ['ONBOARD'], ['PAD'], ['ORBIT'], ['SPLIT'], ['TOWER'], ['ENTRY'],
      ['CHASE'], ['ENTRY'],
    ])
  })

  it('C 从当前机位循环切换，忽略长按、输入法和组合键', () => {
    const { root, press, callbacks, ui } = mountHud()
    ui.setCameraMode('PAD')
    press('c', { metaKey: true })
    press('c', { isComposing: true })
    press('c', { repeat: true })
    expect(callbacks.onCameraChange).not.toHaveBeenCalled()

    press('c')
    expect(callbacks.onCameraChange).toHaveBeenCalledExactlyOnceWith('ORBIT')
    expect(root.querySelector<HTMLSelectElement>('.ui-paramEditor__cameraSelect')?.value).toBe('ORBIT')
    expect(root.querySelector('.ui-controlhud__cameras [aria-pressed="true"]')?.textContent).toBe('环绕(4)')
  })
})

describe('createUi', () => {
  it('构建出可挂载的视口元素，并把整页 DOM 装入容器', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())

    expect(container.contains(ui.viewportElement)).toBe(true)
    expect(container.querySelector('.ui-topbar .ui-statusbar')).not.toBeNull()
    expect(container.querySelector('.ui-top__mission')?.textContent).toBe('FALCON 9 · BOOSTER RECOVERY')
    expect(container.querySelector<HTMLElement>('.ui-root')?.dataset.drawer).toBe('open')
    // 四张图表现在挂在工程抽屉的"图表"Tab 里（drawer.ts，D 负责），
    // 类名契约锁定不许改，跨模块合流后才能实际渲染出来。
    expect(container.querySelectorAll('.ui-chart__canvas').length).toBe(4)
  })

  it.each([['arc', 'S', 'open'], ['drawer', 'E', 'closed']])(
    '窄屏下 %s 的点击和快捷键同步折叠状态', (panel, key, initial) => {
      const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
      const container = document.body.appendChild(document.createElement('div'))
      const ui = createUi(container, defaultSimConfig(), makeCallbacks())
      onTestFinished(() => { ui.dispose(); container.remove() })
      width.mockRestore()
      const root = container.querySelector<HTMLElement>('.ui-root')!
      if (panel === 'arc') root.querySelector<HTMLDetailsElement>('.ui-top__hud')!.open = true
      const tag = panel === 'arc' ? 'input' : 'button'
      const toggle = root.querySelector<HTMLInputElement | HTMLButtonElement>(`${tag}[aria-keyshortcuts="${key}"]`)!
      const pressed = () => toggle instanceof HTMLInputElement ? toggle.checked : toggle.getAttribute('aria-pressed') === 'true'
      expect(root.dataset[panel]).toBe(initial)
      expect(pressed()).toBe(initial === 'open')

      toggle.click()
      expect(root.dataset[panel]).toBe(initial === 'open' ? 'closed' : 'open')
      expect(pressed()).toBe(initial === 'closed')
      if (panel === 'arc') expect(root.querySelector('.ui-arc--collapsed')).not.toBeNull()
      else expect(root.querySelector('.ui-drawer')?.hasAttribute('inert')).toBe(false)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: key.toLowerCase() }))
      expect(root.dataset[panel]).toBe(initial)
      expect(pressed()).toBe(initial === 'open')
      if (panel === 'arc') expect(root.querySelector('.ui-arc--collapsed')).toBeNull()
      else expect(root.querySelector('.ui-drawer')?.hasAttribute('inert')).toBe(true)
    },
  )

  it('窄屏抽屉打开时用最近快照同步发动机示意', () => {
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

  it('飞行控制默认隐藏，图层、F 键、底栏、关闭按钮和 Esc 共用显隐状态', () => {
    const container = document.body.appendChild(document.createElement('div'))
    const bindings = createKeybindings()
    const ui = createUi(container, defaultSimConfig(), makeCallbacks(), undefined, 'high', bindings)
    onTestFinished(() => { ui.dispose(); container.remove(); localStorage.clear() })
    const layer = container.querySelector<HTMLElement>('.ui-controlhud')!
    const panel = layer.querySelector<HTMLElement>('.ui-controlhud__panel')!
    const close = panel.querySelector<HTMLButtonElement>('.ui-controlhud__close')!
    const visible = container.querySelector<HTMLInputElement>('input[name="controlHud"]')!
    const toggle = (name: string) => container.querySelector<HTMLButtonElement>(`[data-group-toggle="${name}"]`)!
    const expanded = (name: string) => toggle(name).getAttribute('aria-expanded')
    const press = (key: string, flags?: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ...flags }))
    const expectOpen = (open: boolean) => {
      expect(visible.checked).toBe(open)
      expect(layer.hidden).toBe(!open)
      expect(panel.hidden).toBe(!open)
      expect(expanded('camera')).toBe(String(open))
    }
    expectOpen(false)
    expect(container.querySelector('.ui-controlhud__trigger')).toBeNull()
    expect(container.querySelector('[data-group-toggle="playback"]')).toBeNull()
    expect(toggle('camera').getAttribute('aria-keyshortcuts')).toBe('F')

    visible.click()
    expectOpen(true)
    close.click()
    expectOpen(false)
    press('f')
    expectOpen(true)
    press('f', { repeat: true })
    expectOpen(true)
    press('Escape')
    expectOpen(false)

    toggle('scales').click()
    expect(expanded('scales')).toBe('true')
    toggle('camera').focus()
    toggle('camera').click()
    expectOpen(true)
    expect(document.activeElement).toBe(close)
    expect(expanded('scales')).toBe('true')
    press('f')
    expectOpen(false)
    expect(document.activeElement).toBe(toggle('camera'))

    bindings.setKeyboard('toggleControlHud', 'Ctrl+K')
    expect(toggle('camera').getAttribute('aria-keyshortcuts')).toBe('Control+K')
    expect(visible.getAttribute('aria-keyshortcuts')).toBe('Control+K')
    press('f')
    expectOpen(false)
    press('k', { ctrlKey: true })
    expectOpen(true)
    press('h')
    expect(layer.hidden).toBe(true)
    expect(panel.hidden).toBe(true)
    expect(expanded('camera')).toBe('false')
    press('h')
    expectOpen(true)
    ui.setView('HOME')
    expect(layer.hasAttribute('inert')).toBe(true)
    expect(panel.hidden).toBe(true)
    expect(expanded('camera')).toBe('false')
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

  it('移动端从大厅进入仿真时自动收起工程数据面板，不遮挡发射画面', () => {
    const container = document.createElement('div')
    const config = defaultSimConfig()
    const ui = createUi(container, config, makeCallbacks(), {
      model: missionLobbyModel(config),
      vehicles: Object.values(MISSION_MODULES),
      callbacks: {
        onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
        onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
      },
    })
    const root = container.querySelector<HTMLElement>('.ui-root')!
    vi.stubGlobal('innerWidth', 390)
    try {
      ui.setView('SIMULATION', false)
      expect(root.dataset.drawer).toBe('closed')
      expect(container.querySelector<HTMLInputElement>('input[name="drawer"]')!.checked).toBe(false)
    } finally {
      vi.unstubAllGlobals()
      ui.dispose()
    }
  })

  it('窄屏从工具菜单打开打靶弹层，关闭后焦点返回扳手', () => {
    const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390)
    const container = document.body.appendChild(document.createElement('div'))
    const callbacks = makeCallbacks()
    const ui = createUi(container, defaultSimConfig(), callbacks)
    width.mockRestore()
    onTestFinished(() => { ui.dispose(); container.remove() })
    const drawer = container.querySelector('.ui-drawer')!
    const tools = container.querySelector<HTMLDetailsElement>('.ui-top__tools')!
    expect(drawer.hasAttribute('inert')).toBe(true)
    const action = [...tools.querySelectorAll('button')]
      .find(button => button.textContent === '打靶')!
    tools.open = true
    action.click()
    const modal = container.querySelector<HTMLDialogElement>('.ui-monte-carlo-modal')!
    expect(modal?.open).toBe(true)
    expect(modal.parentElement).toBe(container.querySelector('.ui-root'))
    expect(tools.open).toBe(false)
    expect(action.getAttribute('aria-controls')).toBe(modal.id)
    expect(drawer.hasAttribute('inert')).toBe(true)
    expect(drawer.querySelector('[aria-selected="true"]')?.textContent).toBe('动力燃料')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
    expect(callbacks.onTogglePause).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(modal.open).toBe(false)
    expect(document.activeElement).toBe(tools.querySelector('summary'))
  })

  it('直接在顶栏选择导出格式，操作后收起选项', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const callbacks = makeCallbacks()
    const ui = createUi(container, defaultSimConfig(), callbacks)
    const exportMenu = container.querySelector<HTMLDetailsElement>('.ui-top__tools')!
    const summary = exportMenu.querySelector('summary')!
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    summary.dispatchEvent(space)
    expect(space.defaultPrevented).toBe(false)
    expect(callbacks.onTogglePause).not.toHaveBeenCalled()
    for (const button of exportMenu.querySelectorAll<HTMLButtonElement>('.ui-top__export-options button')) {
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

  it('装载任务后，顶栏更新只读任务徽标，图表与倍速仍使用运行快照', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    const ui = createUi(container, defaultSimConfig(), callbacks)
    const config = { ...starshipCatchConfig(), timeScale: 4 }
    ui.applyConfig(config)
    ui.update(makeSnapshot({ config }))
    expect(container.querySelector('.ui-top select')).toBeNull()
    expect(container.querySelector('.ui-top__mission')?.textContent).toContain('STARSHIP')
    expect(container.querySelector('[data-speed][aria-pressed="true"]')?.textContent).toBe('4×')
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

  it('触地缓冲期间保持运行，停稳后显示终局横幅', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    const state = { ...makeVehicleState(), phase: 'TOUCHDOWN' as const }
    const banner = container.querySelector<HTMLElement>('.ui-verdict')!
    const live = container.querySelector<HTMLElement>('.ui-top__live')!
    ui.update(makeSnapshot({ state, paused: false, outcome: null, stopReason: null }))
    expect(live.hidden).toBe(false)
    expect(banner.style.display).toBe('none')
    expect(container.querySelector<HTMLDialogElement>('.ui-param-summary')!.open).toBe(false)
    ui.update(
      makeSnapshot({
        state,
        outcome: {
          verdict: 'CRASH',
          verticalSpeed: -40,
          horizontalSpeed: 12,
          targetMiss: 300,
          tiltAngle: 1.2,
          propellantRemaining: 0,
        },
        stopReason: 'TOUCHDOWN',
      }),
    )
    expect(live.hidden).toBe(true)
    expect(banner.style.display).not.toBe('none')
    expect(banner.textContent).toContain('坠毁')
    ui.dispose()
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

    const button = container.querySelector<HTMLButtonElement>('.ui-controlhud__cameras [data-mode="ORBIT"]')
    expect(button).not.toBeNull()
    button!.click()

    expect(callbacks.onCameraChange).toHaveBeenCalledTimes(1)
    expect(callbacks.onCameraChange).toHaveBeenCalledWith('ORBIT')
    expect(button!.getAttribute('aria-pressed')).toBe('true')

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

    const button = container.querySelector<HTMLButtonElement>('.ui-controlhud__cameras [data-mode="PAD"]')
    expect(button?.getAttribute('aria-pressed')).toBe('true')
  })
})

it('打靶弹层关闭后继续接收结果，重开立即重绘，载入复现时关闭', async () => {
  const container = document.body.appendChild(document.createElement('div'))
  const config = defaultSimConfig()
  const run: MonteCarloRunResult = {
    index: 1, seed: 16, verdict: 'SUCCESS', stopReason: 'TOUCHDOWN',
    eastErrorM: 3, northErrorM: 4, radialErrorM: 5,
    verticalSpeed: -1, horizontalSpeed: 2, tiltDeg: 3, propellantRemainingKg: 200,
    flightTimeS: 350, windSpeed: 5, windDirectionDeg: 75, dryMassKg: 25600, initialPropellantMassKg: 411000,
  }
  let notify!: (update: MonteCarloProgress) => void
  let finish!: (result: MonteCarloResult) => void
  const promise = new Promise<MonteCarloResult>(resolve => { finish = resolve })
  const monteCarlo = {
    run: vi.fn((settings, onProgress) => {
      notify = onProgress
      return { requestId: 7, request: { ...settings, baseConfig: config }, promise }
    }),
    cancel: vi.fn(),
    load: vi.fn(() => expect(modal.open).toBe(false)),
    export: vi.fn(),
  } satisfies NonNullable<UiCallbacks['monteCarlo']>
  const ui = createUi(container, config, { ...makeCallbacks(), monteCarlo })
  onTestFinished(() => { ui.dispose(); container.remove(); resetLocaleForTests() })
  const modal = container.querySelector<HTMLDialogElement>('.ui-monte-carlo-modal')!
  ui.openMonteCarlo()
  expect(modal?.open).toBe(true)
  const canvas = modal.querySelector('canvas')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, modal.open ? 360 : 0, modal.open ? 260 : 0))
  const arc = vi.fn()
  const context = new Proxy({ arc }, { get: (target, key) => key === 'arc' ? target.arc : vi.fn() })
  vi.spyOn(canvas, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  const button = (label: string) => [...modal.querySelectorAll('button')].find(node => node.textContent === label)!
  const propellant = modal.querySelector<HTMLInputElement>('input[name="propellantSigmaPct"]')!
  ui.applyConfig(starshipCatchConfig())
  expect(propellant.disabled).toBe(false)
  ui.applyConfig(config)
  expect(propellant.disabled).toBe(true)

  button('开始打靶').click()
  modal.querySelector<HTMLButtonElement>('.ui-info-modal__close')!.click()
  expect(modal.open).toBe(false)
  arc.mockClear()
  const summary = computeMonteCarloSummary([run])
  notify({ completed: 1, total: 20, latestRun: run, summary })
  expect(monteCarlo.cancel).not.toHaveBeenCalled()
  expect(arc).not.toHaveBeenCalled()

  ui.openMonteCarlo()
  expect(modal.querySelector('progress')!.value).toBe(1)
  expect(button('取消').disabled).toBe(false)
  expect(arc).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 3, 0, Math.PI * 2)
  const select = modal.querySelector<HTMLSelectElement>('select[name="run"]')!
  select.value = '1'
  select.dispatchEvent(new Event('change'))
  modal.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(modal.textContent).toContain('Landing Error 5.00 m')
  expect(modal.textContent).not.toMatch(/\p{Script=Han}/u)
  button('Replay Selected Run').click()
  expect(monteCarlo.load).toHaveBeenCalledExactlyOnceWith(config, run)
  expect(monteCarlo.cancel).not.toHaveBeenCalled()

  const result = { meta: { ...monteCarlo.run.mock.results[0]!.value.request, cancelled: false }, summary, runs: [run] }
  finish(result)
  await promise
  ui.openMonteCarlo()
  expect(modal.querySelector('[role="status"]')!.textContent).toBe('Completed')
  expect(select.value).toBe('1')
  expect(modal.textContent).toContain('100.0%')
  button('Export JSON').click()
  expect(monteCarlo.export).toHaveBeenCalledWith('json', result)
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

  it('L 键打开和关闭决策日志', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    onTestFinished(() => ui.dispose())
    const modal = container.querySelector('.ui-decisionlog-modal')!

    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(false)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(false)
  })

  it('从工具菜单打开决策日志时关闭菜单，并把焦点移入弹层', () => {
    const container = document.body.appendChild(document.createElement('div'))
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    onTestFinished(() => { ui.dispose(); container.remove() })
    const tools = container.querySelector<HTMLDetailsElement>('.ui-top__tools')!
    const trigger = tools.querySelector('summary')!
    const modal = container.querySelector('.ui-decisionlog-modal')!
    tools.open = true
    const button = findButton(tools, '决策日志')!
    expect(button?.getAttribute('aria-keyshortcuts')).toBe('L')
    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    button.focus()
    button.click()

    expect(tools.open).toBe(false)
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(true)
    expect(document.activeElement).toBe(modal.querySelector('.ui-decisionlog-modal__close'))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('制导观测标题栏的日志按钮打开决策日志，切回大厅自动关闭', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    onTestFinished(() => ui.dispose())
    const modal = container.querySelector('.ui-decisionlog-modal')!
    container.querySelectorAll<HTMLButtonElement>('.ui-drawer__tab')[1].click()
    const button = container.querySelector<HTMLButtonElement>('.ui-guidance__log-btn')
    expect(button).not.toBeNull()
    button!.click()
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(true)
    ui.setView('HOME')
    expect(modal.classList.contains('ui-decisionlog-modal--open')).toBe(false)
  })

  it('弹层内切换语言会立即更新空状态、计数、按钮与记录行', () => {
    const container = document.createElement('div')
    const ui = createUi(container, defaultSimConfig(), makeCallbacks())
    onTestFinished(() => { ui.dispose(); resetLocaleForTests() })
    const modal = container.querySelector('.ui-decisionlog-modal')!
    const language = modal.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    language.click()
    expect(modal.textContent).toContain('No decisions recorded yet')
    expect(modal.textContent).not.toMatch(/\p{Script=Han}/u)

    language.click()
    const telemetry = makeFakeTelemetryView()
    const entry = telemetry.allDecisions()[0]!
    const full = [
      { ...entry, linesEn: ['T+ 10.0  [GRAVITY_TURN]', 'Open-loop attitude tracking'] },
      { ...entry, t: 11, lines: ['T+ 11.0  [GRAVITY_TURN]', '旧版记录'] },
    ]
    ui.update(makeSnapshot({ telemetry: { ...telemetry, allDecisions: () => full } }))
    expect(modal.textContent).toContain('共 2 条')
    expect(modal.textContent).toContain('旧版记录')

    language.click()
    expect(modal.textContent).toContain('2 shown / 2 total')
    expect(modal.textContent).toContain('Gravity Turn')
    expect(modal.textContent).toContain('Saturated Only')
    expect(modal.textContent).toContain('Export Decision Log')
    expect(modal.textContent).toContain('Open-loop attitude tracking')
    expect(modal.textContent).toContain('T+ 11.0')
    expect(modal.textContent).not.toMatch(/\p{Script=Han}/u)
  })

  it('弹层开着时其余快捷键不响应——读日志时按空格不该把仿真放出去', () => {
    const container = document.createElement('div')
    const callbacks = makeCallbacks()
    createUi(container, defaultSimConfig(), callbacks)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }))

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

describe('createUi · 渲染画质同步磨砂开关', () => {
  it('初始化和切换流畅优先时同步根节点画质标记并在销毁时清理', () => {
    const container = document.createElement('div')
    const onRenderQualityChange = vi.fn()
    const ui = createUi(container, defaultSimConfig(), { ...makeCallbacks(), onRenderQualityChange }, undefined, 'high')
    const root = container.querySelector<HTMLElement>('.ui-root')!

    expect(root.dataset.quality).toBe('high')
    expect(document.documentElement.dataset.uiQuality).toBe('high')

    const quality = container.querySelectorAll<HTMLSelectElement>('.ui-paramEditor select')[1]!
    quality.value = 'balanced'
    quality.dispatchEvent(new Event('change'))

    expect(onRenderQualityChange).toHaveBeenCalledWith('balanced')
    expect(root.dataset.quality).toBe('balanced')
    expect(document.documentElement.dataset.uiQuality).toBe('balanced')

    quality.value = 'high'
    quality.dispatchEvent(new Event('change'))
    expect(root.dataset.quality).toBe('high')
    expect(document.documentElement.dataset.uiQuality).toBe('high')

    ui.dispose()
    expect(document.documentElement.dataset.uiQuality).toBeUndefined()
  })

  it('工具菜单独立分组支持单击热切换昼夜光照与渲染画质并与运行设置双向同步', () => {
    const container = document.createElement('div')
    const onNightModeChange = vi.fn()
    const onRenderQualityChange = vi.fn()
    const ui = createUi(container, defaultSimConfig(), { ...makeCallbacks(), onNightModeChange, onRenderQualityChange }, undefined, 'high')
    onTestFinished(() => { ui.dispose(); resetLocaleForTests() })

    const tools = container.querySelector<HTMLDetailsElement>('.ui-top__tools')!
    const quickGroup = tools.querySelector<HTMLElement>('.ui-top__quick-toggles')!
    const lighting = quickGroup.querySelector<HTMLButtonElement>('.ui-top__lighting-toggle')!
    const quality = quickGroup.querySelector<HTMLButtonElement>('.ui-top__quality-toggle')!
    const drawerQuality = container.querySelectorAll<HTMLSelectElement>('.ui-paramEditor select')[1]!
    const drawerNight = container.querySelectorAll<HTMLInputElement>('.ui-paramEditor input[type="checkbox"]')[0]!

    tools.open = true
    expect(lighting.textContent).toBe('白天光照')
    expect(lighting.getAttribute('aria-pressed')).toBe('false')
    expect(quality.textContent).toBe('高画质')
    expect(quality.getAttribute('aria-pressed')).toBe('false')

    lighting.click()
    expect(tools.open).toBe(true)
    expect(onNightModeChange).toHaveBeenCalledWith(true)
    expect(lighting.textContent).toBe('夜间光照')
    expect(lighting.getAttribute('aria-pressed')).toBe('true')
    expect(drawerNight.checked).toBe(true)

    quality.click()
    expect(tools.open).toBe(true)
    expect(onRenderQualityChange).toHaveBeenCalledWith('balanced')
    expect(quality.textContent).toBe('流畅优先')
    expect(quality.getAttribute('aria-pressed')).toBe('true')
    expect(drawerQuality.value).toBe('balanced')
    expect(container.querySelector<HTMLElement>('.ui-root')!.dataset.quality).toBe('balanced')

    container.querySelector<HTMLButtonElement>('.ui-top .ui-lang-toggle')!.click()
    expect(lighting.textContent).toBe('Night Lighting')
    expect(quality.textContent).toBe('Balanced')
    expect(quickGroup.textContent).not.toMatch(/\p{Script=Han}/u)

    lighting.click()
    quality.click()
    expect(lighting.textContent).toBe('Day Lighting')
    expect(quality.textContent).toBe('High Quality')
    expect(drawerNight.checked).toBe(false)
    expect(drawerQuality.value).toBe('high')
  })
})
