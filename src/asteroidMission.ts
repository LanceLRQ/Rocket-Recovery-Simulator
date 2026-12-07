/** 深空装配点只在切入小行星域后加载，场景、HUD 与批次任务共用一次生命周期。 */
import { matchKeyboard, type KeybindingStore } from '@/app/keybindings'
import { STEP_SECONDS } from '@/ui/playback'
import type { AsteroidSimConfig } from '@/core/asteroid/types'
import type { AsteroidSceneController } from '@/render/asteroid'
import type { createAsteroidSimulation } from '@/sim/asteroidSimulation'
import { createAsteroidHud } from '@/ui/asteroidHud'
import { createAsteroidMonteCarloPanel } from '@/ui/asteroidMonteCarloPanel'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'

export { defaultAsteroidSimConfig }

export function createAsteroidMission(
  viewport: HTMLElement, scene: AsteroidSceneController, sim: ReturnType<typeof createAsteroidSimulation>,
  onHome: () => void, onFlight: () => void, onToggleQuality: () => void,
  onDisclaimer: (trigger: HTMLElement) => void, bindings: KeybindingStore,
) {
  let flying = false
  let fps = 0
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
      if (result.rewound) { scene.rewindTo(result.t); refreshHud() }
    },
    onConfigChange(patch) { sim.updateConfig(patch); refreshHud() },
    onResetView: () => scene.resetView(),
    onCameraChange: mode => scene.setCameraMode(mode),
    onTrajectoryFrame: frame => scene.setTrajectoryFrame(frame),
    onTrajectoryVisible: visible => scene.setTrajectoryVisible(visible),
    onGuidesVisible: visible => scene.setGuidesVisible(visible),
    onNavFilter: navFilter,
    onMonteCarlo() { modal.open(sim.config) },
  }, bindings, viewport)
  hud.element.hidden = true
  viewport.parentElement!.append(hud.element, modal.element)

  function refreshHud() {
    hud.update(sim, fps, scene.getNavCameraHudTelemetry(sim.state, sim.derived))
  }

  function start(config: AsteroidSimConfig, playing: boolean) {
    modal.dismiss()
    hud.clearTransient()
    sim.reset(config)
    sim.setPaused(!playing)
    scene.reset()
    flying = true
    hud.element.hidden = false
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
    if (target instanceof Element && (target.closest('input, textarea, select, [contenteditable="true"]') ||
        (event.key === ' ' && target.closest('button, a, summary, [role="button"]')))) return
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
      flying = false
      sim.setPaused(true)
      hud.element.hidden = true
      navFilter(false, false)
    },
    openBatch(config: AsteroidSimConfig) { modal.open(config) },
    frame(dt: number, frameRate: number) {
      if (!flying) { scene.renderShowcase(dt); return }
      fps = frameRate
      sim.advance(dt)
      scene.render(sim.state, sim.derived, sim.actuator, dt)
      refreshHud()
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
