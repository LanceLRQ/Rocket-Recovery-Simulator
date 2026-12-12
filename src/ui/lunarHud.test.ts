// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LunarProfileId } from '@/core/lunar/types'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createLunarSimulation } from '@/sim/lunarSimulation'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { triggerDownload } from './download'
import { createLunarHud, type LunarHudCallbacks } from './lunarHud'

vi.mock('./download', () => ({ triggerDownload: vi.fn() }))

const dispose: (() => void)[] = []
beforeEach(() => {
  setLocale('zh')
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  for (const release of dispose.splice(0)) release()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetLocaleForTests()
})

function mount(profile: LunarProfileId = 'CE4_HOVER_HDA') {
  const sim = createLunarSimulation(defaultLunarSimConfig(profile))
  const callbacks = {
    onHome: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(), onRestart: vi.fn(), onRewind: vi.fn(),
    onCameraChange: vi.fn(), onResetView: vi.fn(), onSpeed: vi.fn(), onObstacleEditor: vi.fn(),
    onToggleQuality: vi.fn(), onDisclaimer: vi.fn(), onTrajectoryVisible: vi.fn(), onHdaOverlayVisible: vi.fn(),
    onMonteCarlo: vi.fn(), alarms: { add: vi.fn(), toggle: vi.fn(), remove: vi.fn(), restore: vi.fn() },
    autoWarp: { onToggle: vi.fn(), onConfigChange: vi.fn(), onSkipObservation: vi.fn() },
  } satisfies LunarHudCallbacks
  const viewport = document.createElement('div')
  const hud = createLunarHud(callbacks, undefined, viewport)
  const { element } = hud
  document.body.append(element, viewport)
  dispose.push(hud.dispose)
  const update = () => hud.update(sim, sim.frame, 60)
  update()
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => element.querySelector<T>(selector)!
  const click = (label: string, root: Element = element) => {
    const node = [...root.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label)
    expect(node, label).toBeDefined()
    node!.click()
  }
  return { sim, callbacks, hud, element, viewport, update, get, click }
}

it('复用广播顶栏、底栏、机位键帽与双表盘，保留中英切换和工具弹窗', () => {
  const { element, get, click, callbacks, hud } = mount('CE4_ORBITAL_DESCENT')
  const top = get('header.ui-top.ui-topbar.lunar-top')
  expect(top.textContent).toContain("CHANG'E-4 · VON KÁRMÁN")
  expect(top.textContent).toContain('PHASE 1/12')
  expect(top.textContent).toContain('60 FPS')
  expect(get('.ui-top__live').dataset.paused).toBe('true')
  expect(get('.ui-top__return svg')).toBeTruthy()
  expect(element.querySelector('[name=countdown], [name=backdrop]')).toBeNull()
  expect(get<HTMLInputElement>('[name=hazardDock]').checked).toBe(true)
  expect(get<HTMLInputElement>('[name=hdaOverlay]').checked).toBe(true)
  const footer = get('footer.ui-broadcast-footer.lunar-bottom')
  expect(footer.querySelectorAll('.ui-overlay-bottom.lunar-control-rail [data-camera] kbd')).toHaveLength(6)
  expect(footer.querySelectorAll('.ui-arcbar.lunar-broadcast-strip .ui-broadcast-instruments svg')).toHaveLength(2)
  expect(footer.querySelector('.ui-arc__clock-time')?.textContent).toBe('T+00:00')
  click('折叠底部仪表')
  expect(get('.lunar-instrument-block').hidden).toBe(true)
  click('展开底部仪表')
  expect(get('.lunar-instrument-block').hidden).toBe(false)
  click('256×')
  expect(callbacks.onSpeed).toHaveBeenCalledWith(256)
  const more = get<HTMLDetailsElement>('.tw2-rates')
  more.open = true
  click('0.25×', more)
  expect(more.open).toBe(false)
  expect(callbacks.onSpeed).toHaveBeenLastCalledWith(0.25)
  click('参数说明书')
  const spec = get<HTMLDialogElement>('.lunar-spec-modal')
  expect(spec.open).toBe(true)
  for (const datum of ['1,340 kg', '2,730 kg', '100 km / 15 km', '45.444°S', '25 cm']) expect(spec.textContent).toContain(datum)
  expect(hud.closeTransient()).toBe(true)
  click('免责声明')
  expect(callbacks.onDisclaimer).toHaveBeenCalledWith(get('.lunar-top [aria-label="免责声明"]'))
  click('蒙特卡洛打靶')
  expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
  click('切换画质')
  expect(callbacks.onToggleQuality).toHaveBeenCalledOnce()
  get('.lunar-top .ui-lang-toggle').click()
  expect(top.textContent).toContain('circular orbit coast')
  expect(spec.textContent).toContain('technical dossier')
  expect(get('.lunar-hazard-dock').textContent).toContain('Awaiting 2 km')
})

it('纯净画面保留极简仪表、角标偏好和触控恢复，监视小窗避让飞控、制导、结果', () => {
  const { hud, element, get, click, viewport } = mount()
  const dock = get<HTMLDetailsElement>('.lunar-hazard-dock')
  expect(dock.open).toBe(true)
  expect(dock.textContent).toContain('等待 100 m')
  for (const selector of ['.lunar-guidance', '.lunar-flight-control', '.lunar-drawer', '.lunar-corner']) expect(get(selector).hidden).toBe(true)
  hud.handleShortcut('toggleGuidance')
  expect(dock.hidden).toBe(true)
  expect(get('.ui-overlay-left.lunar-guidance').querySelectorAll('canvas')).toHaveLength(2)
  click('避障监视小窗')
  expect(get('.lunar-guidance').hidden).toBe(true)
  expect(dock.hidden).toBe(false)
  click('飞行控制')
  expect(dock.hidden).toBe(true)
  hud.handleShortcut('toggleCleanView')
  expect(element.dataset.clean).toBe('true')
  expect(get('.ui-clean-hint').dataset.visible).toBe('true')
  expect(get('.ui-clean-controls').dataset.revealed).toBe('true')
  expect(get('.lunar-corner').hidden).toBe(false)
  expect(get('.lunar-corner .ui-corner-hud__clock').textContent).toBe('T+00:00')
  expect(get('.lunar-corner').querySelectorAll('.lunar-dial')).toHaveLength(2)
  for (const selector of ['.lunar-top', '.lunar-control-rail', '.lunar-broadcast-strip', '.ui-alarm-toast', '.lunar-flight-control']) {
    expect(get(selector).hidden).toBe(true)
  }
  for (const type of ['pointerdown', 'pointerup']) viewport.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', isPrimary: true, pointerId: 3 }))
  expect(get('.ui-clean-controls').dataset.revealed).toBe('false')
  window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: window.innerWidth - 5, clientY: 4 }))
  expect(get('.ui-clean-controls').dataset.revealed).toBe('true')
  click('角标')
  click('恢复 HUD')
  expect(get('.lunar-flight-control').hidden).toBe(false)
  hud.handleShortcut('toggleCleanView')
  expect(get('.lunar-corner').hidden).toBe(true)
})

it('窄屏默认收起监视小窗，展开工程分析时自动避让', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const { get, click } = mount()
  const dock = get<HTMLDetailsElement>('.lunar-hazard-dock')
  expect(dock.open).toBe(false)
  click('避障监视小窗')
  expect(dock.open).toBe(true)
  click('展开完整分析')
  expect(dock.hidden).toBe(true)
  expect(get('[role=tab][aria-selected=true]').textContent).toBe('避障与制导')
  click('关闭工程数据面板')
  expect(dock.hidden).toBe(false)
  click('飞行控制')
  get<HTMLInputElement>('[name=leftTelemetry]').click()
  expect(get('.lunar-guidance').hidden).toBe(false)
  expect(get('.lunar-flight-control').hidden).toBe(true)
})

it('飞控单步、回退输入校验、滑块预览、视图选项和重跑确认', () => {
  const { sim, update, get, click, callbacks, hud } = mount()
  sim.stepBy(22)
  update()
  hud.handleShortcut('toggleControlHud')
  const panel = get('aside.ui-controlhud.lunar-flight-control')
  expect(panel.textContent).toContain('T+00:22')
  click('单步 +0.5s', panel)
  expect(callbacks.onStep).toHaveBeenCalledOnce()
  for (const n of [5, 15, 30, 60]) {
    click('−' + n + 's', panel)
    expect(callbacks.onRewind).toHaveBeenLastCalledWith(Math.max(0, 22 - n))
  }
  const [relative, absolute] = panel.querySelectorAll('form')
  const input = absolute.querySelector('input')!
  input.value = '1:90'
  absolute.requestSubmit()
  expect(input.getAttribute('aria-invalid')).toBe('true')
  input.value = '00:05.5'
  absolute.requestSubmit()
  expect(callbacks.onRewind).toHaveBeenLastCalledWith(5.5)
  const delta = relative.querySelector('input')!
  delta.value = '2.5'
  relative.requestSubmit()
  expect(callbacks.onRewind).toHaveBeenLastCalledWith(19.5)
  const slider = get<HTMLInputElement>('[data-rewind]')
  slider.value = '9'
  slider.dispatchEvent(new Event('input'))
  update()
  expect(slider.value).toBe('9')
  slider.dispatchEvent(new Event('change'))
  expect(callbacks.onRewind).toHaveBeenLastCalledWith(9)
  click('视角复位', panel)
  expect(callbacks.onResetView).toHaveBeenCalledOnce()
  click('飞行轨道线', panel)
  click('避障 3D 辅助层', panel)
  expect(callbacks.onTrajectoryVisible).toHaveBeenCalledWith(false)
  expect(callbacks.onHdaOverlayVisible).toHaveBeenCalledWith(false)
  click('重跑', panel)
  expect(callbacks.onRestart).not.toHaveBeenCalled()
  click('确认重跑')
  expect(callbacks.onRestart).toHaveBeenCalledWith(undefined)
})

it('四个工程页签支持方向键，实时展示机构、热图、日志、图表和可确认的调参', () => {
  const { sim, update, get, click, callbacks, hud } = mount()
  sim.stepBy(22)
  update()
  click('工程数据面板')
  const drawer = get('aside.ui-drawer.lunar-drawer')
  const tabs = drawer.querySelectorAll<HTMLButtonElement>('[role=tab]')
  expect(tabs).toHaveLength(4)
  const current = () => get('[role=tabpanel]:not([hidden])')
  expect(current().querySelectorAll('progress')).toHaveLength(7)
  expect(current().querySelectorAll('.lunar-rcs svg')).toHaveLength(2)
  expect(current().querySelector('progress')!.value).toBeCloseTo(sim.state.thrustN)
  tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  expect(document.activeElement).toBe(tabs[1])
  expect(current().querySelectorAll('[data-layer]')).toHaveLength(5)
  expect(current().querySelectorAll('.lunar-candidates tbody tr')).toHaveLength(3)
  expect(current().querySelectorAll('.lunar-log li')).toHaveLength(Math.min(sim.events.length, 8))
  click('展开完整决策日志', current())
  const log = get<HTMLDialogElement>('.lunar-decision-modal')
  expect(log.open).toBe(true)
  expect(log.querySelectorAll('tbody tr')).toHaveLength(sim.events.length)
  log.querySelector('input')!.click()
  expect(log.querySelectorAll('tbody tr').length).toBeLessThan(sim.events.length)
  click('决策 CSV', log)
  expect(vi.mocked(triggerDownload).mock.lastCall![2].split('\r\n')).toHaveLength(sim.events.length + 1)
  hud.closeTransient()
  tabs[2].click()
  expect(current().querySelectorAll('figure canvas')).toHaveLength(4)
  expect(current().textContent).toContain('采样 ' + sim.telemetry.length)
  click('采样 CSV', current())
  expect(vi.mocked(triggerDownload).mock.lastCall![2].split('\r\n')).toHaveLength(sim.telemetry.length + 1)
  click('JSON', current())
  expect(JSON.parse(vi.mocked(triggerDownload).mock.lastCall![2]).events).toHaveLength(sim.events.length)
  tabs[3].click()
  expect(current().querySelector('.ui-alarm__form')).toBeTruthy()
  for (const [key, value] of Object.entries({ seed: 88, initialPropellantKg: 115, terrainPreset: 'CRATER_LABYRINTH',
    strategy: 'DUAL_SCAN_DIVERT', lidarNoiseSigmaM: 0.1 })) {
    const field = get<HTMLInputElement>(`.lunar-params [name="${key}"]`)
    field.value = String(value)
    field.dispatchEvent(new Event('change'))
  }
  update()
  click('应用并重跑')
  expect(callbacks.onRestart).not.toHaveBeenCalled()
  click('确认重跑')
  expect(callbacks.onRestart).toHaveBeenCalledWith({ ...sim.config, seed: 88, initialPropellantKg: 115,
    terrainPreset: 'CRATER_LABYRINTH', strategy: 'DUAL_SCAN_DIVERT', lidarNoiseSigmaM: 0.1 })
  click('复位重跑')
  expect(get('.ui-reset-confirm p').textContent).toContain('默认参数')
  click('确认重跑')
  expect(callbacks.onRestart).toHaveBeenLastCalledWith(defaultLunarSimConfig(sim.config.profile))
})

it('结算展示真实触地与缓冲指标，支持复盘、日志、重跑、布障和返回', () => {
  const { sim, update, get, click, callbacks, hud } = mount()
  sim.stepBy(110)
  update()
  const result = get('section.lunar-result')
  expect(result.hidden).toBe(false)
  expect(get('.lunar-hazard-dock').hidden).toBe(true)
  expect(result.dataset.verdict).toBe('SAFE_TOUCHDOWN')
  expect(result.querySelectorAll('.tw2-reading')).toHaveLength(8)
  expect(result.textContent).toContain(sim.state.touchdown!.verticalSpeed.toFixed(2))
  expect(result.textContent).toContain(sim.state.minNozzleClearanceM.toFixed(2))
  click('展开决策日志', result)
  expect(get<HTMLDialogElement>('.lunar-decision-modal').open).toBe(true)
  hud.closeTransient()
  click('布放障碍再测', result)
  expect(callbacks.onObstacleEditor).toHaveBeenCalledOnce()
  click('返回大厅', result)
  expect(callbacks.onHome).toHaveBeenCalledOnce()
  click('重新模拟', result)
  expect(get<HTMLDialogElement>('.ui-reset-confirm').open).toBe(true)
  hud.closeTransient()
  click('回退复盘', result)
  expect(callbacks.onRewind).toHaveBeenCalledWith(sim.state.touchdown!.t - 15)
  sim.rewindTo(callbacks.onRewind.mock.lastCall![0])
  update()
  expect(result.hidden).toBe(true)
  expect(get('.lunar-hazard-dock').hidden).toBe(false)
})
