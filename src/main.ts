/** 装配层管理任务草稿、视图与飞行播放，并把仿真快照交给 UI 和渲染器。 */
import { createCameraInput } from '@/app/cameraInput'
import { createKeybindings } from '@/app/keybindings'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import type { LunarSimConfig } from '@/core/lunar/types'
import type { createLunarMission } from './lunarMission'
import type { createAsteroidMission } from './asteroidMission'
import { DEFAULT_LUNAR_MISSION, isAsteroidProfile, isLunarProfile, type RoutedMission, pickRandomHomeMission, readViewLocation, rememberHomeMission, viewHash, type AppView } from '@/app/viewState'
import { createRocketAudio, type RocketAudioFrame } from '@/audio'
import { BoosterSonicBoomTracker } from '@/audio/acoustics'
import type { BilingualText } from '@/i18n'
import { TIMING } from '@/core/constants'
import { V } from '@/core/math'
import { siteDatumEquals } from '@/core/sites'
import { createFlightSession, isMultiVehicleSimulation, type BoosterSnapshot } from '@/sim/multiSimulation'
import { boosterWorldPose } from '@/sim/boosterWorldPose'
import { eciToEnu, enuToEci } from '@/physics/frames'
import { NEW_SHEPARD_CAPSULE_CHUTES } from '@/physics/parachute'
import { advanceToAlarm, AlarmClock } from '@/sim/alarmClock'
import { AutoWarp } from '@/sim/autoWarp'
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
import type { CameraMode, MultiBoosterRenderInput, Renderer, RenderLoadStage, RenderQuality } from '@/render'
import { yieldToNextFrame } from '@/render/nextFrame'
import { defaultRenderQuality } from '@/render/quality'
import { prefetchVehicleModels } from '@/render/vehicleLoader'
import { createUi, type UiSnapshot } from '@/ui'
import { STEP_SECONDS, TIME_SCALES } from '@/ui/controlBar'
import { alarmReachedText, MANUAL_WARP_EXIT_TOAST } from '@/ui/autoWarpControls'
import type { LobbySolver } from '@/ui/homeLobby'
import { workerErrorText } from '@/ui/workerError'
import { missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'
import type { BoosterId, CompanionSnapshot, MissionId, Phase, SimConfig, Vec3, VehicleState } from '@/types'

const TERMINAL_PHASES: readonly Phase[] = ['LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN', 'CATCH']

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('缺少挂载点 #app')

const initialHash = location.hash
const initialLocation = readViewLocation(initialHash)
let booting = true
let homeStorage: Storage | undefined
try { homeStorage = window.sessionStorage } catch { /* Storage can be disabled. */ }
const initialMission = isAsteroidProfile(initialLocation.mission) || isLunarProfile(initialLocation.mission) ? 'CZ10B_NET_CATCH'
  : initialLocation.mission ?? pickRandomHomeMission(homeStorage)
let view: AppView = 'HOME'
let config = missionConfig(initialMission)
const drafts = new Map<MissionId, SimConfig>([[initialMission, config]])
let simulation = createFlightSession(config)
simulation.setPaused(true)
const rocketAudio = createRocketAudio()
const audioGesture = { capture: true, passive: true }
window.addEventListener('pointerdown', rocketAudio.unlock, audioGesture)
window.addEventListener('keydown', rocketAudio.unlock, audioGesture)
// 触屏的用户激活在抬起时才生效。
window.addEventListener('pointerup', event => {
  if (event.pointerType !== 'mouse') rocketAudio.unlock()
}, audioGesture)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) rocketAudio.silence()
})
let finalAudioFramePlayed = false
let outcomeFeedbackTriggered = false
let sonicBoomTriggered = false
let prevMach = simulation.derived.mach
const boosterBooms = new BoosterSonicBoomTracker()
const alarmClock = new AlarmClock()
alarmClock.presetAlarmsForMission(missionOf(config))
const autoWarp = new AutoWarp(TIME_SCALES, { maxRate: 4 })
let initialFuel = { mProp: simulation.state.mProp, mRcs: simulation.state.mRcs }
let alarmToast: { text: BilingualText; expiresMs: number } | undefined
let countdown = new LaunchCountdown(config.vehicle, config.countdownDurationS)
const workerClient = new WorkerClient()
let solveRequestId: number | undefined
let batchRequestId: number | undefined
let renderer: Renderer | undefined
let asteroid: ReturnType<typeof createAsteroidMission> | undefined
let lunar: ReturnType<typeof createLunarMission> | undefined
let lunarDraft: LunarSimConfig | undefined
let asteroidProfile: AsteroidProfileId = 'TW2_SAMPLING'
const asteroidDrafts = new Map<AsteroidProfileId, AsteroidSimConfig>()
let domainRevision = 0
let changingDomain = false
let domainWork = Promise.resolve()
const pendingSceneLoads = new Set<Promise<{ applied: boolean }>>()
let trajectoryVisible = true
let switchToken = 0
let sceneSwitch: AbortController | undefined
let lastFrameMs: number | null = null
const boosterPredictions = new Map<BoosterId, readonly Vec3[]>()
let lastPredictedPath: readonly Vec3[] | undefined
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')

function writeHash(replace = false): void {
  if (booting) return
  const hash = viewHash(view, lunar && lunarDraft ? lunarDraft.profile : asteroid ? asteroidProfile : missionOf(config))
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
  if (isMultiVehicleSimulation(simulation) || simulation.companion) renderer?.resetDirectorOverride()
  rocketAudio.silence(true)
  finalAudioFramePlayed = false
  outcomeFeedbackTriggered = false
  sonicBoomTriggered = false
  boosterBooms.reset()
  prevMach = simulation.derived.mach
  simulation.setPaused(true)
  countdown.reset()
  alarmClock.resetTriggered()
  autoWarp.reset(TIME_SCALES)
  alarmToast = undefined
  initialFuel = { mProp: simulation.state.mProp, mRcs: simulation.state.mRcs }
  lastFrameMs = null
  boosterPredictions.clear()
  lastPredictedPath = undefined
  renderer?.resetTrajectory()
}

function resetRun(next: SimConfig): void {
  const previousMission = missionOf(config)
  if (next.vehicle === 'FALCON_HEAVY' || isMultiVehicleSimulation(simulation)) simulation = createFlightSession(next)
  else simulation.reset(next)
  config = simulation.config
  countdown = new LaunchCountdown(config.vehicle, config.countdownDurationS)
  const mission = missionOf(config)
  if (mission !== previousMission) alarmClock.presetAlarmsForMission(mission)
  resetPlayback()
  ui.applyConfig(config, missionLobbyModel(config))
}

function updateDraft(next: SimConfig): void {
  resetRun(next)
  drafts.set(missionOf(config), config)
}

function prefetchNeighbors(): void {
  const vehicles = Object.keys(MISSION_MODULES) as SimConfig['vehicle'][]
  const activeIndex = vehicles.indexOf(config.vehicle)
  prefetchVehicleModels([-1, 1, -2, 2].map(offset => vehicles[(activeIndex + offset + vehicles.length) % vehicles.length]!))
}

const SCENE_FADE_OUT_MS = 180

function shouldFadeScene(): boolean {
  return !booting && !reducedMotion?.matches && !/jsdom/i.test(navigator.userAgent)
}

function waitSceneFadeOut(signal?: AbortSignal): Promise<void> {
  if (!shouldFadeScene() || signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, SCENE_FADE_OUT_MS)
    signal?.addEventListener('abort', finish, { once: true })
  })
}

function revealScene(isCurrent: () => boolean): void {
  if (!shouldFadeScene()) {
    if (isCurrent()) ui.setSceneFading(false)
    return
  }
  requestAnimationFrame(() => {
    if (isCurrent()) ui.setSceneFading(false)
  })
}

function cancelSceneSwitch(): void {
  switchToken++
  sceneSwitch?.abort()
  sceneSwitch = undefined
  ui.setLobbyLoading(false)
  if (!changingDomain) ui.setSceneFading(false)
}

async function switchScene(next: SimConfig, apply: () => void): Promise<void> {
  if (!renderer || changingDomain) return
  sceneSwitch?.abort()
  const token = ++switchToken
  const controller = new AbortController()
  sceneSwitch = controller
  const fade = view === 'HOME'
  if (fade) ui.setSceneFading(true)
  ui.setLobbyLoading(true, missionOf(next))
  try {
    if (fade && shouldFadeScene()) {
      await waitSceneFadeOut(controller.signal)
      if (token !== switchToken) return
    }
    const load = renderer.applyConfigAsync(next, { signal: controller.signal })
    pendingSceneLoads.add(load)
    try { await load } finally { pendingSceneLoads.delete(load) }
  } catch (error) {
    if (token !== switchToken) return
    console.error(error)
    sceneSwitch = undefined
    ui.setLobbyLoading(false, undefined, ['载具加载失败，请重试。', 'Vehicle load failed. Try again.'])
    if (fade) ui.setSceneFading(false)
    writeHash(true)
    return
  }
  if (token !== switchToken) return
  apply()
  sceneSwitch = undefined
  ui.setLobbyLoading(false)
  if (fade) revealScene(() => token === switchToken && !changingDomain)
  prefetchNeighbors()
}

function offshoreSitesEqual(a: SimConfig, b: SimConfig): boolean {
  return siteDatumEquals(a.droneShipSite, b.droneShipSite)
    && siteDatumEquals(a.sideDroneShipLeftSite, b.sideDroneShipLeftSite)
    && siteDatumEquals(a.sideDroneShipRightSite, b.sideDroneShipRightSite)
}

function updateLobbyDraft(next: SimConfig): void {
  if (offshoreSitesEqual(next, config)) {
    renderer?.applyConfig(next)
    updateDraft(next)
  } else {
    void switchScene(next, () => updateDraft(next))
  }
}

function enterHome(mission: MissionId, onEnter?: () => void): void {
  cancelPlacement()
  cancelBatch()
  const next = drafts.get(mission) ?? missionConfig(mission)
  const apply = () => {
    view = 'HOME'
    updateDraft(next)
    renderer?.setCameraMode('SHOWCASE')
    ui.setView(view)
    rememberHomeMission(homeStorage, mission)
    onEnter?.()
  }
  if (mission === missionOf(config) && offshoreSitesEqual(next, config)) {
    cancelSceneSwitch()
    apply()
  } else void switchScene(next, apply)
}

function enterSimulation(launch: boolean, cinematic: boolean): void {
  cancelPlacement()
  view = 'SIMULATION'
  const mode = MISSION_MODULES[config.vehicle].defaultCamera
  ui.setCameraMode(mode)
  if (cinematic && !reducedMotion?.matches) renderer?.transitionFromShowcaseTo(mode)
  else renderer?.setCameraMode(mode)
  ui.setView(view)
  if (launch) startCountdown()
}

function startCountdown(): void {
  lastFrameMs = null
  countdown.start()
  if (countdown.status === 'skipped') simulation.setPaused(false)
}

function togglePause(): void {
  if (countdown.status === 'running') {
    countdown.pause()
    rocketAudio.silence()
  } else if (countdown.status === 'paused') {
    lastFrameMs = null
    countdown.resume()
  } else if (countdown.status === 'idle') {
    startCountdown()
  } else {
    simulation.setPaused(!simulation.paused)
    if (simulation.paused) rocketAudio.silence()
  }
}

function setTimeScale(timeScale: number): void {
  if (view !== 'SIMULATION') return
  if (autoWarp.enabled) {
    autoWarp.disable()
    alarmToast = { text: MANUAL_WARP_EXIT_TOAST, expiresMs: (lastFrameMs ?? performance.now()) + 3000 }
  }
  simulation.updateConfig({ timeScale })
}

function alarmTimeS(): number {
  return isMultiVehicleSimulation(simulation) ? simulation.missionTimeS : simulation.state.t
}

function placementDistance(m: number): string {
  return m < 1000 ? `${m.toFixed(1)} m` : `${(m / 1000).toFixed(1)} km`
}

async function runPlacement<T extends LobbySolver>(action: T, apply: (result: WorkerResult<T>) => void): Promise<void> {
  if (view !== 'HOME' || sceneSwitch || solveRequestId !== undefined) return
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
    const heavyShip = config.vehicle === 'FALCON_HEAVY' && (config.heavyCoreMode !== 'EXPENDABLE' || config.heavySideMode === 'ASDS')
    if (!((config.vehicle === 'FALCON9' || config.vehicle === 'NEW_GLENN' || heavyShip) && config.recoveryMode === 'ASDS')
      && !(config.vehicle === 'CZ10B' && config.recoveryMode === 'NET_CATCH')) return
    void runPlacement(action, result => {
      const next = {
        ...config, droneShipSite: config.vehicle === 'FALCON_HEAVY' && config.heavyCoreMode === 'EXPENDABLE' ? null : result.site,
        ...(result.sideLeftSite && { sideDroneShipLeftSite: result.sideLeftSite }),
        ...(result.sideRightSite && { sideDroneShipRightSite: result.sideRightSite }),
      }
      const coordinates = `${result.site.latitude.toFixed(3)}°, ${result.site.longitude.toFixed(3)}°`
      const [zh, en] = result.converged ? ['已收敛', 'Converged'] : result.stalled
        ? ['已达残差地板', 'Residual floor reached'] : ['未收敛，已应用最优位置', 'Best location applied without convergence']
      const distance = placementDistance(result.residual)
      const apply = () => {
        updateDraft(next)
        ui.setSolveStatus({ busy: false, message: [`${coordinates} · ${zh} ${distance}`, `${coordinates} · ${en} ${distance}`] })
      }
      const unchanged = siteDatumEquals(next.droneShipSite, config.droneShipSite)
        && siteDatumEquals(next.sideDroneShipLeftSite, config.sideDroneShipLeftSite)
        && siteDatumEquals(next.sideDroneShipRightSite, config.sideDroneShipRightSite)
      if (unchanged) apply()
      else {
        ui.setSolveStatus(null)
        void switchScene(next, apply)
      }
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

const initialRenderQuality = defaultRenderQuality({
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
  coarsePointer: window.matchMedia?.('(pointer: coarse)')?.matches,
})
const bindings = createKeybindings()
const ui = createUi(app, config, {
  onNightModeChange(night: boolean) { renderer?.setNightMode(night) },
  onRenderQualityChange(quality: RenderQuality) { (lunar?.scene ?? asteroid?.scene ?? renderer)?.setQuality(quality) },
  onCameraShakeChange(enabled) { renderer?.setCameraShakeEnabled(enabled) },
  onSootEnabledChange(enabled) { renderer?.setSootEnabled(enabled) },
  onAudioMutedChange: rocketAudio.setMuted,
  onAudioVolumeChange: rocketAudio.setVolume,
  onTrajectoryVisibleChange(visible) {
    trajectoryVisible = visible
    renderer?.setTrajectoryVisible(visible)
  },
  onTimeScaleChange: setTimeScale,
  autoWarp: {
    onToggle() {
      autoWarp.setEnabled(!autoWarp.enabled)
      alarmToast = undefined
    },
    onConfigChange(patch) { autoWarp.updateConfig(patch) },
    onSkipObservation() {
      autoWarp.skipObservation()
      alarmToast = undefined
    },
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
    enterHome(missionOf(config), writeHash)
  },
  onSkipCountdown() {
    if (countdown.status !== 'running' && countdown.status !== 'paused') return
    countdown.skip()
    lastFrameMs = null
    simulation.setPaused(false)
  },
  onReset() {
    simulation.reset()
    resetPlayback()
  },
  onRewindTo(targetTimeS) {
    const result = simulation.rewindTo(targetTimeS)
    if (!result.rewound) return
    rocketAudio.silence(true)
    finalAudioFramePlayed = false
    outcomeFeedbackTriggered = false
    prevMach = simulation.derived.mach
    if (result.t <= 0 || prevMach > 1) sonicBoomTriggered = false
    if (isMultiVehicleSimulation(simulation)) {
      for (const id of ['core', 'sideLeft', 'sideRight'] as const) {
        const { state, derived } = simulation.boosters[id]
        boosterBooms.sample(id, state.t, derived)
      }
    }
    if (result.t <= 0) countdown.reset()
    else countdown.skip()
    alarmClock.resetTriggeredAfter(result.t)
    autoWarp.reset()
    alarmToast = undefined
    boosterPredictions.clear()
    lastPredictedPath = undefined
    lastFrameMs = null
    renderer?.rewindTo(result.t)
    simulation.setPaused(true)
  },
  onTogglePause: togglePause,
  onStep() {
    if (!simulation.paused || countdown.status === 'running' || countdown.status === 'paused') return
    if (countdown.status === 'idle') countdown.skip()
    simulation.stepBy(STEP_SECONDS)
  },
  onCameraChange(mode: CameraMode) {
    if (mode === 'DIRECTOR') renderer?.resetDirectorOverride()
    renderer?.setCameraMode(mode)
  },
  onFocusTargetChange(target) {
    if (!isMultiVehicleSimulation(simulation)) return
    simulation.setFocusTarget(target)
    renderer?.setDirectorManualMain(target)
  },
  onCompanionFocusChange(target) {
    simulation.setCameraFocus(target)
    renderer?.setDirectorCompanionMain(target)
  },
  onTriSplitLayoutChange(layout) { renderer?.setTriSplitLayout(layout) },
  onSwapDirectorPip() {
    const pip = renderer?.getActiveViewportSlots().find(slot => slot.role === 'pip')
    if (pip?.companionTarget) {
      renderer?.swapDirectorPip()
      simulation.setCameraFocus(pip.companionTarget)
    } else if (pip?.boosterId && isMultiVehicleSimulation(simulation)) {
      renderer?.swapDirectorPip()
      simulation.setFocusTarget(pip.boosterId)
    }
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
      if (request.baseConfig.vehicle === 'FALCON_HEAVY') {
        return { requestId: 0, promise: Promise.reject(new Error('重型猎鹰多体蒙特卡洛暂未开放')), request }
      }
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
      const next = monteCarloRunConfig(baseConfig, run)
      const apply = () => {
        resetRun(next)
        enterSimulation(false, false)
        writeHash()
      }
      if (missionOf(next) === missionOf(config) && offshoreSitesEqual(config, next)) {
        if (sceneSwitch) cancelSceneSwitch()
        renderer?.applyConfig(next)
        apply()
      } else void switchScene(next, apply)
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
    onDomainChange(domain) {
      if (!changingDomain && (domain === 'ASTEROID_SAMPLING' ? asteroid : domain === 'LUNAR_LANDING' ? lunar : renderer)) return
      void navigateDomain(domain === 'LUNAR_LANDING' ? lunarDraft?.profile ?? DEFAULT_LUNAR_MISSION : domain === 'ASTEROID_SAMPLING' ? asteroidProfile : missionOf(config), 'HOME')
    },
    onLunarProfileChange(profile) {
      if (profile !== lunarDraft?.profile || changingDomain) void navigateDomain(profile, 'HOME')
    },
    onLunarConfigChange(patch) {
      if (!lunar || !lunarDraft || changingDomain) return
      const draft = { ...lunarDraft, ...patch }
      updateLunarDraft(draft)
      if (patch.customObstacles !== undefined) lunar.start(draft, true)
      else if (patch.terrainPreset !== undefined || patch.seed !== undefined) lunar.prepare(draft)
    },
    onAsteroidProfileChange(profile) {
      if (profile !== asteroidProfile || changingDomain) void navigateDomain(profile, 'HOME')
    },
    onAsteroidConfigChange(patch) {
      if (!asteroid || changingDomain) return
      const draft = { ...asteroidDrafts.get(asteroidProfile)!, ...patch }
      asteroidDrafts.set(asteroidProfile, draft)
      void ui.setAsteroidConfig(draft)
    },
    onMissionChange(mission) {
      if (!renderer || changingDomain || view !== 'HOME') return
      cancelPlacement()
      if (mission === missionOf(config)) {
        if (sceneSwitch) cancelSceneSwitch()
        return
      }
      const next = drafts.get(mission) ?? missionConfig(mission)
      void switchScene(next, () => {
        updateDraft(next)
        rememberHomeMission(homeStorage, mission)
        writeHash()
      })
    },
    onShowcaseStageChange(stage) { renderer?.setShowcaseStage(stage) },
    onConfigChange(patch) {
      if (sceneSwitch || !renderer || changingDomain) return
      cancelPlacement()
      ui.setSolveStatus(null)
      updateLobbyDraft({ ...config, ...patch })
    },
    onRestoreDefaults() {
      if (sceneSwitch || changingDomain) return
      if (lunar) {
        const defaults = lunar.defaults(lunarDraft?.profile)
        updateLunarDraft(defaults)
        lunar.prepare(defaults)
        return
      }
      if (asteroid) {
        const draft = asteroid.defaults(asteroidProfile)
        asteroidDrafts.set(asteroidProfile, draft)
        void ui.setAsteroidConfig(draft)
        return
      }
      cancelPlacement()
      ui.setSolveStatus(null)
      updateLobbyDraft(missionConfig(missionOf(config)))
    },
    onLaunch() {
      if (changingDomain) return
      if (lunar && lunarDraft) { lunar.start(lunarDraft, true); return }
      if (asteroid) { asteroid.start(asteroidDrafts.get(asteroidProfile)!, true); return }
      if (!renderer || sceneSwitch) return
      enterSimulation(false, true)
      writeHash()
    },
    onMonteCarlo() {
      if (changingDomain) return
      if (lunar && lunarDraft) { lunar.openBatch(lunarDraft); return }
      if (asteroid) { asteroid.openBatch(asteroidDrafts.get(asteroidProfile)!); return }
      if (!renderer || sceneSwitch) return
      enterSimulation(false, true)
      writeHash()
      ui.openMonteCarlo()
    },
    onSolve: solvePlacement,
  },
}, initialRenderQuality, bindings)

const cameraInput = createCameraInput({
  ...ui.cameraInput,
  getContext(target) { return lunar || asteroid || changingDomain ? 'blocked' : ui.cameraInput.getContext(target) },
  applyViewInput(yaw, pitch, zoom) { renderer?.applyViewInput(yaw, pitch, zoom) },
  resetView() { renderer?.resetView() },
  togglePlayback() {
    rocketAudio.unlock()
    togglePause()
  },
}, bindings)

const bootLoader = document.querySelector<HTMLElement>('#boot-loader')
ui.setLobbyLoading(true, initialMission)
if (bootLoader) app.setAttribute('inert', '')
if (initialLocation.view === 'HOME' && initialLocation.explicitMission && !isAsteroidProfile(initialLocation.mission) && !isLunarProfile(initialLocation.mission)) {
  rememberHomeMission(homeStorage, initialMission)
}

async function createEarthScene(next: SimConfig) {
  const { createRendererAsync } = await import('@/render')
  const { quality, night, shake, soot } = ui.preferences
  const earth = await createRendererAsync(ui.viewportElement, next, {
    onProgress(stage: RenderLoadStage) { if (bootLoader) bootLoader.dataset.stage = stage },
    initialQuality: quality,
    onContextLostChange: ui.setContextLost,
    onCameraModeFallback: ui.setCameraMode,
  })
  earth.setCameraMode('SHOWCASE')
  earth.setTrajectoryVisible(trajectoryVisible)
  earth.setReducedMotion(reducedMotion?.matches ?? false)
  earth.setNightMode(night)
  earth.setCameraShakeEnabled(shake)
  earth.setSootEnabled(soot ?? false)
  return earth
}

function showAsteroidHome() {
  asteroid!.home()
  view = 'HOME'
  ui.setView('HOME')
  if (!changingDomain) writeHash()
}

function showAsteroidFlight() {
  view = 'SIMULATION'
  ui.setView('ASTEROID')
  lastFrameMs = null
  if (!changingDomain) writeHash()
}

function updateLunarDraft(draft: LunarSimConfig) {
  lunarDraft = draft
  void ui.setLunarConfig(draft)
}

function showLunarHome() {
  lunar!.home()
  view = 'HOME'
  ui.setView('HOME')
  if (!changingDomain) writeHash()
}

function showLunarFlight() {
  view = 'SIMULATION'
  ui.setView('LUNAR')
  lastFrameMs = null
  if (!changingDomain) writeHash()
}

// 异步地球预热期间可能已有上下文。串行交接场景所有权，过期的导航跳过装配。
function navigateDomain(mission: RoutedMission, destination: AppView, replace = false) {
  const revision = ++domainRevision
  changingDomain = true
  cancelSceneSwitch()
  cancelPlacement()
  cancelBatch()
  rocketAudio.silence(true)
  simulation.setPaused(true)
  const fade = !booting
  if (fade) ui.setSceneFading(true)
  ui.setLobbyLoading(true)
  domainWork = domainWork.then(async () => {
    await Promise.allSettled(pendingSceneLoads)
    if (fade && shouldFadeScene()) await waitSceneFadeOut()
    if (revision !== domainRevision) return
    if (!isLunarProfile(mission) && lunar) {
      lunar.dispose()
      lunar = undefined
      await ui.setLunarConfig(null)
      if (revision !== domainRevision) return
    }
    if (isLunarProfile(mission)) {
      if (!lunar) {
        const [render, assembly] = await Promise.all([import('@/render/lunar'), import('./lunarMission')])
        if (revision !== domainRevision) return
        asteroid?.dispose()
        asteroid = undefined
        await ui.setAsteroidConfig(null)
        if (revision !== domainRevision) return
        renderer?.dispose()
        renderer = undefined
        lunarDraft ??= assembly.defaultLunarSimConfig(mission)
        const scene = render.createLunarSceneController(ui.viewportElement, {
          modelUrl: `${import.meta.env.BASE_URL}models/change4-lander.glb`,
          initialQuality: ui.preferences.quality, onContextLostChange: ui.setContextLost,
        })
        try {
          lunar = assembly.createLunarMission(ui.viewportElement, scene, lunarDraft,
            showLunarHome, showLunarFlight, updateLunarDraft, ui.toggleQuality, ui.openDisclaimer, bindings)
        } catch (error) { scene.dispose(); throw error }
      }
      const previous = lunarDraft!
      if (mission !== previous.profile) {
        const { initialPropellantKg, timeScale } = lunar.defaults(mission)
        lunarDraft = { ...previous, profile: mission, initialPropellantKg, timeScale }
        if (destination === 'HOME') lunar.prepare(lunarDraft)
      }
      await ui.setLunarConfig(lunarDraft!)
      if (revision !== domainRevision) return
      if (destination === 'SIMULATION') lunar.start(lunarDraft!, false)
      else showLunarHome()
    } else if (isAsteroidProfile(mission)) {
      if (!asteroid) {
        const [render, assembly] = await Promise.all([
          import('@/render/asteroid'), import('./asteroidMission'),
        ])
        if (revision !== domainRevision) return
        const initialConfig = asteroidDrafts.get(mission) ?? assembly.defaultAsteroidSimConfig(mission)
        renderer?.dispose()
        renderer = undefined
        const scene = render.createAsteroidSceneController(ui.viewportElement, {
          initialQuality: ui.preferences.quality, onContextLostChange: ui.setContextLost,
        })
        try {
          asteroid = assembly.createAsteroidMission(ui.viewportElement, scene, initialConfig,
            showAsteroidHome, showAsteroidFlight, ui.toggleQuality, ui.openDisclaimer, bindings)
        } catch (error) { scene.dispose(); throw error }
      }
      const draft = asteroidDrafts.get(mission) ?? asteroid.defaults(mission)
      asteroidDrafts.set(mission, draft)
      await ui.setAsteroidConfig(draft)
      if (revision !== domainRevision) return
      asteroidProfile = mission
      if (destination === 'SIMULATION') asteroid.start(draft, false)
      else showAsteroidHome()
    } else {
      asteroid?.dispose()
      asteroid = undefined
      await ui.setAsteroidConfig(null)
      const next = drafts.get(mission) ?? missionConfig(mission)
      if (!renderer) renderer = await createEarthScene(next)
      else await renderer.applyConfigAsync(next)
      if (revision !== domainRevision) return
      updateDraft(next)
      if (destination === 'SIMULATION') enterSimulation(false, false)
      else {
        view = 'HOME'
        renderer.setCameraMode('SHOWCASE')
        ui.setView(view)
        rememberHomeMission(homeStorage, mission)
      }
    }
    writeHash(replace)
    ui.setLobbyLoading(false)
    ui.setContextLost(false)
  }).catch(async error => {
    if (revision !== domainRevision) return
    console.error(error)
    lunar?.dispose()
    lunar = undefined
    await ui.setLunarConfig(null)
    asteroid?.dispose()
    asteroid = undefined
    autoWarp.reset(TIME_SCALES)
    await ui.setAsteroidConfig(null)
    view = 'HOME'
    ui.setView(view)
    if (!renderer) {
      try { renderer = await createEarthScene(config) }
      catch (recoveryError) {
        console.error(recoveryError)
        ui.setContextLost(true)
      }
    }
    writeHash(true)
    ui.setLobbyLoading(false, undefined, ['场景加载失败，请重试。', 'Scene load failed. Try again.'])
  }).finally(() => {
    if (revision === domainRevision) {
      changingDomain = false
      lastFrameMs = null
      if (fade) revealScene(() => revision === domainRevision && !sceneSwitch)
    }
  })
  return domainWork
}

function readNavigation() {
  const route = readViewLocation(location.hash)
  const mission = route.mission ?? missionOf(config)
  if (changingDomain || lunar || asteroid || isAsteroidProfile(mission) || isLunarProfile(mission)) {
    return navigateDomain(mission, route.view, true)
  }
  if (route.view === view && mission === missionOf(config)) {
    if (sceneSwitch) cancelSceneSwitch()
    writeHash(true)
    return
  }
  cancelPlacement()
  if (route.view === 'HOME') {
    enterHome(mission, () => writeHash(true))
  } else {
    cancelBatch()
    const next = drafts.get(mission) ?? missionConfig(mission)
    return switchScene(next, () => {
      resetRun(next)
      enterSimulation(false, false)
      writeHash(true)
    })
  }
}

async function boot(): Promise<void> {
  try {
    await yieldToNextFrame()
    if (isAsteroidProfile(initialLocation.mission) || isLunarProfile(initialLocation.mission)) {
      await navigateDomain(initialLocation.mission, initialLocation.view, true)
    } else {
      renderer = await createEarthScene(config)
      if (initialLocation.view === 'SIMULATION') enterSimulation(false, false)
    }
  } catch (error) {
    console.error(error)
    if (bootLoader) bootLoader.dataset.stage = 'failed'
    return
  }
  booting = false
  window.addEventListener('hashchange', readNavigation)
  if (location.hash !== initialHash) await readNavigation()
  else writeHash(true)
  frame(performance.now())
  lastFrameMs = null
  ui.setLobbyLoading(false)
  if (bootLoader) {
    bootLoader.classList.add('boot-loader--ready')
    bootLoader.addEventListener('transitionend', () => bootLoader.remove(), { once: true })
    setTimeout(() => bootLoader.remove(), 400)
    app!.removeAttribute('inert')
    if (view === 'SIMULATION') ui.viewportElement.focus({ preventScroll: true })
  }
  if (renderer) prefetchNeighbors()
  ui.showFirstVisitDisclaimer()

  // 工程抽屉也会改变多箭画布宽度，门控与分屏尺寸都以画布为准。
  const resize = () => {
    const viewport = ui.viewportElement
    if (lunar) lunar.scene.resize(Math.max(1, viewport.clientWidth), Math.max(1, viewport.clientHeight))
    else if (asteroid) asteroid.scene.resize(Math.max(1, viewport.clientWidth), Math.max(1, viewport.clientHeight))
    else renderer?.resize()
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(ui.viewportElement)
  else window.addEventListener('resize', resize)
  reducedMotion?.addEventListener('change', event => renderer?.setReducedMotion(event.matches))
}

const FPS_WINDOW_MS = 500
const frameTimes: number[] = []
let lastFpsUpdateMs: number | undefined
let currentFps = 0

function observeSuborbital(companion: CompanionSnapshot, boosterPhase: Phase, leadS: number): boolean {
  const { phase, chuteState, altitudeAglM, verticalSpeedMs } = companion
  if (boosterPhase === 'LANDING_BURN' || boosterPhase === 'LEG_DEPLOY' || phase === 'RETRO_CUSHION') return true
  if (phase === 'ATTACHED' || phase === 'TOUCHDOWN' || verticalSpeedMs >= 0) return false
  const [drogue, main] = NEW_SHEPARD_CAPSULE_CHUTES.stages
  const trigger = phase === 'COASTING' ? drogue.deployAltitudeAgl
    : phase === 'DROGUE_DESCENT' ? main.deployAltitudeAgl : NEW_SHEPARD_CAPSULE_CHUTES.retroCushion.triggerAltitudeAgl
  const inflating = phase === 'DROGUE_DESCENT' ? chuteState[0]!.inflation < 1
    : phase === 'MAIN_CHUTE_DESCENT' && chuteState[1]!.inflation < 1
  return inflating || altitudeAglM - trigger <= -verticalSpeedMs * leadS
}

function stateAtAlarmBoundary(state: VehicleState, alarmLeadS?: number): VehicleState {
  // 仅校正截停帧展示的时间，保留积分和遥测中的原始时间。
  return alarmLeadS !== undefined && state.t !== alarmLeadS && Math.abs(state.t - alarmLeadS) <= 1e-9
    ? { ...state, t: alarmLeadS } : state
}

function boosterRenderInput(snapshot: BoosterSnapshot, coupled: boolean, alarmLeadS?: number): MultiBoosterRenderInput {
  const { derived, worldEnuPosition, worldEnuVelocity, worldEnuFrame, renderInterpolation } = snapshot
  const state = stateAtAlarmBoundary(snapshot.state, alarmLeadS)
  const actuator = countdown.applyToActuator(snapshot.actuator, state.t)
  let previous = renderInterpolation
  if (previous) {
    const pose = boosterWorldPose(previous.state, snapshot.id, coupled)
    previous = { ...previous, derived: { ...previous.derived, enuPosition: pose.worldEnuPosition,
      enuVelocity: pose.worldEnuVelocity, localEnuFrame: pose.worldEnuFrame, targetEnuFrame: pose.worldEnuFrame } }
  }
  const touchdownTimeS = coupled ? null : snapshot.telemetry.events().find(event => event.phase === 'TOUCHDOWN')?.t ?? null
  return { state, derived, touchdownTimeS, worldEnuPosition, worldEnuVelocity, worldEnuFrame, previous,
    actuator: actuator.enginesFiring > 9 ? { ...actuator, enginesFiring: 9 } : actuator }
}

function frame(nowMs: number): void {
  const frameDt = lastFrameMs === null ? 0 : (nowMs - lastFrameMs) / 1000
  cameraInput.update(Math.min(frameDt, 0.1))
  const wallDt = lastFrameMs === null ? 0 : frameDt
  lastFrameMs = nowMs

  requestAnimationFrame(frame)
  frameTimes.push(nowMs)
  lastFpsUpdateMs ??= nowMs
  if (nowMs - lastFpsUpdateMs >= FPS_WINDOW_MS) {
    const firstRecent = frameTimes.findIndex(time => time >= nowMs - FPS_WINDOW_MS)
    frameTimes.splice(0, firstRecent)
    const fps = frameTimes.length > 1 ? (frameTimes.length - 1) * 1000 / (nowMs - frameTimes[0]) : 1 / wallDt
    currentFps = Math.round(fps)
    if (renderer) ui.setFps(currentFps)
    lastFpsUpdateMs = nowMs
  }
  if (changingDomain) return
  if (lunar) { lunar.frame(wallDt, currentFps); return }
  if (asteroid) { asteroid.frame(wallDt, currentFps); return }
  if (!renderer) return

  let countdownRemainingS: number | undefined
  let alarmLeadS: number | undefined
  const countdownPaused = countdown.status === 'paused'
  if (view === 'SIMULATION') {
    const countingDown = countdown.status === 'running' || countdownPaused
    const timeS = alarmTimeS()
    let terminalPhase = false
    let momentaryHold = false
    if (autoWarp.enabled) {
      const companion = simulation.companion
      if (companion) {
        const maxRate = autoWarp.snapshot.config.maxRate ?? TIME_SCALES.at(-1)!
        momentaryHold = observeSuborbital(companion, simulation.state.phase, autoWarp.leadInSeconds + TIMING.maxFrameTime * maxRate)
      } else if (isMultiVehicleSimulation(simulation) && !simulation.coupled) {
        const active = Object.values(simulation.boosters).filter(booster => booster.stopReason === null
          && (booster.id !== 'core' || simulation.config.heavyCoreMode !== 'EXPENDABLE'))
        terminalPhase = active.length > 0 && active.every(booster => TERMINAL_PHASES.includes(booster.state.phase))
        momentaryHold = !terminalPhase && active.some(booster => booster.id !== 'core' && TERMINAL_PHASES.includes(booster.state.phase))
      } else {
        terminalPhase = TERMINAL_PHASES.includes(simulation.state.phase)
      }
    }
    const warpRate = autoWarp.tick({ timeS, wallDt, alarms: alarmClock.alarms, paused: simulation.paused,
      countingDown, finished: simulation.stopReason !== null, terminalPhase, momentaryHold,
      liftoffGraceSeconds: simulation.config.vehicle === 'STARSHIP' ? 0 : 12 })
    const rate = autoWarp.enabled && countingDown ? 1 : warpRate
    if (rate !== null && rate !== simulation.config.timeScale) simulation.updateConfig({ timeScale: rate })
    if (countdown.status === 'running') {
      countdown.update(Math.min(wallDt, TIMING.maxFrameTime), simulation.config.timeScale)
      countdownRemainingS = countdown.remainingS
      if (countdownRemainingS === 0) simulation.setPaused(false)
    } else if (countdownPaused) {
      countdownRemainingS = countdown.remainingS
    } else if (!simulation.paused && simulation.stopReason === null) {
      const leadSeconds = autoWarp.enabled ? autoWarp.leadInSeconds : 2
      const alarm = advanceToAlarm(alarmClock, simulation, {
        timeS, wallDt: Math.min(wallDt, TIMING.maxFrameTime), physicsDt: TIMING.physicsDt,
        allowRealTime: autoWarp.enabled, leadSeconds,
      })
      if (alarm) {
        alarmLeadS = alarm.timeS - leadSeconds
        const watchRate = autoWarp.enabled ? autoWarp.onAlarmTriggered(alarm, alarmTimeS()) : 1
        if (simulation.config.timeScale !== watchRate) simulation.updateConfig({ timeScale: watchRate })
        alarmToast = { text: alarmReachedText(alarm, watchRate, autoWarp.enabled), expiresMs: nowMs + 3000 }
      }
      if (autoWarp.enabled && simulation.stopReason !== null) autoWarp.reset()
    }
    if (isMultiVehicleSimulation(simulation)) {
      const origin = simulation.worldOriginSite
      for (const id of ['core', 'sideLeft', 'sideRight'] as const) {
        if (simulation.coupled && id !== 'core') continue
        const path = simulation.predictedPathEnu(id)
        if (path === boosterPredictions.get(id)) continue
        const source = simulation.boosters[id].targetSite
        renderer.setPredictedPathFor(id, path.map(p => eciToEnu(enuToEci(p, source, 0), origin, 0)))
        boosterPredictions.set(id, path)
      }
    } else {
      const predictedPath = simulation.predictedPathEnu()
      if (predictedPath !== lastPredictedPath) {
        renderer.setPredictedPath(predictedPath)
        lastPredictedPath = predictedPath
      }
    }
    const impactError = simulation.command.debug.impactPointError
    renderer.setImpactError(Number.isFinite(impactError) ? impactError : null)
  }

  const { derived, actuator, command, telemetry, outcome, stopReason, paused, config: activeConfig } = simulation
  const state = stateAtAlarmBoundary(simulation.state, alarmLeadS)
  const renderedActuator = countdown.applyToActuator(actuator, state.t)
  let multiInputs: Record<BoosterId, MultiBoosterRenderInput> | undefined
  let multiBooster: UiSnapshot['multiBooster']
  let companionView: UiSnapshot['companion']
  if (view === 'SIMULATION' && isMultiVehicleSimulation(simulation)) {
    const { boosters, coupled, focusTarget } = simulation
    const separationTimeS = coupled ? null : boosters.sideLeft.telemetry.events().find(event => event.phase === 'SEPARATION')?.t ?? null
    multiInputs = {
      core: boosterRenderInput(boosters.core, coupled, alarmLeadS),
      sideLeft: boosterRenderInput(boosters.sideLeft, coupled, alarmLeadS),
      sideRight: boosterRenderInput(boosters.sideRight, coupled, alarmLeadS),
    }
    renderer.renderMulti(multiInputs, coupled, focusTarget, countdownRemainingS, wallDt, separationTimeS)
    const boosterStatus = (id: BoosterId) => {
      const { state, derived, actuator, touchdownTimeS } = multiInputs![id]
      return { phase: state.phase, altitudeM: derived.altitude, speedMs: derived.groundSpeed,
        propRemainingKg: state.mProp, enginesFiring: actuator.enginesFiring, throttleActual: actuator.throttleActual,
        outcome: boosters[id].outcome, touchdownTimeS: touchdownTimeS ?? null }
    }
    multiBooster = { coupled, focusTarget, multiOutcome: simulation.multiOutcome,
      sideMode: activeConfig.heavySideMode, coreMode: activeConfig.heavyCoreMode,
      boosters: { sideLeft: boosterStatus('sideLeft'), core: boosterStatus('core'), sideRight: boosterStatus('sideRight') },
      viewportSlots: renderer.getActiveViewportSlots(), triSplitLayout: renderer.getTriSplitLayout(),
      triSplitSupported: renderer.isTriSplitSupported() }
  } else {
    const companion = view === 'SIMULATION' ? simulation.companion : null
    const { cameraFocus, boosterTouchdownTimeS } = simulation
    renderer.render(state, derived, renderedActuator, countdownRemainingS, simulation.netCatchMechanism, wallDt,
      simulation.renderInterpolation, companion ? { companion, cameraFocus, boosterTouchdownTimeS } : undefined)
    if (companion) {
      const viewportSlots = renderer.getActiveViewportSlots()
      companionView = { capsule: companion,
        focusTarget: viewportSlots.find(slot => slot.role === 'main')?.companionTarget ?? cameraFocus,
        viewportSlots }
    }
  }
  const mechanism = simulation.catchMechanism
  if (mechanism) renderer.setCatchMechanism(mechanism)
  if (view === 'SIMULATION') {
    const displayedActuator = countdownRemainingS === undefined ? actuator : renderedActuator
    const pressure = atmosphereAt(derived.altitude, activeConfig.atmosphereDensityScale).pressure
    const { enginesFiring, throttleActual, rcsFiring } = renderedActuator
    const { dynamicPressure, mach } = derived
    const expendableCore = multiBooster?.coreMode === 'EXPENDABLE'
    let newOutcome = outcomeFeedbackTriggered ? null : outcome
    if (expendableCore && !outcomeFeedbackTriggered) {
      const results = multiBooster?.multiOutcome
      newOutcome = null
      if (results) {
        const sides = [results.sideLeft, results.sideRight]
        newOutcome = sides.find(side => side.verdict === 'CRASH' || side.verdict === 'TIPPED_OVER')
          ?? sides.find(side => side.verdict !== 'SUCCESS' && side.verdict !== 'HARD_LANDING')
          ?? sides.find(side => side.verdict === 'HARD_LANDING') ?? results.sideLeft
      }
    }
    const audioAllowed = !document.hidden && !countdownPaused
    let playSonicBoom = false
    if (!multiInputs && !paused && stopReason === null && countdownRemainingS === undefined) {
      if (!sonicBoomTriggered && derived.verticalSpeed < -20 && derived.altitude < 12_000 && prevMach >= 1.05 && mach < 1) {
        sonicBoomTriggered = true
        playSonicBoom = audioAllowed && activeConfig.timeScale <= 2
      }
      prevMach = mach
    }

    // 停机后的仿真快照会冻结，最后一帧活动交给音频淡出。
    const terminalActivity = !finalAudioFramePlayed && stopReason !== 'NUMERICAL'
      && (enginesFiring > 0 || rcsFiring || (dynamicPressure > 0 && mach > 0))
    const audioPlaying = audioAllowed
      && (countdown.status === 'running' || (!paused && (stopReason === null || terminalActivity)))
    const impactSource = multiBooster?.focusTarget === 'twin' ? 'sideLeft' : multiBooster?.focusTarget
    const listener = (!multiInputs && audioPlaying) || (audioAllowed && newOutcome) || playSonicBoom
      ? renderer.getAudioListenerPose(impactSource) : null
    if (multiInputs && isMultiVehicleSimulation(simulation)) {
      const sources: RocketAudioFrame[] = []
      for (const id of ['core', 'sideLeft', 'sideRight'] as const) {
        const input = multiInputs[id]
        const crossed = !(expendableCore && id === 'core') && boosterBooms.sample(id, input.state.t, input.derived)
        if (!audioPlaying) continue
        const pose = renderer.getAudioListenerPose(id)
        if (!pose) continue
        if (crossed && !paused && countdownRemainingS === undefined && activeConfig.timeScale <= 2) {
          rocketAudio.triggerSonicBoom(V.distance(pose.cameraPosition, pose.nozzlePosition))
        }
        const active = simulation.boosters[id].stopReason === null
        sources.push({
          listener: pose, vehicle: activeConfig.vehicle,
          ambientPressurePa: atmosphereAt(input.derived.altitude, activeConfig.atmosphereDensityScale).pressure,
          enginesFiring: active ? input.actuator.enginesFiring : 0, totalEngines: 9, throttle: input.actuator.throttleActual,
          dynamicPressurePa: active ? input.derived.dynamicPressure : 0, mach: input.derived.mach,
          rcsFiring: active && input.actuator.rcsFiring, timeScale: activeConfig.timeScale,
        })
      }
      const [first, ...others] = sources
      if (first) rocketAudio.update(first, others)
      else rocketAudio.silence()
      if (stopReason !== null) finalAudioFramePlayed = true
    } else if (audioPlaying && listener) {
      rocketAudio.update({
        listener, vehicle: activeConfig.vehicle, ambientPressurePa: pressure, enginesFiring,
        totalEngines: vehicleSpec(activeConfig.vehicle).engineUsage.ascent, throttle: throttleActual,
        dynamicPressurePa: dynamicPressure, mach, rcsFiring, timeScale: activeConfig.timeScale,
      })
      if (stopReason !== null) finalAudioFramePlayed = true
    } else {
      rocketAudio.silence()
    }

    if (newOutcome || playSonicBoom) {
      const distanceM = listener ? V.distance(listener.cameraPosition, listener.nozzlePosition) : 120
      if (newOutcome) {
        outcomeFeedbackTriggered = true
        switch (newOutcome.verdict) {
          case 'EXPENDED':
            break
          case 'CRASH':
          case 'TIPPED_OVER':
          case 'TOWER_STRIKE': {
            const seaRecovery = activeConfig.recoveryMode === 'NET_CATCH'
              || (activeConfig.recoveryMode === 'ASDS' && activeConfig.vehicle !== 'zhuque3')
            renderer.triggerImpact(seaRecovery && newOutcome.targetMiss > 45 ? 'splash' : 'explosion', 1)
            if (audioAllowed) rocketAudio.triggerImpact('explosion', distanceM)
            break
          }
          case 'HARD_LANDING':
          case 'HARD_CATCH':
            renderer.triggerImpact('hard', 0.55)
            if (audioAllowed) rocketAudio.triggerImpact('hard', distanceM)
            break
          case 'SUCCESS':
          case 'CAUGHT':
            if (audioAllowed) rocketAudio.triggerImpact(newOutcome.verdict === 'CAUGHT' ? 'catch' : 'touchdown', distanceM)
            break
        }
      }
      if (playSonicBoom) rocketAudio.triggerSonicBoom(distanceM)
    }
    const thrustN = computeThrust(state, displayedActuator, activeConfig, pressure).magnitude
    if (alarmToast && nowMs >= alarmToast.expiresMs) alarmToast = undefined
    ui.update({
      state, derived, command, telemetry, outcome, stopReason, paused, countdownRemainingS, countdownPaused,
      actuator: displayedActuator, config: activeConfig, thrustN, initialFuel, multiBooster, companion: companionView,
      alarms: alarmClock.alarms, missionTimeS: alarmTimeS(), alarmToast: alarmToast?.text, autoWarp: autoWarp.snapshot,
    })
  }

}

void boot()
