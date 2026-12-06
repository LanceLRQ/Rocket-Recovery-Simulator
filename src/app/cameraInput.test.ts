// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createCameraInput, type CameraInputContext } from './cameraInput'
import { createKeybindings } from './keybindings'

function setup() {
  const pad = {
    id: 'Xbox Wireless Controller', index: 0, mapping: 'standard' as GamepadMappingType, connected: true, timestamp: 0,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  }
  const gamepads = vi.fn<() => (typeof pad | null)[]>().mockReturnValue([])
  vi.stubGlobal('navigator', { getGamepads: gamepads })
  const actions = {
    getContext: vi.fn<() => CameraInputContext>().mockReturnValue('SIMULATION'),
    applyViewInput: vi.fn(), resetView: vi.fn(), cycleCamera: vi.fn(), togglePlayback: vi.fn(),
    toggleCleanView: vi.fn(), dismissOverlay: vi.fn(), stepTimeScale: vi.fn(), cycleVehicle: vi.fn(),
    confirmLobby: vi.fn(), backToSelection: vi.fn(), confirmReset: vi.fn(), handleGamepadAction: vi.fn(),
  }
  const bindings = createKeybindings()
  const { update, dispose } = createCameraInput(actions, bindings)
  onTestFinished(dispose)
  function buttons(...pressed: number[]): void {
    for (const [index, button] of pad.buttons.entries()) button.pressed = pressed.includes(index)
  }
  return { actions, pad, gamepads, buttons, update, bindings }
}

function key(type: 'keydown' | 'keyup', value: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent(type, { key: value, cancelable: true, ...init })
  window.dispatchEvent(event)
  return event
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('镜头组合键即时更新，释放修饰键后停止持续操作', () => {
  const { actions, bindings, update } = setup()
  bindings.setKeyboard('resetView', 'Ctrl+K')
  bindings.setKeyboard('viewUp', 'Alt+N')
  expect(key('keydown', '0').defaultPrevented).toBe(false)
  expect(key('keydown', 'k', { ctrlKey: true }).defaultPrevented).toBe(true)
  expect(actions.resetView).toHaveBeenCalledOnce()
  expect(key('keydown', 'ArrowUp').defaultPrevented).toBe(false)
  expect(key('keydown', 'n', { altKey: true }).defaultPrevented).toBe(true)
  update(0.5)
  expect(actions.applyViewInput).toHaveBeenCalledExactlyOnceWith(0, 0.5, 0)
  key('keyup', 'Alt')
  update(0.5)
  expect(actions.applyViewInput).toHaveBeenCalledOnce()
})

it('Y 动态触发回退，仿真 A 改绑后交给新动作，大厅与确认框保留固定按钮', () => {
  const { actions, bindings, pad, gamepads, buttons, update } = setup()
  gamepads.mockReturnValue([pad])
  bindings.setXbox('Y', 'rewind15s')
  bindings.setXbox('A', 'resetFlight')
  buttons(3)
  update(0)
  expect(actions.handleGamepadAction).toHaveBeenCalledExactlyOnceWith('rewind15s')
  buttons(0, 2)
  update(0)
  expect(actions.handleGamepadAction).toHaveBeenLastCalledWith('resetFlight')
  expect(actions.togglePlayback).not.toHaveBeenCalled()
  expect(actions.toggleCleanView).not.toHaveBeenCalled()
  actions.getContext.mockReturnValue('confirmReset')
  update(0)
  expect(actions.confirmReset).not.toHaveBeenCalled()
  buttons(1)
  update(0)
  expect(actions.dismissOverlay).toHaveBeenCalledOnce()
  buttons(0)
  update(0)
  expect(actions.confirmReset).toHaveBeenCalledOnce()
  actions.getContext.mockReturnValue('select')
  buttons(14)
  update(0)
  buttons(0)
  update(0)
  expect(actions.cycleVehicle).toHaveBeenCalledExactlyOnceWith(-1)
  expect(actions.confirmLobby).toHaveBeenCalledOnce()
})

it('方向键按帧连续移动，Shift 加速，失焦后释放全部按键', () => {
  const { actions, update } = setup()
  expect(key('keydown', 'ArrowLeft').defaultPrevented).toBe(true)
  key('keydown', 'ArrowUp')
  update(0.5)
  update(0.25)
  key('keydown', 'Shift', { shiftKey: true })
  update(0.25)
  expect(actions.applyViewInput.mock.calls).toEqual([[-0.7, 0.5, 0], [-0.35, 0.25, 0], [-0.7, 0.5, 0]])

  window.dispatchEvent(new Event('blur'))
  window.dispatchEvent(new Event('focus'))
  key('keydown', 'ArrowUp', { repeat: true })
  update(0.25)
  expect(actions.applyViewInput).toHaveBeenCalledTimes(3)
  key('keydown', 'ArrowDown')
  update(0.25)
  expect(actions.applyViewInput).toHaveBeenLastCalledWith(0, -0.25, 0)
})

it.each([
  ['=', 'Equal', '+', -0.55], ['+', 'Equal', '=', -0.55], ['-', 'Minus', '_', 0.55],
  ['_', 'Minus', '-', 0.55], ['Unidentified', 'NumpadAdd', 'Unidentified', -0.55],
  ['Unidentified', 'NumpadSubtract', 'Unidentified', 0.55],
] as const)('缩放键 %s（%s）按物理键释放，允许键值随 Shift 改变', (down, code, up, zoom) => {
  const { actions, update } = setup()
  key('keydown', down, { code })
  update(0.5)
  key('keyup', up, { code })
  update(0.5)
  expect(actions.applyViewInput.mock.calls).toEqual([[0, 0, zoom]])
})

it('0 和 Home 只在初次按下时复位，大厅选箭的左右键保持可用', () => {
  const { actions, update } = setup()
  actions.getContext.mockReturnValue('select')
  expect(key('keydown', 'ArrowLeft').defaultPrevented).toBe(false)
  expect(key('keydown', 'ArrowRight').defaultPrevented).toBe(false)
  key('keydown', 'ArrowDown')
  update(0.5)
  expect(actions.applyViewInput.mock.calls).toEqual([[0, -0.5, 0]])
  for (const name of ['0', 'Home']) {
    key('keydown', name)
    key('keydown', name, { repeat: true })
  }
  expect(actions.resetView).toHaveBeenCalledTimes(2)
})

it('打开弹层或切到后台时清除已按住的键', () => {
  const { actions, update } = setup()
  key('keydown', 'ArrowLeft')
  actions.getContext.mockReturnValue('overlay')
  expect(key('keydown', 'Home').defaultPrevented).toBe(false)
  update(0.5)
  actions.getContext.mockReturnValue('SIMULATION')
  update(0.5)
  key('keydown', '=')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  hidden.mockReturnValue(false)
  update(0.5)
  expect(actions.applyViewInput).not.toHaveBeenCalled()
  expect(actions.resetView).not.toHaveBeenCalled()
})

it('浏览器权限策略禁用 Gamepad API 时，键盘输入继续按帧生效', () => {
  const { actions, gamepads, update } = setup()
  gamepads.mockImplementation(() => { throw new DOMException('Gamepad access is blocked', 'SecurityError') })
  key('keydown', 'ArrowRight')
  update(0.5)
  update(0.5)
  expect(actions.applyViewInput.mock.calls).toEqual([[0.7, 0, 0], [0.7, 0, 0]])
  expect(gamepads).toHaveBeenCalledOnce()
})

it('右摇杆优先，死区按径向计算，半推使用平方响应，满推保留方向', () => {
  const { actions, pad, gamepads, update } = setup()
  gamepads.mockReturnValue([null, { ...pad, connected: false }, { ...pad, mapping: '', axes: [-1, 0, 0, 0] }, pad])
  pad.axes = [0, 0, 0.09, 0.09]
  update(1)
  expect(actions.applyViewInput).not.toHaveBeenCalled()

  pad.axes = [-1, 0, 0.342, -0.456] // 右摇杆幅值 0.57，重映射到 0.5，平方后为 0.25。
  update(1)
  expect(actions.applyViewInput.mock.lastCall![0]).toBeCloseTo(0.21)
  expect(actions.applyViewInput.mock.lastCall![1]).toBeCloseTo(0.2)
  pad.axes = [-1, 0, 0.1, 0]
  update(1)
  expect(actions.applyViewInput).toHaveBeenLastCalledWith(-1.4, 0, 0)
  pad.axes = [0, 0, 1, 1]
  update(1)
  expect(actions.applyViewInput.mock.lastCall![0]).toBeCloseTo(1.4 / Math.SQRT2)
  expect(actions.applyViewInput.mock.lastCall![1]).toBeCloseTo(-1 / Math.SQRT2)
})

it('RT 拉近、LT 拉远，越过死区后按扳机行程平滑缩放', () => {
  const { actions, pad, gamepads, update } = setup()
  gamepads.mockReturnValue([pad])
  pad.buttons[6]!.value = 0.06
  update(1)
  expect(actions.applyViewInput).not.toHaveBeenCalled()
  pad.buttons[7]!.value = 0.53
  update(1)
  expect(actions.applyViewInput.mock.lastCall![2]).toBeCloseTo(-0.55)
  pad.buttons[6]!.value = 1
  update(1)
  expect(actions.applyViewInput.mock.lastCall![2]).toBeCloseTo(0.55)
})

it('仿真页手柄按键只触发上升沿，按映射复位、切机位、播控、切 HUD 和倍速', () => {
  const { actions, pad, gamepads, buttons, update } = setup()
  gamepads.mockReturnValue([pad])
  buttons(0, 2, 4, 9, 11, 14)
  update(0)
  update(0)
  expect(actions.resetView).toHaveBeenCalledOnce()
  expect(actions.togglePlayback).toHaveBeenCalledOnce()
  expect(actions.toggleCleanView).toHaveBeenCalledOnce()
  expect(actions.cycleCamera.mock.calls).toEqual([[-1]])
  expect(actions.stepTimeScale.mock.calls).toEqual([[-1]])
  buttons(5, 15)
  update(0)
  buttons(5, 9, 15)
  update(0)
  expect(actions.togglePlayback).toHaveBeenCalledTimes(2)
  expect(actions.cycleCamera.mock.calls).toEqual([[-1], [1]])
  expect(actions.stepTimeScale.mock.calls).toEqual([[-1], [1]])
})

it('大厅十字键切换火箭，A 确认或发射，B 从整备返回', () => {
  const { actions, pad, gamepads, buttons, update } = setup()
  gamepads.mockReturnValue([pad])
  actions.getContext.mockReturnValue('select')
  buttons(14)
  update(0)
  buttons(15)
  update(0)
  buttons(0)
  update(0)
  actions.getContext.mockReturnValue('prepare')
  update(0)
  buttons(1, 14)
  update(0)
  buttons(0)
  update(0)
  expect(actions.cycleVehicle.mock.calls).toEqual([[-1], [1]])
  expect(actions.confirmLobby).toHaveBeenCalledTimes(2)
  expect(actions.backToSelection).toHaveBeenCalledOnce()
  expect(actions.togglePlayback).not.toHaveBeenCalled()
  expect(actions.stepTimeScale).not.toHaveBeenCalled()
})

it('弹层只接受 B，输入框阻止所有动作，屏蔽期间按住的按钮不会补触发', () => {
  const { actions, pad, gamepads, buttons, update } = setup()
  gamepads.mockReturnValue([pad])
  pad.axes[2] = 1
  actions.getContext.mockReturnValue('overlay')
  buttons(0, 1, 2, 4, 11, 14)
  update(1)
  expect(actions.dismissOverlay).toHaveBeenCalledOnce()
  expect(actions.applyViewInput).not.toHaveBeenCalled()
  actions.getContext.mockReturnValue('SIMULATION')
  update(1)
  expect(actions.applyViewInput).toHaveBeenCalledOnce()
  actions.getContext.mockReturnValue('blocked')
  buttons()
  update(1)
  buttons(0, 1, 2, 4, 11, 14)
  update(1)
  expect(actions.applyViewInput).toHaveBeenCalledOnce()
  expect(actions.dismissOverlay).toHaveBeenCalledOnce()
  expect(actions.togglePlayback).not.toHaveBeenCalled()
  expect(actions.resetView).not.toHaveBeenCalled()
  expect(actions.toggleCleanView).not.toHaveBeenCalled()
  expect(actions.cycleCamera).not.toHaveBeenCalled()
  expect(actions.stepTimeScale).not.toHaveBeenCalled()
})

it('断连丢弃上一帧按钮，失焦或隐藏时停止输入并避免恢复时重复触发', () => {
  const { actions, pad, gamepads, buttons, update } = setup()
  gamepads.mockReturnValue([pad])
  buttons(11)
  update(1)
  const disconnected = new Event('gamepaddisconnected')
  Object.defineProperty(disconnected, 'gamepad', { value: pad })
  window.dispatchEvent(disconnected)
  update(1)
  expect(actions.resetView).toHaveBeenCalledTimes(2)

  pad.axes[2] = 1
  window.dispatchEvent(new Event('blur'))
  update(1)
  expect(actions.applyViewInput).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('focus'))
  update(1)
  expect(actions.resetView).toHaveBeenCalledTimes(2)
  expect(actions.applyViewInput).toHaveBeenCalledOnce()

  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  update(1)
  expect(actions.applyViewInput).toHaveBeenCalledOnce()
  hidden.mockReturnValue(false)
  update(1)
  expect(actions.resetView).toHaveBeenCalledTimes(2)
  expect(actions.applyViewInput).toHaveBeenCalledTimes(2)

  gamepads.mockReturnValue([])
  update(1)
  gamepads.mockReturnValue([pad])
  update(1)
  expect(actions.resetView).toHaveBeenCalledTimes(3)
})
