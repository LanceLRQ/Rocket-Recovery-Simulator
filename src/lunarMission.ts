import type { LunarSimConfig } from '@/core/lunar/types'
import type { LunarCameraMode, LunarSceneController } from '@/render/lunar'
import { createLunarSimulation } from '@/sim/lunarSimulation'
import { triggerDownload } from '@/ui/download'
import { createLunarHud } from '@/ui/lunarHud'
import { createLunarMonteCarloPanel } from '@/ui/lunarMonteCarloPanel'
import { createLunarObstacleEditor } from '@/ui/lunarObstacleEditor'
import { defaultLunarSimConfig } from '@/vehicle/change4'

export { defaultLunarSimConfig }

export function createLunarMission(
  viewport: HTMLElement, scene: LunarSceneController, initial: LunarSimConfig,
  onHome: () => void, onFlight: () => void, onConfigApplied: (config: LunarSimConfig) => void,
) {
  let simulation = createLunarSimulation(initial)
  let flying = false
  let camera: LunarCameraMode = 'FOLLOW'
  let fps = 0
  let lastHudTime = -1
  const batch = createLunarMonteCarloPanel(config => { onConfigApplied(config); start(config, false) })
  const editor = createLunarObstacleEditor(customObstacles => {
    const next = { ...simulation.config, timeScale: simulation.timeScale, customObstacles }
    onConfigApplied(next)
    start(next, true)
  })
  const hud = createLunarHud({
    home: onHome,
    togglePause() { simulation.setPaused(!simulation.paused); draw(true) },
    step() { simulation.setPaused(true); simulation.stepBy(); draw(true) },
    speed(rate) { simulation.setTimeScale(rate); draw(true) },
    rewind(t) { simulation.rewindTo(t); scene.reset(); draw(true) },
    restart() { start({ ...simulation.config, timeScale: simulation.timeScale }, true) },
    camera(mode) { camera = mode; scene.setCameraMode(mode) },
    obstacleEditor(trigger) { simulation.setPaused(true); draw(true); editor.open(simulation.config, trigger) },
    batch(trigger) { simulation.setPaused(true); draw(true); batch.open(simulation.config, trigger) },
    exportTelemetry() {
      const { config, telemetry, events, outcome } = simulation
      triggerDownload(`change4-${config.seed}-${config.strategy}.json`, 'application/json',
        JSON.stringify({ config, telemetry, events, outcome }, null, 2))
    },
  })
  viewport.parentElement!.append(hud.element, batch.element, editor.element)
  scene.setTerrain(simulation.terrain)

  function draw(force = false) {
    const frame = simulation.frame
    if (flying) {
      scene.render(frame)
      if (force || frame.t - lastHudTime >= 0.095 || simulation.outcome && frame.t !== lastHudTime) {
        hud.update(simulation, frame, fps)
        lastHudTime = frame.t
      }
    } else {
      const x = -3, y = 5, height = 1.28
      scene.render({ ...frame, position: { x, y, z: simulation.terrain.heightAt(x, y) + height },
        altitudeM: height, mainThrottle: 0, gammaCutoff: undefined, scan: undefined, scanStartedAt: undefined, hazardMap: undefined,
        target: undefined, plannedPath: [], plannedPathBreaks: undefined, legCompression: [0, 0, 0, 0], rcsThrottle: { x: 0, y: 0, z: 0 } })
    }
  }

  function prepare(config: LunarSimConfig) {
    simulation = createLunarSimulation(config)
    scene.setTerrain(simulation.terrain)
    scene.reset()
  }

  function start(config: LunarSimConfig, playing: boolean) {
    batch.dismiss()
    editor.dismiss()
    prepare(config)
    flying = true
    hud.element.hidden = false
    scene.setCameraMode(camera)
    simulation.setPaused(!playing)
    onFlight()
    draw(true)
  }

  function home() {
    editor.dismiss()
    batch.dismiss()
    simulation.setPaused(true)
    flying = false
    hud.element.hidden = true
    scene.setCameraMode('ORBIT')
    scene.reset()
    draw(true)
  }

  return {
    scene, start, home, prepare,
    defaults: defaultLunarSimConfig,
    openBatch(config: LunarSimConfig) { batch.open(config, document.activeElement instanceof HTMLElement ? document.activeElement : undefined) },
    frame(wallDt: number, currentFps: number) {
      fps = currentFps
      if (flying) simulation.advance(wallDt)
      draw()
    },
    dispose() {
      hud.dispose()
      batch.dispose()
      editor.dispose()
      for (const element of [hud.element, batch.element, editor.element]) element.remove()
      scene.dispose()
    },
  }
}
