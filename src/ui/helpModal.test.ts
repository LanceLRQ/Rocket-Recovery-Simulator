// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { createCameraInput } from '@/app/cameraInput'
import { createKeybindings } from '@/app/keybindings'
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
  const bindings = createKeybindings()
  const ui = createUi(container, config, callbacks, {
    model: missionLobbyModel(config),
    vehicles: Object.values(MISSION_MODULES),
    callbacks: {
      onMissionChange: vi.fn(), onConfigChange: vi.fn(), onRestoreDefaults: vi.fn(),
      onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    },
  }, 'high', bindings)
  onTestFinished(() => { ui.dispose(); container.remove() })
  const dialog = container.querySelector<HTMLDialogElement>('.ui-help-modal')!
  return { container, callbacks, dialog, ui, bindings }
}

function press(key: string, init?: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  document.activeElement!.dispatchEvent(event)
  return event
}

it('录制单键和组合键，取消时保留键位，刷新重建后生效并可恢复默认', () => {
  const { container, callbacks, dialog, ui } = mount()
  onTestFinished(() => localStorage.clear())
  ui.setView('SIMULATION')
  press('F1')
  const record = (action: string) => dialog.querySelector<HTMLButtonElement>(`button[data-bind-key="${action}"]`)!
  record('nextCamera').click()
  press('k')
  record('toggleNightMode').click()
  press('Alt', { altKey: true })
  expect(record('toggleNightMode').textContent).toContain('请按键')
  press('n', { altKey: true })
  record('resetFlight').click()
  press('Escape')
  expect(dialog.open).toBe(true)
  expect(record('resetFlight').textContent).toBe('R')
  record('resetFlight').click()
  press('k', { ctrlKey: true })
  expect(record('resetFlight').textContent).toBe('Ctrl+K')
  const keycap = (key: string) => [...dialog.querySelectorAll('.ui-doc-input__key')].find(node => node.querySelector('text')?.textContent === key)
  expect(keycap('R')?.getAttribute('data-tone')).toBeNull()
  expect(keycap('N')?.getAttribute('data-tone')).toBe('steel')
  expect(keycap('K')?.querySelector('title')?.textContent).toContain('Ctrl+K')
  press('Escape')
  press('c')
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  press('k')
  expect(callbacks.onCameraChange).toHaveBeenCalledExactlyOnceWith('ONBOARD')
  expect(press('n', { altKey: true }).defaultPrevented).toBe(true)
  expect(callbacks.onNightModeChange).toHaveBeenCalledExactlyOnceWith(true)
  expect(press('r', { metaKey: true }).defaultPrevented).toBe(false)
  expect(press('w', { ctrlKey: true }).defaultPrevented).toBe(false)
  expect(container.querySelector('dialog.ui-reset-confirm[open]')).toBeNull()

  ui.dispose()
  const rebuilt = mount()
  rebuilt.ui.setView('SIMULATION')
  press('c')
  expect(rebuilt.callbacks.onCameraChange).not.toHaveBeenCalled()
  press('k', { ctrlKey: true })
  expect(rebuilt.container.querySelector('dialog.ui-reset-confirm[open]')).not.toBeNull()
  press('Enter')
  expect(rebuilt.callbacks.onReset).toHaveBeenCalledOnce()
  press('F1')
  rebuilt.dialog.querySelector<HTMLButtonElement>('[data-reset-bindings="keyboard"]')!.click()
  press('Escape')
  press('c')
  expect(rebuilt.callbacks.onCameraChange).toHaveBeenCalledExactlyOnceWith('ONBOARD')
})

it('录制中按 Delete 或点击解绑，清除后的键盘动作只在恢复默认后重新生效', () => {
  const { callbacks, dialog, ui } = mount()
  onTestFinished(() => localStorage.clear())
  ui.setView('SIMULATION')
  press('F1')
  const step = dialog.querySelector<HTMLButtonElement>('[data-bind-key="step"]')!
  const nextCamera = dialog.querySelector<HTMLButtonElement>('[data-bind-key="nextCamera"]')!
  step.click()
  press('Delete')
  nextCamera.parentElement!.querySelector<HTMLButtonElement>('.ui-help-modal__unbind')!.click()
  expect(step.textContent).toBe('未绑定')
  expect(nextCamera.textContent).toBe('未绑定')
  press('Escape')
  press('.')
  press('c')
  expect(callbacks.onStep).not.toHaveBeenCalled()
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  press('F1')
  dialog.querySelector<HTMLButtonElement>('[data-reset-bindings="keyboard"]')!.click()
  press('Escape')
  press('.')
  press('c')
  expect(callbacks.onStep).toHaveBeenCalledOnce()
  expect(callbacks.onCameraChange).toHaveBeenCalledExactlyOnceWith('ONBOARD')
})

it('把 Tab 改绑为指南后仍保留弹窗内的 Tab 和 Shift+Tab 导航', () => {
  const { dialog, ui } = mount()
  onTestFinished(() => localStorage.clear())
  ui.setView('SIMULATION')
  press('F1')
  dialog.querySelector<HTMLButtonElement>('[data-bind-key="toggleHelp"]')!.click()
  expect(press('Tab').defaultPrevented).toBe(true)
  expect(press('Tab').defaultPrevented).toBe(false)
  expect(press('Tab', { shiftKey: true }).defaultPrevented).toBe(false)
  expect(dialog.open).toBe(true)
  press('Escape')
  expect(dialog.open).toBe(false)
  expect(press('Tab').defaultPrevented).toBe(true)
  expect(dialog.open).toBe(true)
})

it('把 Enter 改绑为指南后仍保留键帽按钮的键盘点击', () => {
  const { dialog } = mount()
  onTestFinished(() => localStorage.clear())
  press('F1')
  dialog.querySelector<HTMLButtonElement>('[data-bind-key="toggleHelp"]')!.click()
  expect(press('Enter').defaultPrevented).toBe(true)
  expect(press('Enter').defaultPrevented).toBe(false)
  expect(dialog.open).toBe(true)
})

it('下拉改绑实时刷新 Xbox 蓝图，重置使用固定 A / B，指南快捷键可在确认期间使用', async () => {
  const { container, callbacks, dialog, ui, bindings } = mount()
  const { resetLocaleForTests } = await import('@/i18n')
  const pad = {
    index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  }
  vi.stubGlobal('navigator', { getGamepads: () => [pad] })
  const input = createCameraInput({
    ...ui.cameraInput, resetView() {}, applyViewInput() {}, togglePlayback: callbacks.onTogglePause,
  }, bindings)
  onTestFinished(() => { input.dispose(); vi.unstubAllGlobals(); localStorage.clear(); resetLocaleForTests() })
  const tap = (index: number) => {
    pad.buttons[index]!.pressed = true
    input.update(0)
    pad.buttons[index]!.pressed = false
    input.update(0)
  }
  const set = (button: string, action: string) => {
    const select = dialog.querySelector<HTMLSelectElement>(`[data-bind-xbox="${button}"]`)!
    select.value = action
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  ui.setView('SIMULATION')
  press('F1')
  const callout = dialog.querySelector('[data-callout="Y"]')!
  const control = dialog.querySelector('[data-button="Y"]')!
  expect(callout.classList.contains('ui-doc-input__unbound')).toBe(true)
  const y = dialog.querySelector<HTMLSelectElement>('[data-bind-xbox="Y"]')!
  expect(y.options).toHaveLength(15)
  expect(y.querySelector('option[value="step"], option[value="toggleTopBar"], option[value="cameraChase"]')).toBeNull()
  set('Y', 'toggleNightMode')
  expect(callout.getAttribute('data-tone')).toBe('steel')
  expect(control.getAttribute('data-tone')).toBe('steel')
  expect(callout.classList.contains('ui-doc-input__unbound')).toBe(false)
  expect(callout.textContent).toContain('切换昼夜光照')
  set('View', 'toggleHelp')
  set('B', 'none')
  tap(8)
  expect(dialog.open).toBe(false)
  tap(3)
  expect(callbacks.onNightModeChange).toHaveBeenCalledExactlyOnceWith(true)

  tap(8)
  expect(dialog.open).toBe(true)
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(callout.textContent).toContain('Toggle day / night')
  expect(dialog.outerHTML).not.toMatch(/\p{Script=Han}/u)
  set('Y', 'resetFlight')
  set('A', 'none')
  expect(callout.getAttribute('data-tone')).toBe('hot')
  expect(callout.textContent).toContain('Reset flight')
  tap(8)
  const previousFocus = document.activeElement
  tap(3)
  const confirmation = container.querySelector<HTMLDialogElement>('.ui-reset-confirm')!
  expect(confirmation.open).toBe(true)
  expect(confirmation.outerHTML).not.toMatch(/\p{Script=Han}/u)
  expect(callbacks.onReset).not.toHaveBeenCalled()
  tap(8)
  expect(dialog.open).toBe(true)
  expect(confirmation.open).toBe(true)
  tap(8)
  expect(dialog.open).toBe(false)
  tap(1)
  expect(confirmation.open).toBe(false)
  expect(document.activeElement).toBe(previousFocus)
  expect(callbacks.onReset).not.toHaveBeenCalled()
  tap(3)
  tap(0)
  expect(confirmation.open).toBe(false)
  expect(callbacks.onReset).toHaveBeenCalledOnce()

  tap(8)
  dialog.querySelector<HTMLButtonElement>('[data-reset-bindings="xbox"]')!.click()
  expect(y.value).toBe('none')
  expect(callout.textContent).toContain('Y · Unbound')
  expect(callout.classList.contains('ui-doc-input__unbound')).toBe(true)
})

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
    '快速上手', '快捷键速查', 'Xbox 手柄操控', '鼠标与镜头', '进阶功能',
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

it('中英文指南列出正反向机位循环与数字直达', () => {
  const { dialog } = mount()
  press('F1')
  const cameraKey = (action: string) => dialog.querySelector(`[data-bind-key="${action}"]`)
  expect(cameraKey('nextCamera')?.getAttribute('aria-label')).toBe('下一个机位 · C')
  expect(cameraKey('prevCamera')?.getAttribute('aria-label')).toBe('上一个机位 · Shift+C')
  expect(cameraKey('cameraEntry')?.getAttribute('aria-label')).toBe('再入机位 · 7')

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(cameraKey('nextCamera')?.getAttribute('aria-label')).toBe('Next camera · C')
  expect(cameraKey('prevCamera')?.getAttribute('aria-label')).toBe('Previous camera · Shift+C')
  expect(cameraKey('cameraEntry')?.getAttribute('aria-label')).toBe('Entry camera · 7')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
})

it('中英文指南说明 Space 启动与暂停，并使用工程数据面板名称', async () => {
  const { dialog } = mount()
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  press('F1')
  const space = dialog.querySelector('[data-bind-key="togglePause"]')!
  expect(space.getAttribute('aria-label')).toBe('启动 / 暂停 / 继续 · Space')
  expect(dialog.textContent).toContain('工程数据面板')
  expect(dialog.textContent).toContain('在「运行设置」管理预设或自定义闹钟')
  expect(dialog.textContent).toContain('图表 · 运行设置')
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(space.getAttribute('aria-label')).toBe('Start / pause / resume · Space')
  expect(dialog.textContent).toContain('Engineering Panel')
  expect(dialog.textContent).toContain('Manage preset and custom alarms in Settings')
  expect(dialog.textContent).toContain('Charts · Settings')
})

it('中英文指南标明决策日志的工具菜单、卡片图标和快捷键入口', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  expect(dialog.querySelector('[data-bind-key="toggleDecisionLog"]')?.textContent).toBe('L')
  expect(dialog.textContent).toContain('顶栏「工具」')
  expect(dialog.textContent).toContain('「制导观测」标题栏的日志图标')

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(dialog.textContent).toContain('Decision Log from Tools')
  expect(dialog.textContent).toContain('log icon in the Guidance Diagnostics header')
})

it('指南列出单步、视角和 Xbox 操作，切换到英文时正文和无障碍文案无汉字', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const keyboard = () => [...dialog.querySelectorAll('section kbd')].map(node => node.textContent)
  expect(keyboard()).toEqual(expect.arrayContaining(['.', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-', '0', 'Home', 'Shift']))
  const controller = () => [...dialog.querySelectorAll('section')].find(section => section.querySelector('h3')?.textContent?.startsWith('Xbox'))!
  expect(controller().querySelector('h3')?.textContent).toBe('Xbox 手柄操控')
  expect([...controller().querySelectorAll('kbd')].map(node => node.textContent)).toEqual(expect.arrayContaining([
    'R3', 'LB', 'RB', 'A', 'Menu/Start', 'X', 'B', 'Y', 'L3', 'View',
  ]))
  expect(controller().textContent).toContain('十字键')
  expect(controller().textContent).toContain('LT / RT')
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
  for (const label of ['顶栏', '制导遥测', '飞行控制', '工程观测', '底栏控制', '任务事件弧', '单步', '图层 / G', '图层 / F']) {
    expect(labels()).toContain(label)
  }
  for (const copy of ['选择此火箭', '进度回退', '从「图层」打开「飞行控制」', '-5s', '-60s', 'mm:ss', '自动暂停', '重新演算']) {
    expect(dialog.textContent).toContain(copy)
  }
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  for (const label of ['Top Bar', 'Guidance', 'Flight Controls', 'Engineering', 'Bottom Controls', 'Event Arc', 'Entry', 'Step', 'Layers / G', 'Layers / F']) {
    expect(labels()).toContain(label)
  }
  expect(dialog.textContent).toContain('open Flight Controls from Layers')
  expect(dialog.textContent).not.toMatch(/\p{Script=Han}/u)
  expect(overview!.getAttribute('aria-label')).not.toMatch(/\p{Script=Han}/u)
  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(labels()).toContain('任务事件弧')
})

it('键盘与 Xbox 键位图的文字、名称和提示随指南语言即时切换', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const [overview, keyboard, xbox] = dialog.querySelectorAll('svg[role="img"]')
  expect(overview?.closest('.ui-help-modal__overview')).toBeTruthy()
  expect(keyboard?.closest('section')?.querySelector('h3')?.textContent).toBe('快捷键速查')
  expect(xbox?.closest('section')?.querySelector('h3')?.textContent).toBe('Xbox 手柄操控')
  expect(keyboard?.getAttribute('aria-label')).toBe('键盘键位示意图')
  expect(xbox?.getAttribute('aria-label')).toBe('Xbox 手柄键位示意图')
  expect([...keyboard!.querySelectorAll('text')].map(label => label.textContent)).toEqual(expect.arrayContaining([
    'Esc', 'F1', '1', '7', '-', '+', '0', 'R', 'T', 'S', 'G', 'H', 'L', 'C', 'B', 'E', 'M',
    'Shift', 'Space', '.', '?', '↑', '↓', '←', '→', 'Home', '视角',
  ]))
  expect(xbox!.textContent).toContain('Y · 未绑定')
  expect(xbox!.querySelector('title')?.textContent).toBe('Xbox 手柄键位示意图')

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()

  expect(keyboard!.getAttribute('aria-label')).toBe('Keyboard layout')
  expect(keyboard!.querySelector('title')?.textContent).toBe('Keyboard layout')
  expect(keyboard!.querySelector('text[data-localized]')?.textContent).toBe('View')
  expect(xbox!.getAttribute('aria-label')).toBe('Xbox controller layout')
  expect(xbox!.querySelector('title')?.textContent).toBe('Xbox controller layout')
  expect(xbox!.textContent).toContain('Y · Unbound')
  expect(dialog.outerHTML).not.toMatch(/\p{Script=Han}/u)
})

it('快捷键说明补全 M、L、Esc 和手柄 Y 的中英文用途', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const shortcut = (action: string) => dialog.querySelector(`[data-bind-key="${action}"]`)?.getAttribute('aria-label')
  const escape = () => [...dialog.querySelectorAll('dt > kbd')]
    .find(node => node.textContent === 'Esc')?.parentElement?.nextElementSibling?.textContent ?? ''
  const y = dialog.querySelector<HTMLSelectElement>('[data-bind-xbox="Y"]')!
  expect(shortcut('toggleMute')).toBe('静音 / 恢复声音 · M')
  expect(shortcut('toggleDecisionLog')).toBe('打开 / 关闭决策日志 · L')
  expect(shortcut('toggleControlHud')).toBe('飞行控制 · F')
  expect(shortcut('toggleGuidance')).toBe('制导遥测 · G')
  for (const name of ['指南', '菜单', '飞行控制', '大厅整备']) expect(escape()).toContain(name)
  expect(y.value).toBe('none')
  expect(y.selectedOptions[0]?.textContent).toBe('未绑定')

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()

  expect(shortcut('toggleMute')).toBe('Mute / unmute · M')
  expect(shortcut('toggleDecisionLog')).toBe('Toggle Decision Log · L')
  expect(shortcut('toggleControlHud')).toBe('Flight Controls · F')
  expect(shortcut('toggleGuidance')).toBe('Guidance Telemetry · G')
  expect(escape()).toContain('lobby setup')
  expect(y.selectedOptions[0]?.textContent).toBe('Unbound')
})

it('反复切换语言时保留原来的键位图且不堆积节点', () => {
  const { dialog } = mount()
  onTestFinished(async () => { (await import('@/i18n')).resetLocaleForTests() })
  press('F1')
  const languageToggle = dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!
  const diagrams = [...dialog.querySelectorAll('svg[role="img"]')]
  expect(diagrams).toHaveLength(3)
  const nodeCount = dialog.querySelectorAll('*').length

  for (const label of ['Keyboard layout', '键盘键位示意图', 'Keyboard layout', '键盘键位示意图']) {
    languageToggle.click()
    const updatedDiagrams = [...dialog.querySelectorAll('svg[role="img"]')]
    expect(updatedDiagrams).toHaveLength(3)
    updatedDiagrams.forEach((diagram, index) => expect(diagram).toBe(diagrams[index]))
    expect(updatedDiagrams[1]?.getAttribute('aria-label')).toBe(label)
    expect(dialog.querySelectorAll('*')).toHaveLength(nodeCount)
  }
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

it('操作指南按五个标签页分区展示，支持点击与方向键切换并自动取消录制', async () => {
  const { dialog } = mount()
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  press('F1')
  const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const panels = [...dialog.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
  expect(tabs.map(tab => tab.textContent)).toEqual(['快速上手', '键盘快捷键', 'Xbox 手柄', '鼠标与镜头', '进阶功能'])
  expect(panels.map(panel => panel.hidden)).toEqual([false, true, true, true, true])

  tabs[1]!.click()
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  expect(panels.map(panel => panel.hidden)).toEqual([true, false, true, true, true])
  const record = dialog.querySelector<HTMLButtonElement>('[data-bind-key="nextCamera"]')!
  record.click()
  expect(record.getAttribute('aria-pressed')).toBe('true')
  tabs[2]!.click()
  expect(record.getAttribute('aria-pressed')).toBe('false')
  expect(panels.map(panel => panel.hidden)).toEqual([true, true, false, true, true])

  tabs[2]!.focus()
  press('ArrowRight')
  expect(document.activeElement).toBe(tabs[3])
  expect(panels[3]!.hidden).toBe(false)
  press('End')
  expect(document.activeElement).toBe(tabs[4])
  expect(panels[4]!.hidden).toBe(false)
  press('Home')
  expect(document.activeElement).toBe(tabs[0])
  expect(panels[0]!.hidden).toBe(false)

  dialog.querySelector<HTMLButtonElement>('.ui-lang-toggle')!.click()
  expect(tabs.map(tab => tab.textContent)).toEqual(['Overview', 'Keyboard', 'Xbox', 'Cameras', 'Advanced'])
  expect(dialog.outerHTML).not.toMatch(/\p{Script=Han}/u)
})
