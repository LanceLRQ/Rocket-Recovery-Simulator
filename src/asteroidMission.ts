/** 深空装配点只在切入小行星域后加载，场景、HUD 与批次任务共用一次生命周期。 */
import { matchKeyboard, usesNativeActivation, type KeybindingStore } from '@/app/keybindings'
import { ASTEROID_PLAYBACK_SPEEDS, playbackSpeedShortcut, STEP_SECONDS } from '@/ui/playback'
import { getHo3RehearsalFrames } from '@/core/asteroid/ho3Rehearsal'
import { HO3_REHEARSAL_PHASES } from '@/core/asteroid/ho3RehearsalData'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import type { BilingualText } from '@/i18n'
import type { AsteroidSceneController } from '@/render/asteroid'
import { advanceToAlarm, AlarmClock, type AlarmPreset } from '@/sim/alarmClock'
import { AutoWarp } from '@/sim/autoWarp'
import { ASTEROID_PHYSICS_DT, createAsteroidSimulation, type AsteroidFlightSession } from '@/sim/asteroidSimulation'
import { createAsteroidReplay } from '@/sim/asteroidReplay'
import { createAsteroidHud } from '@/ui/asteroidHud'
import { alarmReachedText, MANUAL_WARP_EXIT_TOAST } from '@/ui/autoWarpControls'
import { createAsteroidMonteCarloPanel } from '@/ui/asteroidMonteCarloPanel'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'

export { defaultAsteroidSimConfig }

const ASTEROID_ALARM_PRESETS: Record<AsteroidProfileId, readonly AlarmPreset[]> = {
  TW2_SAMPLING: [
    { timeS: 50, label: '随动垂降', labelEn: 'Co-rotating descent', holdScale: 0.8 },
    { timeS: 335.36, label: '接触采样', labelEn: 'Contact sampling', holdScale: 1.5 },
    { timeS: 354.32, label: '复飞', labelEn: 'Ascent recovery', holdScale: 0.8 },
    { timeS: 503.42, label: '完成', labelEn: 'Complete', terminalHold: true },
  ],
  TW2_REHEARSAL_300M: [
    { timeS: 40, label: '下降至 100 m', labelEn: 'Descend to 100 m', holdScale: 0.6 },
    { timeS: 2013.5, label: '100 m 悬停', labelEn: '100 m hover', holdScale: 0.6 },
    { timeS: 2053.5, label: '逼近 34 m', labelEn: 'Approach 34 m', holdScale: 0.6 },
    { timeS: 3613.72, label: '悬停对准', labelEn: 'Hover alignment', holdScale: 0.6 },
    { timeS: 3793.72, label: '随动垂降', labelEn: 'Co-rotating descent', holdScale: 1.3 },
    { timeS: 4050.78, label: '复飞', labelEn: 'Ascent recovery', holdScale: 1 },
    { timeS: 4453.54, label: '完成', labelEn: 'Complete', terminalHold: true },
  ],
  TW2_REHEARSAL_REPLAY: HO3_REHEARSAL_PHASES.slice(1).map(({ t0, labelZh, labelEn, phase }) => ({
    timeS: t0,
    label: labelZh,
    labelEn,
    ...(phase === 'COMPLETE'
      ? { terminalHold: true }
      : phase === 'DESCENT_100M' || phase === 'HOVER_100M' || phase === 'APPROACH_34M' || phase === 'HOVER_ALIGN'
        ? { holdScale: 0.6 }
        : { holdScale: 1 }),
  })),
}

function createSession(config: AsteroidSimConfig) {
  return config.profile === 'TW2_REHEARSAL_REPLAY' ? createAsteroidReplay(config) : createAsteroidSimulation(config)
}

function defaultMaxRate(profile: AsteroidProfileId): number | null {
  return profile === 'TW2_SAMPLING' ? 4 : null
}

export function createAsteroidMission(
  viewport: HTMLElement, scene: AsteroidSceneController, initialConfig: AsteroidSimConfig,
  onHome: () => void, onFlight: () => void, onToggleQuality: () => void,
  onDisclaimer: (trigger: HTMLElement) => void, bindings: KeybindingStore,
  autoWarp = new AutoWarp(ASTEROID_PLAYBACK_SPEEDS[initialConfig.profile], { enabled: true, maxRate: defaultMaxRate(initialConfig.profile) }),
) {
  let flying = false
  let fps = 0
  let sim: AsteroidFlightSession | ReturnType<typeof createAsteroidReplay> = createSession(initialConfig)
  const alarmClock = new AlarmClock()
  let alarmProfile: AsteroidProfileId = initialConfig.profile
  alarmClock.presetAlarms(ASTEROID_ALARM_PRESETS[alarmProfile])
  let alarmToast: { text: BilingualText; expiresMs: number } | undefined
  const modal = createAsteroidMonteCarloPanel(config => start(config, false))
  const navFilter = (mono: boolean, defocus: boolean) => {
    viewport.classList.toggle('viewport--nav-mono', mono)
    viewport.classList.toggle('viewport--nav-defocus', defocus)
  }
  const hud = createAsteroidHud({
    onHome, onToggleQuality, onDisclaimer,
    onTogglePause() { sim.setPaused(!sim.paused); refreshHud() },
    onStep() { sim.setPaused(true); sim.stepBy(STEP_SECONDS); refreshHud() },
    onRestart() { start(sim.config, true) },
    onRewind(seconds) {
      const result = sim.rewindTo(seconds)
      if (result.rewound) {
        alarmClock.resetTriggeredAfter(result.t)
        autoWarp.reset()
        updateAutoWarp()
        alarmToast = undefined
        scene.rewindTo(result.t)
        refreshHud()
      }
    },
    onSeek(seconds) {
      if (!('seekTo' in sim)) return
      sim.setPaused(true)
      const target = sim.seekTo(seconds)
      alarmClock.seekTo(target)
      autoWarp.reset()
      updateAutoWarp()
      alarmToast = undefined
      refreshHud()
    },
    onConfigChange(patch) {
      if (patch.timeScale !== undefined && autoWarp.enabled) {
        autoWarp.disable()
        alarmToast = { text: MANUAL_WARP_EXIT_TOAST, expiresMs: performance.now() + 3500 }
      }
      sim.updateConfig(patch)
      refreshHud()
    },
    autoWarp: {
      onToggle() {
        autoWarp.setEnabled(!autoWarp.enabled)
        updateAutoWarp()
        alarmToast = undefined
        refreshHud()
      },
      onConfigChange(patch) { autoWarp.updateConfig(patch); refreshHud() },
      onSkipObservation() {
        autoWarp.skipObservation()
        alarmToast = undefined
        refreshHud()
      },
    },
    onResetView: () => scene.resetView(),
    onCameraChange: mode => scene.setCameraMode(mode),
    onTrajectoryFrame: frame => scene.setTrajectoryFrame(frame),
    onTrajectoryVisible: visible => scene.setTrajectoryVisible(visible),
    onGuidesVisible: visible => scene.setGuidesVisible(visible),
    onGuideVisibility: guides => scene.setGuideVisibility(guides),
    onNavFilter: navFilter,
    onMonteCarlo() { if (sim.config.profile !== 'TW2_REHEARSAL_REPLAY') modal.open(sim.config) },
    alarms: {
      add(timeS, label) {
        if (label) alarmClock.addAlarm(timeS, label)
        else alarmClock.addAlarm(timeS, '自定义节点', 'Custom Alarm')
        refreshHud()
      },
      toggle(id) { alarmClock.toggleAlarm(id); refreshHud() },
      remove(id) { alarmClock.removeAlarm(id); refreshHud() },
      restore() { alarmClock.presetAlarms(ASTEROID_ALARM_PRESETS[sim.config.profile]); refreshHud() },
    },
  }, bindings, viewport)
  hud.setFlightVisible(false)
  viewport.parentElement!.append(hud.element, modal.element)

  function refreshHud() {
    hud.update(sim, fps, scene.getNavCameraHudTelemetry(sim.state, sim.derived), 'seekTo' in sim ? sim.rehearsal : undefined,
      alarmClock.alarms, alarmToast?.text, autoWarp.snapshot)
  }

  function updateAutoWarp(wallDt = 0) {
    const rate = autoWarp.tick({ timeS: sim.state.t, wallDt, alarms: alarmClock.alarms, paused: sim.paused,
      finished: !!sim.outcome, terminalPhase: sim.state.phase === 'COMPLETE', liftoffGraceSeconds: 0 })
    if (rate !== null && rate !== sim.config.timeScale) sim.updateConfig({ timeScale: rate })
  }

  function start(config: AsteroidSimConfig, playing: boolean) {
    modal.dismiss()
    hud.clearTransient()
    if (config.profile !== alarmProfile) {
      alarmProfile = config.profile
      alarmClock.presetAlarms(ASTEROID_ALARM_PRESETS[alarmProfile])
    } else {
      alarmClock.resetTriggered()
    }
    autoWarp.reset(ASTEROID_PLAYBACK_SPEEDS[config.profile], defaultMaxRate(config.profile))
    alarmToast = undefined
    const replay = config.profile === 'TW2_REHEARSAL_REPLAY'
    if (replay === ('seekTo' in sim)) sim.reset(config)
    else sim = createSession(config)
    sim.setPaused(!playing)
    scene.reset()
    if (replay) {
      const frames = getHo3RehearsalFrames()
      scene.setReplayPath(frames.map(frame => frame.probeInertial), frames.map(frame => frame.probeBody))
    }
    flying = true
    hud.setFlightVisible(true)
    onFlight()
    hud.selectCamera(0)
    refreshHud()
  }

  function keyDown(event: KeyboardEvent) {
    if (!flying || event.defaultPrevented || event.repeat || event.isComposing || viewport.closest('[inert]')) return
    const dialog = document.querySelector('dialog[open]')
    const action = matchKeyboard(event, bindings.current.keyboard)
    if (event.key === 'Escape') {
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
    if (dialog && !(action === 'toggleDecisionLog' && dialog.classList.contains('tw2-decision-modal'))) return
    const command = action ?? playbackSpeedShortcut(event)
    if (command && hud.handleShortcut(command)) event.preventDefault()
  }
  function resetView(event: MouseEvent) {
    if (flying && event.target instanceof HTMLCanvasElement) scene.resetView()
  }
  window.addEventListener('keydown', keyDown)
  viewport.addEventListener('dblclick', resetView)

  return {
    scene, start, defaults: defaultAsteroidSimConfig,
    get config() { return sim.config },
    home() {
      modal.dismiss()
      hud.clearTransient()
      alarmToast = undefined
      autoWarp.reset()
      flying = false
      sim.setPaused(true)
      hud.setFlightVisible(false)
      navFilter(false, false)
    },
    openBatch(config: AsteroidSimConfig) { if (config.profile !== 'TW2_REHEARSAL_REPLAY') modal.open(config) },
    frame(dt: number, frameRate: number) {
      if (!flying) { scene.renderShowcase(dt); return }
      fps = frameRate
      const nowMs = performance.now()
      if (alarmToast && nowMs >= alarmToast.expiresMs) alarmToast = undefined
      const timeS = sim.state.t
      const wallDt = Math.min(0.1, dt)
      updateAutoWarp(wallDt)
      if (!sim.paused && !sim.outcome) {
        const alarm = advanceToAlarm(alarmClock, sim, {
          timeS, wallDt, physicsDt: ASTEROID_PHYSICS_DT,
          allowRealTime: autoWarp.enabled, leadSeconds: autoWarp.enabled ? autoWarp.leadInSeconds : 2,
        })
        if (alarm) {
          const watchRate = autoWarp.enabled ? autoWarp.onAlarmTriggered(alarm, sim.state.t) : 1
          if (sim.config.timeScale !== watchRate) sim.updateConfig({ timeScale: watchRate })
          alarmToast = { text: alarmReachedText(alarm, watchRate, autoWarp.enabled), expiresMs: nowMs + 3500 }
        }
        if (autoWarp.enabled && sim.outcome) autoWarp.reset()
      }
      const replay = 'seekTo' in sim ? sim.rehearsal : undefined
      scene.render(sim.state, sim.derived, sim.actuator, dt, replay?.passedFrameCount)
      refreshHud()
      const modelView = hud.modelViewCanvas
      if (modelView) scene.renderModelView(modelView, { frame: replay?.frame, state: sim.state, useReconstructedPose: !!replay })
      const tumble = hud.tumbleView
      if (tumble) scene.renderTumbleInset(tumble.canvas, sim.state.asteroidQ, tumble.angles)
    },
    dispose() {
      window.removeEventListener('keydown', keyDown)
      viewport.removeEventListener('dblclick', resetView)
      modal.dispose()
      hud.dispose()
      navFilter(false, false)
      scene.dispose()
    },
  }
}
