/**
 * UI 层统一出口。
 *
 * UI 是纯展示 + 事件回调，**不持有仿真状态**：每帧接收一个快照渲染，
 * 用户操作通过 UiCallbacks 回传给装配层。这样 UI 可以脱离 Simulation 单测。
 *
 * 布局与字段清单见 docs/04 第 7 节。
 */

import type {
  ActuatorState,
  DerivedState,
  FlightOutcome,
  GuidanceCommand,
  SimConfig,
  VehicleState,
} from '@/types'
import type { CameraMode } from '@/render'
import type { TelemetryView } from '@/sim/telemetry'
import type { StopReason } from '@/sim/simulation'
import type { DroneShipPlacementResult } from '@/sim/droneShipPlacement'
import { createAttitudePanel, createEnginePanel, createStatusBar, createTelemetryPanel } from './panels'
import { createControlBar } from './controlBar'
import { createDecisionLogPanel } from './decisionLog'
import { createChartsPanel } from './charts'
import { createParamEditorPanel } from './paramEditor'
import './ui.css'

/** 每帧传给 UI 的只读快照。Simulation 在结构上满足这个形状，可直接传入。 */
export interface UiSnapshot {
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  command: GuidanceCommand
  telemetry: TelemetryView
  outcome: FlightOutcome | null
  stopReason: StopReason
  paused: boolean
  /**
   * 仿真当前实际生效的配置。
   *
   * UI 不能只镜像自己发出去的 patch——Simulation 可能对入参做限幅（如 timeScale
   * 夹到 [0.25, 4]）或因 recoveryMode 变更自行重置，镜像会与真值悄悄分叉。
   * 展示与派生计算（如点火边界曲线用的着陆机数）一律读这里。
   */
  config: SimConfig
}

/** 用户操作回调。装配层（main.ts）实现，转发到 Simulation / Renderer。 */
export interface UiCallbacks {
  /** 参数编辑器改动。增益与倍速即时生效，recoveryMode 由 Simulation 自行触发重置 */
  onConfigChange(patch: Partial<SimConfig>): void
  onReset(): void
  onTogglePause(): void
  /** 单步推进一小段仿真时间（controlBar.STEP_SECONDS）。仅在暂停时可触发。 */
  onStep(): void
  onCameraChange(mode: CameraMode): void
  /**
   * 按当前配置解算 ASDS 驳船布放位置，应用到仿真，并把结果回传给面板显示。
   *
   * ⚠️ **同步阻塞数秒**（要跑 3 次全流程仿真，实测约 4.5 s）。UI 侧必须先把
   * 按钮置为不可用并让浏览器画一帧，否则用户看到的是整页卡死而不是"解算中"。
   */
  onSolveDroneShipPlacement(): DroneShipPlacementResult
}

export interface UiRoot {
  /**
   * 3D 视口容器。UI 负责整页布局（含为视口预留的区域），装配层把它交给
   * createRenderer 挂载 canvas。这样布局只有一处实现，不会 UI 与渲染各画一半。
   */
  readonly viewportElement: HTMLElement
  /** 每个渲染帧调用一次。必须是幂等的纯展示更新，不得有副作用。 */
  update(snapshot: UiSnapshot): void
  dispose(): void
}

/**
 * 构建 UI。
 *
 * @param container 挂载点。实现应在其中自行创建所需 DOM，不假设已有结构。
 * @param initialConfig 参数编辑器控件的初值
 */
export function createUi(
  container: HTMLElement,
  initialConfig: SimConfig,
  callbacks: UiCallbacks,
): UiRoot {
  container.innerHTML = ''

  const root = document.createElement('div')
  root.className = 'ui-root'
  container.appendChild(root)

  // ---- 顶部状态条 + 飞行控制栏 ----
  const statusBar = createStatusBar()
  root.appendChild(statusBar.element)

  const controlBar = createControlBar(callbacks)
  root.appendChild(controlBar.element)

  // ---- 主体：左列（视口 / 决策日志 / 图表） + 右列（三面板 + 参数编辑器） ----
  const main = document.createElement('div')
  main.className = 'ui-main'
  root.appendChild(main)

  const leftColumn = document.createElement('div')
  leftColumn.className = 'ui-column ui-column--left'
  main.appendChild(leftColumn)

  const rightColumn = document.createElement('div')
  rightColumn.className = 'ui-column ui-column--right'
  main.appendChild(rightColumn)

  const viewportElement = document.createElement('div')
  viewportElement.className = 'ui-viewport'
  leftColumn.appendChild(viewportElement)

  const decisionLogPanel = createDecisionLogPanel()
  leftColumn.appendChild(decisionLogPanel.element)

  const chartsPanel = createChartsPanel()
  leftColumn.appendChild(chartsPanel.element)

  const telemetryPanel = createTelemetryPanel()
  const attitudePanel = createAttitudePanel()
  const enginePanel = createEnginePanel()
  rightColumn.appendChild(telemetryPanel.element)
  rightColumn.appendChild(attitudePanel.element)
  rightColumn.appendChild(enginePanel.element)

  // 展示用的配置值一律从每帧快照的 snapshot.config 读取，不在这里镜像 patch——
  // Simulation 可能对入参限幅或因 recoveryMode 变更自行重置，镜像会与真值分叉。
  const paramEditorPanel = createParamEditorPanel(initialConfig, callbacks)
  rightColumn.appendChild(paramEditorPanel.element)

  function update(snapshot: UiSnapshot): void {
    // "尚未起跑"是派生的，不是仿真层的状态位：还在发射台上且仿真时间为零。
    // 单步过一次之后 t > 0，此后就是"已暂停"而非"待发射"。
    const atStart = snapshot.state.phase === 'PRELAUNCH' && snapshot.state.t === 0

    statusBar.update({
      phase: snapshot.state.phase,
      recoveryMode: snapshot.config.recoveryMode,
      paused: snapshot.paused,
      outcome: snapshot.outcome,
      stopReason: snapshot.stopReason,
      atStart,
    })
    controlBar.update({
      paused: snapshot.paused,
      atStart,
      stopped: snapshot.stopReason !== null,
      timeScale: snapshot.config.timeScale,
    })
    telemetryPanel.update(snapshot.state, snapshot.derived)
    attitudePanel.update(snapshot.state, snapshot.derived)
    enginePanel.update(snapshot.actuator)
    decisionLogPanel.update(snapshot.telemetry.decisions())
    chartsPanel.update(snapshot.telemetry, snapshot.config.landingEngineCount)
  }

  function dispose(): void {
    chartsPanel.dispose()
    container.innerHTML = ''
  }

  return { viewportElement, update, dispose }
}
