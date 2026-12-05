/** 工程观测抽屉按可见 Tab 转发快照，并保留各面板的 DOM。 */
import { bi } from '@/i18n'
import type { SimConfig } from '@/types'
import type { CameraMode } from '@/render'
import { vehicleSpec } from '@/vehicle/spec'
import type { UiCallbacks, UiSnapshot } from './index'
import { createAlarmPanel } from './alarmPanel'
import { createChartsPanel } from './charts'
import { createDecisionLogPanel } from './decisionLog'
import { EXPORT_DEFS } from './decisionLogModal'
import { createEngineDiagramPanel } from './engineDiagram'
import { createGuidanceViz } from './guidanceViz'
import { createMonteCarloPanel } from './monteCarloPanel'
import { createViewSettings } from './paramEditor'
import type { ViewPreferences } from './homeLobby'
import { createIcon, Download } from './icons'
import { createAttitudePanel, createTelemetryPanel, el } from './panels'
import { bindLocale } from './localizedDom'
import { attachTooltip } from './tooltip'
import './drawer.css'

export interface DrawerHooks {
  onExpandDecisionLog?(): void
}

export interface DrawerPanel {
  element: HTMLElement
  update(snapshot: UiSnapshot): void
  setOpen(open: boolean): void
  openMonteCarlo(): void
  applyConfig(config: SimConfig): void
  setPreferences(preferences: ViewPreferences): void
  setCameraMode(mode: CameraMode): void
  refreshLocale(): void
  dispose(): void
}

const TABS = [
  { id: 'power', label: ['动力燃料', 'Propulsion'] },
  { id: 'guidance', label: ['制导算法', 'Guidance'] },
  { id: 'charts', label: ['飞行图表', 'Charts'] },
  { id: 'timeline', label: ['时间线', 'Timeline'] },
] as const

type TabId = typeof TABS[number]['id']
let drawerCount = 0

export function createDrawer(
  initialConfig: SimConfig,
  callbacks: UiCallbacks,
  hooks: DrawerHooks = {},
): DrawerPanel {
  const element = el('div', 'ui-drawer__panel')
  const tabsBar = el('div', 'ui-drawer__tabs')
  tabsBar.setAttribute('role', 'tablist')
  bindLocale(tabsBar, ['工程数据面板', 'Engineering Panel'], 'aria-label')
  const panes = el('div', 'ui-drawer__panes')
  element.append(tabsBar, panes)

  const idPrefix = `engineering-drawer-${++drawerCount}`
  const tabButtons = new Map<TabId, HTMLButtonElement>()
  const paneEls = new Map<TabId, HTMLElement>()
  let activeTab: TabId | undefined
  let open = true
  let latestSnapshot: UiSnapshot | undefined

  function setActive(tab: TabId): void {
    if (activeTab === tab) return
    activeTab = tab
    for (const [id, button] of tabButtons) {
      const active = id === tab
      button.classList.toggle('ui-drawer__tab--active', active)
      button.setAttribute('aria-selected', String(active))
      button.tabIndex = active ? 0 : -1
      const pane = paneEls.get(id)!
      pane.hidden = !active
      pane.classList.toggle('ui-drawer__pane--active', active)
    }
    panes.scrollTop = 0
    monteCarloPanel.setVisible(open && tab === 'timeline')
    refresh(true)
  }

  TABS.forEach(({ id, label }, index) => {
    const button = el('button', 'ui-drawer__tab', label)
    const pane = el('div', 'ui-drawer__pane')
    button.type = 'button'
    button.id = `${idPrefix}-${id}-tab`
    pane.id = `${idPrefix}-${id}`
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-controls', pane.id)
    pane.setAttribute('role', 'tabpanel')
    pane.setAttribute('aria-labelledby', button.id)
    pane.tabIndex = 0
    button.addEventListener('click', () => setActive(id))
    button.addEventListener('keydown', (event) => {
      let next = index
      switch (event.key) {
        case 'ArrowRight': next = (index + 1) % TABS.length; break
        case 'ArrowLeft': next = (index + TABS.length - 1) % TABS.length; break
        case 'Home': next = 0; break
        case 'End': next = TABS.length - 1; break
        default: return
      }
      event.preventDefault()
      const tab = TABS[next].id
      setActive(tab)
      tabButtons.get(tab)?.focus()
    })
    tabsBar.append(button)
    panes.append(pane)
    tabButtons.set(id, button)
    paneEls.set(id, pane)
  })

  const engine = createEngineDiagramPanel()
  paneEls.get('power')!.append(engine.element)

  const telemetry = createTelemetryPanel()
  const attitude = createAttitudePanel()
  const guidance = createGuidanceViz()
  const decisionLog = createDecisionLogPanel({ onExpand: hooks.onExpandDecisionLog })
  paneEls.get('guidance')!.append(telemetry.element, attitude.element, guidance.element, decisionLog.element)

  const charts = createChartsPanel()
  const telemetryExport = el('section', 'ui-panel ui-drawer__telemetry-export')
  const exportTitle = el('h2', 'ui-panel__title', ['飞行遥测导出', 'Flight Telemetry Export'])
  const exportCounts = el('div', 'ui-drawer__export-counts', ['采样 0 · 决策 0', 'Samples 0 · Decisions 0'])
  const exportActions = el('div', 'ui-drawer__export-actions')
  for (const { kind, label } of EXPORT_DEFS) {
    const button = el('button', 'ui-button ui-button--with-icon')
    button.type = 'button'
    button.append(createIcon(Download, { size: 13 }), el('span', undefined, label))
    attachTooltip(button, label)
    button.addEventListener('click', () => callbacks.onExportRun(kind))
    exportActions.append(button)
  }
  telemetryExport.append(exportTitle, exportCounts, exportActions)
  paneEls.get('charts')!.append(telemetryExport, charts.element)

  const alarms = createAlarmPanel(callbacks.alarms)
  const viewSettings = createViewSettings(initialConfig.vehicle, callbacks)
  const monteCarloPanel = createMonteCarloPanel(initialConfig.vehicle, callbacks.monteCarlo)
  paneEls.get('timeline')!.append(alarms.element, viewSettings.element, monteCarloPanel.element)
  setActive('power')

  function refresh(force = false): void {
    if (!open || !latestSnapshot) return
    const snapshot = latestSnapshot
    const spec = vehicleSpec(snapshot.config.vehicle)
    switch (activeTab) {
      case 'power':
        engine.update(snapshot.actuator, spec, {
          thrustN: snapshot.thrustN, massKg: snapshot.derived.mass, fuel: snapshot.state, initialFuel: snapshot.initialFuel,
        })
        break
      case 'guidance':
        telemetry.update(snapshot.derived)
        attitude.update(snapshot.derived, snapshot.actuator, spec)
        guidance.update(snapshot.command.debug, snapshot.derived.heatFlux)
        decisionLog.update(snapshot.telemetry.decisions())
        break
      case 'charts': {
        const counts = `${bi('采样', 'Samples')} ${snapshot.telemetry.totalRecorded()} · ${bi('决策', 'Decisions')} ${snapshot.telemetry.totalDecisionsRecorded()}`
        if (exportCounts.textContent !== counts) exportCounts.textContent = counts
        charts.update(snapshot.telemetry, snapshot.config.landingEngineCount, spec, force)
        break
      }
      case 'timeline':
        alarms.update(snapshot.alarms, snapshot.state.t)
        break
    }
  }

  return {
    element,
    update(snapshot) {
      latestSnapshot = snapshot
      refresh()
    },
    setOpen(next) {
      if (open === next) return
      open = next
      monteCarloPanel.setVisible(open && activeTab === 'timeline')
      if (open) refresh(true)
    },
    openMonteCarlo() {
      setActive('timeline')
      tabButtons.get('timeline')!.focus({ preventScroll: true })
      monteCarloPanel.element.scrollIntoView?.({ block: 'start' })
    },
    applyConfig(next) {
      viewSettings.setVehicle(next.vehicle)
      monteCarloPanel.setVehicle(next.vehicle)
    },
    setCameraMode: viewSettings.setCameraMode,
    setPreferences: viewSettings.setPreferences,
    refreshLocale() {
      alarms.refreshLocale()
      monteCarloPanel.refreshLocale()
      if (activeTab === 'charts') refresh(true)
    },
    dispose() {
      charts.dispose()
      monteCarloPanel.dispose()
    },
  }
}
