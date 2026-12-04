// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { resetLocaleForTests } from '@/i18n'
import type { MissionId } from '@/types'
import { missionConfig } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import { createUi } from './index'

function mount(mission: MissionId = 'CZ10B_NET_CATCH') {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const container = document.body.appendChild(document.createElement('div'))
  const config = missionConfig(mission)
  const callbacks = {
    onTimeScaleChange: vi.fn(), onReset: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(),
    onCameraChange: vi.fn(), onNightModeChange: vi.fn(), onExportRun: vi.fn(),
  }
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config), vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange(next) {
        const selected = missionConfig(next)
        ui.applyConfig(selected, missionLobbyModel(selected))
      },
      onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(), onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); container.remove(); canvas.mockRestore(); resetLocaleForTests() })
  const dialog = container.querySelector<HTMLDialogElement>('.ui-vehicle-spec-modal')!
  const trigger = (scope: string) => container.querySelector<HTMLButtonElement>(`${scope} button[aria-controls^="ui-vehicle-spec-modal-"]`)!
  const tabs = () => [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const panel = () => dialog.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!
  const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  return { container, dialog, trigger, tabs, panel, press, ui, callbacks }
}

it('按卡片顺序展示五份规格、模型尺寸和逐车公开出处', () => {
  const { dialog, trigger, tabs, panel } = mount()
  trigger('.lobby-setup__tools').click()
  expect(dialog.open).toBe(true)
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(tabs().map(tab => tab.textContent)).toEqual(['长征十号乙', '朱雀三号', '猎鹰 9 号', '超重助推器', '星舰上面级'])

  const cases = [
    ['CZ10B', 'YF-100N', 'spacechina.com'],
    ['zhuque3', 'TQ-12A', 'landspace.com'],
    ['FALCON9', 'Merlin 1D', 'spacex.com'],
    ['SUPER_HEAVY', 'Raptor', 'faa.gov'],
    ['STARSHIP', 'Raptor', 'faa.gov'],
  ] as const
  for (const [index, [vehicle, engine, domain]] of cases.entries()) {
    const tab = tabs()[index]
    tab.click()
    const active = panel()
    expect(active.id).toBe(tab.getAttribute('aria-controls'))
    expect(active.getAttribute('aria-labelledby')).toBe(tab.id)
    expect(dialog.querySelectorAll('[role="tabpanel"]:not([hidden])')).toHaveLength(1)
    for (const copy of ['总体与构型参数', '动力系统', '气动与回收机构', '数据来源与出处', '官方公开', '仿真近似', engine]) {
      expect(active.textContent).toContain(copy)
    }
    const spec = vehicleSpec(vehicle)
    expect(active.textContent).toContain(`${spec.length} m`)
    expect(active.textContent).toContain(`${spec.dryMass / 1000} t`)
    expect(active.textContent).toContain(`${spec.engine.thrustSeaLevel / 1000} kN / ${spec.engine.thrustVacuum / 1000} kN`)
    const links = [...active.querySelectorAll<HTMLAnchorElement>('a')]
    expect(links.length).toBeGreaterThanOrEqual(2)
    expect(links.some(link => new URL(link.href).hostname.endsWith(domain))).toBe(true)
    expect(links.every(link => link.protocol === 'https:' && link.relList.contains('noopener'))).toBe(true)
  }
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  for (const tab of tabs()) {
    tab.click()
    expect(panel().textContent).not.toMatch(/\p{Script=Han}/u)
    expect(panel().textContent).toContain('Verified Public Sources')
  }
})

it('长征十号乙分别列出公开点火编组和仿真点火参数', () => {
  const { trigger, panel } = mount()
  trigger('.home-lobby').click()
  const copy = panel().textContent
  for (const text of ['3 × YF-100N', '2 × YF-100P', '2 × YF-100L',
    '起飞 7 台 → 再入点火外圈 2 台 YF-100N → 着陆前期中心 1 台 YF-100N + 外圈 2 台 YF-100P → 末端捕获中心 1 台 YF-100N',
    '仿真点火编组', '7 (3N+2P+2L) → 2N → 1N+2P → 1N', '公开报道', '公开估算']) expect(copy).toContain(text)
})

it('打开时选中当前任务载具，切换标签与语言保持焦点和对话框状态', () => {
  const { dialog, trigger, tabs, panel, press } = mount('F9_ASDS')
  trigger('.home-lobby').click()
  expect(tabs()[2].getAttribute('aria-selected')).toBe('true')
  tabs()[2].focus()
  press('ArrowRight')
  expect(document.activeElement).toBe(tabs()[3])
  expect(tabs()[3].tabIndex).toBe(0)
  expect(tabs()[2].tabIndex).toBe(-1)
  press('End')
  press('ArrowRight')
  expect(document.activeElement).toBe(tabs()[0])
  press('ArrowLeft')
  expect(document.activeElement).toBe(tabs()[4])
  press('Home')
  expect(document.activeElement).toBe(tabs()[0])
  press('ArrowLeft')
  const ship = panel()
  const language = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  language.focus()
  language.click()
  expect(dialog.open).toBe(true)
  expect(panel()).toBe(ship)
  expect(document.activeElement).toBe(language)
  expect(tabs()[4].textContent).toBe('Starship')
  for (const text of ['Configuration & Dimensions', 'Aerodynamics & Recovery Hardware', 'Verified Public Sources', 'Official', 'Sim Approx']) {
    expect(ship.textContent).toContain(text)
  }
  expect(ship.textContent).not.toMatch(/\p{Script=Han}/u)
  language.click()
  expect(tabs()[4].textContent).toBe('星舰上面级')
})

it('大厅和飞行入口跟随任务，Escape 返回焦点，切换视图关闭说明书', () => {
  const { container, dialog, trigger, tabs, press, ui, callbacks } = mount()
  container.querySelector<HTMLButtonElement>('[data-vehicle="zhuque3"]')!.click()
  const lobby = trigger('.home-lobby')
  lobby.click()
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  tabs()[4].click()
  press('Escape')
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(lobby)
  ui.setView('SIMULATION')
  const sim = trigger('.ui-top')
  sim.click()
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  press('F1')
  press(' ')
  expect(container.querySelector<HTMLDialogElement>('.ui-help-modal')!.open).toBe(false)
  expect(callbacks.onTogglePause).not.toHaveBeenCalled()
  ui.setView('HOME')
  expect(dialog.open).toBe(false)
})
