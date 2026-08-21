/**
 * UI 层统一出口。
 *
 * UI 是纯展示 + 事件回调，**不持有仿真状态**：每帧接收一个快照渲染，
 * 用户操作通过 UiCallbacks 回传给装配层。这样 UI 可以脱离 Simulation 单测。
 *
 * 布局与字段清单见 docs/04 第 7 节；广播层视觉基线见 docs/11-ui-c-deepening.md，
 * 挂载点与类名契约见（会话内）ui-contract.md。全屏视口在最底层，其余控件都是
 * 浮在上面的透明叠层，没有一个是不透明卡片。
 */

import type {
  ActuatorState,
  DerivedState,
  FlightOutcome,
  GuidanceCommand,
  Phase,
  SimConfig,
  VehicleState,
} from '@/types'
import { PHASES } from '@/types'
import type { CameraMode } from '@/render'
import type { TelemetryView } from '@/sim/telemetry'
import type { StopReason } from '@/sim/simulation'
import type { DroneShipPlacementResult } from '@/sim/droneShipPlacement'
import { createStatusBar } from './panels'
import { createControlBar } from './controlBar'
import { createEventArc } from './eventArc'
import { createReadouts } from './readouts'
import { createDrawer } from './drawer'
import { createBackdrop } from './backdrop'
// 字体走本地包而非 Google Fonts CDN——离线可用，也不给页面加一次跨域请求。
// 只导入用到的字重：Barlow Semi Condensed 400/500/600/700（正文/中标/粗标/顶栏），
// JetBrains Mono 400/500（数值/单位）。
import '@fontsource/barlow-semi-condensed/400.css'
import '@fontsource/barlow-semi-condensed/500.css'
import '@fontsource/barlow-semi-condensed/600.css'
import '@fontsource/barlow-semi-condensed/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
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

/** 阶段计数排除 FAILED——它是异常终态，不是标称时间线上的第 N 步。 */
const SEQUENCE_PHASES: readonly Phase[] = PHASES.filter((phase) => phase !== 'FAILED')
const SEQUENCE_TOTAL = SEQUENCE_PHASES.length

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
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

  const root = el('div', 'ui-root')
  root.dataset.drawer = 'open'
  root.dataset.arc = 'open'
  container.appendChild(root)

  // ---- 全屏底层：3D 视口 + 材质底衬 ----
  const viewportElement = el('div', 'ui-viewport')
  root.appendChild(viewportElement)

  const backdropCanvas = el('canvas', 'ui-backdrop')
  root.appendChild(backdropCanvas)
  const backdrop = createBackdrop(backdropCanvas)

  // ---- 顶栏：任务名 + 阶段计数 + 原状态条（含终局横幅 .ui-verdict） ----
  const top = el('header', 'ui-top')
  root.appendChild(top)

  const taskName = el('span', 'ui-top__mission')
  taskName.textContent = 'FALCON 9 · BOOSTER RECOVERY'
  top.appendChild(taskName)

  const phaseCounter = el('span', 'ui-top__count')
  top.appendChild(phaseCounter)

  // 复用 panels.ts 的 createStatusBar：终局横幅（.ui-verdict）与三态徽标的逻辑
  // 已经过测试覆盖，重写一遍只会重新引入同一批边界情况（待发射/已暂停的区分、
  // stopReason 的三态映射）。这里只是把它的挂载位置从旧的独立 .ui-statusbar
  // 行搬进新顶栏，视觉由 ui.css 重新接管。
  const statusBar = createStatusBar()
  top.appendChild(statusBar.element)

  // ---- 左浮层：制导四项 + 剖面 sparkline（C） ----
  const overlayLeft = el('div', 'ui-overlay-left')
  root.appendChild(overlayLeft)

  const readouts = createReadouts()
  overlayLeft.appendChild(readouts.leftElement)

  // ---- 底部浮层：传输控制 + 胶囊读数 ----
  const overlayBottom = el('div', 'ui-overlay-bottom')
  root.appendChild(overlayBottom)

  const controlBar = createControlBar(callbacks)
  overlayBottom.appendChild(controlBar.element)
  overlayBottom.appendChild(readouts.capsuleElement)

  // ---- 弧形事件轴（B） ----
  const arcbar = el('div', 'ui-arcbar')
  root.appendChild(arcbar)

  const eventArc = createEventArc()
  arcbar.appendChild(eventArc.element)

  // ---- 工程抽屉（D）：图表 / 参数 / 设置 三 Tab ----
  const drawer = el('aside', 'ui-drawer')
  root.appendChild(drawer)

  const drawerPanel = createDrawer(initialConfig, callbacks)
  drawer.appendChild(drawerPanel.element)

  // 快捷键：Space 播放/暂停 · → 单步 · R 重跑 · E 抽屉 · S 弧条。
  // 输入框聚焦时不响应，避免和参数编辑器里的 <input>/<select> 打架。
  function isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    const tag = target.tagName
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (isTypingTarget(event.target)) return
    switch (event.key) {
      case ' ':
        event.preventDefault()
        callbacks.onTogglePause()
        break
      case 'ArrowRight':
        callbacks.onStep()
        break
      case 'r':
      case 'R':
        callbacks.onReset()
        break
      case 'e':
      case 'E':
        root.dataset.drawer = root.dataset.drawer === 'open' ? 'closed' : 'open'
        break
      case 's':
      case 'S':
        root.dataset.arc = root.dataset.arc === 'open' ? 'closed' : 'open'
        eventArc.setCollapsed(root.dataset.arc === 'closed')
        break
      default:
        break
    }
  }
  window.addEventListener('keydown', onKeyDown)

  // 底衬只依赖容器尺寸，与仿真快照无关，窗口 resize 时重绘即可，不必逐帧重画。
  function onResize(): void {
    backdrop.resize()
  }
  window.addEventListener('resize', onResize)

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

    const idx = SEQUENCE_PHASES.indexOf(snapshot.state.phase)
    phaseCounter.textContent = `PHASE ${idx >= 0 ? idx + 1 : SEQUENCE_TOTAL}/${SEQUENCE_TOTAL}`

    controlBar.update({
      paused: snapshot.paused,
      atStart,
      stopped: snapshot.stopReason !== null,
      timeScale: snapshot.config.timeScale,
    })

    readouts.update(snapshot.state, snapshot.derived, snapshot.command, snapshot.telemetry)
    eventArc.update(snapshot.state.t, snapshot.telemetry.events(), snapshot.config.recoveryMode)
    drawerPanel.update(snapshot)
  }

  function dispose(): void {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('resize', onResize)
    backdrop.dispose()
    readouts.dispose()
    eventArc.dispose()
    drawerPanel.dispose()
    container.innerHTML = ''
  }

  return { viewportElement, update, dispose }
}
