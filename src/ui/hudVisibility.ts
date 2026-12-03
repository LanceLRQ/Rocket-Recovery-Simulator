export const HUD_MODULES = [
  ['topBar', '顶栏', 'T'],
  ['leftTelemetry', '左侧制导浮层', 'G'],
  ['bottomControls', '底部控制与读数', 'B'],
  ['eventArc', '底部事件弧', 'S'],
  ['drawer', '右侧工程抽屉', 'E'],
  ['backdrop', '网格与扫描线', null],
] as const

type HudModule = typeof HUD_MODULES[number][0]

export function createHudVisibility(drawerOpen: boolean, onChange: () => void) {
  const menu = document.createElement('details')
  menu.className = 'ui-top__hud'
  const trigger = document.createElement('summary')
  trigger.className = 'ui-button'
  trigger.textContent = 'HUD'

  const options = document.createElement('div')
  options.className = 'ui-top__hud-options'
  const cleanButton = document.createElement('button')
  cleanButton.type = 'button'
  cleanButton.className = 'ui-button'
  cleanButton.textContent = '一键纯净画面 (H)'
  cleanButton.setAttribute('aria-keyshortcuts', 'H')
  cleanButton.addEventListener('click', toggleClean)
  options.append(cleanButton)
  menu.append(trigger, options)

  const checks = new Map<HudModule, HTMLInputElement>()
  for (const [module, label, key] of HUD_MODULES) {
    const row = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.name = module
    check.checked = module !== 'drawer' || drawerOpen
    if (key) check.setAttribute('aria-keyshortcuts', key)
    check.addEventListener('change', onChange)
    row.append(check, key ? `${label} (${key})` : label)
    options.append(row)
    checks.set(module, check)
  }

  const hint = document.createElement('div')
  hint.className = 'ui-clean-hint'
  hint.setAttribute('role', 'status')
  let hintTimer: number | undefined
  // 录屏只覆盖实际可见性，各复选框始终保留用户的选择。
  let clean = false

  function isVisible(module: HudModule): boolean {
    return !clean && checks.get(module)!.checked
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
    hint.textContent = clean ? '纯净画面 · 按 H 恢复 HUD' : ''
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
    menu, trigger, hint, get clean() { return clean }, isVisible, setVisible, setClean, handleShortcut,
    dispose() { window.clearTimeout(hintTimer) },
  }
}
