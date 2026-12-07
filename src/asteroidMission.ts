/** 深空装配点只在切入小行星域后加载，场景、HUD 与批次任务共用一次生命周期。 */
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
) {
  let flying = false
  let fps = 0
  const modal = createAsteroidMonteCarloPanel(config => start(config, false))
  const navFilter = (mono: boolean, defocus: boolean) => {
    viewport.classList.toggle('viewport--nav-mono', mono)
    viewport.classList.toggle('viewport--nav-defocus', defocus)
  }
  const hud = createAsteroidHud({
    onHome, onToggleQuality,
    onTogglePause() { sim.setPaused(!sim.paused) },
    onStep() { sim.setPaused(true); sim.stepBy(1) },
    onRestart() { start(sim.config, true) },
    onRewind(seconds) {
      const result = sim.rewindTo(seconds)
      if (result.rewound) scene.rewindTo(result.t)
    },
    onConfigChange: sim.updateConfig,
    onCameraChange: mode => scene.setCameraMode(mode),
    onTrajectoryFrame: frame => scene.setTrajectoryFrame(frame),
    onTrajectoryVisible: visible => scene.setTrajectoryVisible(visible),
    onGuidesVisible: visible => scene.setGuidesVisible(visible),
    onNavFilter: navFilter,
    onMonteCarlo() { modal.open(sim.config) },
  })
  hud.element.hidden = true
  viewport.parentElement!.append(hud.element, modal.element)

  function refreshHud() {
    hud.update(sim, fps, scene.getNavCameraHudTelemetry(sim.state, sim.derived))
  }

  function start(config: AsteroidSimConfig, playing: boolean) {
    modal.dismiss()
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
    if (!flying || event.defaultPrevented || event.repeat || event.isComposing ||
        event.metaKey || event.ctrlKey || event.altKey || viewport.closest('[inert]') ||
        document.querySelector('dialog[open]')) return
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable ||
        target.closest('input, textarea, select') || (event.key === ' ' && target.closest('button, a, summary')))) return
    if (/^[1-6]$/.test(event.key)) hud.selectCamera(Number(event.key) - 1)
    else if (event.key.toLowerCase() === 'r') scene.resetView()
    else if (event.key === ' ') sim.setPaused(!sim.paused)
    else return
    event.preventDefault()
  }
  window.addEventListener('keydown', keyDown)

  return {
    scene, start, defaults: defaultAsteroidSimConfig,
    get config() { return sim.config },
    home() {
      modal.dismiss()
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
      modal.dispose()
      hud.dispose()
      navFilter(false, false)
      scene.dispose()
    },
  }
}
