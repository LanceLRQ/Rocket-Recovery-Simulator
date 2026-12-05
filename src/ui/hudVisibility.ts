import { bi } from '@/i18n'
import { createIcon, Eye, Layers } from './icons'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'

export const HUD_MODULES = [
  ['topBar', ['顶部状态栏', 'Top Status Bar'], 'T'],
  ['leftTelemetry', ['制导监测', 'Guidance Monitor'], 'G'],
  ['controlHud', ['快捷控制面板', 'Quick Controls'], null],
  ['bottomControls', ['播放与机位栏', 'Playback & Cameras'], 'B'],
  ['eventArc', ['飞行进度与仪表', 'Mission Arc & Gauges'], 'S'],
  ['countdown', ['发射倒计时', 'Launch Countdown'], null],
  ['drawer', ['工程数据面板', 'Engineering Panel'], 'E'],
  ['backdrop', ['画面网格装饰', 'Grid Overlay'], null],
  ['cornerOverlay', ['极简角标', 'Minimal Corner HUD'], null],
  ['trajectory', ['飞行轨道线', 'Flight Trajectory'], null],
] as const

type HudModule = typeof HUD_MODULES[number][0]

export function createHudVisibility(drawerOpen: boolean, onChange: () => void) {
  const menu = document.createElement('details')
  menu.className = 'ui-top__hud'
  const trigger = document.createElement('summary')
  trigger.className = 'ui-button ui-button--icon-only'
  trigger.append(createIcon(Layers, { size: 16 }))
  bindLocale(trigger, ['HUD 显隐设置', 'HUD Visibility'], 'aria-label')
  attachTooltip(trigger, ['HUD 显隐与纯净模式', 'HUD Visibility & Clean View'], { shortcut: 'H' })

  const options = document.createElement('div')
  options.className = 'ui-top__hud-options'
  const cleanButton = document.createElement('button')
  cleanButton.type = 'button'
  cleanButton.className = 'ui-button ui-button--with-icon'
  cleanButton.append(createIcon(Eye, { size: 14 }), el('span', undefined, ['纯净画面(H)', 'Clean View(H)']))
  cleanButton.setAttribute('aria-keyshortcuts', 'H')
  attachTooltip(cleanButton, ['切换无界面纯净录屏画面', 'Toggle Clean View without HUD'], { shortcut: 'H' })
  cleanButton.addEventListener('click', toggleClean)
  options.append(cleanButton)
  menu.append(trigger, options)

  const checks = new Map<HudModule, HTMLInputElement>()
  let cornerTouchedByUser = false
  for (const [module, label, key] of HUD_MODULES) {
    const row = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.name = module
    check.checked = module !== 'backdrop' && module !== 'cornerOverlay' && (module !== 'drawer' || drawerOpen)
    if (key) check.setAttribute('aria-keyshortcuts', key)
    check.addEventListener('change', () => {
      if (module === 'cornerOverlay') cornerTouchedByUser = true
      onChange()
    })
    const [zh, en] = label
    row.append(check, el('span', undefined, key ? [`${zh}(${key})`, `${en}(${key})`] : label))
    options.append(row)
    checks.set(module, check)
  }

  const hint = document.createElement('div')
  hint.className = 'ui-clean-hint'
  hint.setAttribute('role', 'status')
  let hintTimer: number | undefined
  let clean = false

  function refreshLocale(): void {
    hint.textContent = clean ? bi('纯净画面 · 按 H 或点击右上角恢复', 'Clean View · Press H or tap top-right to restore') : ''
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

  function handleShortcut(key: string, repeat: boolean): boolean {
    if (key === 'H') {
      if (!repeat) toggleClean()
      return true
    }
    const module = HUD_MODULES.find(([, , shortcut]) => shortcut === key)?.[0]
    if (!module) return false
    if (!clean && !repeat) setVisible(module, !isVisible(module))
    return true
  }

  return {
    menu, trigger, hint, get clean() { return clean }, isVisible, setVisible, setClean, handleShortcut, refreshLocale,
    dispose() { window.clearTimeout(hintTimer) },
  }
}
