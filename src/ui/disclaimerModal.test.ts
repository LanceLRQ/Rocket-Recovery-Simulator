// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { resetLocaleForTests } from '@/i18n'
import { missionConfig } from '@/vehicle/missions'
import { createUi } from './index'

function mount() {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const container = document.body.appendChild(document.createElement('div'))
  const config = missionConfig('ZQ3_DOWNRANGE')
  const callbacks = {
    onTimeScaleChange: vi.fn(), onReset: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(),
    onCameraChange: vi.fn(), onNightModeChange: vi.fn(), onExportRun: vi.fn(),
  }
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config), vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
      onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); container.remove(); canvas.mockRestore(); resetLocaleForTests() })
  const trigger = (selector: string) => container.querySelector<HTMLButtonElement>(`${selector} button[aria-controls^="ui-disclaimer-"]`)!
  const dialog = container.querySelector<HTMLDialogElement>('.ui-disclaimer-modal')!
  return { trigger, dialog, ui, callbacks }
}

it('首页与模拟器顶栏共用声明弹层，关闭按钮和 Escape 将焦点还给入口', () => {
  const { trigger, dialog, ui, callbacks } = mount()
  const home = trigger('.lobby-masthead__actions')
  expect(home?.textContent).toBe('声明')
  expect(home.previousElementSibling?.classList.contains('ui-lang-toggle')).toBe(true)
  home.click()
  expect(dialog.open).toBe(true)
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(document.activeElement?.id).toBe(dialog.getAttribute('aria-labelledby'))
  const close = [...dialog.querySelectorAll('button')].find(button => button.textContent === '关闭')!
  close.click()
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(home)

  ui.setView('SIMULATION')
  const sim = trigger('.ui-top')
  expect(sim.previousElementSibling?.textContent).toBe('?')
  sim.click()
  expect(dialog.open).toBe(true)
  for (const key of [' ', 'ArrowRight', 'F1', 'Escape']) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  }
  expect(callbacks.onTogglePause).not.toHaveBeenCalled()
  expect(callbacks.onStep).not.toHaveBeenCalled()
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(sim)
})

it('点击遮罩关闭弹层，内容区拖到遮罩时保持打开', () => {
  const { trigger, dialog } = mount()
  expect(trigger('.home-lobby')).not.toBeNull()
  trigger('.home-lobby').click()
  dialog.querySelector('section')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(dialog.open).toBe(true)
  dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }))
  dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(dialog.open).toBe(false)
})

it('打开时可实时切换完整双语声明、五个模型名称和公开来源', () => {
  const { trigger, dialog } = mount()
  const home = trigger('.home-lobby')
  expect(home).not.toBeNull()
  home.click()
  const models = ['Claude Opus 5.0', 'Claude Opus 5.5', 'GPT 6.2 Astra', 'GPT 6.2 Sol', 'Gemini 4 Neon']
  for (const text of [...models, '全程由 AI 生成与构建', '真实航天飞行环境', '实际测控数据', '真实火箭工况',
    'SpaceX Falcon 9', '蓝箭航天', '甘肃民勤', 'NASA Visible Earth', 'Blue Marble Next Generation', 'U.S. Standard Atmosphere 1976', 'ZEM/ZEV']) {
    expect(dialog.textContent).toContain(text)
  }
  const language = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  language.focus()
  language.click()
  expect(dialog.open).toBe(true)
  expect(document.activeElement).toBe(language)
  expect(home.textContent).toBe('About')
  for (const text of [...models, 'generated and built entirely by AI', 'actual tracking and telemetry data',
    'real rocket operating conditions', 'SpaceX Falcon 9', 'LandSpace', 'Minqin, Gansu', 'NASA Visible Earth',
    'Blue Marble Next Generation', 'U.S. Standard Atmosphere 1976', 'ZEM/ZEV']) {
    expect(dialog.textContent).toContain(text)
  }
  language.click()
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('h2')?.textContent).toBe('声明')
})

it('外观样式、涂装与商标权属声明作为独立章节实时显示完整双语原文', () => {
  const { trigger, dialog } = mount()
  trigger('.home-lobby').click()
  const title = '外观样式、涂装与商标权属声明'
  const section = [...dialog.querySelectorAll('section')].find(el => el.querySelector('h3')?.textContent === title)
  expect(section?.querySelector('p')?.textContent).toBe(
    '本项目中涉及的所有火箭外观样式、箭体涂装设计、着陆场坪标识、型号名称及企业徽标（包括但不限于 SpaceX、Falcon 9、Super Heavy、Starship、蓝箭航天 / LANDSPACE、朱雀三号 / ZQ-3 等）均归各自原公司及相关权利人所有。本项目为非商业性的航天科普与仿真技术演示作品，与上述机构不存在任何官方隶属、授权或背书关系；如权利方认为存在不当之处，请联系及时移除或调整。',
  )
  const language = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  language.click()
  expect(dialog.open).toBe(true)
  expect(section?.querySelector('h3')?.textContent).toBe('Trademarks, Liveries & Intellectual Property Notice')
  expect(section?.querySelector('p')?.textContent).toBe(
    'All rocket exterior designs, liveries, landing pad markings, vehicle names, and corporate logos depicted in this simulator (including but not limited to SpaceX, Falcon 9, Super Heavy, Starship, LandSpace, and Zhuque-3 / ZQ-3) are the property of their respective owners. This is a non-commercial educational and technical simulation project with no official affiliation, endorsement, or sponsorship from any of the aforementioned organizations.',
  )
  language.click()
  expect(section?.querySelector('h3')?.textContent).toBe(title)
})
