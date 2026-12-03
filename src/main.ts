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
import { AlarmClock } from '@/sim/alarmClock'
import { LaunchCountdown } from '@/sim/launchCountdown'
import { WorkerClient } from '@/sim/workerClient'
import { buildMonteCarloCsv, buildMonteCarloJson, monteCarloRunConfig } from '@/sim/monteCarlo'
import {
  buildDecisionsCsv,
  buildExportBaseName,
  buildRunExportJson,
  buildSamplesCsv,
  type RunExportInput,
} from '@/sim/exportRun'
import { triggerDownload } from '@/ui/download'
import { createRenderer } from '@/render'
import type { CameraMode, Renderer } from '@/render'
import { createUi } from '@/ui'
import { STEP_SECONDS } from '@/ui/controlBar'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { missionOf } from '@/vehicle/missions'
import type { SimConfig, Vec3 } from '@/types'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('缺少挂载点 #app')

// 装配层跟一份配置镜像：Simulation 内部也有一份（updateConfig 打补丁进去），
// 但驳船布放解算需要"当前完整配置"作为输入，所以这里必须同步维护。
let config: SimConfig = defaultSimConfig()
const simulation = createSimulation(config)
const alarmClock = new AlarmClock()
alarmClock.presetAlarmsForMission(missionOf(config))
let countdown = new LaunchCountdown(config.vehicle)
const workerClient = new WorkerClient()
let solveRequestId: number | undefined

// 页面加载后不自动起跑，等用户在控制栏按"开始"。
//
// 这个策略放在装配层而不是 Simulation 内部：仿真层的 paused 默认值是"构造出来
// 就能推进"，测试与整定驱动器都依赖这一点；"要不要自动播放"是界面的事，不该
// 反过来改变仿真层的默认语义。
simulation.setPaused(true)

// renderer 需要 UI 布局出来的视口容器，而 UI 的回调又需要操作 renderer，
// 两者互为前置。用延迟绑定打破：回调触发时 renderer 必定已完成构造。
let renderer: Renderer | null = null
let flightCameraMode: CameraMode = 'CHASE'

function resetPlayback(): void {
  simulation.setPaused(true)
  countdown.reset()
  alarmClock.resetTriggered()
  renderer?.resetTrajectory()
  renderer?.setCameraMode('SHOWCASE')
}

function resetMission(next: SimConfig): void {
  if (solveRequestId !== undefined) workerClient.cancel(solveRequestId)
  simulation.reset(next)
  config = simulation.config
  countdown = new LaunchCountdown(config.vehicle)
  alarmClock.presetAlarmsForMission(missionOf(config))
  resetPlayback()
  renderer?.applyConfig(config)
}

const ui = createUi(app, config, {
  onConfigChange(patch) {
    const previousRecoveryMode = config.recoveryMode
    simulation.updateConfig(patch)
    config = simulation.config
    // recoveryMode 变更会让 Simulation 自行重置，历史轨迹随之失效
    if (config.recoveryMode !== previousRecoveryMode) {
      alarmClock.presetAlarmsForMission(missionOf(config))
      resetPlayback()
      // 布景必须跟着重建——否则切到 ASDS 后画面仍是构造时那份 RTLS 布景
      // （陆地色块/LC-39A 建筑群/RTLS 着陆坪），见 Renderer.applyConfig 注释。
      renderer?.applyConfig(config)
    }
  },
  onMissionChange: resetMission,
  async onSolveDroneShipPlacement() {
    const startedWith = config
    const job = workerClient.request('solveDroneShipSite', startedWith)
    solveRequestId = job.requestId
    const result = await job.promise
    if (config !== startedWith) throw new Error('参数已改变，请按当前参数重新解算')
    // 即使没收敛也把当前最好的位置应用下去并如实回传：面板会显示残差，让用户
    // 看到"解到哪一步"，而不是悄悄退回固定默认值假装成功。
    config = { ...config, droneShipSite: result.site }
    simulation.updateConfig({ droneShipSite: result.site })
    renderer?.resetTrajectory()
    // 驳船站点变了，布景（海面/驳船位置）与 PAD 机位锚点都要跟着重算，
    // 否则解算完还是看着旧位置的驳船。
    renderer?.applyConfig(config)
    return result
  },
  onSolveEntryInterface(config, onProgress) {
    const job = workerClient.request('solveEntryInterface', config, onProgress)
    solveRequestId = job.requestId
    return job.promise
  },
  onReset() {
    simulation.reset()
    resetPlayback()
  },
  onTogglePause() {
    if (countdown.status === 'running') {
      countdown.cancel()
      renderer?.resetTrajectory()
      renderer?.setCameraMode('SHOWCASE')
    } else if (countdown.status === 'idle') {
      countdown.start()
      renderer?.transitionFromShowcaseTo(flightCameraMode)
    } else {
      simulation.setPaused(!simulation.paused)
    }
  },
  onStep() {
    if (!simulation.paused || countdown.status === 'running') return
    if (countdown.status === 'idle') {
      countdown.skip()
      renderer?.transitionFromShowcaseTo(flightCameraMode)
    }
    simulation.stepBy(STEP_SECONDS)
  },
  onCameraChange(mode) {
    if (mode !== 'SHOWCASE') flightCameraMode = mode
    renderer?.transitionFromShowcaseTo(mode)
  },
  onNightModeChange(night) {
    renderer?.setNightMode(night)
  },
  onRenderQualityChange(quality) {
    renderer?.setQuality(quality)
  },
  onExportRun(kind) {
    // 配置读 simulation.config 而不是本文件那份镜像：Simulation 可能对入参限幅
    // 或自行重置，导出的应当是"当时真正在跑的那份配置"。
    const input: RunExportInput = {
      view: simulation.telemetry,
      config: simulation.config,
      outcome: simulation.outcome,
      exportedAt: new Date().toISOString(),
    }
    const base = buildExportBaseName(input)
    // CSV 不加 UTF-8 BOM：加了 Excel 能直接双击打开、中文不乱码，代价是首列列名
    // 前会多出一个 U+FEFF 零宽字符，pandas/csv 等标准解析器于是把第一列的列名
    // 读成「零宽字符 + t」而不是 t（除非显式指定 encoding='utf-8-sig'）。这份
    // 数据的主要去向是脚本分析，所以选不带 BOM；Excel 侧用「数据→从文本导入」
    // 指定 UTF-8 即可。
    switch (kind) {
      case 'json':
        triggerDownload(`${base}.json`, 'application/json;charset=utf-8', buildRunExportJson(input))
        break
      case 'samples-csv':
        triggerDownload(`${base}-samples.csv`, 'text/csv;charset=utf-8', buildSamplesCsv(input.view))
        break
      case 'decisions-csv':
        triggerDownload(`${base}-decisions.csv`, 'text/csv;charset=utf-8', buildDecisionsCsv(input.view))
        break
    }
  },
  monteCarlo: {
    run(settings, onProgress) {
      const request = { ...settings, baseConfig: structuredClone(simulation.config) }
      return { ...workerClient.request('runMonteCarlo', request, onProgress), request }
    },
    cancel(requestId) {
      workerClient.cancel(requestId)
    },
    load(baseConfig, run) {
      const next = monteCarloRunConfig(baseConfig, run)
      resetMission(next)
      ui.applyConfig(next)
    },
    export(format, result) {
      const { baseConfig, seed } = result.meta
      const name = `monte-carlo-${missionOf(baseConfig)}-${seed}`
      if (format === 'csv') triggerDownload(`${name}.csv`, 'text/csv;charset=utf-8', buildMonteCarloCsv(result))
      else triggerDownload(`${name}.json`, 'application/json;charset=utf-8', buildMonteCarloJson(result))
    },
  },
})

renderer = createRenderer(ui.viewportElement, config)
renderer.setCameraMode('SHOWCASE')

window.addEventListener('resize', () => renderer?.resize())

let lastFrameMs: number | null = null
let lastPredictedPath: readonly Vec3[] | undefined
const FPS_WINDOW_MS = 500
const frameTimes: number[] = []
let lastFpsUpdateMs: number | undefined

function frame(nowMs: number): void {
  // 首帧没有上一帧可参照，按零增量处理，避免把页面加载耗时当成仿真时间推进
  const wallDt = lastFrameMs === null ? 0 : (nowMs - lastFrameMs) / 1000
  lastFrameMs = nowMs

  let countdownRemainingS: number | undefined
  if (countdown.status === 'running') {
    countdown.update(wallDt)
    countdownRemainingS = countdown.remainingS
    if (countdownRemainingS === 0) simulation.setPaused(false)
  } else {
    const prevTimeS = simulation.state.t
    if (simulation.advance(wallDt) > 0 && alarmClock.checkAlarmTrigger(prevTimeS, simulation.state.t, simulation.config.timeScale)) {
      simulation.updateConfig({ timeScale: 1 })
      config = simulation.config
    }
  }
  const { state, derived, actuator, command, telemetry, outcome, stopReason, paused, config: activeConfig } = simulation
  const renderedActuator = countdown.applyToActuator(actuator, state.t)

  if (renderer) {
    const predictedPath = simulation.predictedPathEnu()
    if (predictedPath !== lastPredictedPath) {
      renderer.setPredictedPath(predictedPath)
      lastPredictedPath = predictedPath
    }
    renderer.update(state, derived, renderedActuator, countdownRemainingS)
    const mechanism = simulation.catchMechanism
    if (mechanism) renderer.setCatchMechanism(mechanism)
    const impactError = command.debug.impactPointError
    renderer.setImpactError(Number.isFinite(impactError) ? impactError : null)
  }

  ui.update({
    state, derived, command, telemetry, outcome, stopReason, paused, countdownRemainingS,
    actuator: countdownRemainingS === undefined ? actuator : renderedActuator,
    config: activeConfig,
  })

  frameTimes.push(nowMs)
  lastFpsUpdateMs ??= nowMs
  if (nowMs - lastFpsUpdateMs >= FPS_WINDOW_MS) {
    const firstRecent = frameTimes.findIndex(time => time >= nowMs - FPS_WINDOW_MS)
    frameTimes.splice(0, firstRecent)
    const fps = frameTimes.length > 1 ? (frameTimes.length - 1) * 1000 / (nowMs - frameTimes[0]) : 1 / wallDt
    ui.setFps(Math.round(fps))
    lastFpsUpdateMs = nowMs
  }

  requestAnimationFrame(frame)
}

requestAnimationFrame(frame)
