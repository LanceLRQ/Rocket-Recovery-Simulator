import { bi } from '@/i18n'
import { createIcon, Eye, Layers } from './icons'
import { bindLocale, el } from './localizedDom'
import { attachTooltip } from './tooltip'

export const HUD_MODULES = [
  ['topBar', ['顶栏', 'Top Bar'], 'T'],
  ['leftTelemetry', ['左侧制导浮层', 'Guidance Overlay'], 'G'],
  ['controlHud', ['右侧飞行控制', 'Flight Control Overlay'], null],
  ['bottomControls', ['底部控制', 'Flight Controls'], 'B'],
  ['eventArc', ['底部转播带', 'Flight Instruments'], 'S'],
  ['countdown', ['倒计时条', 'Countdown Bar'], null],
  ['drawer', ['右侧工程抽屉', 'Engineering Drawer'], 'E'],
  ['backdrop', ['网格与扫描线', 'Grid and Scanlines'], null],
  ['cornerOverlay', ['纯净角标遥测', 'Corner Telemetry'], null],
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
  cleanButton.append(createIcon(Eye, { size: 14 }), el('span', undefined, ['一键纯净画面(H)', 'Clean View(H)']))
  cleanButton.setAttribute('aria-keyshortcuts', 'H')
  attachTooltip(cleanButton, ['切换无界面纯净录屏画面', 'Toggle Clean View without HUD'], { shortcut: 'H' })
  cleanButton.addEventListener('click', toggleClean)
  options.append(cleanButton)
  menu.append(trigger, options)

  const checks = new Map<HudModule, HTMLInputElement>()
  for (const [module, label, key] of HUD_MODULES) {
    const row = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.name = module
    check.checked = module !== 'backdrop' && module !== 'cornerOverlay' && (module !== 'drawer' || drawerOpen)
    if (key) check.setAttribute('aria-keyshortcuts', key)
    check.addEventListener('change', onChange)
    const [zh, en] = label
    row.append(check, el('span', undefined, key ? [`${zh}(${key})`, `${en}(${key})`] : label))
    options.append(row)
    checks.set(module, check)
  }

  const hint = document.createElement('div')
  hint.className = 'ui-clean-hint'
  hint.setAttribute('role', 'status')
  let hintTimer: number | undefined
  // 录屏只覆盖实际可见性，各复选框始终保留用户的选择。
  let clean = false

  function refreshLocale(): void {
    hint.textContent = clean ? bi('纯净画面 · 按 H 或点击右上角恢复', 'Clean View · Press H or tap top-right to restore') : ''
  }

  function isVisible(module: HudModule): boolean {
    return (!clean || module === 'cornerOverlay' || module === 'trajectory') && checks.get(module)!.checked
  }

  function setVisible(module: HudModule, visible: boolean): void {
    const check = checks.get(module)!
    if (check.checked === visible) return
    check.checked = visible
    onChange()
  }

  function setClean(next: boolean): void {
    clean = next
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
