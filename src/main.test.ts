// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { Renderer } from '@/render'

const preview = vi.hoisted(() => ({
  update: vi.fn<Renderer['update']>(),
  setCameraMode: vi.fn(),
  transitionFromShowcaseTo: vi.fn(),
  resetTrajectory: vi.fn(),
  setPredictedPath: vi.fn(),
  setImpactError: vi.fn(),
}))
vi.mock('@/render', () => ({ createRenderer: () => preview }))

it('从首页以 16× 启动，建压期间锁住箭体，起飞后由节点闹钟降回 1×', async () => {
  document.body.innerHTML = '<div id="app"></div>'
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => frames.push(draw))
  await import('./main')

  const play = document.querySelector<HTMLButtonElement>('.ui-controlbar__play')!
  const clock = document.querySelector('.ui-arc__clock-time')!
  const selectedSpeed = () => document.querySelector('.ui-button--scale.ui-button--active')?.textContent
  let nowMs = 0
  function renderFrame(elapsedMs = 0): Parameters<Renderer['update']> {
    nowMs += elapsedMs
    for (const draw of frames.splice(0)) draw(nowMs)
    return preview.update.mock.lastCall!
  }

  const [atPad] = renderFrame()
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  const speeds = [...document.querySelectorAll<HTMLButtonElement>('.ui-button--scale')]
  speeds.find(button => button.textContent === '16×')!.click()
  play.click()
  renderFrame(1)
  expect(preview.transitionFromShowcaseTo).toHaveBeenLastCalledWith('CHASE')
  expect(clock.textContent).toBe('T-00:05')
  expect(selectedSpeed()).toBe('16×')
  const [building, , buildingActuator] = renderFrame(2_399)
  expect(building).toEqual(atPad)
  expect(buildingActuator.enginesFiring).toBe(9)
  expect(buildingActuator.throttleActual).toBeCloseTo(0.5, 9)

  play.click()
  const [cancelled, , cancelledActuator] = renderFrame(1)
  expect(cancelled).toEqual(atPad)
  expect(cancelledActuator.enginesFiring).toBe(0)
  expect(clock.textContent).toBe('T+00:00:00')
  play.click()
  const [released, , releasedActuator, countdownRemainingS] = renderFrame(5_000)
  expect(clock.textContent).toBe('T-00:00')
  expect(countdownRemainingS).toBe(0)
  expect(released).toEqual(atPad)
  expect(releasedActuator.throttleActual).toBe(1)
  const [firstFlightFrame] = renderFrame(50)
  expect(firstFlightFrame.t).toBeCloseTo(0.8, 9)

  let flightTimeS = firstFlightFrame.t
  for (let frame = 0; frame < 82 && selectedSpeed() === '16×'; frame++) {
    flightTimeS = renderFrame(100)[0].t
  }
  expect(selectedSpeed()).toBe('1×')
  expect(flightTimeS).toBeGreaterThanOrEqual(125.5)
  expect(flightTimeS).toBeLessThan(127.5)
  expect(renderFrame(100)[0].t).toBeCloseTo(flightTimeS + 0.1, 9)

  canvas.mockRestore()
  vi.unstubAllGlobals()
})
