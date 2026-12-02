/**
 * 工程抽屉：图表 / 参数 / 设置 / 打靶。
 *
 * 抽屉本身不产生新的展示逻辑——三个 Tab 分别原样承载别的模块已经测试过的实现：
 * 图表（charts.ts）+ 决策日志（decisionLog.ts）、遥测/姿态/发动机三面板
 * （panels.ts，姿态与节流的刻度标尺已由 panels.ts 内部接到 gauges.ts）、
 * 参数编辑器（paramEditor.ts，含驳船布放解算按钮）。本文件只做两件事：
 * 把这些模块的 DOM 挂进对应 Tab，以及在 update() 里把快照转发给它们。
 *
 * Tab 切换是纯 CSS 显隐（`ui-drawer__pane--active`），各 Tab 的 DOM 全程都在，
 * 不会重建——重建会打断 charts 的 canvas 与决策日志的滚动位置。
 */

import type { MissionId, SimConfig } from '@/types'
import type { CameraMode } from '@/render'
import type { UiCallbacks, UiSnapshot } from './index'
import { vehicleSpec } from '@/vehicle/spec'
import { createChartsPanel } from './charts'
import { createDecisionLogPanel } from './decisionLog'
import { EXPORT_DEFS } from './decisionLogModal'
import { createEngineDiagramPanel } from './engineDiagram'
import { createMonteCarloPanel } from './monteCarloPanel'
import { createParamEditorPanel } from './paramEditor'
import { createAttitudePanel, createEnginePanel, createTelemetryPanel } from './panels'
import './drawer.css'

/**
 * 抽屉自身处理不了、必须由装配层接手的动作。
 *
 * 决策日志弹层就是典型：它是 `position: fixed` 的全屏遮罩，而 `.ui-drawer`
 * 折叠时带 `transform: translateX(100%)`——带 transform 的祖先会成为 fixed 的
 * 包含块，弹层挂在抽屉子树里会跟着抽屉一起飞出屏幕。所以弹层由 ui/index.ts
 * 创建并挂在 .ui-root 下，抽屉这边只负责把"用户点了展开"这件事传出去。
 */
export interface DrawerHooks {
  onExpandDecisionLog?(): void
}

export interface DrawerPanel {
  element: HTMLElement
  update(snapshot: UiSnapshot): void
  setOpen(open: boolean): void
  openMonteCarlo(): void
  applyConfig(config: SimConfig): void
  /**
   * 广播层的机位按键组改了机位时，同步设置 Tab 里那个下拉的显示值。
   *
   * 参数编辑器实例由本模块创建并持有，外部拿不到引用；不透传这一层，调用方
   * 就只能按类名 `querySelector` 去摸那个 DOM 节点，等于把内部结构变成隐式契约。
   * 透传只改显示值、不派发 change 事件——否则会和按键组互相触发，绕成回环。
   */
  setCameraMode(mode: CameraMode): void
  selectMission(mission: MissionId): void
  dispose(): void
}

type TabId = 'charts' | 'params' | 'settings' | 'monteCarlo'

const TAB_DEFS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'charts', label: '01 图表' },
  { id: 'params', label: '02 参数' },
  { id: 'settings', label: '03 设置' },
  { id: 'monteCarlo', label: '04 打靶' },
]

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

export function createDrawer(
  initialConfig: SimConfig,
  callbacks: UiCallbacks,
  hooks: DrawerHooks = {},
): DrawerPanel {
  // 这一层是 aside.ui-drawer（外壳的定位/宽度/折叠动画由装配层的 ui.css 负责）
  // 的内容容器，填满外壳，自己只管 Tab 布局。
  const element = el('div', 'ui-drawer__panel')

  const tabsBar = el('div', 'ui-drawer__tabs')
  element.appendChild(tabsBar)

  const panes = el('div', 'ui-drawer__panes')
  element.appendChild(panes)

  const tabButtons = new Map<TabId, HTMLButtonElement>()
  const paneEls = new Map<TabId, HTMLElement>()
  let activeTab: TabId
  let open = true
  let latestSnapshot: UiSnapshot | undefined

  function setActive(tab: TabId): void {
    if (activeTab === tab) return
    activeTab = tab
    for (const [id, btn] of tabButtons) {
      btn.classList.toggle('ui-drawer__tab--active', id === tab)
      btn.setAttribute('aria-pressed', String(id === tab))
    }
    for (const [id, pane] of paneEls) pane.classList.toggle('ui-drawer__pane--active', id === tab)
    if (tab === 'monteCarlo') panes.scrollTop = 0
    monteCarloPanel.setVisible(open && tab === 'monteCarlo')
    refresh(true)
  }

  for (const def of TAB_DEFS) {
    const btn = el('button', 'ui-drawer__tab')
    btn.type = 'button'
    btn.textContent = def.label
    btn.addEventListener('click', () => setActive(def.id))
    tabsBar.appendChild(btn)
    tabButtons.set(def.id, btn)

    const pane = el('div', 'ui-drawer__pane')
    panes.appendChild(pane)
    paneEls.set(def.id, pane)
  }

  // ---- 01 图表：charts + 发动机工作示意 + 决策日志 ----
  //
  // 发动机示意图排在四联图表之后、决策日志之前：图表读的是"整段飞行怎么走的"，
  // 决策日志读的是"这一周期为什么这么判"，发动机的即时工作状态正好是两者之间
  // 那一层——它解释的是当下这一刻的执行结果。
  const chartsPane = paneEls.get('charts')!
  const chartsPanel = createChartsPanel()
  const engineDiagramPanel = createEngineDiagramPanel()
  const decisionLogPanel = createDecisionLogPanel({ onExpand: hooks.onExpandDecisionLog })
  const telemetryExport = el('section', 'ui-panel ui-drawer__telemetry-export')
  const exportTitle = el('h2', 'ui-panel__title')
  exportTitle.textContent = '飞行遥测导出'
  const exportCounts = el('div', 'ui-drawer__export-counts')
  exportCounts.textContent = '采样 0 · 决策 0'
  const exportActions = el('div', 'ui-drawer__export-actions')
  for (const { kind, label } of EXPORT_DEFS) {
    const button = el('button', 'ui-button')
    button.type = 'button'
    button.textContent = label
    button.addEventListener('click', () => callbacks.onExportRun(kind))
    exportActions.append(button)
  }
  telemetryExport.append(exportTitle, exportCounts, exportActions)
  chartsPane.append(telemetryExport)
  chartsPane.appendChild(chartsPanel.element)
  chartsPane.appendChild(engineDiagramPanel.element)
  chartsPane.appendChild(decisionLogPanel.element)

  // ---- 02 参数：密集读数行。三面板已经是"遥测 10 项 + 姿态 + 执行机构"的
  // 现成实现，姿态/节流的刻度标尺是 panels.ts 内部接的 gauges.ts——本模块
  // 不直接消费 gauges.ts，避免和左浮层的标尺抢同一处实现。----
  const paramsPane = paneEls.get('params')!
  const telemetryPanel = createTelemetryPanel()
  const attitudePanel = createAttitudePanel()
  const enginePanel = createEnginePanel()
  paramsPane.appendChild(telemetryPanel.element)
  paramsPane.appendChild(attitudePanel.element)
  paramsPane.appendChild(enginePanel.element)

  // 节流限值刻度只在真的变化时重建（EnginePanel.setThrottleLimit 内部会拆装
  // DOM），不能每帧都调——否则 60 fps 下的重建违背"update() 不重建 DOM"的铁律。
  let lastThrottleLimitPct: number | null = null

  // ---- 03 设置：原样承载参数编辑器（含驳船布放解算按钮） ----
  const settingsPane = paneEls.get('settings')!
  const paramEditorPanel = createParamEditorPanel(initialConfig, callbacks)
  settingsPane.appendChild(paramEditorPanel.element)

  const monteCarloPanel = createMonteCarloPanel(initialConfig.vehicle, callbacks.monteCarlo)
  paneEls.get('monteCarlo')!.append(monteCarloPanel.element)
  setActive('charts')

  function refresh(force = false): void {
    if (!open || !latestSnapshot) return
    const snapshot = latestSnapshot
    switch (activeTab) {
      case 'charts': {
        const spec = vehicleSpec(snapshot.config.vehicle)
        const counts = `采样 ${snapshot.telemetry.totalRecorded()} · 决策 ${snapshot.telemetry.totalDecisionsRecorded()}`
        if (exportCounts.textContent !== counts) exportCounts.textContent = counts
        chartsPanel.update(snapshot.telemetry, snapshot.config.landingEngineCount, spec, force)
        engineDiagramPanel.update(snapshot.actuator, spec)
        decisionLogPanel.update(snapshot.telemetry.decisions())
        break
      }
      case 'params': {
        const spec = vehicleSpec(snapshot.config.vehicle)
        telemetryPanel.update(snapshot.state, snapshot.derived, snapshot.config.vehicle)
        attitudePanel.update(snapshot.state, snapshot.derived)
        enginePanel.update(snapshot.actuator, spec)

        const throttleLimitPct = snapshot.config.throttleMin * 100
        if (lastThrottleLimitPct === null || Math.abs(lastThrottleLimitPct - throttleLimitPct) > 1e-9) {
          enginePanel.setThrottleLimit(throttleLimitPct)
          lastThrottleLimitPct = throttleLimitPct
        }
        break
      }
      case 'settings':
        paramEditorPanel.setTimeScale(snapshot.config.timeScale)
        break
      case 'monteCarlo':
        monteCarloPanel.setVehicle(snapshot.config.vehicle)
        break
    }
  }

  function update(snapshot: UiSnapshot): void {
    latestSnapshot = snapshot
    refresh()
  }

  function setOpen(next: boolean): void {
    if (open === next) return
    open = next
    monteCarloPanel.setVisible(open && activeTab === 'monteCarlo')
    if (open) refresh(true)
  }

  function dispose(): void {
    chartsPanel.dispose()
    monteCarloPanel.dispose()
  }

  return {
    element,
    update,
    setOpen,
    openMonteCarlo() {
      setActive('monteCarlo')
      tabButtons.get('monteCarlo')!.focus({ preventScroll: true })
    },
    applyConfig(next) {
      paramEditorPanel.applyConfig(next)
      monteCarloPanel.setVehicle(next.vehicle)
    },
    setCameraMode: paramEditorPanel.setCameraMode,
    selectMission(mission) {
      if (latestSnapshot) paramEditorPanel.setTimeScale(latestSnapshot.config.timeScale)
      paramEditorPanel.selectMission(mission)
    },
    dispose,
  }
}
