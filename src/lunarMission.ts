import { matchKeyboard, usesNativeActivation, type KeybindingStore } from '@/app/keybindings'
import { TIMING } from '@/core/constants'
import { Q } from '@/core/math'
import { isOrbitalLunarProfile, type LunarSimConfig } from '@/core/lunar/types'
import type { LunarSceneController } from '@/render/lunar'
import { advanceToAlarm, AlarmClock } from '@/sim/alarmClock'
import { AutoWarp } from '@/sim/autoWarp'
import { createLunarSimulation, LUNAR_PHYSICS_DT } from '@/sim/lunarSimulation'
import { lunarAlarms, LUNAR_RATES, LUNAR_START_HOLD_S } from '@/sim/lunarWarp'
import { alarmReachedText, MANUAL_WARP_EXIT_TOAST, type AutoWarpCallbacks } from '@/ui/autoWarpControls'
import { playbackSpeedShortcut, STEP_SECONDS } from '@/ui/playback'
import { createLunarHud } from '@/ui/lunarHud'
import { createLunarMonteCarloPanel } from '@/ui/lunarMonteCarloPanel'
import { createLunarObstacleEditor } from '@/ui/lunarObstacleEditor'
import { defaultLunarSimConfig } from '@/vehicle/change4'

export { defaultLunarSimConfig }

export function createLunarMission(
  viewport: HTMLElement, scene: LunarSceneController, initial: LunarSimConfig,
  onHome: () => void, onFlight: () => void, onConfigApplied: (config: LunarSimConfig) => void,
  onToggleQuality: () => void, onDisclaimer: (trigger: HTMLElement) => void, bindings: KeybindingStore,
) {
  let simulation = createLunarSimulation(initial)
  const clock = new AlarmClock()
  const warp = new AutoWarp(LUNAR_RATES[initial.profile], {}, {
    leadInSeconds: 1, rampStepWallSeconds: 0.15, brakeStepWallSeconds: 0.15,
    minCruiseGapSeconds: 10, minCruiseWallSeconds: 0.5,
  })
  const playback = {
    get config() { return simulation },
    get accumulatedTimeS() { return simulation.accumulatedTimeS },
    advance(seconds: number) { return simulation.advance(seconds) },
  }
  // 面板的观察倍速用于后续节点，开场保护期间始终以 1× 计时。
  let pendingWatchRate: number | undefined
  function finishOpening() {
    if (pendingWatchRate === undefined) return
    warp.updateConfig({ watchRate: pendingWatchRate })
    pendingWatchRate = undefined
  }
  const autoWarp: AutoWarpCallbacks = {
    onToggle() {
      alert = undefined
      warp.setEnabled(!warp.enabled)
      if (warp.enabled && simulation.state.t === 0) syncAlarms()
      if (warp.enabled) simulation.setTimeScale(warp.snapshot.config.watchRate)
      draw(true)
    },
    onConfigChange(patch) {
      if (pendingWatchRate !== undefined && patch.watchRate !== undefined) {
        pendingWatchRate = patch.watchRate
        warp.updateConfig({ ...patch, watchRate: 1 })
      } else warp.updateConfig(patch)
      draw(true)
    },
    onSkipObservation() { warp.skipObservation(); finishOpening(); alert = undefined; draw(true) },
  }
  function tickWarp(wallDt: number) {
    const timeS = simulation.state.t
    if (timeS >= LUNAR_START_HOLD_S) finishOpening()
    return warp.tick({ timeS, wallDt, alarms: clock.alarms, liftoffGraceSeconds: LUNAR_START_HOLD_S })
  }
  function syncAlarms() {
    const { t } = simulation.state
    if (t < LUNAR_START_HOLD_S) {
      pendingWatchRate ??= warp.snapshot.config.watchRate
      warp.updateConfig({ watchRate: 1 })
    }
    if (t > 0) return clock.seekTo(t)
    // seekTo 会跳过目标节点。零秒先触发一次，再以零耗时刷新倒计时和下一节点。
    clock.resetTriggered()
    const start = clock.checkAlarmTrigger(0, 0, 1, 0, true)
    if (start && warp.enabled) warp.onAlarmTriggered(start, 0)
    tickWarp(0)
  }
  let flying = false
  let fps = 0
  let lastHudTime = -1
  let alert: { expiresMs: number; text: ReturnType<typeof alarmReachedText> } | undefined
  const batch = createLunarMonteCarloPanel(config => { onConfigApplied(config); start(config, false) })
  const editor = createLunarObstacleEditor(customObstacles => {
    const next = { ...simulation.config, timeScale: simulation.timeScale, customObstacles }
    onConfigApplied(next)
    start(next, true)
  })
  const hud = createLunarHud({
    onHome, onToggleQuality, onDisclaimer,
    onResetView: () => scene.resetView(),
    onTrajectoryVisible: visible => scene.setTrajectoryVisible(visible),
    onHdaOverlayVisible: visible => scene.setHdaOverlayVisible(visible),
    onCameraChange: mode => scene.setCameraMode(mode),
    onTogglePause() { simulation.setPaused(!simulation.paused); draw(true) },
    onStep() {
      simulation.setPaused(true)
      simulation.stepBy(STEP_SECONDS)
      clock.seekTo(simulation.state.t)
      draw(true)
    },
    onSpeed(rate) {
      if (warp.enabled) {
        warp.disable()
        alert = { text: MANUAL_WARP_EXIT_TOAST, expiresMs: performance.now() + 3500 }
      }
      simulation.setTimeScale(rate)
      draw(true)
    },
    autoWarp,
    alarms: {
      add(timeS, label) { clock.addAlarm(timeS, label || 'T+' + timeS); draw(true) },
      remove(id) { clock.removeAlarm(id); draw(true) },
      toggle(id) { clock.toggleAlarm(id); draw(true) },
      restore() {
        clock.presetAlarms(lunarAlarms(simulation.estimatedSchedule))
        syncAlarms()
        draw(true)
      },
    },
    onRewind(t) {
      alert = undefined
      simulation.rewindTo(t)
      warp.reset()
      syncAlarms()
      if (warp.enabled) simulation.setTimeScale(warp.snapshot.config.watchRate)
      scene.reset()
      draw(true)
    },
    onRestart(config) {
      if (config) onConfigApplied(config)
      start(config ?? { ...simulation.config, timeScale: simulation.timeScale }, true)
    },
    onObstacleEditor(trigger) { simulation.setPaused(true); draw(true); editor.open(simulation.config, trigger) },
    onMonteCarlo(trigger) { simulation.setPaused(true); draw(true); batch.open(simulation.config, trigger) },
  }, bindings, viewport)
  hud.setFlightVisible(false)
  viewport.parentElement!.append(hud.element, batch.element, editor.element)
  scene.setTerrain(simulation.terrain)

  function draw(force = false) {
    const frame = simulation.frame
    if (flying) {
      scene.render(frame, simulation.telemetry)
      if (force || frame.t - lastHudTime >= 0.095 || simulation.outcome && frame.t !== lastHudTime) {
        const snapshot = warp.snapshot
        const display = pendingWatchRate === undefined || pendingWatchRate === snapshot.config.watchRate ? snapshot
          : { ...snapshot, config: { ...snapshot.config, watchRate: pendingWatchRate } }
        hud.update(simulation, frame, fps, display, clock.alarms, alert?.text)
        lastHudTime = frame.t
      }
    } else {
      const x = -3, y = 5, height = 1.28
      scene.render({ ...frame, position: { x, y, z: simulation.terrain.heightAt(x, y) + height },
        ...(isOrbitalLunarProfile(frame.profile) ? { profile: undefined, referenceOrbits: undefined, attitude: Q.identity(), sphericalAltitudeM: height,
          opticalScan: undefined, opticalScanStartedAt: undefined, coarseHazardMap: undefined, coarseTarget: undefined } : {}),
        altitudeM: height, mainThrottle: 0, gammaCutoff: undefined, scan: undefined, scanStartedAt: undefined, hazardMap: undefined,
        target: undefined, plannedPath: [], plannedPathBreaks: undefined, legCompression: [0, 0, 0, 0], rcsThrottle: { x: 0, y: 0, z: 0 } })
    }
  }

  function prepare(config: LunarSimConfig) {
    alert = undefined
    const sameRun = flying && config.profile === simulation.config.profile &&
      config.initialPropellantKg === simulation.config.initialPropellantKg
    simulation = createLunarSimulation(config)
    warp.reset(LUNAR_RATES[config.profile])
    if (!sameRun) {
      warp.setEnabled(isOrbitalLunarProfile(config.profile))
      clock.presetAlarms(lunarAlarms(simulation.estimatedSchedule))
    }
    syncAlarms()
    if (warp.enabled) simulation.setTimeScale(warp.snapshot.config.watchRate)
    scene.setTerrain(simulation.terrain)
    scene.reset()
  }

  function start(config: LunarSimConfig, playing: boolean) {
    batch.dismiss()
    editor.dismiss()
    hud.clearTransient()
    prepare(config)
    flying = true
    hud.setFlightVisible(true)
    hud.selectCamera(0)
    simulation.setPaused(!playing)
    onFlight()
    draw(true)
  }

  function home() {
    editor.dismiss()
    batch.dismiss()
    simulation.setPaused(true)
    flying = false
    alert = undefined
    warp.reset()
    hud.clearTransient()
    hud.setFlightVisible(false)
    scene.setCameraMode('ORBIT')
    scene.reset()
    draw(true)
  }

  function keyDown(event: KeyboardEvent) {
    if (!flying || event.defaultPrevented || event.repeat || event.isComposing || viewport.closest('[inert]')) return
    const dialog = document.querySelector('dialog[open]')
    const action = matchKeyboard(event, bindings.current.keyboard)
    if (event.key === 'Escape') {
      if (dialog === editor.element) { editor.dismiss(); event.preventDefault(); return }
      if (dialog === batch.element) { batch.dismiss(); event.preventDefault(); return }
      if ((!dialog || hud.element.contains(dialog)) && hud.closeTransient()) event.preventDefault()
      return
    }
    if (usesNativeActivation(event)) return
    const target = event.target
    if (target instanceof Element) {
      const editing = target.closest('input, textarea, select, [contenteditable="true"]')
      const nonText = editing?.matches('input[type="checkbox"], input[type="range"], select')
      if (editing && !(nonText && action === 'toggleCleanView')) return
    }
    if (dialog && !(action === 'toggleDecisionLog' && dialog.classList.contains('lunar-decision-modal'))) return
    const command = action ?? playbackSpeedShortcut(event)
    if (command && hud.handleShortcut(command)) event.preventDefault()
  }
  function resetView(event: MouseEvent) {
    if (flying && event.target instanceof HTMLCanvasElement) scene.resetView()
  }
  window.addEventListener('keydown', keyDown)
  viewport.addEventListener('dblclick', resetView)

  return {
    scene, start, home, prepare,
    defaults: defaultLunarSimConfig,
    openBatch(config: LunarSimConfig) { batch.open(config, document.activeElement instanceof HTMLElement ? document.activeElement : undefined) },
    frame(wallDt: number, currentFps: number) {
      fps = currentFps
      const now = performance.now()
      let refresh = !!alert && now >= alert.expiresMs
      if (refresh) alert = undefined
      if (flying && !simulation.paused && !simulation.outcome) {
        const timeS = simulation.state.t
        const elapsed = Math.min(wallDt, TIMING.maxFrameTime)
        const rate = tickWarp(elapsed)
        if (rate !== null) simulation.setTimeScale(rate)
        const alarm = advanceToAlarm(clock, playback, {
          timeS, wallDt: elapsed, physicsDt: LUNAR_PHYSICS_DT,
          allowRealTime: true, leadSeconds: warp.enabled || simulation.timeScale > 1 ? warp.leadInSeconds : 0,
        })
        if (alarm) {
          const watchRate = warp.enabled ? warp.onAlarmTriggered(alarm, simulation.state.t) : 1
          simulation.setTimeScale(watchRate)
          alert = { text: alarmReachedText(alarm, watchRate, warp.enabled), expiresMs: now + 3500 }
          refresh = true
        }
        if (simulation.outcome) warp.reset()
      }
      draw(refresh)
    },
    dispose() {
      window.removeEventListener('keydown', keyDown)
      viewport.removeEventListener('dblclick', resetView)
      hud.dispose()
      batch.dispose()
      editor.dispose()
      batch.element.remove()
      editor.element.remove()
      scene.dispose()
    },
  }
}
