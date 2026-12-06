import {
  chordParts, createKeybindings, isHeldViewAction, matchKeyboard, XBOX_BUTTON_IDS, XBOX_BUTTONS,
  type HeldViewAction, type XboxAction,
} from './keybindings'

export type CameraInputContext = 'SIMULATION' | 'select' | 'prepare' | 'overlay' | 'lobbyOverlay' | 'confirmReset' | 'blocked'

export interface CameraInputUi {
  getContext(target?: EventTarget | null): CameraInputContext
  dismissOverlay(): void
  confirmReset(): void
  handleGamepadAction(action: XboxAction): void
  cycleCamera(direction: -1 | 1): void
  toggleCleanView(): void
  stepTimeScale(direction: -1 | 1): void
  cycleVehicle(direction: -1 | 1): void
  confirmLobby(): void
  backToSelection(): void
}

interface CameraInputActions extends CameraInputUi {
  applyViewInput(yawDeltaRad: number, pitchDeltaRad: number, zoomDelta: number): void
  resetView(): void
  togglePlayback(): void
}

const YAW_SPEED = 1.4
const PITCH_SPEED = 1.0
const ZOOM_SPEED = 1.1
const STICK_DEAD_ZONE = 0.14
const TRIGGER_DEAD_ZONE = 0.06

function triggerValue(button: GamepadButton | undefined): number {
  return Math.max(0, ((button?.value ?? 0) - TRIGGER_DEAD_ZONE) / (1 - TRIGGER_DEAD_ZONE))
}

export function createCameraInput(actions: CameraInputActions, bindings = createKeybindings()) {
  const held = new Map<string, { action: HeldViewAction; modifiers: string[] }>()
  const unsubscribeBindings = bindings.subscribe(() => held.clear())
  let shift = false
  let focused = true
  let padIndex: number | undefined
  let previousButtons: number | undefined = 0
  let getGamepads: Navigator['getGamepads'] | undefined = navigator.getGamepads?.bind(navigator)

  function onKeyDown(event: KeyboardEvent): void {
    if (!focused || document.hidden || event.defaultPrevented || event.isComposing) return
    const context = actions.getContext(event.target)
    if (context !== 'SIMULATION' && context !== 'select' && context !== 'prepare') return
    if (event.key === 'Shift') { shift = true; return }
    const lobby = context !== 'SIMULATION'
    if (lobby && !event.ctrlKey && !event.altKey && !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return

    const keyboard = bindings.current.keyboard
    const action = matchKeyboard(event, keyboard)
    if (action === 'resetView' || action === 'resetViewAlt') {
      event.preventDefault()
      if (!event.repeat) actions.resetView()
    } else if (isHeldViewAction(action)) {
      event.preventDefault()
      if (event.repeat) return
      // code 在 Shift 松开前后不变，例如 Equal 可以发出 + 和 =。
      held.set(event.code || event.key.toUpperCase(), { action, modifiers: chordParts(keyboard[action]!)[0] })
      shift ||= event.shiftKey
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Shift') shift = event.shiftKey
    held.delete(event.code || event.key.toUpperCase())
    const modifier = event.key === 'Control' ? 'Ctrl' : event.key
    for (const [key, binding] of held) {
      if (binding.modifiers.includes(modifier)) held.delete(key)
    }
  }

  function clearInput(): void {
    held.clear()
    shift = false
    // 恢复焦点后先读取当前按钮，避免把仍按住的键当成新按下。
    previousButtons = padIndex === undefined ? 0 : undefined
  }

  function onBlur(): void { focused = false; clearInput() }
  function onFocus(): void { focused = true }
  function onVisibilityChange(): void { if (document.hidden) clearInput() }
  function onGamepadDisconnected(event: GamepadEvent): void {
    if (event.gamepad.index !== padIndex) return
    padIndex = undefined
    previousButtons = 0
  }

  function update(dt: number): void {
    if (!focused || document.hidden) return
    let pad: Gamepad | null | undefined
    if (getGamepads) {
      try {
        pad = getGamepads().find(candidate => candidate?.connected === true && candidate.mapping === 'standard')
      } catch (error) {
        // 浏览器的权限策略可以在整个页面生命周期内禁用手柄 API。
        if (!(error instanceof DOMException) || error.name !== 'SecurityError') throw error
        getGamepads = undefined
      }
    }
    let edges = 0
    if (pad) {
      let buttons = 0
      for (let index = 0; index < 16; index++) {
        if (pad.buttons[index]?.pressed) buttons |= 1 << index
      }
      const previous = previousButtons === undefined ? buttons : pad.index === padIndex ? previousButtons : 0
      edges = buttons & ~previous
      padIndex = pad.index
      previousButtons = buttons
    } else {
      if (padIndex !== undefined) {
        padIndex = undefined
        previousButtons = 0
      }
      if (held.size === 0) return
    }

    const context = actions.getContext()
    const pressed = new Set(XBOX_BUTTON_IDS.filter(button => edges & (1 << XBOX_BUTTONS[button][0])))
    const mapped = new Set(Array.from(pressed, button => bindings.current.xbox[button]))
    if (context === 'confirmReset' || context === 'overlay' || context === 'lobbyOverlay' || context === 'blocked') {
      held.clear()
      if (context === 'confirmReset') {
        if (pressed.has('B')) actions.dismissOverlay()
        else if (pressed.has('A')) actions.confirmReset()
        else if (mapped.has('toggleHelp')) actions.handleGamepadAction('toggleHelp')
      } else if (context === 'overlay' || context === 'lobbyOverlay') {
        if (context === 'lobbyOverlay' && pressed.has('B')) actions.dismissOverlay()
        else if (mapped.has('toggleHelp')) actions.handleGamepadAction('toggleHelp')
        else if (mapped.has('dismissOrBack')) actions.dismissOverlay()
        else if (mapped.has('toggleDecisionLog')) actions.handleGamepadAction('toggleDecisionLog')
      }
      return
    }

    if (context === 'SIMULATION' && mapped.has('resetFlight')) {
      held.clear()
      actions.handleGamepadAction('resetFlight')
      return
    }

    let yaw = 0
    let pitch = 0
    let zoom = 0
    if (held.size > 0) {
      const keys = new Set(Array.from(held.values(), ({ action }) => action))
      const speed = shift ? 2 : 1
      if (context === 'SIMULATION') yaw = (Number(keys.has('viewRight')) - Number(keys.has('viewLeft'))) * speed
      pitch = (Number(keys.has('viewUp')) - Number(keys.has('viewDown'))) * speed
      zoom = (Number(keys.has('zoomOut')) - Number(keys.has('zoomIn'))) * speed
    }
    if (pad) {
      const [leftX = 0, leftY = 0, rightX = 0, rightY = 0] = pad.axes
      let x = rightX
      let y = rightY
      let magnitude = Math.hypot(x, y)
      if (magnitude <= STICK_DEAD_ZONE) {
        x = leftX
        y = leftY
        magnitude = Math.hypot(x, y)
      }
      if (magnitude > STICK_DEAD_ZONE) {
        const remapped = (Math.min(1, magnitude) - STICK_DEAD_ZONE) / (1 - STICK_DEAD_ZONE)
        const scale = remapped * remapped / magnitude
        yaw += x * scale
        pitch -= y * scale
      }
      zoom += triggerValue(pad.buttons[6]) - triggerValue(pad.buttons[7])
    }

    if (context === 'SIMULATION' ? mapped.has('resetView') : pressed.has('R3')) actions.resetView()
    else if (dt > 0 && (yaw || pitch || zoom)) actions.applyViewInput(yaw * YAW_SPEED * dt, pitch * PITCH_SPEED * dt, zoom * ZOOM_SPEED * dt)

    if (context === 'SIMULATION') {
      if (mapped.has('toggleHelp')) {
        actions.handleGamepadAction('toggleHelp')
        return
      }
      const cameraDirection = Number(mapped.has('nextCamera')) - Number(mapped.has('prevCamera'))
      if (cameraDirection) actions.cycleCamera(cameraDirection < 0 ? -1 : 1)
      if (mapped.has('togglePause')) actions.togglePlayback()
      if (mapped.has('toggleCleanView')) actions.toggleCleanView()
      const speedDirection = Number(mapped.has('speedUp')) - Number(mapped.has('speedDown'))
      if (speedDirection) actions.stepTimeScale(speedDirection < 0 ? -1 : 1)
      for (const action of ['rewind15s', 'toggleNightMode', 'toggleMute', 'toggleDecisionLog', 'dismissOrBack'] as const) {
        if (mapped.has(action)) actions.handleGamepadAction(action)
      }
    } else if (context === 'prepare' && pressed.has('B')) actions.backToSelection()
    else if (pressed.has('A')) actions.confirmLobby()
    else if (context === 'select' && pressed.has('Left') !== pressed.has('Right')) actions.cycleVehicle(pressed.has('Left') ? -1 : 1)
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  window.addEventListener('focus', onFocus)
  window.addEventListener('gamepaddisconnected', onGamepadDisconnected)
  document.addEventListener('visibilitychange', onVisibilityChange)

  return {
    update,
    dispose() {
      unsubscribeBindings()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('gamepaddisconnected', onGamepadDisconnected)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    },
  }
}
