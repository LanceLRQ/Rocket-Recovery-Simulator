// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createKeybindings, formatChord, KEYBINDINGS_STORAGE_KEY, matchKeyboard } from './keybindings'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it('保留完整的键盘和 Xbox 默认预设', () => {
  expect(createKeybindings().current).toEqual({
    keyboard: {
      togglePause: 'Space', step: '.', resetFlight: 'R', rewind15s: null, speedDown: null, speedUp: null,
      nextCamera: 'C', prevCamera: 'Shift+C', cameraChase: '1', cameraOnboard: '2', cameraPad: '3',
      cameraOrbit: '4', cameraSplit: '5', cameraTower: '6', cameraEntry: '7', resetView: '0', resetViewAlt: 'Home',
      viewLeft: 'ArrowLeft', viewRight: 'ArrowRight', viewUp: 'ArrowUp', viewDown: 'ArrowDown', zoomIn: '+', zoomOut: '-',
      toggleCleanView: 'H', toggleTopBar: 'T', toggleGuidance: 'G', toggleControlHud: 'F', toggleControls: 'B', toggleInstruments: 'S',
      toggleEngineering: 'E', toggleNightMode: null, toggleQuality: null, toggleMute: 'M', toggleDecisionLog: 'L',
      toggleHelp: 'F1', toggleHelpAlt: '?',
    },
    xbox: { A: 'togglePause', B: 'dismissOrBack', X: 'toggleCleanView', Y: 'none', LB: 'prevCamera', RB: 'nextCamera',
      R3: 'resetView', L3: 'none', Menu: 'togglePause', View: 'none', Left: 'speedDown', Right: 'speedUp', Up: 'none', Down: 'none' },
  })
})

it('按固定顺序格式化组合键，精确匹配修饰键并兼容视角键', () => {
  const store = createKeybindings()
  const event = (key: string, flags?: KeyboardEventInit) => new KeyboardEvent('keydown', { key, ...flags })
  const chord = formatChord(event('k', { metaKey: true, ctrlKey: true, shiftKey: true, altKey: true }))
  expect(chord).toBe('Ctrl+Alt+Shift+Meta+K')
  expect(formatChord(event('Control', { ctrlKey: true }))).toBeNull()
  store.setKeyboard('toggleNightMode', chord)
  expect(matchKeyboard(event('K', { ctrlKey: true }), store.current.keyboard)).toBeUndefined()
  expect(matchKeyboard(event('K', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }), store.current.keyboard)).toBe('toggleNightMode')
  expect(matchKeyboard(event('c', { shiftKey: true }), store.current.keyboard)).toBe('prevCamera')
  expect(matchKeyboard(event('/', { shiftKey: true, code: 'Slash' }), store.current.keyboard)).toBe('toggleHelpAlt')
  expect(matchKeyboard(event('+', { code: 'NumpadAdd' }), store.current.keyboard)).toBe('zoomIn')
  expect(matchKeyboard(event('ArrowUp', { shiftKey: true }), store.current.keyboard)).toBe('viewUp')
  expect(formatChord(event('Dead', { altKey: true, code: 'KeyN' }))).toBe('Alt+N')
  store.setKeyboard('toggleNightMode', 'Alt+N')
  expect(matchKeyboard(event('Dead', { altKey: true, code: 'KeyN' }), store.current.keyboard)).toBe('toggleNightMode')
})

it('冲突改绑解绑原动作，保存、重建和分别恢复两种默认预设', () => {
  const store = createKeybindings()
  store.setKeyboard('resetFlight', 'C')
  store.setXbox('Y', 'rewind15s')
  expect(store.current.keyboard.nextCamera).toBeNull()
  expect(localStorage.getItem(KEYBINDINGS_STORAGE_KEY)).toContain('rewind15s')
  const restored = createKeybindings()
  expect(restored.current).toEqual(store.current)
  restored.reset('keyboard')
  expect(restored.current.keyboard.resetFlight).toBe('R')
  expect(restored.current.keyboard.nextCamera).toBe('C')
  expect(restored.current.xbox.Y).toBe('rewind15s')
  restored.reset('xbox')
  expect(createKeybindings().current.xbox.Y).toBe('none')
})

it.each([['F7', 'F'], ['F', null]])('旧版键位保留已有的 %s 绑定，并为飞行控制补充 %s', (savedChord, controlChord) => {
  const { keyboard: { toggleControlHud: _, ...keyboard }, xbox } = createKeybindings().current
  localStorage.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify({
    keyboard: { ...keyboard, toggleHelp: savedChord }, xbox: { ...xbox, Y: 'rewind15s' },
  }))
  const restored = createKeybindings().current
  expect(restored.keyboard.toggleHelp).toBe(savedChord)
  expect(restored.keyboard.toggleControlHud).toBe(controlChord)
  expect(restored.xbox.Y).toBe('rewind15s')
})

it('损坏、非法或相互冲突的存储值回退到默认配置', () => {
  const defaults = createKeybindings().current
  for (const invalid of ['{', 'null', '{}', ...[123, 'Ctrl+Escape', 'Ctrl+++', 'NotAKey', 'R\n', 'C'].map(resetFlight =>
    JSON.stringify({ ...defaults, keyboard: { ...defaults.keyboard, resetFlight } })),
  JSON.stringify({ ...defaults, xbox: { ...defaults.xbox, Y: 'step' } })]) {
    localStorage.setItem(KEYBINDINGS_STORAGE_KEY, invalid)
    expect(createKeybindings().current).toEqual(defaults)
  }
})

it('存储被禁用时使用默认值并保留本次会话的改绑', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError') })
  const store = createKeybindings()
  expect(store.current.keyboard.resetFlight).toBe('R')
  store.setKeyboard('resetFlight', 'Ctrl+K')
  expect(store.current.keyboard.resetFlight).toBe('Ctrl+K')
})
