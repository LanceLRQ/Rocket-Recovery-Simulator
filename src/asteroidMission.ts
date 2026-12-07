/** 深空装配点只在切入小行星域后加载，场景、HUD 与批次任务共用一次生命周期。 */
import { matchKeyboard, type KeybindingStore } from '@/app/keybindings'
import { STEP_SECONDS } from '@/ui/playback'
import { getHo3RehearsalFrames } from '@/core/asteroid/ho3Rehearsal'
import { HO3_REHEARSAL_PHASES } from '@/core/asteroid/ho3RehearsalData'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import type { BilingualText } from '@/i18n'
import type { AsteroidSceneController } from '@/render/asteroid'
import { AlarmClock, type AlarmPreset } from '@/sim/alarmClock'
import { ASTEROID_PHYSICS_DT, createAsteroidSimulation, type AsteroidFlightSession } from '@/sim/asteroidSimulation'
import { createAsteroidReplay } from '@/sim/asteroidReplay'
import { createAsteroidHud } from '@/ui/asteroidHud'
import { createAsteroidMonteCarloPanel } from '@/ui/asteroidMonteCarloPanel'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'

export { defaultAsteroidSimConfig }

const ASTEROID_ALARM_PRESETS: Record<AsteroidProfileId, readonly AlarmPreset[]> = {
  TW2_SAMPLING: [
    { timeS: 50, label: '随动垂降', labelEn: 'Co-rotating descent' },
    { timeS: 335.36, label: '接触采样', labelEn: 'Contact sampling' },
    { timeS: 354.32, label: '复飞', labelEn: 'Ascent recovery' },
    { timeS: 503.42, label: '完成', labelEn: 'Complete' },
  ],
  TW2_REHEARSAL_300M: [
    { timeS: 40, label: '下降至 100 m', labelEn: 'Descend to 100 m' },
    { timeS: 2013.5, label: '100 m 悬停', labelEn: '100 m hover' },
    { timeS: 2053.5, label: '逼近 34 m', labelEn: 'Approach 34 m' },
    { timeS: 3613.72, label: '悬停对准', labelEn: 'Hover alignment' },
    { timeS: 3793.72, label: '随动垂降', labelEn: 'Co-rotating descent' },
    { timeS: 4050.78, label: '复飞', labelEn: 'Ascent recovery' },
    { timeS: 4453.54, label: '完成', labelEn: 'Complete' },
  ],
  TW2_REHEARSAL_REPLAY: HO3_REHEARSAL_PHASES.slice(1).map(({ t0, labelZh, labelEn }) =>
    ({ timeS: t0, label: labelZh, labelEn })),
}

function createSession(config: AsteroidSimConfig) {
  return config.profile === 'TW2_REHEARSAL_REPLAY' ? createAsteroidReplay(config) : createAsteroidSimulation(config)
}

export function createAsteroidMission(
  viewport: HTMLElement, scene: AsteroidSceneController, initialConfig: AsteroidSimConfig,
  onHome: () => void, onFlight: () => void, onToggleQuality: () => void,
  onDisclaimer: (trigger: HTMLElement) => void, bindings: KeybindingStore,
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
        alarmClock.resetTriggeredAfter(result.t, true)
        alarmToast = undefined
        scene.rewindTo(result.t)
        refreshHud()
      }
    },
    onSeek(seconds) {
      if (!('seekTo' in sim)) return
      sim.setPaused(true)
      const target = sim.seekTo(seconds)
      alarmClock.resetTriggeredAfter(target, false)
      alarmToast = undefined
      refreshHud()
    },
    onConfigChange(patch) { sim.updateConfig(patch); refreshHud() },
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
      alarmClock.alarms, alarmToast?.text)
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
    const target = event.target
    if (target instanceof Element) {
      const editing = target.closest('input, textarea, select, [contenteditable="true"]')
      const nonText = editing?.matches('input[type="checkbox"], input[type="range"], select')
      if ((editing && !(nonText && action === 'toggleCleanView')) ||
          (event.key === ' ' && target.closest('button, a, summary, [role="button"]'))) return
    }
    if (dialog && !(action === 'toggleDecisionLog' && dialog.classList.contains('tw2-decision-modal'))) return
    const speed = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      ? event.key === '[' ? 'speedDown' : event.key === ']' ? 'speedUp' : undefined
      : undefined
    const command = action ?? speed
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
      const prevTimeS = sim.state.t
      const rate = sim.config.timeScale
      let advanced = 0
      if (!sim.paused && !sim.outcome && dt > 0) {
        const maxTimeS = prevTimeS + Math.min(0.1, dt) * rate
        const stopAt = alarmClock.nextTriggerStopTime(prevTimeS, maxTimeS, rate)
        if (stopAt !== null) {
          if ('seekTo' in sim) {
            const target = stopAt > prevTimeS ? stopAt : Math.min(maxTimeS, prevTimeS + ASTEROID_PHYSICS_DT)
            advanced = sim.seekTo(target) > prevTimeS ? 1 : 0
          } else {
            advanced = sim.stepBy(Math.max(ASTEROID_PHYSICS_DT, stopAt - prevTimeS))
          }
        } else {
          advanced = sim.advance(dt)
        }
        if (advanced > 0) {
          const alarm = alarmClock.checkAlarmTrigger(prevTimeS, sim.state.t, rate)
          if (alarm) {
            sim.updateConfig({ timeScale: 1 })
            alarmToast = {
              text: [`到达闹钟节点：${alarm.label}（已自动降回 1×）`, `Alarm reached: ${alarm.labelEn ?? alarm.label} (speed returned to 1×)`],
              expiresMs: nowMs + 3500,
            }
          }
        }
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
