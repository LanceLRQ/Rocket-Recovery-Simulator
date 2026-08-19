/**
 * 入口装配点。
 *
 * 这里是唯一同时持有 Simulation / Renderer / Ui 三者的地方，职责只有两件：
 * 把用户操作路由到仿真，把仿真结果分发给渲染与界面。**不含任何算法逻辑**——
 * 一旦这里出现物理或制导的计算，就说明某层的职责漏了。
 *
 * 渲染帧率与物理步长的解耦发生在 Simulation.advance 内部（固定 5 ms 累加器），
 * 本文件只负责把墙钟增量交给它，不关心它推进了多少步。
 */

import { createSimulation } from '@/sim/simulation'
import { createRenderer } from '@/render'
import type { Renderer } from '@/render'
import { createUi } from '@/ui'
import { defaultSimConfig } from '@/vehicle/falcon9'
import type { SimConfig } from '@/types'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('缺少挂载点 #app')

const config: SimConfig = defaultSimConfig()
const simulation = createSimulation(config)

// renderer 需要 UI 布局出来的视口容器，而 UI 的回调又需要操作 renderer，
// 两者互为前置。用延迟绑定打破：回调触发时 renderer 必定已完成构造。
let renderer: Renderer | null = null

const ui = createUi(app, config, {
  onConfigChange(patch) {
    simulation.updateConfig(patch)
    // recoveryMode 变更会让 Simulation 自行重置，历史轨迹随之失效
    if (patch.recoveryMode !== undefined) renderer?.resetTrajectory()
  },
  onReset() {
    simulation.reset()
    renderer?.resetTrajectory()
  },
  onTogglePause() {
    simulation.setPaused(!simulation.paused)
  },
  onCameraChange(mode) {
    renderer?.setCameraMode(mode)
  },
})

renderer = createRenderer(ui.viewportElement, config)

window.addEventListener('resize', () => renderer?.resize())

let lastFrameMs: number | null = null

function frame(nowMs: number): void {
  // 首帧没有上一帧可参照，按零增量处理，避免把页面加载耗时当成仿真时间推进
  const wallDt = lastFrameMs === null ? 0 : (nowMs - lastFrameMs) / 1000
  lastFrameMs = nowMs

  simulation.advance(wallDt)

  if (renderer) {
    renderer.update(simulation.state, simulation.derived, simulation.actuator)
    renderer.setPredictedPath(simulation.predictedPathEnu())
    const impactError = simulation.command.debug.impactPointError
    renderer.setImpactError(Number.isFinite(impactError) ? impactError : null)
  }

  ui.update(simulation)

  requestAnimationFrame(frame)
}

requestAnimationFrame(frame)
