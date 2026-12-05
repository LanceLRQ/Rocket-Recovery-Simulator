// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createUi } from './index'

function mount() {
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  onTestFinished(() => { context.mockRestore() })
  const container = document.body.appendChild(document.createElement('div'))
  const config = defaultSimConfig()
  const callbacks = {
    onTimeScaleChange: vi.fn(), onReset: vi.fn(),
    onRewindTo: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(),
    onCameraChange: vi.fn(), onNightModeChange: vi.fn(), onExportRun: vi.fn(),
  }
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config),
    vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
      onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  })
  onTestFinished(() => { ui.dispose(); container.remove() })
  const dialog = container.querySelector<HTMLDialogElement>('.ui-help-modal')!
  return { container, callbacks, dialog, ui }
}

function press(key: string, init?: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  document.activeElement!.dispatchEvent(event)
  return event
}

it('大厅和模拟页打开同一个有名称的模态指南，关闭后焦点回到入口', () => {
  const { container, dialog, ui } = mount()
  const home = container.querySelector<HTMLButtonElement>('.home-lobby button[aria-keyshortcuts="Shift+/ F1"]')!
  expect(home.querySelector('svg')).not.toBeNull()
  expect(home.getAttribute('aria-label')).toBe('操作指南')
  home.click()
  expect(dialog.open).toBe(true)
  expect(dialog.getAttribute('role')).toBe('dialog')
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  const title = document.getElementById(dialog.getAttribute('aria-labelledby')!)!
  expect(title.textContent).toBe('操作指南')
  expect(document.activeElement).toBe(title)
  expect([...dialog.querySelectorAll('section > h3')].map(node => node.textContent)).toEqual([
    '快速上手', '快捷键速查', '鼠标与镜头', 'Xbox 手柄操控', '进阶功能',
  ])
  dialog.querySelector<HTMLButtonElement>('.ui-info-modal__close')!.click()
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(home)

  ui.setView('SIMULATION')
  const simulation = container.querySelector<HTMLButtonElement>('.ui-top button[aria-keyshortcuts="Shift+/ F1"]')!
  expect(simulation.querySelector('svg')).not.toBeNull()
  expect(simulation.getAttribute('aria-label')).toBe('操作指南')
  simulation.click()
  expect(dialog.open).toBe(true)
  press('Escape')
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(simulation)
})

it.each(['HOME', 'SIMULATION'] as const)('%s 的 ?、Shift+/ 和 F1 可打开或关闭指南', view => {
  const { container, callbacks, dialog, ui } = mount()
  ui.setView(view)
  expect(press('?', { shiftKey: true }).defaultPrevented).toBe(true)
  expect(dialog.open).toBe(true)
  for (const key of [' ', '.', '1', 'r', 'h', 'c']) press(key)
  expect(callbacks.onTogglePause).not.toHaveBeenCalled()
  expect(callbacks.onStep).not.toHaveBeenCalled()
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  expect(callbacks.onReset).not.toHaveBeenCalled()
  expect(container.querySelector<HTMLElement>('.ui-top')?.hidden).toBe(false)
  press('/', { code: 'Slash', shiftKey: true })
  expect(dialog.open).toBe(false)
  expect(press('F1').defaultPrevented).toBe(true)
  expect(dialog.open).toBe(true)
  press('F1', { repeat: true })
  expect(dialog.open).toBe(true)
  press('F1')
  expect(dialog.open).toBe(false)
})

it('中英文指南列出正反向机位循环与数字直达', async () => {
  const { dialog } = mount()
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  press('F1')
  const cameraKeys = () => [...dialog.querySelectorAll('dt > kbd')]
    .filter(node => ['C', 'Shift+C'].includes(node.textContent!))
    .map(node => [node.textContent, node.parentElement?.nextElementSibling?.textContent])
  expect(cameraKeys()).toEqual([
    ['C', '循环切到下一个机位，倒计时和纯净画面中可用'], ['Shift+C', '循环切到上一个机位'],
  ])
  expect(dialog.querySelector('.ui-help-modal__camera-keys')?.textContent).toContain('再入(7)')

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(cameraKeys()).toEqual([
    ['C', 'Cycle to the next camera, including during the countdown and in Clean View'],
    ['Shift+C', 'Cycle to the previous camera'],
  ])
  expect(dialog.querySelector('.ui-help-modal__camera-keys')?.textContent).toContain('Entry(7)')
})

it('中英文指南说明 Space 启动与暂停，并使用工程数据面板名称', async () => {
  const { dialog } = mount()
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  press('F1')
  const space = [...dialog.querySelectorAll('dt > kbd')].find(node => node.textContent === 'Space')!
  expect(space.parentElement?.nextElementSibling?.textContent).toBe('启动模拟，或暂停与继续倒计时、飞行。')
  expect(dialog.textContent).toContain('工程数据面板')
  expect(dialog.textContent).toContain('在「运行设置」管理预设或自定义闹钟')
  expect(dialog.textContent).toContain('图表 · 运行设置')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(dialog.textContent).toContain('Start the simulation, or pause and resume the countdown or flight.')
  expect(dialog.textContent).toContain('Engineering Panel')
  expect(dialog.textContent).toContain('Manage preset and custom alarms in Settings')
  expect(dialog.textContent).toContain('Charts · Settings')
})

it('中英文指南标明决策日志的工具菜单、卡片图标和快捷键入口', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const logHelp = [...dialog.querySelectorAll('.ui-help-modal__details dd')]
    .find(detail => detail.querySelector('kbd')?.textContent === 'L')
  expect(logHelp?.textContent).toContain('顶栏「工具」')
  expect(logHelp?.textContent).toContain('「制导观测」标题栏的日志图标')

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(dialog.textContent).toContain('Decision Log from Tools')
  expect(dialog.textContent).toContain('log icon in the Guidance Diagnostics header')
})

it('指南列出单步、视角和 Xbox 操作，切换到英文时正文和无障碍文案无汉字', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const keyboard = () => [...dialog.querySelectorAll('section kbd')].map(node => node.textContent)
  expect(keyboard()).toEqual(expect.arrayContaining(['.', '↑ ↓ ← →', '+', '-', '0', 'Home', 'Shift']))
  const controller = () => [...dialog.querySelectorAll('section')].find(section => section.querySelector('h3')?.textContent?.startsWith('Xbox'))!
  expect(controller().querySelector('h3')?.textContent).toBe('Xbox 手柄操控')
  expect([...controller().querySelectorAll('kbd')].map(node => node.textContent)).toEqual(expect.arrayContaining([
    'RT', 'LT', 'R3', 'LB', 'RB', 'A', 'Menu/Start', 'X', 'B',
  ]))
  expect(controller().textContent).toContain('十字键')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(controller().querySelector('h3')?.textContent).toBe('Xbox Controller')
  expect(controller().textContent).toContain('D-Pad')
  expect(dialog.textContent).not.toMatch(/\p{Script=Han}/u)
  for (const element of dialog.querySelectorAll('[aria-label], [title]')) {
    expect(element.getAttribute('aria-label') ?? '').not.toMatch(/\p{Script=Han}/u)
    expect(element.getAttribute('title') ?? '').not.toMatch(/\p{Script=Han}/u)
  }
})

it('界面导览标注六个区域，并随进度回退说明即时切换语言', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const overview = dialog.querySelector('.ui-help-modal__overview svg[role="img"]')
  const labels = () => [...overview!.querySelectorAll('text')].map(text => text.textContent).join(' ')
  expect(overview).not.toBeNull()
  for (const label of ['顶栏', '制导遥测', '飞行控制', '工程观测', '底栏控制', '任务事件弧', '单步 (.)']) {
    expect(labels()).toContain(label)
  }
  for (const copy of ['选择此火箭', '进度回退', '-5s', '-60s', 'mm:ss', '自动暂停', '重新演算']) {
    expect(dialog.textContent).toContain(copy)
  }
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  for (const label of ['Top Bar', 'Guidance', 'Flight Controls', 'Engineering', 'Bottom Controls', 'Event Arc', 'Entry(7)', 'Step (.)']) {
    expect(labels()).toContain(label)
  }
  expect(dialog.textContent).toContain('Rewind')
  expect(dialog.textContent).not.toMatch(/\p{Script=Han}/u)
  expect(overview!.getAttribute('aria-label')).not.toMatch(/\p{Script=Han}/u)
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(labels()).toContain('任务事件弧')
})

it('点击遮罩关闭指南，从内容区拖到遮罩时保持打开', () => {
  const { dialog } = mount()
  press('F1')
  const content = dialog.querySelector('section')!
  content.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(dialog.open).toBe(true)
  dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }))
  dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 20 }))
  expect(dialog.open).toBe(false)
})

it('文本输入中的问号交给表单，F1 随时打开指南并在关闭后还原焦点', () => {
  const { container, dialog } = mount()
  const field = container.appendChild(document.createElement('textarea'))
  field.focus()
  expect(press('?', { shiftKey: true }).defaultPrevented).toBe(false)
  expect(dialog.open).toBe(false)
  press('F1')
  expect(dialog.open).toBe(true)
  press('Escape')
  expect(document.activeElement).toBe(field)
})

it('从参数说明打开指南时，Esc 只关闭上层指南', () => {
  const { container, dialog } = mount()
  const paramHelp = container.querySelector<HTMLButtonElement>('[data-param="dryMass"] button[aria-expanded]')!
  const popup = container.querySelector<HTMLElement>('.lobby-help')!
  paramHelp.click()
  expect(popup.hidden).toBe(false)
  press('F1')
  expect(dialog.open).toBe(true)
  press('Escape')
  expect(dialog.open).toBe(false)
  expect(popup.hidden).toBe(false)
  expect(document.activeElement).toBe(popup)
  press('Escape')
  expect(popup.hidden).toBe(true)
})
