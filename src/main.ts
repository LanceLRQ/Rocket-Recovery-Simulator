/** 装配层管理任务草稿、视图与飞行播放，并把仿真快照交给 UI 和渲染器。 */
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { readViewLocation, viewHash, type AppView } from '@/app/viewState'
import type { BilingualText } from '@/i18n'
import { createSimulation } from '@/sim/simulation'
import { AlarmClock } from '@/sim/alarmClock'
import { LaunchCountdown } from '@/sim/launchCountdown'
import { WorkerClient } from '@/sim/workerClient'
import type { WorkerResult } from '@/sim/workerTasks'
import { buildMonteCarloCsv, buildMonteCarloJson, monteCarloRunConfig } from '@/sim/monteCarlo'
import {
  buildDecisionsCsv,
  buildExportBaseName,
  buildRunExportJson,
  buildSamplesCsv,
  type RunExportInput,
} from '@/sim/exportRun'
import { triggerDownload } from '@/ui/download'
import { atmosphereAt } from '@/physics/atmosphere'
import { computeThrust } from '@/physics/rigidbody'
import { createRenderer, type CameraMode, type Renderer, type RenderQuality } from '@/render'
import { createUi } from '@/ui'
import { STEP_SECONDS } from '@/ui/controlBar'
import type { LobbySolver } from '@/ui/homeLobby'
import { workerErrorText } from '@/ui/workerError'
import { missionConfig, missionOf } from '@/vehicle/missions'
import type { MissionId, SimConfig, Vec3 } from '@/types'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('缺少挂载点 #app')

const initialLocation = readViewLocation(location.hash)
let view: AppView = 'HOME'
let config = missionConfig(initialLocation.mission)
const drafts = new Map<MissionId, SimConfig>([[initialLocation.mission, config]])
const simulation = createSimulation(config)
simulation.setPaused(true)
const alarmClock = new AlarmClock()
alarmClock.presetAlarmsForMission(missionOf(config))
let initialFuel = { mProp: simulation.state.mProp, mRcs: simulation.state.mRcs }
let alarmToast: { text: BilingualText; expiresMs: number } | undefined
let countdown = new LaunchCountdown(config.vehicle, config.countdownDurationS)
const workerClient = new WorkerClient()
let solveRequestId: number | undefined
let batchRequestId: number | undefined
let renderer: Renderer
let lastFrameMs: number | null = null
let lastPredictedPath: readonly Vec3[] | undefined
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')

function writeHash(replace = false): void {
  const hash = viewHash(view, missionOf(config))
  if (location.hash === hash) return
  if (replace) history.replaceState(null, '', hash)
  else history.pushState(null, '', hash)
}

function cancelPlacement(): void {
  if (solveRequestId === undefined) return
  workerClient.cancel(solveRequestId)
  solveRequestId = undefined
  ui.setSolveStatus(null)
}

function cancelBatch(): void {
  if (batchRequestId === undefined) return
  workerClient.cancel(batchRequestId)
  batchRequestId = undefined
}

function resetPlayback(): void {
  simulation.setPaused(true)
  countdown.reset()
  alarmClock.resetTriggered()
  alarmToast = undefined
  initialFuel = { mProp: simulation.state.mProp, mRcs: simulation.state.mRcs }
  lastFrameMs = null
  lastPredictedPath = undefined
  renderer.resetTrajectory()
}

function resetRun(next: SimConfig): void {
  const previousMission = missionOf(config)
  simulation.reset(next)
  config = simulation.config
  countdown = new LaunchCountdown(config.vehicle, config.countdownDurationS)
  const mission = missionOf(config)
  if (mission !== previousMission) alarmClock.presetAlarmsForMission(mission)
  resetPlayback()
  renderer.applyConfig(config)
  ui.applyConfig(config, missionLobbyModel(config))
}

function updateDraft(next: SimConfig): void {
  resetRun(next)
  drafts.set(missionOf(config), config)
}

function enterHome(mission: MissionId): void {
  cancelPlacement()
  cancelBatch()
  view = 'HOME'
  updateDraft(drafts.get(mission) ?? missionConfig(mission))
  renderer.setCameraMode('SHOWCASE')
  ui.setView(view)
}

function enterSimulation(launch: boolean, cinematic: boolean): void {
  cancelPlacement()
  view = 'SIMULATION'
  const mode = MISSION_MODULES[config.vehicle].defaultCamera
  if (cinematic && !reducedMotion?.matches) renderer.transitionFromShowcaseTo(mode)
  else renderer.setCameraMode(mode)
  ui.setCameraMode(mode)
  ui.setView(view)
  if (launch) startCountdown()
}

function startCountdown(): void {
  lastFrameMs = null
  countdown.start()
  if (countdown.status === 'skipped') simulation.setPaused(false)
}

function placementDistance(m: number): string {
  return m < 1000 ? `${m.toFixed(1)} m` : `${(m / 1000).toFixed(1)} km`
}

async function runPlacement<T extends LobbySolver>(action: T, apply: (result: WorkerResult<T>) => void): Promise<void> {
  if (view !== 'HOME' || solveRequestId !== undefined) return
  ui.setSolveStatus({ busy: true, message: ['解算中…', 'Solving…'] })
  const job = workerClient.request(action, config, (iteration, residual) => {
    const distance = placementDistance(residual)
    ui.setSolveStatus({ busy: true, message: [`第 ${iteration} 次迭代 · 残差 ${distance}`, `Iteration ${iteration} · Residual ${distance}`] })
  })
  solveRequestId = job.requestId
  try {
    const result = await job.promise
    if (solveRequestId !== job.requestId) return
    solveRequestId = undefined
    apply(result)
  } catch (error) {
    if (solveRequestId !== job.requestId) return
    solveRequestId = undefined
    ui.setSolveStatus({ busy: false, message: workerErrorText(error, ['解算失败', 'Solve Failed']) })
  }
}

function solvePlacement(action: LobbySolver): void {
  if (action === 'solveDroneShipSite') {
    if (!(config.vehicle === 'FALCON9' && config.recoveryMode === 'ASDS')
      && !(config.vehicle === 'CZ10B' && config.recoveryMode === 'NET_CATCH')) return
    void runPlacement(action, result => {
      updateDraft({ ...config, droneShipSite: result.site })
      const coordinates = `${result.site.latitude.toFixed(3)}°, ${result.site.longitude.toFixed(3)}°`
      const [zh, en] = result.converged ? ['已收敛', 'Converged'] : result.stalled
        ? ['已达残差地板', 'Residual floor reached'] : ['未收敛，已应用最优位置', 'Best location applied without convergence']
      const distance = placementDistance(result.residual)
      ui.setSolveStatus({ busy: false, message: [`${coordinates} · ${zh} ${distance}`, `${coordinates} · ${en} ${distance}`] })
    })
  } else {
    void runPlacement(action, result => {
      updateDraft({ ...config, entryInterface: result.entryInterface })
      const [zh, en] = result.converged ? ['已收敛', 'Converged'] : result.stalled
        ? ['停滞，已应用最优解', 'Solver stalled, best solution applied'] : ['达到迭代上限，已应用最优解', 'Iteration limit reached, best solution applied']
      const distance = placementDistance(result.residual)
      const duration = (result.elapsedMs / 1000).toFixed(1)
      ui.setSolveStatus({
        busy: false,
        message: [`${zh} · 残差 ${distance} · ${duration} s`, `${en} · Residual ${distance} · ${duration} s`],
      })
    })
  }
}

const ui = createUi(app, config, {
  onNightModeChange(night: boolean) { renderer.setNightMode(night) },
  onRenderQualityChange(quality: RenderQuality) { renderer.setQuality(quality) },
  onCameraShakeChange(enabled) { renderer.setCameraShakeEnabled(enabled) },
  onTimeScaleChange(timeScale) {
    if (view === 'SIMULATION') simulation.updateConfig({ timeScale })
  },
  alarms: {
    add(timeS, label) {
      if (label) alarmClock.addAlarm(timeS, label)
      else alarmClock.addAlarm(timeS, '自定义节点', 'Custom Alarm')
    },
    toggle(id) { alarmClock.toggleAlarm(id) },
    remove(id) { alarmClock.removeAlarm(id) },
    restore() { alarmClock.presetAlarmsForMission(missionOf(config)) },
  },
  onReturnHome() {
    enterHome(missionOf(config))
    writeHash()
  },
  onSkipCountdown() {
    if (countdown.status !== 'running') return
    countdown.skip()
    lastFrameMs = null
    simulation.setPaused(false)
  },
  onReset() {
    simulation.reset()
    resetPlayback()
  },
  onTogglePause() {
    if (countdown.status === 'running') {
      countdown.cancel()
      renderer.resetTrajectory()
    } else if (countdown.status === 'idle') {
      startCountdown()
    } else {
      simulation.setPaused(!simulation.paused)
    }
  },
  onStep() {
    if (!simulation.paused || countdown.status === 'running') return
    if (countdown.status === 'idle') countdown.skip()
    simulation.stepBy(STEP_SECONDS)
  },
  onCameraChange(mode: CameraMode) {
    renderer.setCameraMode(mode)
  },
  onExportRun(kind) {
    const input: RunExportInput = {
      view: simulation.telemetry,
      config: simulation.config,
      outcome: simulation.outcome,
      exportedAt: new Date().toISOString(),
    }
    const base = buildExportBaseName(input)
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
      const job = workerClient.request('runMonteCarlo', request, onProgress)
      batchRequestId = job.requestId
      const promise = job.promise.finally(() => {
        if (batchRequestId === job.requestId) batchRequestId = undefined
      })
      return { ...job, promise, request }
    },
    cancel(requestId) {
      workerClient.cancel(requestId)
    },
    load(baseConfig, run) {
      resetRun(monteCarloRunConfig(baseConfig, run))
      enterSimulation(true, false)
      writeHash()
    },
    export(format, result) {
      const { baseConfig, seed } = result.meta
      const name = `monte-carlo-${missionOf(baseConfig)}-${seed}`
      if (format === 'csv') triggerDownload(`${name}.csv`, 'text/csv;charset=utf-8', buildMonteCarloCsv(result))
      else triggerDownload(`${name}.json`, 'text/csv;charset=utf-8', buildMonteCarloJson(result))
    },
  },
}, {
  vehicles: Object.values(MISSION_MODULES),
  model: missionLobbyModel(config),
  callbacks: {
    onMissionChange(mission) {
      if (mission === missionOf(config)) return
      cancelPlacement()
      updateDraft(drafts.get(mission) ?? missionConfig(mission))
      writeHash()
    },
    onConfigChange(patch) {
      cancelPlacement()
      ui.setSolveStatus(null)
      updateDraft({ ...config, ...patch })
    },
    onRestoreDefaults() {
      cancelPlacement()
      ui.setSolveStatus(null)
      updateDraft(missionConfig(missionOf(config)))
    },
    onLaunch() {
      enterSimulation(true, true)
      writeHash()
    },
    onMonteCarlo() {
      enterSimulation(false, true)
      writeHash()
      ui.openMonteCarlo()
    },
    onSolve: solvePlacement,
  },
})

renderer = createRenderer(ui.viewportElement, config)
renderer.setCameraMode('SHOWCASE')
renderer.setReducedMotion(reducedMotion?.matches ?? false)
if (initialLocation.view === 'SIMULATION') enterSimulation(false, false)
writeHash(true)
ui.showFirstVisitDisclaimer()

window.addEventListener('hashchange', () => {
  const route = readViewLocation(location.hash)
  if (route.view === view && route.mission === missionOf(config)) {
    writeHash(true)
    return
  }
  if (route.view === 'HOME') {
    enterHome(route.mission)
  } else {
    cancelBatch()
    resetRun(drafts.get(route.mission) ?? missionConfig(route.mission))
    enterSimulation(false, false)
  }
  writeHash(true)
})
window.addEventListener('resize', () => renderer.resize())
reducedMotion?.addEventListener('change', event => renderer.setReducedMotion(event.matches))

ui.viewportElement.addEventListener('pointermove', event => {
  if (view !== 'HOME' || reducedMotion?.matches || event.pointerType === 'touch' || event.buttons !== 0) return
  const rect = ui.viewportElement.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  renderer.setShowcaseParallax(2 * (event.clientX - rect.left) / rect.width - 1, 2 * (event.clientY - rect.top) / rect.height - 1)
})
ui.viewportElement.addEventListener('pointerleave', () => {
  if (view === 'HOME') renderer.setShowcaseParallax(0, 0)
})

const FPS_WINDOW_MS = 500
const frameTimes: number[] = []
let lastFpsUpdateMs: number | undefined

function frame(nowMs: number): void {
  const wallDt = lastFrameMs === null ? 0 : (nowMs - lastFrameMs) / 1000
  lastFrameMs = nowMs

  let countdownRemainingS: number | undefined
  if (view === 'SIMULATION') {
    if (countdown.status === 'running') {
      countdown.update(wallDt)
      countdownRemainingS = countdown.remainingS
      if (countdownRemainingS === 0) simulation.setPaused(false)
    } else {
      const prevTimeS = simulation.state.t
      if (simulation.advance(wallDt) > 0) {
        const alarm = alarmClock.checkAlarmTrigger(prevTimeS, simulation.state.t, simulation.config.timeScale)
        if (alarm) {
          simulation.updateConfig({ timeScale: 1 })
          alarmToast = {
            text: [`到达闹钟节点：${alarm.label}（已自动降回 1×）`, `Alarm reached: ${alarm.labelEn ?? alarm.label} (speed returned to 1×)`],
            expiresMs: nowMs + 3000,
          }
        }
      }
    }
    const predictedPath = simulation.predictedPathEnu()
    if (predictedPath !== lastPredictedPath) {
      renderer.setPredictedPath(predictedPath)
      lastPredictedPath = predictedPath
    }
    const impactError = simulation.command.debug.impactPointError
    renderer.setImpactError(Number.isFinite(impactError) ? impactError : null)
  }

  const { state, derived, actuator, command, telemetry, outcome, stopReason, paused, config: activeConfig } = simulation
  const renderedActuator = countdown.applyToActuator(actuator, state.t)
  renderer.render(state, derived, renderedActuator, countdownRemainingS, simulation.netCatchMechanism, wallDt, simulation.renderInterpolation)
  const mechanism = simulation.catchMechanism
  if (mechanism) renderer.setCatchMechanism(mechanism)
  if (view === 'SIMULATION') {
    const displayedActuator = countdownRemainingS === undefined ? actuator : renderedActuator
    const pressure = atmosphereAt(derived.altitude, activeConfig.atmosphereDensityScale).pressure
    const thrustN = computeThrust(state, displayedActuator, activeConfig, pressure).magnitude
    if (alarmToast && nowMs >= alarmToast.expiresMs) alarmToast = undefined
    ui.update({
      state, derived, command, telemetry, outcome, stopReason, paused, countdownRemainingS,
      actuator: displayedActuator, config: activeConfig, thrustN, initialFuel,
      alarms: alarmClock.alarms, alarmToast: alarmToast?.text,
    })
  }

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
