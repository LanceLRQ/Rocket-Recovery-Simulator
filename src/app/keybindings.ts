import type { BilingualText } from '@/i18n'

export const KEYBINDINGS_STORAGE_KEY = 'rocket-recovery-keybindings-v1'

export const SHORTCUT_GROUPS = {
  hot: ['飞行与播控', 'Flight & Playback'],
  cyan: ['机位与视角', 'Cameras & View'],
  steel: ['HUD 显隐与画面', 'HUD & Display'],
  violet: ['工具、声音与帮助', 'Tools, Audio & Help'],
} as const satisfies Record<string, BilingualText>

export type ShortcutTone = keyof typeof SHORTCUT_GROUPS

export const KEYBOARD_ACTIONS = {
  togglePause: ['Space', 'hot', ['启动 / 暂停 / 继续', 'Start / pause / resume']],
  step: ['.', 'hot', ['单步推进 0.5 秒', 'Step forward 0.5 s']],
  resetFlight: ['R', 'hot', ['重置本次飞行 · 需确认', 'Reset flight · confirmation required']],
  rewind15s: [null, 'hot', ['快速回退 15 秒', 'Rewind 15 s']],
  speedDown: [null, 'hot', ['降低倍速', 'Decrease speed']],
  speedUp: [null, 'hot', ['提高倍速', 'Increase speed']],
  nextCamera: ['C', 'cyan', ['下一个机位', 'Next camera']],
  prevCamera: ['Shift+C', 'cyan', ['上一个机位', 'Previous camera']],
  cameraChase: ['1', 'cyan', ['跟随机位', 'Chase camera']],
  cameraOnboard: ['2', 'cyan', ['箭载机位', 'Onboard camera']],
  cameraPad: ['3', 'cyan', ['地面机位', 'Pad camera']],
  cameraOrbit: ['4', 'cyan', ['环绕机位', 'Orbit camera']],
  cameraSplit: ['5', 'cyan', ['分屏机位', 'Split camera']],
  cameraTower: ['6', 'cyan', ['塔顶 / 回收平台机位', 'Tower / recovery platform camera']],
  cameraEntry: ['7', 'cyan', ['再入机位', 'Entry camera']],
  resetView: ['0', 'cyan', ['视角复位', 'Reset view']],
  resetViewAlt: ['Home', 'cyan', ['视角复位（备用）', 'Reset view (alternate)']],
  viewLeft: ['ArrowLeft', 'cyan', ['向左旋转', 'Rotate left']],
  viewRight: ['ArrowRight', 'cyan', ['向右旋转', 'Rotate right']],
  viewUp: ['ArrowUp', 'cyan', ['向上俯仰', 'Tilt up']],
  viewDown: ['ArrowDown', 'cyan', ['向下俯仰', 'Tilt down']],
  zoomIn: ['+', 'cyan', ['拉近', 'Zoom in']],
  zoomOut: ['-', 'cyan', ['拉远', 'Zoom out']],
  toggleCleanView: ['H', 'steel', ['纯净画面', 'Clean View']],
  toggleTopBar: ['T', 'steel', ['顶部状态栏', 'Top Status Bar']],
  toggleGuidance: ['G', 'steel', ['制导遥测', 'Guidance Telemetry']],
  toggleControlHud: ['F', 'steel', ['飞行控制', 'Flight Controls']],
  toggleControls: ['B', 'steel', ['播放与机位栏', 'Playback & Cameras']],
  toggleInstruments: ['S', 'steel', ['飞行进度与仪表', 'Mission Arc & Gauges']],
  toggleEngineering: ['E', 'steel', ['工程数据面板', 'Engineering Panel']],
  toggleNightMode: [null, 'steel', ['切换昼夜光照', 'Toggle day / night']],
  toggleQuality: [null, 'steel', ['切换画面品质', 'Toggle render quality']],
  toggleMute: ['M', 'violet', ['静音 / 恢复声音', 'Mute / unmute']],
  toggleDecisionLog: ['L', 'violet', ['打开 / 关闭决策日志', 'Toggle Decision Log']],
  toggleHelp: ['F1', 'violet', ['打开 / 关闭操作指南', 'Toggle the guide']],
  toggleHelpAlt: ['?', 'violet', ['操作指南（备用）', 'Guide (alternate)']],
} as const satisfies Record<string, readonly [string | null, ShortcutTone, BilingualText]>

export type KeyboardAction = keyof typeof KEYBOARD_ACTIONS
export const KEYBOARD_ACTION_IDS = Object.keys(KEYBOARD_ACTIONS) as KeyboardAction[]
export const HELD_VIEW_ACTIONS = ['viewLeft', 'viewRight', 'viewUp', 'viewDown', 'zoomIn', 'zoomOut'] as const
export type HeldViewAction = typeof HELD_VIEW_ACTIONS[number]

export function isHeldViewAction(action: KeyboardAction | undefined): action is HeldViewAction {
  return HELD_VIEW_ACTIONS.some(held => held === action)
}

export const UNBOUND = ['未绑定', 'Unbound'] as const

function xboxLabel(action: KeyboardAction): readonly [ShortcutTone, BilingualText] {
  const [, tone, label] = KEYBOARD_ACTIONS[action]
  return [tone, label]
}

export const XBOX_ACTIONS = {
  none: [null, UNBOUND],
  togglePause: ['hot', ['开始 / 暂停', 'Start / pause']],
  dismissOrBack: ['violet', ['关闭弹层 / 返回选箭', 'Close overlay / back to rockets']],
  toggleCleanView: xboxLabel('toggleCleanView'),
  prevCamera: ['cyan', ['上一机位', 'Prev. camera']],
  nextCamera: xboxLabel('nextCamera'),
  resetView: xboxLabel('resetView'),
  speedDown: xboxLabel('speedDown'),
  speedUp: xboxLabel('speedUp'),
  rewind15s: ['hot', ['回退 15 秒', 'Rewind 15 s']],
  resetFlight: xboxLabel('resetFlight'),
  toggleNightMode: xboxLabel('toggleNightMode'),
  toggleMute: xboxLabel('toggleMute'),
  toggleHelp: xboxLabel('toggleHelp'),
  toggleDecisionLog: xboxLabel('toggleDecisionLog'),
} as const satisfies Record<string, readonly [ShortcutTone | null, BilingualText]>

export type XboxAction = keyof typeof XBOX_ACTIONS
export const XBOX_ACTION_IDS = Object.keys(XBOX_ACTIONS) as XboxAction[]

export const XBOX_BUTTONS = {
  A: [0, 'A', 'togglePause'],
  B: [1, 'B', 'dismissOrBack'],
  X: [2, 'X', 'toggleCleanView'],
  Y: [3, 'Y', 'none'],
  LB: [4, 'LB', 'prevCamera'],
  RB: [5, 'RB', 'nextCamera'],
  R3: [11, 'R3', 'resetView'],
  L3: [10, 'L3', 'none'],
  Menu: [9, 'Menu/Start', 'togglePause'],
  View: [8, 'View', 'none'],
  Left: [14, ['十字键 ←', 'D-Pad ←'], 'speedDown'],
  Right: [15, ['十字键 →', 'D-Pad →'], 'speedUp'],
  Up: [12, ['十字键 ↑', 'D-Pad ↑'], 'none'],
  Down: [13, ['十字键 ↓', 'D-Pad ↓'], 'none'],
} as const satisfies Record<string, readonly [number, string | BilingualText, XboxAction]>

export type XboxButton = keyof typeof XBOX_BUTTONS
export const XBOX_BUTTON_IDS = Object.keys(XBOX_BUTTONS) as XboxButton[]
export interface Keybindings {
  readonly keyboard: Readonly<Record<KeyboardAction, string | null>>
  readonly xbox: Readonly<Record<XboxButton, XboxAction>>
}

const DEFAULTS: Keybindings = {
  keyboard: Object.fromEntries(KEYBOARD_ACTION_IDS.map(action => [action, KEYBOARD_ACTIONS[action][0]])) as Keybindings['keyboard'],
  xbox: Object.fromEntries(XBOX_BUTTON_IDS.map(button => [button, XBOX_BUTTONS[button][2]])) as Keybindings['xbox'],
}

const NAMED_KEYS = new Set([
  'Space', 'Tab', 'Enter', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'CapsLock', 'NumLock', 'ScrollLock', 'PrintScreen',
  'Pause', 'ContextMenu', 'Clear', 'Help', 'AudioVolumeUp', 'AudioVolumeDown', 'AudioVolumeMute',
  'MediaPlayPause', 'MediaStop', 'MediaTrackNext', 'MediaTrackPrevious', 'BrowserBack', 'BrowserForward',
])
const PHYSICAL_KEY = /^(?:Key[A-Z]|Digit[0-9]|Intl(?:Backslash|Ro|Yen)|Numpad[0-9]|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash)$/
const CHORD = /^((?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?)(.+)$/

function isMainKey(key: string): boolean {
  const printable = key.length === 1 && /^[!-~]$/.test(key) && key === key.toUpperCase()
  return printable || /^F(?:[1-9]|1\d|2[0-4])$/.test(key) || NAMED_KEYS.has(key) || PHYSICAL_KEY.test(key)
}

function isChord(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = CHORD.exec(value)
  if (!match || match[0] !== value) return false
  const [, prefix, key] = match
  if (!isMainKey(key)) return false
  if (!prefix && (key === 'Backspace' || key === 'Delete')) return false
  return !prefix.includes('Shift+') || !['?', '/', '+', '_'].includes(key)
}

export function formatChord(event: KeyboardEvent): string | null {
  let key = event.code === 'NumpadAdd' ? '+' : event.code === 'NumpadSubtract' ? '-' : event.key
  let shift = event.shiftKey
  if (key === ' ' || key === 'Spacebar') key = 'Space'
  if (shift && (key === '/' || event.code === 'Slash')) key = '?'
  if (key === '?') shift = false
  if (key === '+' || key === '_') {
    // The symbol already identifies the printable key on this layout.
    shift = false
  }
  if (/^[a-z]$/.test(key)) key = key.toUpperCase()
  if (!isMainKey(key) && (key === 'Dead' || /^[^\x00-\x7F]$/u.test(key)) && PHYSICAL_KEY.test(event.code)) {
    // macOS Option can produce a dead key instead of the underlying letter (e.g. Alt+N).
    key = event.altKey ? event.code.replace(/^(?:Key|Digit)([A-Z0-9])$/, '$1') : event.code
  }
  if (!isMainKey(key)) return null
  return `${event.ctrlKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${event.metaKey ? 'Meta+' : ''}${key}`
}

export function chordParts(chord: string): readonly [modifiers: string[], key: string] {
  const [, prefix, key] = CHORD.exec(chord)!
  return [prefix.split('+').filter(Boolean), key]
}

export function ariaChord(chord: string): string {
  const [modifiers, key] = chordParts(chord)
  const ariaModifiers = modifiers.map(mod => mod === 'Ctrl' ? 'Control' : mod)
  if (key === '?') return [...ariaModifiers, 'Shift', '/'].join('+')
  return [...ariaModifiers, key === '+' ? 'Plus' : key].join('+')
}

export function matchKeyboard(event: KeyboardEvent, keyboard: Keybindings['keyboard']): KeyboardAction | undefined {
  const chord = formatChord(event)
  if (!chord) return
  const exact = KEYBOARD_ACTION_IDS.find(action => keyboard[action] === chord)
  if (exact || event.ctrlKey || event.altKey || event.metaKey) return exact
  // Keep the main keyboard's alternate zoom symbols and Shift acceleration.
  if (keyboard.zoomIn === '+' && (chord === '=' || chord === 'Shift+=')) return 'zoomIn'
  if (keyboard.zoomOut === '-' && chord === '_') return 'zoomOut'
  if (event.shiftKey) {
    const unshifted = chord.replace(/^Shift\+/, '')
    return HELD_VIEW_ACTIONS.find(action => keyboard[action] === unshifted)
  }
}

export function usesNativeActivation(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
    (event.key === ' ' || event.key === 'Enter') && event.target instanceof Element &&
    !!event.target.closest('button, a[href], summary, [role="button"], [role="switch"]')
}

const POINTER_BLUR_CONTROLS = 'button, summary, input[type="checkbox"], input[type="range"], [role="button"], [role="switch"], [role="tab"]'

/** 鼠标/触控点击飞行 HUD 控件后释放滞留焦点，避免后续按 Space 重复触发按钮而非暂停/继续；键盘 Tab 导航不受影响。 */
export function installPointerFocusRelease(root: HTMLElement): () => void {
  let pointerActive = false
  const onPointerDown = (event: PointerEvent) => {
    pointerActive = event.pointerType !== ''
  }
  const onKeyDown = () => {
    pointerActive = false
  }
  const release = (target: EventTarget | null) => {
    if (!(target instanceof Element) || target.closest('dialog, .home-lobby')) return
    const control = target.closest<HTMLElement>(POINTER_BLUR_CONTROLS)
    if (!control || document.activeElement !== control) return
    if (control.getAttribute('aria-haspopup') === 'menu' && control.getAttribute('aria-expanded') === 'true') return
    control.blur()
  }
  const onClick = (event: MouseEvent) => {
    if (!pointerActive && event.detail === 0) return
    queueMicrotask(() => {
      if (!document.querySelector('dialog[open]')) release(event.target)
    })
  }
  const onPointerUp = (event: PointerEvent) => {
    if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'range') return
    queueMicrotask(() => release(event.target))
  }
  const onChange = (event: Event) => {
    if (!pointerActive || !(event.target instanceof HTMLSelectElement) || event.target.closest('dialog, .home-lobby')) return
    if (document.activeElement === event.target) event.target.blur()
  }
  root.addEventListener('pointerdown', onPointerDown, true)
  root.addEventListener('keydown', onKeyDown, true)
  root.addEventListener('click', onClick)
  root.addEventListener('pointerup', onPointerUp)
  root.addEventListener('change', onChange)
  return () => {
    root.removeEventListener('pointerdown', onPointerDown, true)
    root.removeEventListener('keydown', onKeyDown, true)
    root.removeEventListener('click', onClick)
    root.removeEventListener('pointerup', onPointerUp)
    root.removeEventListener('change', onChange)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validate(value: unknown): Keybindings | undefined {
  if (!isRecord(value)) return
  const { keyboard, xbox } = value
  if (!isRecord(keyboard) || !isRecord(xbox) || Object.keys(value).length !== 2 ||
    Object.keys(xbox).length !== XBOX_BUTTON_IDS.length) return
  const legacyKeyboard = !Object.hasOwn(keyboard, 'toggleControlHud')
  if (Object.keys(keyboard).length !== KEYBOARD_ACTION_IDS.length - (legacyKeyboard ? 1 : 0)) return
  const seen = new Set<string>()
  for (const action of KEYBOARD_ACTION_IDS) {
    if (legacyKeyboard && action === 'toggleControlHud') continue
    const chord = keyboard[action]
    if (chord === null) continue
    if (!isChord(chord) || seen.has(chord)) return
    seen.add(chord)
  }
  for (const button of XBOX_BUTTON_IDS) {
    const action = xbox[button]
    if (typeof action !== 'string' || !Object.hasOwn(XBOX_ACTIONS, action)) return
  }
  const controlHudDefault = KEYBOARD_ACTIONS.toggleControlHud[0]
  const shortcuts = legacyKeyboard
    ? { ...keyboard, toggleControlHud: seen.has(controlHudDefault) ? null : controlHudDefault }
    : keyboard
  return { keyboard: shortcuts as Keybindings['keyboard'], xbox: xbox as Keybindings['xbox'] }
}

export function createKeybindings() {
  let current = DEFAULTS
  try {
    const raw = globalThis.localStorage?.getItem(KEYBINDINGS_STORAGE_KEY)
    if (raw) current = validate(JSON.parse(raw)) ?? DEFAULTS
  } catch { /* Storage may be disabled or contain invalid JSON. */ }
  const listeners = new Set<(value: Keybindings) => void>()

  function update(next: Keybindings): void {
    current = next
    try {
      globalThis.localStorage?.setItem(KEYBINDINGS_STORAGE_KEY, JSON.stringify(next))
    } catch { /* Keep the changes for this session when storage is unavailable. */ }
    for (const listener of listeners) listener(next)
  }

  return {
    get current() { return current },
    setKeyboard(action: KeyboardAction, chord: string | null): boolean {
      if (chord !== null && !isChord(chord)) return false
      if (current.keyboard[action] === chord) return true
      const keyboard = { ...current.keyboard }
      if (chord !== null) {
        const conflict = KEYBOARD_ACTION_IDS.find(other => keyboard[other] === chord)
        if (conflict) keyboard[conflict] = null
      }
      keyboard[action] = chord
      update({ ...current, keyboard })
      return true
    },
    setXbox(button: XboxButton, action: string): void {
      if (Object.hasOwn(XBOX_ACTIONS, action) && current.xbox[button] !== action) {
        update({ ...current, xbox: { ...current.xbox, [button]: action as XboxAction } })
      }
    },
    reset(device: keyof Keybindings): void { update({ ...current, [device]: DEFAULTS[device] }) },
    subscribe(listener: (value: Keybindings) => void): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export type KeybindingStore = ReturnType<typeof createKeybindings>
