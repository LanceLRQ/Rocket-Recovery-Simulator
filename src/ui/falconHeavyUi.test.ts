// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createMultiVehicleSimulation } from '@/sim/multiSimulation'
import type { BoosterId, FlightOutcome, ViewportSlotInfo } from '@/types'
import { missionConfig } from '@/vehicle/missions'
import { createUi, type UiSnapshot } from './index'

type Multi = NonNullable<UiSnapshot['multiBooster']>
const ids = ['sideLeft', 'core', 'sideRight'] as const
const success: FlightOutcome = {
  verdict: 'SUCCESS', verticalSpeed: -1.23, horizontalSpeed: 0.2, tiltAngle: Math.PI / 180,
  targetMiss: 3.5, propellantRemaining: 3200,
}

beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null) })
afterEach(() => { resetLocaleForTests(); vi.restoreAllMocks() })

function flight() {
  const config = missionConfig('FH_TRIPLE')
  const sim = createMultiVehicleSimulation(config)
  const callbacks = {
    onTimeScaleChange: vi.fn(), onReset: vi.fn(), onRewindTo: vi.fn(), onTogglePause: vi.fn(),
    onStep: vi.fn(), onCameraChange: vi.fn(), onNightModeChange: vi.fn(), onExportRun: vi.fn(),
    onFocusTargetChange: vi.fn(), onTriSplitLayoutChange: vi.fn(), onSwapDirectorPip: vi.fn(),
  }
  const host = document.createElement('div')
  document.body.append(host)
  const ui = createUi(host, config, callbacks)
  onTestFinished(() => { ui.dispose(); host.remove() })
  const booster: Multi['boosters'][BoosterId] = {
    phase: 'GRAVITY_TURN', altitudeM: 42500, speedMs: 1150, propRemainingKg: 214000,
    enginesFiring: 9, throttleActual: 1, outcome: null, touchdownTimeS: null,
  }
  const multi: Multi = { coupled: true, focusTarget: 'core',
    boosters: { sideLeft: { ...booster }, core: { ...booster }, sideRight: { ...booster } },
    multiOutcome: null, viewportSlots: [], triSplitLayout: 'hero-two', triSplitSupported: true }
  const { state, derived, actuator, command, telemetry } = sim
  const snapshot: UiSnapshot = { config, state, derived, actuator, command, telemetry, paused: false, missionTimeS: state.t,
    stopReason: null, outcome: null, thrustN: 0, initialFuel: state, alarms: [], multiBooster: multi }
  const show = (next: Multi) => ui.update({ ...snapshot, multiBooster: next })
  show(multi)
  const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!
  return { host, ui, multi, snapshot, show, button, callbacks }
}

it('焦点条追踪三箭状态，只高亮当前焦点；纯净模式、大厅和换箭均收起专属交互', () => {
  const { host, ui, multi, snapshot, show, button, callbacks } = flight()
  const bar = button('.ui-booster-bar')
  expect([...bar.querySelectorAll('button')].map(el => el.dataset.target)).toEqual([...ids, 'twin'])
  for (const id of [...ids, 'twin'] as const) {
    button(`.ui-booster-bar [data-target="${id}"]`).click()
    expect(callbacks.onFocusTargetChange).toHaveBeenLastCalledWith(id)
    show({ ...multi, focusTarget: id })
    expect(bar.querySelector('[aria-pressed="true"]')?.getAttribute('data-target')).toBe(id)
  }
  expect(bar.textContent).toContain('重力转弯')
  expect(bar.textContent).toContain('42.5 km')
  show({ ...multi, boosters: { ...multi.boosters, sideLeft: { ...multi.boosters.sideLeft, altitudeM: 0, outcome: success } } })
  expect(bar.textContent).toContain('SUCCESS')
  expect(bar.textContent).toContain('0.0 m')
  ui.cameraInput.toggleCleanView()
  expect(bar.hidden).toBe(true)
  ui.cameraInput.toggleCleanView()
  ui.setView('HOME')
  expect(bar.hidden).toBe(true)
  ui.setView('SIMULATION')
  expect(bar.hidden).toBe(false)
  const config = missionConfig('F9_RTLS')
  ui.update({ ...snapshot, config, multiBooster: undefined })
  expect(host.querySelector('.ui-booster-bar, .ui-viewport-overlay, .ui-heavy-cameras, .ui-heavy-engine-bank, .ui-heavy-result')).toBeNull()
})

it('PiP 与真实槽位对齐并可交换，三路分屏的副槽位切换焦点', () => {
  const { multi, show, button, callbacks, host } = flight()
  const pip: ViewportSlotInfo = { role: 'pip', boosterId: 'twin', left: 840, top: 66, width: 300, height: 169 }
  show({ ...multi, viewportSlots: [pip] })
  const frame = button('.ui-viewport-slot')
  expect([frame.style.left, frame.style.top, frame.style.width, frame.style.height]).toEqual(['840px', '66px', '300px', '169px'])
  expect(frame.textContent).toContain('双侧编队')
  button('.ui-viewport-slot__swap').click()
  expect(callbacks.onSwapDirectorPip).toHaveBeenCalledOnce()
  const swap = button('.ui-viewport-slot__swap')
  swap.focus()
  show({ ...multi, viewportSlots: [{ ...pip, boosterId: 'core' }] })
  expect(document.activeElement).toBe(swap)
  const slots: ViewportSlotInfo[] = ids.map((id, i) => ({
    role: (['tri-left', 'tri-hero', 'tri-right'] as const)[i]!, boosterId: id,
    left: i === 1 ? 0 : 800, top: i === 2 ? 360 : 0, width: i === 1 ? 800 : 480, height: i === 1 ? 720 : 360,
  }))
  show({ ...multi, viewportSlots: slots })
  expect(host.querySelector('.ui-viewport-slot__swap')).toBeNull()
  expect([...host.querySelectorAll('.ui-viewport-slot__badge')].map(el => el.textContent)).toEqual(
    ['左 · LZ-1', '芯 · OCISLY', '右 · LZ-2'].map(label => expect.stringContaining(label)))
  button('[data-role="tri-right"] button').click()
  expect(callbacks.onFocusTargetChange).toHaveBeenCalledWith('sideRight')
  show({ ...multi, viewportSlots: [{ ...pip, boosterId: 'core' }] })
  setLocale('en')
  expect(button('.ui-viewport-slot__badge').textContent).toBe('Core · OCISLY')
  expect(button('.ui-viewport-slot__swap').getAttribute('aria-label')).toBe('Swap main & PiP')
})

it('三路门控在快捷条、控制面板和下拉同步，切换布局或机位回退均同步高亮', () => {
  const { multi, show, ui, button, host, callbacks } = flight()
  const select = host.querySelector<HTMLSelectElement>('.ui-paramEditor__cameraSelect')!
  const tri = () => [...host.querySelectorAll<HTMLButtonElement>('button[data-mode="TRI_SPLIT"]')]
  expect(tri()).toHaveLength(2)
  for (const control of tri()) {
    control.click()
    expect(callbacks.onCameraChange).toHaveBeenLastCalledWith('TRI_SPLIT')
  }
  const layouts = [...host.querySelectorAll<HTMLButtonElement>('button[data-layout="triple-col"]')]
  expect(layouts).toHaveLength(2)
  for (const control of layouts) control.click()
  expect(callbacks.onTriSplitLayoutChange.mock.calls).toEqual([['triple-col'], ['triple-col']])
  show({ ...multi, triSplitLayout: 'triple-col' })
  expect(layouts.every(b => b.getAttribute('aria-pressed') === 'true')).toBe(true)
  ui.setCameraMode('DIRECTOR')
  show({ ...multi, triSplitSupported: false })
  callbacks.onCameraChange.mockClear()
  for (const control of tri()) {
    expect(control.disabled).toBe(true)
    control.click()
  }
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  expect(select.value).toBe('DIRECTOR')
  expect(select.querySelector<HTMLOptionElement>('option[value="TRI_SPLIT"]')!.disabled).toBe(true)
  expect(button('[data-mode="DIRECTOR"]').getAttribute('aria-pressed')).toBe('true')
  expect(host.querySelector('button[data-layout]')).toBeNull()
})

it('联飞仪表分别显示三芯点火及降节流，BECO 到分离、切焦点和回退均重建正确布局', () => {
  const { host, multi, show } = flight()
  const engine = host.querySelector('.ui-instruments .ui-broadcast-engine') ?? host.querySelector('.ui-broadcast-engine')!
  const count = () => engine.querySelector('.ui-broadcast-engine__count')!.textContent
  expect(count()).toBe('27/27')
  const boosters = { ...multi.boosters, core: { ...multi.boosters.core, throttleActual: 0.5 } }
  show({ ...multi, boosters })
  for (const id of ids) {
    const group = engine.querySelector<HTMLElement>(`[data-booster="${id}"]`)!
    expect(group.querySelectorAll('.ui-broadcast-engine__dot--lit')).toHaveLength(9)
    expect(group.style.getPropertyValue('--engine-throttle')).toBe(id === 'core' ? '0.5' : '1')
  }
  boosters.sideLeft = { ...boosters.sideLeft, phase: 'BECO', enginesFiring: 0 }
  boosters.sideRight = { ...boosters.sideRight, phase: 'BECO', enginesFiring: 0 }
  boosters.core = { ...boosters.core, throttleActual: 1 }
  show({ ...multi, boosters })
  expect(count()).toBe('9/27')
  expect(engine.querySelectorAll('[data-booster="core"] .ui-broadcast-engine__dot--lit')).toHaveLength(9)
  expect(engine.querySelectorAll('.ui-broadcast-engine__dot--lit')).toHaveLength(9)
  show({ ...multi, boosters, coupled: false, focusTarget: 'sideLeft' })
  expect(count()).toBe('0/9')
  expect(engine.querySelectorAll('.ui-broadcast-engine__dot')).toHaveLength(9)
  expect(host.querySelectorAll('.ui-enginediagram .ui-heavy-engine-bank__dot')).toHaveLength(27)
  show({ ...multi, boosters, coupled: false, focusTarget: 'core' })
  expect(count()).toBe('9/9')
  setLocale('en')
  show(multi)
  expect(count()).toBe('27/27')
  expect(engine.textContent).not.toMatch(/\p{Script=Han}/u)
})

it('终局等待三箭全部结束，逐列核对单位与时刻，英文重绘后所有多箭文案和属性均已翻译', () => {
  const { multi, host, snapshot, show, ui } = flight()
  ui.update({ ...snapshot, outcome: success })
  expect(host.querySelector('.ui-heavy-result')).toBeNull()
  const boosters = { ...multi.boosters }
  const outcomes = { core: success, sideLeft: success, sideRight: { ...success, verdict: 'HARD_LANDING' as const } }
  ids.forEach((id, i) => { boosters[id] = { ...boosters[id], outcome: outcomes[id], touchdownTimeS: [590, 640, 591.29][i]! } })
  ui.setCameraMode('TRI_SPLIT')
  const slots: ViewportSlotInfo[] = ids.map((boosterId, i) => ({
    boosterId, role: (['tri-left', 'tri-core', 'tri-right'] as const)[i]!, left: 400 * i, top: 0, width: 400, height: 800,
  }))
  show({ ...multi, boosters, multiOutcome: outcomes, viewportSlots: slots })
  const table = host.querySelector('.ui-heavy-result table')!
  expect([...table.querySelectorAll('thead [data-booster]')].map(el => el.getAttribute('data-booster'))).toEqual(ids)
  const values = (key: string) => [...table.querySelectorAll(`[data-metric="${key}"] td`)].map(td => td.textContent)
  expect(values('targetMiss')[0]).toBe('3.5 m')
  expect(values('verticalSpeed')[0]).toBe('-1.2 m/s')
  expect(values('tiltAngle')[0]).toBe('1.0°')
  expect(values('propellantRemaining')[0]).toBe('3.20 t')
  expect(values('touchdownTimeS')).toEqual(['T+590.00 s', 'T+640.00 s', 'T+591.29 s'])
  expect(host.querySelector('.ui-heavy-result__summary')!.textContent).toMatch(/1\.29 s/)
  expect(host.querySelector('.ui-heavy-result__summary')!.textContent).toContain('2/3')
  setLocale('en')
  expect(table.textContent).toContain('HARD_LANDING')
  for (const section of host.querySelectorAll('.ui-booster-bar, .ui-viewport-overlay, .ui-heavy-cameras, .ui-heavy-result, .ui-heavy-engine-bank')) {
    expect(section.textContent).not.toMatch(/\p{Script=Han}/u)
    for (const node of [section, ...section.querySelectorAll('*')]) {
      for (const name of ['title', 'aria-label', 'aria-description']) expect(node.getAttribute(name) ?? '').not.toMatch(/\p{Script=Han}/u)
    }
  }
})

it('切换任务后，焦点条、画面徽标与结果列同步场址，弃用芯级不计入回收率', () => {
  const { multi, show, host, button } = flight()
  const core = button('.ui-booster-bar [data-target="core"]')
  const name = core.querySelector('.ui-booster-bar__name')!
  const sites = () => [...host.querySelectorAll('.ui-heavy-result thead small')].map(node => node.textContent)
  const slot = { left: 0, top: 0, width: 300, height: 160 }
  const expended = { ...success, verdict: 'EXPENDED' as const }
  show({ ...multi, coreMode: 'EXPENDABLE', sideMode: 'RTLS',
    boosters: { ...multi.boosters, core: { ...multi.boosters.core, outcome: expended } },
    multiOutcome: { core: expended, sideLeft: success, sideRight: success },
    viewportSlots: [{ ...slot, role: 'pip', boosterId: 'core' }] })
  expect(name.textContent).toBe('芯 · 一次性')
  expect(core.dataset.tone).toBe('expended')
  expect(core.title).toContain('弃用')
  expect(button('.ui-viewport-slot__badge').textContent).toBe('芯 · 一次性')
  expect(sites()).toEqual(['LZ-1', '一次性弃用', 'LZ-2'])
  expect(button('.ui-verdict__title').textContent).toBe('重型猎鹰任务结果')
  const style = document.createElement('style')
  style.textContent = ['ui.css', 'falconHeavyInstruments.css'].map(file => readFileSync(`src/ui/${file}`, 'utf8')).join('\n')
  document.head.append(style)
  onTestFinished(() => style.remove())
  const expendedCell = host.querySelector('td[data-verdict="EXPENDED"]')!
  expect(getComputedStyle(expendedCell).color).toBe(getComputedStyle(host.querySelector('.ui-heavy-result th small')!).color)
  expect(getComputedStyle(core).getPropertyValue('--signal')).toBe('var(--ink-3)')
  expect(button('.ui-heavy-result__summary').textContent).toContain('2/2 · 100%')
  setLocale('en')
  expect(name.textContent).toBe('Core · Exp.')
  expect(core.querySelector('.ui-booster-bar__status span')?.textContent).toBe('EXP')
  expect(sites()).toEqual(['LZ-1', 'Expendable', 'LZ-2'])
  expect(button('.ui-verdict__title').textContent).toBe('Falcon Heavy Mission Result')
  show({ ...multi, sideMode: 'ASDS', coreMode: 'ASDS',
    multiOutcome: { core: success, sideLeft: success, sideRight: success },
    viewportSlots: [{ ...slot, role: 'pip', boosterId: 'sideLeft' }, { ...slot, role: 'tri-right', boosterId: 'sideRight' }] })
  expect(name.textContent).toBe('Core · OCISLY')
  expect(sites()).toEqual(['ASOG', 'OCISLY', 'JRTI'])
  expect(button('.ui-verdict__title').textContent).toBe('Falcon Heavy recovery')
  expect(button('[data-role="pip"] .ui-viewport-slot__badge').textContent).toBe('Left · ASOG')
  expect(button('[data-role="tri-right"] .ui-viewport-slot__badge').textContent).toContain('Right · JRTI')
  setLocale('zh')
  expect(button('.ui-booster-bar [data-target="sideLeft"]').title).toContain('左 · ASOG')
  expect(button('.ui-booster-bar [data-target="sideRight"]').textContent).toContain('右 · JRTI')
})

it('重型猎鹰禁用顶栏打靶入口，发动机焦点场址与事件弧随 4 种构型同步', () => {
  const { host, ui, multi, snapshot, show } = flight()
  const mcButton = [...host.querySelectorAll<HTMLButtonElement>('.ui-top__tools-options button')]
    .find(node => node.textContent === '打靶')!
  expect(mcButton.disabled).toBe(true)

  show({ ...multi, coupled: false, focusTarget: 'core', coreMode: 'EXPENDABLE', sideMode: 'RTLS' })
  expect(host.querySelector('.ui-heavy-engine-focus')?.textContent).toBe('芯 · 一次性')
  show({ ...multi, coupled: false, focusTarget: 'sideLeft', coreMode: 'ASDS', sideMode: 'ASDS' })
  expect(host.querySelector('.ui-heavy-engine-focus')?.textContent).toBe('左 · ASOG')

  ui.applyConfig(missionConfig('F9_RTLS'))
  expect(mcButton.disabled).toBe(false)
  ui.applyConfig(missionConfig('FH_EXPENDABLE_CORE'))
  expect(mcButton.disabled).toBe(true)
  ui.update({ ...snapshot, config: missionConfig('FH_EXPENDABLE_CORE'), multiBooster: { ...multi, coreMode: 'EXPENDABLE', sideMode: 'RTLS' } })
  expect(host.querySelector('.ui-arc')?.innerHTML).toContain('返场点火')
})
