import { bi } from '@/i18n'
import { ariaChord, type KeyboardAction, type KeybindingStore } from '@/app/keybindings'
import { createIcon, Eye, Layers } from './icons'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'

export const HUD_MODULES = [
  ['topBar', ['顶部状态栏', 'Top Status Bar'], 'toggleTopBar'],
  ['leftTelemetry', ['制导遥测', 'Guidance Telemetry'], 'toggleGuidance'],
  ['controlHud', ['飞行控制', 'Flight Controls'], 'toggleControlHud'],
  ['bottomControls', ['播放与机位栏', 'Playback & Cameras'], 'toggleControls'],
  ['eventArc', ['飞行进度与仪表', 'Mission Arc & Gauges'], 'toggleInstruments'],
  ['countdown', ['发射倒计时', 'Launch Countdown'], null],
  ['drawer', ['工程数据面板', 'Engineering Panel'], 'toggleEngineering'],
  ['backdrop', ['画面网格装饰', 'Grid Overlay'], null],
  ['cornerOverlay', ['极简角标', 'Minimal Corner HUD'], null],
  ['notifications', ['节点与加速提示', 'Warp & Alarm Alerts'], null],
  ['trajectory', ['飞行轨道线', 'Flight Trajectory'], null],
] as const

type HudModule = typeof HUD_MODULES[number][0]

export function createHudVisibility(drawerOpen: boolean, onChange: () => void, bindings: KeybindingStore) {
  const menu = document.createElement('details')
  menu.className = 'ui-top__hud'
  const trigger = document.createElement('summary')
  trigger.className = 'ui-button ui-button--icon-only'
  trigger.append(createIcon(Layers, { size: 16 }))
  bindLocale(trigger, ['HUD 显隐设置', 'HUD Visibility'], 'aria-label')

  const options = document.createElement('div')
  options.className = 'ui-top__hud-options'
  const cleanButton = document.createElement('button')
  cleanButton.type = 'button'
  cleanButton.className = 'ui-button ui-button--with-icon'
  const cleanLabel = el('span')
  cleanButton.append(createIcon(Eye, { size: 14 }), cleanLabel)
  cleanButton.addEventListener('click', toggleClean)
  options.append(cleanButton)
  menu.append(trigger, options)

  const checks = new Map<HudModule, HTMLInputElement>()
  const labels = new Map<HudModule, HTMLSpanElement>()
  let cornerTouchedByUser = false
  for (const [module] of HUD_MODULES) {
    const row = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.name = module
    check.checked = module !== 'backdrop' && module !== 'cornerOverlay' && module !== 'leftTelemetry' &&
      module !== 'controlHud' && (module !== 'drawer' || drawerOpen)
    check.addEventListener('change', () => {
      if (module === 'cornerOverlay') cornerTouchedByUser = true
      onChange()
    })
    const label = el('span')
    row.append(check, label)
    labels.set(module, label)
    options.append(row)
    checks.set(module, check)
  }

  const hint = document.createElement('div')
  hint.className = 'ui-clean-hint'
  hint.setAttribute('role', 'status')
  let hintTimer: number | undefined
  let clean = false

  function refreshLocale(): void {
    const chord = bindings.current.keyboard.toggleCleanView
    hint.textContent = clean
      ? chord
        ? bi(`纯净画面 · 按 ${chord} 或点击右上角恢复`, `Clean View · Press ${chord} or tap top-right to restore`)
        : bi('纯净画面 · 点击右上角恢复', 'Clean View · Tap top-right to restore')
      : ''
  }

  function isVisible(module: HudModule): boolean {
    return (!clean || module === 'cornerOverlay' || module === 'trajectory') && checks.get(module)!.checked
  }

  function setVisible(module: HudModule, visible: boolean): void {
    if (module === 'cornerOverlay') cornerTouchedByUser = true
    const check = checks.get(module)!
    if (check.checked === visible) return
    check.checked = visible
    onChange()
  }

  function setClean(next: boolean): void {
    clean = next
    if (!cornerTouchedByUser) checks.get('cornerOverlay')!.checked = next
    window.clearTimeout(hintTimer)
    refreshLocale()
    hint.dataset.visible = String(clean)
    if (clean) {
      hintTimer = window.setTimeout(() => { hint.dataset.visible = 'false' }, 2200)
    }
    onChange()
  }

  function toggleClean(): void {
    if (!clean && !isVisible('topBar')) setVisible('topBar', true)
    else setClean(!clean)
  }

  function handleShortcut(action: KeyboardAction, repeat: boolean): boolean {
    if (action === 'toggleCleanView') {
      if (!repeat) toggleClean()
      return true
    }
    const module = HUD_MODULES.find(([, , shortcut]) => shortcut === action)?.[0]
    if (!module) return false
    if (!clean && !repeat) setVisible(module, !isVisible(module))
    return true
  }

  function updateShortcuts(): void {
    const keyboard = bindings.current.keyboard
    const cleanChord = keyboard.toggleCleanView
    const suffix = cleanChord ? `(${cleanChord})` : ''
    bindLocale(cleanLabel, [`纯净画面${suffix}`, `Clean View${suffix}`])
    if (cleanChord) cleanButton.setAttribute('aria-keyshortcuts', ariaChord(cleanChord))
    else cleanButton.removeAttribute('aria-keyshortcuts')
    attachTooltip(trigger, ['HUD 显隐与纯净模式', 'HUD Visibility & Clean View'], { shortcut: cleanChord ?? undefined })
    attachTooltip(cleanButton, ['切换无界面纯净录屏画面', 'Toggle Clean View without HUD'], { shortcut: cleanChord ?? undefined })
    for (const [module, [zh, en], action] of HUD_MODULES) {
      const chord = action && keyboard[action]
      const suffix = chord ? `(${chord})` : ''
      bindLocale(labels.get(module)!, [zh + suffix, en + suffix])
      if (chord) checks.get(module)?.setAttribute('aria-keyshortcuts', ariaChord(chord))
      else checks.get(module)?.removeAttribute('aria-keyshortcuts')
    }
    refreshLocale()
  }

  updateShortcuts()
  const unsubscribe = bindings.subscribe(updateShortcuts)
  return {
    menu, trigger, hint, get clean() { return clean }, isVisible, setVisible, setClean, handleShortcut, refreshLocale,
    dispose() { unsubscribe(); window.clearTimeout(hintTimer) },
  }
}
