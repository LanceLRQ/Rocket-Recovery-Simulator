export type CameraInputContext = 'SIMULATION' | 'select' | 'prepare' | 'overlay' | 'blocked'

export interface CameraInputUi {
  getContext(target?: EventTarget | null): CameraInputContext
  dismissOverlay(): void
  cycleCamera(direction: -1 | 1): void
  toggleCleanView(): void
  cycleVehicle(direction: -1 | 1): void
  confirmLobby(): void
  backToSelection(): void
}

interface CameraInputActions extends CameraInputUi {
  applyViewInput(yawDeltaRad: number, pitchDeltaRad: number, zoomDelta: number): void
  resetView(): void
  togglePlayback(): void
  stepTimeScale(direction: -1 | 1): void
}

const YAW_SPEED = 1.4
const PITCH_SPEED = 1.0
const ZOOM_SPEED = 1.1
const STICK_DEAD_ZONE = 0.14
const TRIGGER_DEAD_ZONE = 0.06

const XBOX = {
  A: 1 << 0, B: 1 << 1, X: 1 << 2, LB: 1 << 4, RB: 1 << 5,
  MENU: 1 << 9, R3: 1 << 11, LEFT: 1 << 14, RIGHT: 1 << 15,
}

type HeldKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'zoomIn' | 'zoomOut'

function cameraKey(event: KeyboardEvent): HeldKey | 'reset' | undefined {
  if (event.code === 'NumpadAdd') return 'zoomIn'
  if (event.code === 'NumpadSubtract') return 'zoomOut'
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'ArrowUp':
    case 'ArrowDown':
      return event.key
    case '+':
    case '=':
      return 'zoomIn'
    case '-':
    case '_':
      return 'zoomOut'
    case '0':
    case 'Home':
      return 'reset'
  }
}

function pressedDirection(edges: number, left: number, right: number): -1 | 0 | 1 {
  const pressed = edges & (left | right)
  return pressed === left ? -1 : pressed === right ? 1 : 0
}

function triggerValue(button: GamepadButton | undefined): number {
  return Math.max(0, ((button?.value ?? 0) - TRIGGER_DEAD_ZONE) / (1 - TRIGGER_DEAD_ZONE))
}

export function createCameraInput(actions: CameraInputActions) {
  const held = new Map<string, HeldKey>()
  let shift = false
  let focused = true
  let padIndex: number | undefined
  let previousButtons: number | undefined = 0
  let getGamepads: Navigator['getGamepads'] | undefined = navigator.getGamepads?.bind(navigator)

  function onKeyDown(event: KeyboardEvent): void {
    if (!focused || document.hidden || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'Shift') { shift = true; return }
    const key = cameraKey(event)
    if (!key) return
    const context = actions.getContext(event.target)
    if (context === 'overlay' || context === 'blocked') return
    if (context !== 'SIMULATION' && (key === 'ArrowLeft' || key === 'ArrowRight')) return

    event.preventDefault()
    if (event.repeat) return
    if (key === 'reset') actions.resetView()
    else {
      // code 在 Shift 松开前后保持一致，例如同一个 Equal 键可能发出 + 和 =。
      held.set(event.code || key, key)
      shift ||= event.shiftKey
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Shift') shift = event.shiftKey
    const key = event.code || cameraKey(event)
    if (key) held.delete(key)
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
    if (context === 'overlay' || context === 'blocked') {
      held.clear()
      if (context === 'overlay' && (edges & XBOX.B)) actions.dismissOverlay()
      return
    }

    let yaw = 0
    let pitch = 0
    let zoom = 0
    if (held.size > 0) {
      const keys = new Set(held.values())
      const speed = shift ? 2 : 1
      if (context === 'SIMULATION') yaw = (Number(keys.has('ArrowRight')) - Number(keys.has('ArrowLeft'))) * speed
      pitch = (Number(keys.has('ArrowUp')) - Number(keys.has('ArrowDown'))) * speed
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

    if (edges & XBOX.R3) actions.resetView()
    else if (dt > 0 && (yaw || pitch || zoom)) actions.applyViewInput(yaw * YAW_SPEED * dt, pitch * PITCH_SPEED * dt, zoom * ZOOM_SPEED * dt)

    const direction = pressedDirection(edges, XBOX.LEFT, XBOX.RIGHT)
    if (context === 'SIMULATION') {
      const cameraDirection = pressedDirection(edges, XBOX.LB, XBOX.RB)
      if (cameraDirection) actions.cycleCamera(cameraDirection)
      if (edges & (XBOX.A | XBOX.MENU)) actions.togglePlayback()
      if (edges & XBOX.X) actions.toggleCleanView()
      if (direction) actions.stepTimeScale(direction)
    } else if (context === 'prepare' && (edges & XBOX.B)) actions.backToSelection()
    else if (edges & XBOX.A) actions.confirmLobby()
    else if (context === 'select' && direction) actions.cycleVehicle(direction)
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
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('gamepaddisconnected', onGamepadDisconnected)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    },
  }
}
