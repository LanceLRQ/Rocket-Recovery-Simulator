// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createKeybindings, KEYBINDINGS_STORAGE_KEY } from '@/app/keybindings'
import type { Renderer } from '@/render'
import type { RocketAudioController } from '@/audio'
import { computeMonteCarloSummary, type MonteCarloProgress, type MonteCarloRunResult } from '@/sim/monteCarlo'
import type { FlightOutcome } from '@/types'
import { missionConfig } from '@/vehicle/missions'

const preview = vi.hoisted(() => ({
  dispose: vi.fn(),
  render: vi.fn<Renderer['render']>(),
  renderMulti: vi.fn<Renderer['renderMulti']>(),
  getActiveViewportSlots: vi.fn<Renderer['getActiveViewportSlots']>(() => []),
  getTriSplitLayout: vi.fn<Renderer['getTriSplitLayout']>(() => 'hero-two'),
  isTriSplitSupported: vi.fn(() => true),
  setTriSplitLayout: vi.fn(),
  setDirectorManualMain: vi.fn(),
  resetDirectorOverride: vi.fn(),
  swapDirectorPip: vi.fn(),
  setPredictedPathFor: vi.fn<Renderer['setPredictedPathFor']>(),
  triggerImpact: vi.fn<Renderer['triggerImpact']>(),
  setCameraMode: vi.fn(),
  applyViewInput: vi.fn(),
  resetView: vi.fn(),
  transitionFromShowcaseTo: vi.fn(),
  resetTrajectory: vi.fn(),
  rewindTo: vi.fn<Renderer['rewindTo']>(),
  setPredictedPath: vi.fn(),
  setImpactError: vi.fn(),
  setCatchMechanism: vi.fn(),
  applyConfig: vi.fn(),
  applyConfigAsync: vi.fn<Renderer['applyConfigAsync']>(),
  setShowcaseStage: vi.fn(),
  setShowcaseParallax: vi.fn(),
  setReducedMotion: vi.fn(),
  setNightMode: vi.fn(),
  setQuality: vi.fn(),
  setCameraShakeEnabled: vi.fn(),
  setSootEnabled: vi.fn(),
  setTrajectoryVisible: vi.fn(),
  getAudioListenerPose: vi.fn<Renderer['getAudioListenerPose']>(),
}))
const audio = vi.hoisted(() => ({
  unlock: vi.fn(),
  update: vi.fn<RocketAudioController['update']>(),
  triggerImpact: vi.fn<RocketAudioController['triggerImpact']>(),
  triggerSonicBoom: vi.fn<RocketAudioController['triggerSonicBoom']>(),
  silence: vi.fn(),
  setMuted: vi.fn(),
  setVolume: vi.fn(),
  dispose: vi.fn(),
}))
const worker = vi.hoisted(() => ({ request: vi.fn(), cancel: vi.fn() }))
const DISCLAIMER_ACK_KEY = 'landing-sim-disclaimer-ack-v1'
const createRendererAsync = vi.hoisted(() => vi.fn())
vi.mock('@/render', () => ({ createRendererAsync }))
const deepScene = vi.hoisted(() => ({
  render: vi.fn(), renderShowcase: vi.fn(), dispose: vi.fn(), resize: vi.fn(), reset: vi.fn(),
  setCameraMode: vi.fn(), resetView: vi.fn(), rewindTo: vi.fn(), setQuality: vi.fn(),
  setReplayPath: vi.fn(), renderModelView: vi.fn(), renderTumbleInset: vi.fn(),
}))
const createAsteroidScene = vi.hoisted(() => vi.fn())
vi.mock('@/render/asteroid', async importOriginal => {
  const { getNavCameraHudTelemetry } = await importOriginal<typeof import('@/render/asteroid')>()
  createAsteroidScene.mockImplementation(() => ({ ...deepScene, getNavCameraHudTelemetry }))
  return { createAsteroidSceneController: createAsteroidScene }
})
const lunarScene = vi.hoisted(() => ({
  render: vi.fn(), dispose: vi.fn(), resize: vi.fn(), reset: vi.fn(),
  setCameraMode: vi.fn(), setQuality: vi.fn(), setTerrain: vi.fn(),
}))
const createLunarScene = vi.hoisted(() => vi.fn())
vi.mock('@/render/lunar', () => ({ createLunarSceneController: createLunarScene }))

vi.mock('@/audio', () => ({ createRocketAudio: () => audio }))
vi.mock('@/render/vehicleLoader', () => ({ prefetchVehicleModels: vi.fn() }))
vi.mock('@/sim/workerClient', () => ({ WorkerClient: class {
  request = worker.request
  cancel = worker.cancel
} }))

let listeners: Parameters<Window['addEventListener']>[]
let documentListeners: Parameters<Document['addEventListener']>[]
let frames: FrameRequestCallback[]
let nowMs: number

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  createRendererAsync.mockReset().mockResolvedValue(preview)
  createLunarScene.mockReset().mockReturnValue(lunarScene)
  preview.applyConfigAsync.mockReset().mockResolvedValue({ applied: true })
  preview.getAudioListenerPose.mockReset().mockReturnValue(null)
  sessionStorage.clear()
  listeners = []
  documentListeners = []
  const addListener = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((...args) => {
    listeners.push(args)
    addListener(...args)
  })
  const addDocumentListener = document.addEventListener.bind(document)
  vi.spyOn(document, 'addEventListener').mockImplementation((...args) => {
    documentListeners.push(args)
    addDocumentListener(...args)
  })
  history.replaceState(null, '', '/')
  localStorage.setItem(DISCLAIMER_ACK_KEY, '1')
  document.body.innerHTML = '<div id="app"></div>'
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  frames = []
  nowMs = 0
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => frames.push(draw))
})

afterEach(() => {
  for (const [type, listener, options] of listeners) window.removeEventListener(type, listener, options)
  for (const [type, listener, options] of documentListeners) document.removeEventListener(type, listener, options)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.removeItem(DISCLAIMER_ACK_KEY)
  localStorage.removeItem(KEYBINDINGS_STORAGE_KEY)
})

const listener = {
  cameraMode: 'PAD' as const,
  cameraPosition: { x: 30, y: 2, z: 0 },
  cameraRight: { x: 0, y: 0, z: 1 },
  cameraVelocity: { x: 0, y: 0, z: 0 },
  nozzlePosition: { x: 0, y: 0, z: 0 },
  exhaustDirection: { x: 0, y: -1, z: 0 },
  rocketVelocity: { x: 0, y: 0, z: 0 },
  groundClearanceM: 0,
}

function renderFrame(elapsedMs = 0): Parameters<Renderer['render']> {
  nowMs += elapsedMs
  for (const draw of frames.splice(0)) draw(nowMs)
  return preview.render.mock.lastCall!
}

function advanceFrames(elapsedMs: number): Parameters<Renderer['render']> {
  // 倒计时按实际播放帧推进，每帧最多读取 100 ms 墙钟。
  for (; elapsedMs > 100; elapsedMs -= 100) renderFrame(100)
  return renderFrame(elapsedMs)
}

const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const selectedSpeed = () => get('[data-speed][aria-pressed="true"]')?.textContent

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function start(): Promise<void> {
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(preview.render).toHaveBeenCalled(), { interval: 5 })
}

function prepare(): void {
  get<HTMLButtonElement>('.lobby-select').click()
  expect(get('.home-lobby').dataset.stage).toBe('prepare')
}

const focusedVehicle = () => get('.lobby-rail [data-vehicle][aria-current="true"]').dataset.vehicle

function mockXbox() {
  const pad = { connected: true, index: 0, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) }
  vi.stubGlobal('navigator', { getGamepads: () => [pad] })
  function sample(...pressed: number[]) {
    for (const [index, button] of pad.buttons.entries()) button.pressed = pressed.includes(index)
    return renderFrame(50)
  }
  return { pad, sample }
}

it('重型猎鹰从大厅进入飞行后传入三个公共坐标快照，建压时每芯九个喷口', async () => {
  history.replaceState(null, '', '#home/FH_TRIPLE')
  preview.getAudioListenerPose.mockReturnValue(listener)
  await start()
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  prepare()
  get<HTMLButtonElement>('.lobby-launch').click()
  renderFrame()
  const camera = get<HTMLSelectElement>('.ui-paramEditor__cameraSelect')
  expect(camera.value).toBe('DIRECTOR')
  get<HTMLButtonElement>('.ui-booster-bar button[data-target="sideRight"]').click()
  renderFrame()
  expect(preview.renderMulti.mock.lastCall![2]).toBe('sideRight')
  expect(preview.setDirectorManualMain).toHaveBeenCalledWith('sideRight')
  camera.value = 'TRI_SPLIT'
  camera.dispatchEvent(new Event('change'))
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('TRI_SPLIT')
  get<HTMLButtonElement>('.ui-camerabar [data-layout="triple-col"]').click()
  expect(preview.setTriSplitLayout).toHaveBeenCalledWith('triple-col')
  createRendererAsync.mock.lastCall![2].onCameraModeFallback('DIRECTOR', 'viewport-width')
  preview.isTriSplitSupported.mockReturnValueOnce(false)
  renderFrame()
  expect(camera.value).toBe('DIRECTOR')
  expect(get<HTMLButtonElement>('.ui-camerabar [data-mode="TRI_SPLIT"]').disabled).toBe(true)
  expect(camera.querySelector<HTMLOptionElement>('[value="TRI_SPLIT"]')!.disabled).toBe(true)
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('TRI_SPLIT')
  const slots = [{ role: 'pip', boosterId: 'twin', left: 930, top: 66, width: 330, height: 185 }] as const
  preview.getActiveViewportSlots.mockReturnValueOnce(slots).mockReturnValueOnce(slots)
  renderFrame()
  get<HTMLButtonElement>('.ui-viewport-slot__swap').click()
  renderFrame()
  expect(preview.swapDirectorPip).toHaveBeenCalledOnce()
  expect(preview.renderMulti.mock.lastCall![2]).toBe('twin')
  const [boosters, coupled] = preview.renderMulti.mock.lastCall!
  expect(coupled).toBe(true)
  for (const id of ['sideLeft', 'sideRight'] as const) {
    const a = boosters[id].worldEnuPosition, b = boosters.core.worldEnuPosition
    expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeCloseTo(4.27, 5)
  }
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  advanceFrames(3600)
  const [first, rest] = audio.update.mock.lastCall!
  expect([first, ...rest!].map(source => source.enginesFiring)).toEqual([9, 9, 9])
  const [ignition] = preview.renderMulti.mock.lastCall!
  expect(Object.values(ignition).map(s => s.actuator.enginesFiring)).toEqual([9, 9, 9])
})

it('仿真动画帧连续应用键盘视角，只有句点单步推进 0.5 s', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  renderFrame()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  expect(renderFrame(50)[0].t).toBe(0)
  expect(renderFrame(50)[0].t).toBe(0)
  expect(preview.applyViewInput).toHaveBeenCalledTimes(2)
  expect(preview.applyViewInput.mock.lastCall![0]).toBeCloseTo(0.07)
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '.' }))
  expect(renderFrame(50)[0].t).toBeCloseTo(0.5)
  expect(preview.resetView).toHaveBeenCalledOnce()
  expect(preview.applyViewInput).toHaveBeenCalledTimes(2)
})

it('Xbox 手柄使用真实 UI 机位、倍速和纯净画面状态，播控边沿尝试解锁音频', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  const { pad, sample } = mockXbox()
  await start()
  const guide = get<HTMLDialogElement>('.ui-help-modal')
  get<HTMLButtonElement>('.ui-top__help').click()
  expect(guide.open).toBe(true)
  pad.axes[2] = 1
  expect(sample(0, 1)[3]).toBeUndefined()
  expect(guide.open).toBe(false)
  expect(preview.applyViewInput).not.toHaveBeenCalled()
  expect(sample(0)[3]).toBeUndefined()
  expect(preview.applyViewInput).toHaveBeenCalledOnce()
  const input = get<HTMLInputElement>('.ui-paramEditor input[type="range"]')
  input.focus()
  sample()
  expect(sample(0)[3]).toBeUndefined()
  expect(preview.applyViewInput).toHaveBeenCalledOnce()
  input.blur()
  expect(sample(0)[3]).toBeUndefined()
  sample()
  expect(sample(0)[3]).toBeGreaterThan(0)
  expect(audio.unlock).toHaveBeenCalledOnce()
  sample(5, 15)
  expect(get('[data-mode="ONBOARD"]').getAttribute('aria-pressed')).toBe('true')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('ONBOARD')
  expect(selectedSpeed()).toBe('2×')
  sample(4, 14)
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('CHASE')
  expect(selectedSpeed()).toBe('1×')
  sample(2, 9, 11)
  expect(get('.ui-root').dataset.cleanHud).toBe('true')
  expect(preview.resetView).toHaveBeenCalledOnce()
  expect(audio.unlock).toHaveBeenCalledTimes(2)
  expect(get('.ui-countdown').dataset.paused).toBe('true')
})

it('Xbox 手柄切箭、退出任务整备，再从机库直飞', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  const { sample } = mockXbox()
  await start()
  expect(focusedVehicle()).toBe('FALCON9')
  sample(15)
  await vi.waitFor(() => expect(focusedVehicle()).not.toBe('FALCON9'))
  await vi.waitFor(() => expect(get<HTMLButtonElement>('.lobby-select').disabled).toBe(false))
  prepare()
  sample()
  expect(get('.ui-root').dataset.view).toBe('HOME')
  sample(1)
  expect(get('.home-lobby').dataset.stage).toBe('select')
  sample(0)
  expect(get('.ui-root').dataset.view).toBe('SIMULATION')
})

it('首次手势解锁音频，顶栏、M 键和抽屉同步控制静音及音量', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  expect(audio.unlock).not.toHaveBeenCalled()
  const toggle = get<HTMLButtonElement>('.ui-top__audio')
  expect(toggle).not.toBeNull()
  expect(listeners).toContainEqual(['pointerdown', expect.any(Function), expect.objectContaining({ capture: true, passive: true })])
  expect(listeners).toContainEqual(['keydown', expect.any(Function), expect.objectContaining({ capture: true, passive: true })])
  toggle.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(audio.unlock).toHaveBeenCalledOnce()
  toggle.click()
  expect(audio.setMuted).toHaveBeenLastCalledWith(true)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm' }))
  expect(audio.setMuted).toHaveBeenLastCalledWith(false)

  const volume = get<HTMLInputElement>('.ui-paramEditor input[type="range"]')
  volume.value = '45'
  volume.dispatchEvent(new Event('input', { bubbles: true }))
  expect(audio.setVolume).toHaveBeenLastCalledWith(0.45)
})

it('倒计时跟随超重分环点火，倒计时暂停、仿真暂停、切后台和返回大厅时淡出', async () => {
  history.replaceState(null, '', '#sim/SH_CATCH')
  preview.getAudioListenerPose.mockReturnValue(listener)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await start()
  expect(audio.update).not.toHaveBeenCalled()
  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  play.click()
  renderFrame()
  advanceFrames(2100)
  expect(audio.update).toHaveBeenLastCalledWith(expect.objectContaining({
    vehicle: 'SUPER_HEAVY', enginesFiring: 3, totalEngines: 33, listener,
    ambientPressurePa: expect.any(Number), dynamicPressurePa: expect.any(Number), timeScale: 1,
  }))
  advanceFrames(600)
  expect(audio.update.mock.lastCall![0].enginesFiring).toBe(13)
  play.click()
  audio.update.mockClear()
  renderFrame(500)
  expect(audio.update).not.toHaveBeenCalled()
  expect(audio.silence).toHaveBeenCalled()
  play.click()
  renderFrame()
  advanceFrames(600)
  expect(audio.update.mock.lastCall![0].enginesFiring).toBe(33)

  audio.silence.mockClear()
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(audio.silence).toHaveBeenCalledOnce()
  audio.update.mockClear()
  renderFrame(100)
  expect(audio.update).not.toHaveBeenCalled()
  hidden.mockReturnValue(false)
  advanceFrames(1700)
  expect(audio.update).toHaveBeenCalled()
  play.click()
  audio.silence.mockClear()
  audio.update.mockClear()
  renderFrame(100)
  expect(audio.silence).toHaveBeenCalled()
  expect(audio.update).not.toHaveBeenCalled()
  audio.silence.mockClear()
  get<HTMLButtonElement>('.ui-top__return').click()
  expect(audio.silence).toHaveBeenCalledWith(true)
})

it('海上撞击反馈只触发一次，回看清空尾效，重飞立即开始倒计时', async () => {
  history.replaceState(null, '', '#sim/F9_ASDS')
  const simModule = await import('@/sim/simulation')
  const sim = simModule.createSimulation(missionConfig('F9_ASDS'))
  vi.spyOn(simModule, 'createSimulation').mockReturnValue(sim)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await start()
  sim.stepBy(20)

  const crash: FlightOutcome = {
    verdict: 'CRASH', verticalSpeed: -20, horizontalSpeed: 4, targetMiss: 65,
    tiltAngle: 0.4, propellantRemaining: 500,
  }
  const outcome = vi.spyOn(sim, 'outcome', 'get').mockReturnValue(crash)
  renderFrame()
  renderFrame(100)
  expect(preview.triggerImpact).toHaveBeenCalledExactlyOnceWith('splash', 1)
  expect(audio.triggerImpact).toHaveBeenCalledExactlyOnceWith('explosion', 120)

  const [retry, replay] = document.querySelectorAll<HTMLButtonElement>('.ui-verdict__actions button')
  replay!.click()
  expect(preview.rewindTo.mock.lastCall![0]).toBeCloseTo(5)
  expect(audio.silence).toHaveBeenCalledWith(true)
  outcome.mockReturnValue(null)
  renderFrame()
  expect(get('.ui-verdict').style.display).toBe('none')

  hidden.mockReturnValue(true)
  outcome.mockReturnValue({ ...crash, verdict: 'HARD_LANDING' })
  renderFrame()
  expect(preview.triggerImpact).toHaveBeenLastCalledWith('hard', 0.55)
  expect(audio.triggerImpact).toHaveBeenCalledTimes(1)
  outcome.mockRestore()
  retry!.click()
  const [reset, , , countdown] = renderFrame()
  expect(reset.t).toBe(0)
  expect(countdown).toBe(5)
  expect(document.activeElement).toBe(get('.ui-viewport'))
})

it('低空下降穿越音障只播放一次音爆，重跑后高速快进静音', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  const simModule = await import('@/sim/simulation')
  const sim = simModule.createSimulation(missionConfig('F9_RTLS'))
  vi.spyOn(simModule, 'createSimulation').mockReturnValue(sim)
  const descent = { ...sim.derived, altitude: 6_000, verticalSpeed: -60, mach: 1.08 }
  vi.spyOn(sim, 'derived', 'get').mockReturnValue(descent)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await start()

  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  const skip = get<HTMLButtonElement>('.ui-countdown__skip')
  play.click()
  renderFrame()
  skip.click()
  renderFrame()
  descent.mach = 0.98
  renderFrame(100)
  descent.mach = 1.06
  renderFrame(100)
  descent.mach = 0.98
  renderFrame(100)
  expect(audio.triggerSonicBoom).toHaveBeenCalledExactlyOnceWith(120)

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  sim.updateConfig({ timeScale: 4 })
  play.click()
  renderFrame()
  skip.click()
  descent.mach = 1.08
  renderFrame()
  descent.mach = 0.98
  renderFrame(100)
  expect(audio.triggerSonicBoom).toHaveBeenCalledTimes(1)
})

it('粗指针小屏用流畅画质启动，并可在首页和工程抽屉切换画质', async () => {
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {},
  }))
  await start()

  const options = createRendererAsync.mock.lastCall![2]
  expect(options.initialQuality).toBe('balanced')
  const lobby = get<HTMLSelectElement>('.lobby-preview__select')
  const drawer = get<HTMLOptionElement>('.ui-drawer option[value="balanced"]').closest('select')!
  expect(lobby.value).toBe('balanced')
  expect(drawer.value).toBe('balanced')
  lobby.value = 'high'
  lobby.dispatchEvent(new Event('change'))
  expect(preview.setQuality).toHaveBeenLastCalledWith('high')
  expect(drawer.value).toBe('high')
  drawer.value = 'balanced'
  drawer.dispatchEvent(new Event('change'))
  expect(preview.setQuality).toHaveBeenLastCalledWith('balanced')
  expect(lobby.value).toBe('balanced')

  options.onContextLostChange(true)
  expect(get<HTMLButtonElement>('.ui-context-recovery button').hidden).toBe(false)
  options.onContextLostChange(false)
  expect(get<HTMLButtonElement>('.ui-context-recovery button').hidden).toBe(true)
})

it('HUD 回退保留机位和倍速并立即暂停，回到零秒后重新进入待发倒计时', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  renderFrame()
  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  get<HTMLButtonElement>('[data-group-toggle="camera"]').click()
  get<HTMLButtonElement>('.ui-controlhud [aria-keyshortcuts="."]').click()
  expect(renderFrame()[0].t).toBeCloseTo(0.5)
  get<HTMLButtonElement>('.ui-controlhud [data-mode="ORBIT"]').click()
  get<HTMLButtonElement>('[data-speed="4"]').click()
  play.click()
  for (let i = 0; i < 6; i++) renderFrame(100)
  const before = preview.render.mock.lastCall![0].t
  expect(before).toBeGreaterThan(2)
  expect(play.textContent).toBe('暂停')

  const target = get<HTMLInputElement>('#ui-rewind-time')
  target.value = '1'
  target.form!.querySelector<HTMLButtonElement>('button')!.click()
  expect(preview.rewindTo.mock.lastCall![0]).toBeCloseTo(1)
  expect(renderFrame(100)[0].t).toBeCloseTo(1)
  expect(renderFrame(100)[0].t).toBeCloseTo(1)
  expect(play.textContent).toBe('继续')
  expect(selectedSpeed()).toBe('4×')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('ORBIT')
  play.click()
  expect(renderFrame(100)[0].t).toBeCloseTo(1.4)

  get<HTMLButtonElement>('.ui-controlhud [data-rewind-seconds="5"]').click()
  expect(preview.rewindTo).toHaveBeenLastCalledWith(0)
  expect(renderFrame(100)[0].t).toBe(0)
  expect(play.textContent).toBe('开始')
  play.click()
  expect(renderFrame()[3]).toBe(5)
})

it.each([['/', 'HOME'], ['#sim/F9_RTLS', 'SIMULATION']])('首访 %s 在初始视图 %s 就绪后自动显示声明', async (url, view) => {
  localStorage.removeItem(DISCLAIMER_ACK_KEY)
  history.replaceState(null, '', url)
  await start()
  expect(get('.ui-root').dataset.view).toBe(view)
  expect(get<HTMLDialogElement>('.ui-disclaimer-modal').open).toBe(true)
})

it('飞行中切换语言保留倒计时、飞行时间和已打开的决策日志', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  renderFrame()
  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  play.click()
  renderFrame()
  const [, , , remaining] = advanceFrames(2400)
  expect(remaining).toBeCloseTo(2.6)
  const stage = get('.ui-countdown__stage')
  expect(stage.textContent).toBe('点火建压')

  get<HTMLButtonElement>('.ui-top .ui-lang-toggle').click()
  expect(stage.textContent).toBe('IGNITION')
  expect(play.textContent).toBe('Pause')
  expect(renderFrame(100)[3]).toBeCloseTo(2.5)
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  renderFrame()
  for (let frame = 0; frame < 4; frame++) renderFrame(100)
  const [before] = renderFrame(100)
  expect(before.t).toBeCloseTo(0.5)
  const trajectoryResets = preview.resetTrajectory.mock.calls.length
  const cameraChanges = preview.setCameraMode.mock.calls.length

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l' }))
  const log = get('.ui-decisionlog-modal')
  const entry = get('.ui-decisionlog-modal__entry')
  expect(entry.textContent).toContain('recovery budget')
  get<HTMLButtonElement>('.ui-decisionlog-modal .ui-lang-toggle').click()
  expect(log.classList.contains('ui-decisionlog-modal--open')).toBe(true)
  expect(get('.ui-decisionlog-modal__entry')).toBe(entry)
  expect(entry.textContent).toContain('回收预算')
  expect(play.textContent).toBe('暂停')
  expect(renderFrame(100)[0].t).toBeCloseTo(before.t + 0.1)
  expect(location.hash).toBe('#sim/F9_RTLS')
  expect(preview.resetTrajectory).toHaveBeenCalledTimes(trajectoryResets)
  expect(preview.setCameraMode).toHaveBeenCalledTimes(cameraChanges)
})

it.each(['/', '#home', '#home/INVALID'])('%s 随机进入首页并避开上次展示的火箭', async url => {
  history.replaceState(null, '', url)
  sessionStorage.setItem('rrs:lastHomeMission', 'CZ10B_NET_CATCH')
  vi.spyOn(Math, 'random').mockReturnValue(0)
  await start()
  expect(get('.ui-root').dataset.view).toBe('HOME')
  expect(focusedVehicle()).toBe('zhuque3')
  expect(location.hash).toBe('#home')
})

it('无效仿真任务回到长征十号乙网系回收', async () => {
  history.replaceState(null, '', '#sim/INVALID')
  await start()
  expect(get('.ui-root').dataset.view).toBe('SIMULATION')
  expect(get('.ui-top__mission').textContent).toBe('LONG MARCH 10B · 海上网系回收')
  expect(location.hash).toBe('#sim/CZ10B_NET_CATCH')
})

it('先挂载禁用的开场 UI，完成首帧后再关闭遮罩并显示首访声明', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  localStorage.removeItem(DISCLAIMER_ACK_KEY)
  document.body.insertAdjacentHTML('beforeend', '<div id="boot-loader"></div>')
  const renderer = deferred<typeof preview>()
  createRendererAsync.mockImplementationOnce((_container, _config, { onProgress }) => {
    onProgress('models')
    return renderer.promise
  })
  await import('./main')
  const select = get<HTMLButtonElement>('.lobby-select')
  const loader = get('#boot-loader')
  expect(select.disabled).toBe(true)
  expect(get('#app').hasAttribute('inert')).toBe(true)
  select.click()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1' }))
  expect(get('.home-lobby').dataset.stage).toBe('select')
  expect(focusedVehicle()).toBe('FALCON9')
  expect(get<HTMLDialogElement>('.ui-help-modal').open).toBe(false)
  expect(get<HTMLDialogElement>('.ui-disclaimer-modal').open).toBe(false)
  expect(createRendererAsync).not.toHaveBeenCalled()
  renderFrame()
  await vi.waitFor(() => expect(loader.dataset.stage).toBe('models'), { interval: 5 })
  expect(preview.render).not.toHaveBeenCalled()
  renderer.resolve(preview)
  await vi.waitFor(() => expect(select.disabled).toBe(false), { interval: 5 })
  expect(preview.render).toHaveBeenCalledOnce()
  expect(get<HTMLDialogElement>('.ui-disclaimer-modal').open).toBe(true)
  expect(loader.classList.contains('boot-loader--ready')).toBe(true)
  loader.dispatchEvent(new Event('transitionend'))
  expect(get('#boot-loader')).toBeNull()
})

it('连续切箭期间继续绘制旧飞行状态，仅最后一次切换更新仿真', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  const [oldState] = renderFrame()
  const intermediate = deferred<{ applied: boolean }>()
  const final = deferred<{ applied: boolean }>()
  preview.applyConfigAsync.mockReturnValueOnce(intermediate.promise).mockReturnValueOnce(final.promise)
  const select = get<HTMLButtonElement>('.lobby-select')
  get<HTMLButtonElement>('[data-vehicle="SUPER_HEAVY"]').click()
  const signal = preview.applyConfigAsync.mock.lastCall![1]!.signal!
  expect(focusedVehicle()).toBe('SUPER_HEAVY')
  expect(select.disabled).toBe(true)
  expect(select.getAttribute('aria-busy')).toBe('true')
  select.click()
  expect(get('.home-lobby').dataset.stage).toBe('select')
  expect(renderFrame(16)[0]).toBe(oldState)
  expect(preview.resetTrajectory).not.toHaveBeenCalled()

  get<HTMLButtonElement>('[data-vehicle="STARSHIP"]').click()
  expect(signal.aborted).toBe(true)
  expect(focusedVehicle()).toBe('STARSHIP')
  expect(renderFrame(16)[0]).toBe(oldState)
  final.resolve({ applied: true })
  await vi.waitFor(() => expect(select.disabled).toBe(false), { interval: 5 })
  expect(renderFrame(16)[0].phase).toBe('HYPERSONIC_ENTRY')
  intermediate.resolve({ applied: false })
  await intermediate.promise
  expect(preview.resetTrajectory).toHaveBeenCalledOnce()
  expect(get('.lobby-setup__title').textContent).toBe('星舰上面级')
  expect(location.hash).toBe('#home')
})

it('切箭失败恢复已挂载的火箭和可用操作', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  preview.applyConfigAsync.mockRejectedValueOnce(new Error('Load failed'))
  get<HTMLButtonElement>('[data-vehicle="STARSHIP"]').click()
  await vi.waitFor(() => expect(get<HTMLButtonElement>('.lobby-select').disabled).toBe(false), { interval: 5 })
  expect(focusedVehicle()).toBe('FALCON9')
  expect(get('.lobby-notice').textContent).toContain('载具加载失败')
  expect(preview.resetTrajectory).not.toHaveBeenCalled()
})

it('大厅发射后默认暂停，Space 启动，倒计时可冻结建压并继续，闹钟仍让 16× 降回 1×', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  expect(get('.ui-root').dataset.view).toBe('HOME')
  const [atPad, , , , , initialDt] = renderFrame()
  expect(initialDt).toBe(0)
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  const [idleState, , , , , idleDt] = renderFrame(3000)
  expect(idleState).toEqual(atPad)
  expect(idleDt).toBe(3)
  const viewport = get('.ui-viewport')
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 1000, 600))
  viewport.dispatchEvent(new PointerEvent('pointermove', { clientX: 760, clientY: 170 }))
  viewport.dispatchEvent(new PointerEvent('pointerleave'))
  expect(preview.setShowcaseParallax).not.toHaveBeenCalled()

  prepare()
  expect(preview.setShowcaseStage).toHaveBeenLastCalledWith('prepare')
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(get('.ui-root').dataset.view).toBe('SIMULATION')
  expect(location.hash).toBe('#sim/F9_RTLS')
  expect(preview.transitionFromShowcaseTo).toHaveBeenLastCalledWith('CHASE')
  expect(document.activeElement).toBe(viewport)
  expect(renderFrame(5000)[3]).toBeUndefined()
  expect(renderFrame(1000)[0]).toEqual(atPad)
  expect(get('.ui-launch-prompt').hidden).toBe(false)
  expect(get('.ui-controlbar__play').textContent).toBe('开始')
  const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(space)
  expect(space.defaultPrevented).toBe(true)
  expect(location.hash).toBe('#sim/F9_RTLS')
  expect(renderFrame(500)[5]).toBe(0)
  const clock = get('.ui-arc__clock-time')
  const countdown = get('.ui-countdown')
  expect(clock.textContent).toBe('T-00:05')
  expect(get('.ui-launch-prompt').hidden).toBe(true)
  expect(countdown.textContent).toContain('压紧臂锁定')
  const speeds = [...document.querySelectorAll<HTMLButtonElement>('.ui-button--scale')]
  speeds.find(button => button.textContent === '16×')!.click()
  const [building, , buildingActuator] = advanceFrames(2400 / 16)
  expect(building).toEqual(atPad)
  expect(buildingActuator.enginesFiring).toBe(9)
  expect(buildingActuator.throttleActual).toBeCloseTo(0.5, 9)
  expect(countdown.textContent).toContain('点火建压')
  expect(selectedSpeed()).toBe('16×')

  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  const trajectoryResets = preview.resetTrajectory.mock.calls.length
  play.click()
  const [paused, , pausedActuator, pausedRemaining] = renderFrame(3000)
  expect(paused).toEqual(atPad)
  expect(pausedActuator).toEqual(buildingActuator)
  expect(pausedRemaining).toBeCloseTo(2.6)
  expect(clock.textContent).toBe('T-00:03')
  expect(play.textContent).toBe('继续')
  expect(preview.resetTrajectory).toHaveBeenCalledTimes(trajectoryResets)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '.' }))
  expect(renderFrame(1000)[0]).toEqual(atPad)
  play.click()
  expect(renderFrame(1000)[3]).toBeCloseTo(2.6)
  const [released, , releasedActuator, remaining] = advanceFrames(2600 / 16)
  expect(clock.textContent).toBe('T-00:00')
  expect(remaining).toBe(0)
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
  expect(get('.ui-alarm-toast').textContent).toBe('到达闹钟节点：主机关机（已自动降回 1×）')
  expect(renderFrame(100)[0].t).toBeCloseTo(flightTimeS + 0.1, 9)
  renderFrame(2899)
  expect(get('.ui-alarm-toast').textContent).toContain('已自动降回 1×')
  renderFrame(1)
  expect(get('.ui-alarm-toast').textContent).toBe('')
})

it('首页倒计时草稿用于启动和重跑，长倒计时按墙钟推进并支持跳过', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  prepare()
  const duration = get<HTMLInputElement>('[data-param="countdownDurationS"] input')
  expect(duration?.value).toBe('00:00:05')
  duration.value = '01:30:00'
  duration.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(renderFrame()[3]).toBeUndefined()
  get<HTMLButtonElement>('.ui-launch-prompt').click()
  expect(renderFrame()[3]).toBe(5400)
  const [waiting, , actuator, remaining] = advanceFrames(1500)
  expect(waiting.t).toBe(0)
  expect(remaining).toBeCloseTo(5398.5, 8)
  expect(actuator).toMatchObject({ enginesFiring: 0, throttleActual: 0 })
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  expect(renderFrame(500)[3]).toBe(remaining)
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  renderFrame()
  expect(renderFrame(100)[0].t).toBeCloseTo(0.1)

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  expect(get<HTMLDialogElement>('.ui-reset-confirm').open).toBe(true)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  expect(renderFrame()[3]).toBe(5400)
})

it('首页设为零时仍等待开始，启动后直接进入飞行', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  prepare()
  const duration = get<HTMLInputElement>('[data-param="countdownDurationS"] input')
  expect(duration).not.toBeNull()
  duration.value = '0'
  duration.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(renderFrame()[3]).toBeUndefined()
  expect(renderFrame(100)[0].t).toBe(0)
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  expect(renderFrame()[3]).toBeUndefined()
  expect(renderFrame(100)[0].t).toBeCloseTo(0.1)
})

it('自定义闹钟触发后可重跑，切换任务时装入对应预设', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  renderFrame()
  const tabs = document.querySelectorAll<HTMLButtonElement>('.ui-drawer [role="tab"]')
  tabs[tabs.length - 1].click()
  const time = get<HTMLInputElement>('.ui-alarm [name="time"]')
  const label = get<HTMLInputElement>('.ui-alarm [name="label"]')
  time.value = '4'
  label.value = '自定义节点'
  time.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  const fast = [...document.querySelectorAll<HTMLButtonElement>('.ui-button--scale')].find(button => button.textContent === '16×')!
  fast.click()
  renderFrame()
  renderFrame(100)
  renderFrame(100)
  expect(selectedSpeed()).toBe('1×')
  expect(get('.ui-alarm li').textContent).toContain('已触发')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  renderFrame()
  expect(get('.ui-alarm li').textContent).toContain('自定义节点')
  expect(get('.ui-alarm li').textContent).toContain('等待中')
  expect(get('.ui-alarm-toast').textContent).toBe('')

  history.replaceState(null, '', '#sim/SHIP_CATCH')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(get('.ui-top__mission').textContent).toContain('STARSHIP'), { interval: 5 })
  renderFrame()
  expect(get('.ui-alarm').textContent).toContain('着陆翻转')
  expect(get('.ui-alarm').textContent).not.toContain('自定义节点')
  const flip = [...document.querySelectorAll<HTMLLIElement>('.ui-alarm li')].find(node => node.textContent?.includes('着陆翻转'))!
  flip.querySelector('button')!.click()
  renderFrame()
  expect(get('.ui-alarm').textContent).not.toContain('着陆翻转')
  get<HTMLButtonElement>('.ui-alarm__restore').click()
  renderFrame()
  expect(get('.ui-alarm').textContent).toContain('着陆翻转')
})

it('地球自动加速在倒计时后接管，实时截停、暂停观察、跳过等待与手动退出', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  const warp = get<HTMLButtonElement>('.ui-controlbar .ui-autowarp-toggle')
  const toast = get('.ui-alarm-toast')
  const tabs = document.querySelectorAll<HTMLButtonElement>('.ui-drawer [role="tab"]')
  tabs[tabs.length - 1]!.click()
  const time = get<HTMLInputElement>('.ui-alarm [name="time"]')
  time.value = '68.103'
  time.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  get<HTMLButtonElement>('.ui-button[data-speed="16"]').click()
  warp.click()
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  renderFrame()
  const max = get<HTMLSelectElement>('.ui-alarm__autowarp [name="maxRate"]')
  expect(max.value).toBe('4')
  expect([...max.options].map(option => option.value)).toEqual(['', '2', '4', '8', '16'])
  expect(renderFrame(100)[3]).toBeCloseTo(4.9)
  expect(selectedSpeed()).toBe('1×')
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  renderFrame()
  expect(advanceFrames(11_900)[0].t).toBeCloseTo(11.9, 8)
  expect(selectedSpeed()).toBe('1×')
  expect(toast.textContent).toContain('起飞观察')
  let t = advanceFrames(200)[0].t
  expect(selectedSpeed()).toBe('2×')
  expect(warp.getAttribute('aria-pressed')).toBe('true')
  for (let i = 0; i < 6; i++) t = renderFrame(100)[0].t
  expect(selectedSpeed()).toBe('4×')
  for (let i = 0; i < 200 && !toast.querySelector('.ui-alarm-toast__skip'); i++) t = renderFrame(100)[0].t
  expect(t).toBeCloseTo(65.1, 8)
  expect(selectedSpeed()).toBe('1×')
  expect(toast.textContent).toContain('到达节点：自定义节点 · 1× 观察中')
  expect(toast.querySelector('.ui-alarm-toast__skip')?.textContent).toBe('立即加速(15s)')
  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  play.click()
  expect(renderFrame(3000)[0].t).toBe(t)
  expect(toast.querySelector('.ui-alarm-toast__skip')?.textContent).toBe('立即加速(15s)')
  play.click()
  advanceFrames(1100)
  expect(toast.querySelector('.ui-alarm-toast__skip')?.textContent).toBe('立即加速(14s)')
  toast.querySelector<HTMLButtonElement>('.ui-alarm-toast__skip')!.click()
  renderFrame(100)
  expect(selectedSpeed()).toBe('4×')
  expect(toast.querySelector('.ui-alarm-toast__skip')).toBeNull()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
  renderFrame(100)
  expect(selectedSpeed()).toBe('8×')
  expect(warp.getAttribute('aria-pressed')).toBe('false')
  expect(toast.textContent).toBe('已手动调整倍速，自动加速已关闭')
  warp.click()
  get<HTMLButtonElement>('.ui-button[data-speed="8"]').click()
  renderFrame(100)
  expect(warp.getAttribute('aria-pressed')).toBe('false')
  expect(selectedSpeed()).toBe('8×')
})

it.each([['F9_RTLS', true], ['SHIP_CATCH', false]] as const)(
  '%s 的立即加速可以跳过起飞保护，飞船再入直接加速', async (mission, hasGrace) => {
    history.replaceState(null, '', `#sim/${mission}`)
    await start()
    get<HTMLButtonElement>('.ui-controlbar .ui-autowarp-toggle').click()
    get<HTMLButtonElement>('.ui-controlbar__play').click()
    get<HTMLButtonElement>('.ui-countdown__skip').click()
    const before = renderFrame(100)[0].t
    const skip = get<HTMLButtonElement>('.ui-alarm-toast__skip')
    if (hasGrace) {
      expect(selectedSpeed()).toBe('1×')
      expect(skip).not.toBeNull()
      skip.click()
      expect(renderFrame(100)[0].t - before).toBeCloseTo(0.4, 8)
      expect(selectedSpeed()).toBe('4×')
    } else {
      expect(skip).toBeNull()
      expect(selectedSpeed()).toBe('2×')
    }
  },
)

it('地球已进入着陆点火时，关闭终段闹钟也能在回退和重启自动加速后保持观察倍速', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createFlightSession(missionConfig('F9_RTLS'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  await start()
  sim.stepBy(530)
  expect(sim.state.phase).toBe('LANDING_BURN')
  expect(sim.stopReason).toBeNull()
  get<HTMLButtonElement>('.ui-drawer [role="tab"]:last-child').click()
  renderFrame()
  for (const row of document.querySelectorAll('.ui-alarm li')) {
    if (['着陆点火', '着陆'].includes(row.querySelector('.ui-alarm__name')!.textContent!)) {
      row.querySelector<HTMLInputElement>('[role="switch"]')!.click()
    }
  }
  const time = get<HTMLInputElement>('.ui-alarm [name="time"]')
  time.value = '900'
  time.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  const auto = get<HTMLButtonElement>('.ui-controlbar .ui-autowarp-toggle')
  auto.click()
  renderFrame()
  expect(get('.ui-alarm__autowarp').textContent).toContain('终段保持')

  get<HTMLButtonElement>('[data-group-toggle="camera"]').click()
  const target = get<HTMLInputElement>('#ui-rewind-time')
  target.value = '529'
  target.form!.querySelector<HTMLButtonElement>('button')!.click()
  expect(sim.state.t).toBeCloseTo(529, 8)
  renderFrame()
  expect(get('.ui-alarm__autowarp').textContent).toContain('终段保持')
  get<HTMLButtonElement>('.ui-button[data-speed="16"]').click()
  renderFrame()
  expect(auto.getAttribute('aria-pressed')).toBe('false')
  auto.click()
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  expect(renderFrame(100)[0].t).toBeCloseTo(529.1, 8)
  expect(selectedSpeed()).toBe('1×')
}, 30_000)

it('重型猎鹰手动高倍速在节点提前量处截停，保留原提示', async () => {
  history.replaceState(null, '', '#sim/FH_TRIPLE')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createMultiVehicleSimulation(missionConfig('FH_TRIPLE'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(preview.renderMulti).toHaveBeenCalled())
  const time = get<HTMLInputElement>('.ui-alarm [name="time"]')
  time.value = '2.078'
  time.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  get<HTMLButtonElement>('.ui-button[data-speed="16"]').click()
  renderFrame()
  renderFrame(100)
  expect(sim.state.t).toBeCloseTo(0.075, 9)
  expect(selectedSpeed()).toBe('1×')
  expect(get('.ui-alarm-toast').textContent).toBe('到达闹钟节点：自定义节点（已自动降回 1×）')
})

it('侧助推器停稳后，闹钟和回退控件继续使用重型猎鹰任务钟', async () => {
  history.replaceState(null, '', '#sim/FH_TRIPLE')
  createKeybindings().setKeyboard('rewind15s', 'B')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createMultiVehicleSimulation(missionConfig('FH_TRIPLE'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(preview.renderMulti).toHaveBeenCalled())
  sim.stepBy(710)
  get<HTMLButtonElement>('.ui-booster-bar [data-target="sideLeft"]').click()
  renderFrame()
  const missionTime = sim.boosters.core.state.t
  expect(sim.boosters.sideLeft.stopReason).toBe('TOUCHDOWN')
  expect(sim.state.t).toBeLessThan(missionTime - 5)
  const alarm = get<HTMLInputElement>('.ui-alarm [name="time"]')
  alarm.value = String(Math.floor(missionTime - 2))
  alarm.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  get<HTMLButtonElement>('.ui-drawer [role="tab"]:last-child').click()
  renderFrame()
  const row = [...document.querySelectorAll('.ui-alarm li')].find(node => node.textContent?.includes('自定义节点'))!
  expect(row.textContent).toContain('已错过')

  get<HTMLButtonElement>('[data-group-toggle="camera"]').click()
  get<HTMLButtonElement>('.ui-controlhud [data-rewind-seconds="5"]').click()
  expect(preview.rewindTo.mock.lastCall?.[0]).toBeCloseTo(missionTime - 5, 8)
  renderFrame()
  const target = get<HTMLInputElement>('#ui-rewind-time')
  const submit = target.form!.querySelector<HTMLButtonElement>('button')!
  target.value = String(sim.boosters.core.state.t)
  submit.click()
  expect(target.getAttribute('aria-invalid')).toBe('true')
  target.value = String(Math.floor(missionTime - 6))
  submit.click()
  expect(target.hasAttribute('aria-invalid')).toBe(false)
  expect(preview.rewindTo.mock.lastCall?.[0]).toBeCloseTo(Number(target.value), 8)
  renderFrame()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  const elapsed = sim.boosters.core.state.t
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }))
  expect(preview.rewindTo.mock.lastCall?.[0]).toBeCloseTo(elapsed - 15, 8)
}, 30_000)

it('重型猎鹰在侧箭着陆时临时观察，随后提速追芯级，并在芯级终段保持', async () => {
  history.replaceState(null, '', '#sim/FH_TRIPLE')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createMultiVehicleSimulation(missionConfig('FH_TRIPLE'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(preview.renderMulti).toHaveBeenCalled())
  get<HTMLButtonElement>('.ui-drawer [role="tab"]:last-child').click()
  get<HTMLButtonElement>('.ui-controlbar .ui-autowarp-toggle').click()
  renderFrame()
  const watch = get<HTMLSelectElement>('.ui-alarm [name="watchRate"]')
  watch.value = '2'
  watch.dispatchEvent(new Event('change'))
  const status = get('.ui-alarm__warp-status')

  sim.stepBy(550)
  const landing = () => [sim.boosters.sideLeft.state.phase, sim.boosters.sideRight.state.phase]
    .some(phase => phase === 'LANDING_BURN' || phase === 'LEG_DEPLOY')
  while (!landing() && sim.missionTimeS < 700) sim.stepBy(1)
  expect(landing()).toBe(true)
  expect(sim.boosters.core.state.phase).not.toBe('LANDING_BURN')
  sim.setPaused(false)
  renderFrame(100)
  expect(selectedSpeed()).toBe('2×')
  expect(status.textContent).toContain('观察')
  while (sim.boosters.sideLeft.stopReason === null || sim.boosters.sideRight.stopReason === null) sim.stepBy(1)
  expect(sim.missionTimeS).toBeLessThan(690)
  renderFrame(100)
  expect(selectedSpeed()).toBe('4×')
  expect(status.textContent).toContain('巡航')

  sim.stepBy(725 - sim.missionTimeS)
  expect(sim.boosters.core.state.phase).toBe('LANDING_BURN')
  renderFrame(100)
  expect(selectedSpeed()).toBe('2×')
  expect(status.textContent).toBe('终段保持')
}, 30_000)

it('新谢泼德在开伞与推进模块着陆时临时观察，随后巡航至载人舱终段', async () => {
  history.replaceState(null, '', '#sim/NS_SUBORBITAL')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createFlightSession(missionConfig('NS_SUBORBITAL'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  await start()
  get<HTMLButtonElement>('.ui-drawer [role="tab"]:last-child').click()
  get<HTMLButtonElement>('.ui-controlbar .ui-autowarp-toggle').click()
  renderFrame()
  const watch = get<HTMLSelectElement>('.ui-alarm [name="watchRate"]')
  watch.value = '2'
  watch.dispatchEvent(new Event('change'))
  const status = get('.ui-alarm__warp-status')

  sim.stepBy(484)
  sim.setPaused(false)
  renderFrame(100)
  expect(sim.state.phase).toBe('LANDING_BURN')
  expect(sim.companion?.phase).toBe('DROGUE_DESCENT')
  expect(selectedSpeed()).toBe('2×')
  expect(status.textContent).toContain('观察')

  sim.stepBy(530 - sim.state.t)
  renderFrame(100)
  expect(sim.state.phase).toBe('TOUCHDOWN')
  expect(sim.companion?.phase).toBe('MAIN_CHUTE_DESCENT')
  expect(selectedSpeed()).toBe('4×')
  expect(status.textContent).toContain('巡航')

  sim.stepBy(659.7 - sim.state.t)
  renderFrame(100)
  expect(selectedSpeed()).toBe('2×')
  expect(status.textContent).toBe('终段保持')
  renderFrame(100)
  expect(sim.companion?.phase).toBe('RETRO_CUSHION')
  expect(get('.ui-arc__clock-task').textContent).toBe('反推缓冲')
  renderFrame(100)
  expect(sim.companion?.phase).toBe('TOUCHDOWN')
  expect(get('.ui-arc__clock-task').textContent).toBe('触地')
}, 30_000)

it('星舰由用户启动 3 秒再入接入倒计时，跳过与返回都能结束倒计时', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  get<HTMLButtonElement>('[data-vehicle="STARSHIP"]').click()
  await vi.waitFor(() => expect(get<HTMLButtonElement>('.lobby-select').disabled).toBe(false), { interval: 5 })
  prepare()
  const altitude = get<HTMLInputElement>('[data-param="entryAltitude"] input')
  altitude.value = '123'
  altitude.dispatchEvent(new Event('change'))
  const propellant = get<HTMLInputElement>('[data-param="initialPropellantMass"] input')
  propellant.value = '18'
  propellant.dispatchEvent(new Event('change'))
  expect(preview.applyConfig).toHaveBeenLastCalledWith(expect.objectContaining({
    vehicle: 'STARSHIP', entryInterface: expect.objectContaining({ altitude: 123_000 }), initialPropellantMass: 18_000,
  }))
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(preview.transitionFromShowcaseTo).toHaveBeenLastCalledWith('CHASE')
  expect(renderFrame()[3]).toBeUndefined()
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  const [initial, , actuator, remaining] = renderFrame()
  expect(initial.phase).toBe('HYPERSONIC_ENTRY')
  expect(remaining).toBe(3)
  expect(actuator.enginesFiring).toBe(0)
  expect(get('[data-fuel="main"]').textContent).toContain('18.00 t')
  expect(get('[data-fuel="main"]').textContent).toContain('100.0%')
  expect(get('[data-fuel="rcs"]').textContent).toContain('100.0%')
  expect(get('.ui-countdown').textContent).toContain('再入界面接入')
  expect(renderFrame(1000)[0].t).toBe(0)

  get<HTMLButtonElement>('.ui-top__summary').click()
  const summary = get<HTMLDialogElement>('.ui-param-summary')
  expect(summary.open).toBe(true)
  expect(summary.textContent).toContain('123 km')
  expect(summary.querySelector('input, select')).toBeNull()
  get<HTMLButtonElement>('.ui-param-summary button').click()
  get<HTMLButtonElement>('.ui-top__return').click()
  expect(get('.ui-root').dataset.view).toBe('HOME')
  expect(location.hash).toBe('#home')
  expect(get('.home-lobby').dataset.stage).toBe('select')
  expect(focusedVehicle()).toBe('STARSHIP')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  expect(renderFrame(3000)[3]).toBeUndefined()
  prepare()
  expect(altitude.value).toBe('123')

  get<HTMLButtonElement>('.lobby-launch').click()
  renderFrame()
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  renderFrame()
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  renderFrame()
  expect(renderFrame(100)[0].t).toBeCloseTo(0.1)
})

it('Hash 直达与前后导航恢复剖面，打开打靶时保持待机', async () => {
  history.replaceState(null, '', '#home/F9_ASDS')
  await start()
  expect(location.hash).toBe('#home')
  prepare()
  expect(get<HTMLButtonElement>('[data-mission="F9_ASDS"]').getAttribute('aria-pressed')).toBe('true')
  get<HTMLButtonElement>('.lobby-monte-carlo').click()
  expect(location.hash).toBe('#sim/F9_ASDS')
  expect(get('.ui-root').dataset.view).toBe('SIMULATION')
  expect(get<HTMLDialogElement>('.ui-monte-carlo-modal').open).toBe(true)
  expect(get('.ui-monte-carlo-modal .ui-monte-carlo')).not.toBeNull()
  expect(renderFrame(5000)[3]).toBeUndefined()
  expect(renderFrame(5000)[0].t).toBe(0)

  history.replaceState(null, '', '#home/SH_CATCH')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(get('.ui-root').dataset.view).toBe('HOME'), { interval: 5 })
  expect(focusedVehicle()).toBe('SUPER_HEAVY')
  expect(preview.applyConfigAsync).toHaveBeenLastCalledWith(missionConfig('SH_CATCH'), expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(renderFrame(3000)[0].t).toBe(0)
})

it('朱雀剖面在整备阶段切换，双语同步展台、场坪与飞行任务', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  const site = get('.lobby-horizon')
  const language = get<HTMLButtonElement>('.home-lobby .ui-lang-toggle')
  expect(site.textContent).toContain('卡纳维拉尔角')
  language.click()
  expect(site.textContent).toContain('Cape Canaveral')
  get<HTMLButtonElement>('[data-vehicle="SUPER_HEAVY"]').click()
  expect(site.textContent).toContain('Boca Chica')
  language.click()
  expect(site.textContent).toContain('博卡奇卡')

  get<HTMLButtonElement>('[data-vehicle="zhuque3"]').click()
  await vi.waitFor(() => expect(get<HTMLButtonElement>('.lobby-select').disabled).toBe(false), { interval: 5 })
  const minqin = get('.lobby-profile-seg [data-profile="ZQ3_DOWNRANGE"]')
  prepare()
  const target = get('.lobby-placement')
  expect(location.hash).toBe('#home')
  expect(preview.applyConfigAsync).toHaveBeenLastCalledWith(expect.objectContaining({
    vehicle: 'zhuque3', launchSite: expect.objectContaining({ name: 'LC-96B', biome: 'gobi_desert' }),
    targetSite: expect.objectContaining({ name: '民勤着陆坪', padShape: 'square' }),
  }), expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  expect(site.textContent).toContain('酒泉 LC-96B')
  expect(target.textContent).toContain('民勤')
  const configUpdates = preview.applyConfigAsync.mock.calls.length

  language.click()
  expect(site.textContent).toContain('Jiuquan LC-96B')
  expect(target.textContent).toContain('Minqin')
  expect(minqin.textContent).toBe('Minqin Downrange')
  expect(minqin.getAttribute('aria-pressed')).toBe('true')
  expect(preview.applyConfigAsync).toHaveBeenCalledTimes(configUpdates)

  get<HTMLButtonElement>('.lobby-profile [data-mission="ZQ3_RTLS"]').click()
  expect(get<HTMLButtonElement>('.lobby-launch').disabled).toBe(true)
  expect(get<HTMLButtonElement>('.lobby-monte-carlo').disabled).toBe(true)
  await vi.waitFor(() => expect(get<HTMLButtonElement>('.lobby-launch').disabled).toBe(false), { interval: 5 })
  expect(location.hash).toBe('#home')
  expect(preview.applyConfigAsync).toHaveBeenLastCalledWith(expect.objectContaining({
    vehicle: 'zhuque3', targetSite: expect.objectContaining({ name: '酒泉返场坪', padHalfSize: 30 }),
  }), expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(target.textContent).toContain('Jiuquan RTLS')
  language.click()
  expect(target.textContent).toContain('酒泉')
  expect(get('[data-mission="ZQ3_RTLS"]').getAttribute('aria-pressed')).toBe('true')

  get<HTMLButtonElement>('.lobby-launch').click()
  renderFrame()
  const recovery = get('.ui-statusbar__recovery')
  const milestones = () => [...document.querySelectorAll('.ui-arc__label')].map(node => node.textContent)
  expect(location.hash).toBe('#sim/ZQ3_RTLS')
  expect(recovery.textContent).toBe('酒泉返场回收')
  expect(milestones()).toContain('返场点火')
  get<HTMLButtonElement>('.ui-top .ui-lang-toggle').click()
  expect(recovery.textContent).toBe('Jiuquan RTLS')
  expect(milestones()).toContain('BOOSTBACK')
})

it('显示驳船迭代进度，离开大厅后取消任务并丢弃迟到的结果', async () => {
  history.replaceState(null, '', '#home/F9_ASDS')
  let resolve!: (value: unknown) => void
  const promise = new Promise(done => { resolve = done })
  worker.request.mockImplementationOnce((_type, _config, onProgress) => {
    onProgress(2, 82)
    return { requestId: 42, promise }
  })
  await start()
  prepare()
  get<HTMLButtonElement>('.lobby-solve').click()
  expect(get('.lobby-solve-status').textContent).toContain('第 2 次')
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(worker.cancel).toHaveBeenCalledWith(42)
  get<HTMLButtonElement>('.ui-top__return').click()
  resolve({ site: { name: '测试', latitude: 27, longitude: -74, elevation: 0 }, residual: 82, converged: true })
  await promise
  expect(get('.lobby-solve-status').textContent).toContain('预置解')
  expect(preview.applyConfigAsync).not.toHaveBeenCalled()
})

it.each([
  { converged: false, stalled: true, residual: 2.8, display: '残差地板 2.8 m' },
  { converged: false, stalled: false, residual: 12_345, display: '未收敛，已应用最优位置 12.3 km' },
])('应用驳船最优位置并报告实际状态（$display）', async ({ display, ...result }) => {
  history.replaceState(null, '', '#home/F9_ASDS')
  const site = { name: 'ASOG', latitude: 28.263, longitude: -73.468, elevation: 0 }
  const promise = Promise.resolve({ ...result, site })
  worker.request.mockReturnValueOnce({ requestId: 41, promise })
  await start()
  prepare()
  const solve = get<HTMLButtonElement>('.lobby-solve')
  solve.click()
  expect(solve.disabled).toBe(true)
  expect(get('.lobby-solve-status').textContent).toContain('解算中')
  await vi.waitFor(() => expect(solve.disabled).toBe(false), { interval: 5 })
  expect(get('.lobby-solve-status').textContent).toContain(display)
  expect(preview.applyConfigAsync).toHaveBeenLastCalledWith(expect.objectContaining({ droneShipSite: site }), expect.objectContaining({ signal: expect.any(AbortSignal) }))
})

it('双船布放回填两侧坐标并保留空芯级船位', async () => {
  history.replaceState(null, '', '#home/FH_DUAL_ASDS_EXPENDABLE')
  const sideLeftSite = { name: 'ASOG', latitude: 28.25, longitude: -72.5, elevation: 0 }
  const sideRightSite = { ...sideLeftSite, name: 'JRTI', latitude: 28.32 }
  worker.request.mockReturnValueOnce({ requestId: 41, promise: Promise.resolve({
    site: sideLeftSite, sideLeftSite, sideRightSite, residual: 2, converged: true,
  }) })
  await start()
  prepare()
  get<HTMLButtonElement>('.lobby-solve').click()
  await vi.waitFor(() => expect(preview.applyConfigAsync).toHaveBeenLastCalledWith(expect.objectContaining({
    droneShipSite: null, sideDroneShipLeftSite: sideLeftSite, sideDroneShipRightSite: sideRightSite,
  }), expect.objectContaining({ signal: expect.any(AbortSignal) })), { interval: 5 })
})

it('新格伦通过海收任务入口解算并加载新的 Jacklyn 船位', async () => {
  history.replaceState(null, '', '#home/NG_ASDS')
  const site = { name: 'LPV1 Jacklyn', latitude: 27.8, longitude: -74.1, elevation: 0 }
  worker.request.mockReturnValueOnce({ requestId: 41, promise: Promise.resolve({ site, residual: 1.2, converged: true }) })
  await start()
  prepare()
  const solve = get<HTMLButtonElement>('.lobby-solve')
  solve.click()
  expect(worker.request).toHaveBeenCalledWith('solveDroneShipSite', expect.objectContaining({
    vehicle: 'NEW_GLENN', recoveryMode: 'ASDS',
  }), expect.any(Function))
  await vi.waitFor(() => expect(get('.lobby-solve-status').textContent).toContain('27.800°, -74.100° · 已收敛 1.2 m'), { interval: 5 })
  expect(preview.applyConfigAsync).toHaveBeenLastCalledWith(expect.objectContaining({ droneShipSite: site }),
    expect.objectContaining({ signal: expect.any(AbortSignal) }))
})

it('位置解算完成后场站重建失败，仍可以重新解算', async () => {
  history.replaceState(null, '', '#home/F9_ASDS')
  worker.request.mockReturnValueOnce({
    requestId: 44,
    promise: Promise.resolve({ site: { name: 'ASOG', latitude: 28.263, longitude: -73.468, elevation: 0 }, converged: true, residual: 0 }),
  })
  await start()
  prepare()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  preview.applyConfigAsync.mockRejectedValueOnce(new Error('Station failed to load'))
  const solve = get<HTMLButtonElement>('.lobby-solve')
  solve.click()
  expect(solve.disabled).toBe(true)
  await vi.waitFor(() => expect(get('.lobby-notice').hidden).toBe(false), { interval: 5 })
  expect(solve.disabled).toBe(false)
  expect(get('.lobby-solve-status').textContent).not.toContain('解算中')
})

it('星舰 EI 解算读取当前草稿并将迭代结果回填大厅', async () => {
  history.replaceState(null, '', '#home/SHIP_CATCH')
  const entryInterface = { ...missionConfig('SHIP_CATCH').entryInterface!, altitude: 125_000 }
  const promise = Promise.resolve({ entryInterface, residual: 21_000, converged: true, elapsedMs: 12_000 })
  worker.request.mockImplementationOnce((_type, _config, onProgress) => {
    onProgress(1, 21_000)
    return { requestId: 43, promise }
  })
  await start()
  prepare()
  const altitude = get<HTMLInputElement>('[data-param="entryAltitude"] input')
  altitude.value = '123'
  altitude.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-solve').click()
  expect(worker.request).toHaveBeenCalledWith('solveEntryInterface', expect.objectContaining({
    entryInterface: expect.objectContaining({ altitude: 123_000 }),
  }), expect.any(Function))
  expect(get('.lobby-solve-status').textContent).toContain('第 1 次迭代')
  await promise
  expect(altitude.value).toBe('125')
  expect(get('.lobby-solve-status').textContent).toContain('已收敛')
})

it('载入打靶样本进入该发 3D 并等待启动，返回保留草稿并取消打靶', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  let progress!: (update: MonteCarloProgress) => void
  let cancel!: (error: DOMException) => void
  const promise = new Promise((_, reject) => { cancel = reject })
  worker.request.mockImplementationOnce((_type, _config, onProgress) => {
    progress = onProgress
    return { requestId: 50, promise }
  })
  worker.cancel.mockImplementationOnce(() => cancel(new DOMException('已取消', 'AbortError')))
  await start()
  prepare()
  const mass = get<HTMLInputElement>('[data-param="dryMass"] input')
  mass.value = '27000'
  mass.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-monte-carlo').click()
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.ui-monte-carlo-modal button')]
  buttons.find(button => button.textContent === '开始打靶')!.click()
  expect(worker.request).toHaveBeenCalledWith('runMonteCarlo', expect.objectContaining({
    baseConfig: expect.objectContaining({ dryMass: 27_000 }),
  }), expect.any(Function))
  const run: MonteCarloRunResult = {
    index: 1, seed: 11, verdict: 'SUCCESS', stopReason: 'TOUCHDOWN',
    eastErrorM: 3, northErrorM: 4, radialErrorM: 5, verticalSpeed: -1, horizontalSpeed: 2, tiltDeg: 3,
    propellantRemainingKg: 200, flightTimeS: 350, windSpeed: 5, windDirectionDeg: 75,
    dryMassKg: 26_000, initialPropellantMassKg: 411_000,
  }
  progress({ completed: 1, total: 20, latestRun: run, summary: computeMonteCarloSummary([run]) })
  const samples = get<HTMLSelectElement>('select[name="run"]')
  samples.value = '1'
  samples.dispatchEvent(new Event('change'))
  buttons.find(button => button.textContent === '载入该发复现')!.click()
  expect(get<HTMLDialogElement>('.ui-monte-carlo-modal').open).toBe(false)
  expect(preview.applyConfig).toHaveBeenLastCalledWith(expect.objectContaining({ dryMass: 26_000, windSpeed: 5 }))
  expect(renderFrame(5000)[3]).toBeUndefined()
  expect(renderFrame(100)[0].t).toBe(0)
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  expect(renderFrame()[3]).toBe(5)
  get<HTMLButtonElement>('.ui-top__return').click()
  expect(mass.value).toBe('27000')
  expect(worker.cancel).toHaveBeenCalledWith(50)
  await vi.waitFor(() => expect(get('.ui-monte-carlo-modal').textContent).toContain('已取消'))
})

it('减少动态效果时跳过镜头推进，仿真仍等待用户启动', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn() }))
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  prepare()
  expect(preview.setReducedMotion).toHaveBeenCalledWith(true)
  const viewport = get('.ui-viewport')
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1280, 720))
  viewport.dispatchEvent(new PointerEvent('pointermove', { clientX: 960, clientY: 180 }))
  expect(preview.setShowcaseParallax).not.toHaveBeenCalled()
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('CHASE')
  expect(preview.transitionFromShowcaseTo).not.toHaveBeenCalled()
  expect(renderFrame()[3]).toBeUndefined()
})

it('大厅按 C 不切机位，进入倒计时后 C 与 Shift+C 在纯净画面同样生效', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  const press = (key: string, shiftKey = false) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
  }
  press('c')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')

  prepare()
  get<HTMLButtonElement>('.lobby-launch').click()
  press(' ')
  expect(renderFrame()[3]).toBe(5)
  press('c')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('ONBOARD')
  expect(get('.ui-camerabar [aria-pressed="true"]').textContent).toBe('箭载(2)')

  press('h')
  expect(get('.ui-root').dataset.cleanHud).toBe('true')
  press('C', true)
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('CHASE')
  expect(renderFrame()[3]).toBe(5)
})

it('长征十号乙渲染帧接收仿真的网系快照', async () => {
  history.replaceState(null, '', '#sim/CZ10B_NET_CATCH')
  await start()
  expect(renderFrame()[4]).toMatchObject({ stage: 'STANDBY', cinchRatio: 0, hookDrop: 0 })
})

it.each([
  ['SUCCESS', 'SUCCESS', 'touchdown'],
  ['SUCCESS', 'HARD_LANDING', 'hard'],
  ['CRASH', 'HARD_LANDING', 'explosion'],
] as const)('一次性芯级任务等待回收完毕，侧箭 %s / %s 触发一次 %s', async (left, right, cue) => {
  history.replaceState(null, '', '#sim/FH_EXPENDABLE_CORE')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createMultiVehicleSimulation(missionConfig('FH_EXPENDABLE_CORE'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  const core: FlightOutcome = { verdict: 'EXPENDED', verticalSpeed: 0, horizontalSpeed: 0,
    targetMiss: 0, tiltAngle: 0, propellantRemaining: 0 }
  vi.spyOn(sim, 'outcome', 'get').mockReturnValue(core)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(preview.renderMulti).toHaveBeenCalled(), { interval: 5 })
  expect(audio.triggerImpact).not.toHaveBeenCalled()
  vi.spyOn(sim, 'multiOutcome', 'get').mockReturnValue({ core,
    sideLeft: { ...core, verdict: left }, sideRight: { ...core, verdict: right } })
  renderFrame()
  renderFrame()
  expect(audio.triggerImpact).toHaveBeenCalledExactlyOnceWith(cue, 120)
})

it('一次性芯级任务仅为两枚侧箭播放下降音爆', async () => {
  history.replaceState(null, '', '#sim/FH_EXPENDABLE_CORE')
  const sessions = await import('@/sim/multiSimulation')
  const sim = sessions.createMultiVehicleSimulation(missionConfig('FH_EXPENDABLE_CORE'))
  vi.spyOn(sessions, 'createFlightSession').mockReturnValue(sim)
  const descent = { ...sim.derived, altitude: 6000, verticalSpeed: -60, mach: 1.08 }
  for (const booster of Object.values(sim.boosters)) vi.spyOn(booster, 'derived', 'get').mockReturnValue(descent)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  preview.getAudioListenerPose.mockImplementation(id => ({ ...listener, cameraPosition: {
    x: id === 'core' ? 100 : id === 'sideLeft' ? 200 : 300, y: 0, z: 0 } }))
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(preview.renderMulti).toHaveBeenCalled(), { interval: 5 })
  sim.setPaused(false)
  renderFrame()
  descent.mach = 0.98
  renderFrame(100)
  expect(audio.triggerSonicBoom.mock.calls).toEqual([[200], [300]])
})


it('仅开放已上线天体，地球与小行星之间切换时触发淡出淡入转场', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  expect(get('.lobby-domain[data-domain="LUNAR_LANDING"]').dataset.status).toBe('ready')
  expect(document.querySelector('.lobby-domain[data-domain="MARS_EDL"]')).toBeNull()
  const select = (domain: string) => get<HTMLButtonElement>(`.lobby-domain[data-domain="${domain}"]`).click()
  select('ASTEROID_SAMPLING')
  expect(get('.ui-scene-fade').dataset.fading).toBe('true')
  expect(get('.lobby-rail .lobby-launch-direct').getAttribute('aria-busy')).toBe('true')
  await vi.waitFor(() => expect(location.hash).toBe('#/home/TW2_SAMPLING'), { timeout: 3_000 })
  await vi.waitFor(() => expect(get('.ui-scene-fade').dataset.fading).toBe('false'))
  renderFrame()
  expect(deepScene.renderShowcase).toHaveBeenCalled()
  select('EARTH_ROCKET')
  expect(get('.ui-scene-fade').dataset.fading).toBe('true')
  await vi.waitFor(() => expect(get('.home-lobby').dataset.domain).toBe('EARTH_ROCKET'), { timeout: 3_000 })
  await vi.waitFor(() => expect(get('.ui-scene-fade').dataset.fading).toBe('false'))
  expect(deepScene.dispose).toHaveBeenCalledOnce()
})

it('月球域懒加载场景，大厅确认布障后直接运行，退出时交还场景所有权', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  expect(createLunarScene).not.toHaveBeenCalled()
  get<HTMLButtonElement>('[role="tab"][data-domain="LUNAR_LANDING"]').click()
  await vi.waitFor(() => expect(location.hash).toBe('#/home/CE4_ORBITAL_DESCENT'), { timeout: 3_000 })
  await vi.waitFor(() => expect(get('.ui-scene-fade').dataset.fading).toBe('false'))
  expect(preview.dispose.mock.invocationCallOrder[0]).toBeLessThan(createLunarScene.mock.invocationCallOrder[0])
  prepare()
  get<HTMLButtonElement>('.lunar-lobby [aria-haspopup="dialog"][aria-controls]').click()
  const editor = get<HTMLDialogElement>('.lunar-lobby .lunar-obstacle-editor')
  editor.querySelector('canvas')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  ;[...editor.querySelectorAll('button')].find(button => button.textContent === '确认')!.click()
  expect(location.hash).toBe('#/mission/CE4_ORBITAL_DESCENT')
  expect(get('.ui-root').dataset.view).toBe('LUNAR')
  expect(lunarScene.setTerrain.mock.lastCall![0].obstacles).toContainEqual(expect.objectContaining({ id: 'custom-1' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
  expect(lunarScene.setCameraMode).toHaveBeenLastCalledWith('LCAM')
  get<HTMLButtonElement>('.lunar-top [aria-label="免责声明"]').click()
  expect(get<HTMLDialogElement>('.ui-disclaimer-modal').open).toBe(true)
  get<HTMLButtonElement>('.ui-disclaimer-modal .ui-info-modal__close').click()
  const quality = [...document.querySelectorAll<HTMLButtonElement>('.lunar-top .ui-top__tools button')]
    .find(button => button.textContent === '切换画质')!
  quality.click()
  expect(lunarScene.setQuality).toHaveBeenCalled()
  get<HTMLButtonElement>('.lunar-top .ui-top__return').click()
  expect(location.hash).toBe('#/home/CE4_ORBITAL_DESCENT')
  get<HTMLButtonElement>('[role="tab"][data-domain="ASTEROID_SAMPLING"]').click()
  await vi.waitFor(() => expect(location.hash).toBe('#/home/TW2_SAMPLING'), { timeout: 3_000 })
  expect(lunarScene.dispose).toHaveBeenCalledOnce()
  expect(document.querySelector('.lunar-hud')).toBeNull()
})

it('月球场景装配失败后恢复地球机库，可直接重试月球域', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  createLunarScene.mockImplementationOnce(() => { throw new Error('fixture: WebGL unavailable') })
  const moon = get<HTMLButtonElement>('[role="tab"][data-domain="LUNAR_LANDING"]')
  moon.click()
  await vi.waitFor(() => expect(get('.home-lobby').dataset.domain).toBe('EARTH_ROCKET'), { timeout: 3_000 })
  await vi.waitFor(() => expect(get('.ui-scene-fade').dataset.fading).toBe('false'))
  moon.click()
  await vi.waitFor(() => expect(location.hash).toBe('#/home/CE4_ORBITAL_DESCENT'), { timeout: 3_000 })
  expect(createLunarScene).toHaveBeenCalledTimes(2)
})

it('深空整备内换剖面后保留整备态，同一场景可返回机库再启动', async () => {
  history.replaceState(null, '', '#/home/TW2_SAMPLING')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.renderShowcase).toHaveBeenCalled())
  prepare()
  get<HTMLButtonElement>('.asteroid-lobby [data-profile="TW2_REHEARSAL_300M"]').click()
  await vi.waitFor(() => expect(location.hash).toBe('#/home/TW2_REHEARSAL_300M'))
  expect(get('.home-lobby').dataset.stage).toBe('prepare')
  expect(get('.asteroid-lobby [aria-pressed="true"]').dataset.profile).toBe('TW2_REHEARSAL_300M')
  get<HTMLButtonElement>('.asteroid-lobby .lobby-back').click()
  expect(get('.home-lobby').dataset.stage).toBe('select')
  get<HTMLButtonElement>('.lobby-rail .lobby-launch-direct').click()
  expect(location.hash).toBe('#/mission/TW2_REHEARSAL_300M')
  expect(createAsteroidScene).toHaveBeenCalledOnce()
})

it('切域前等候地球异步场景释放，复飞视图与地球首屏共用一个上下文位置', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await start()
  expect(createAsteroidScene).not.toHaveBeenCalled()
  const loading = deferred<{ applied: boolean }>()
  preview.applyConfigAsync.mockReturnValueOnce(loading.promise)
  get<HTMLButtonElement>('[data-vehicle="STARSHIP"]').click()
  get<HTMLButtonElement>('[role="tab"][data-domain="ASTEROID_SAMPLING"]').click()
  expect(preview.applyConfigAsync.mock.lastCall![1]?.signal?.aborted).toBe(true)
  expect(preview.dispose).not.toHaveBeenCalled()
  loading.resolve({ applied: false })
  await vi.waitFor(() => expect(location.hash).toBe('#/home/TW2_SAMPLING'), { timeout: 3_000 })
  expect(preview.dispose.mock.invocationCallOrder[0]).toBeLessThan(createAsteroidScene.mock.invocationCallOrder[0]!)
  renderFrame()
  expect(deepScene.renderShowcase).toHaveBeenCalled()
  expect(get('.home-lobby').dataset.stage).toBe('select')
  get<HTMLButtonElement>('.lobby-rail .lobby-launch-direct').click()
  expect(location.hash).toBe('#/mission/TW2_SAMPLING')
  expect(get<HTMLButtonElement>('.tw2-playback .ui-autowarp-toggle').getAttribute('aria-pressed')).toBe('true')
  renderFrame()
  renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(0.2)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }))
  expect(deepScene.setCameraMode).toHaveBeenLastCalledWith('NAV_CAMERA')
  expect(get('.ui-viewport').classList.contains('viewport--nav-mono')).toBe(true)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  expect(get<HTMLDialogElement>('.tw2-hud .ui-reset-confirm').open).toBe(true)
  expect(deepScene.resetView).not.toHaveBeenCalled()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }))
  expect(deepScene.resetView).toHaveBeenCalledOnce()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }))
  renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(0.2)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '.' }))
  renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(0.7)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ']' }))
  expect(get<HTMLSelectElement>('.tw2-hud select[data-speed]').value).toBe('4')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '[' }))
  expect(get<HTMLSelectElement>('.tw2-hud select[data-speed]').value).toBe('2')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c' }))
  expect(deepScene.setCameraMode).toHaveBeenLastCalledWith('SAMPLER_CAM')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'C', shiftKey: true }))
  expect(deepScene.setCameraMode).toHaveBeenLastCalledWith('NAV_CAMERA')
  get<HTMLButtonElement>('.tw2-top button[aria-label="免责声明"]').click()
  expect(get<HTMLDialogElement>('.ui-disclaimer-modal').open).toBe(true)
  get<HTMLButtonElement>('.ui-disclaimer-modal .ui-info-modal__close').click()
  get<HTMLButtonElement>('.tw2-top button').click()
  expect(location.hash).toBe('#/home/TW2_SAMPLING')
  get<HTMLButtonElement>('[role="tab"][data-domain="EARTH_ROCKET"]').click()
  await vi.waitFor(() => expect(location.hash).toBe('#home'))
  expect(deepScene.dispose.mock.invocationCallOrder[0]).toBeLessThan(createRendererAsync.mock.invocationCallOrder[1]!)
  expect(focusedVehicle()).toBe('FALCON9')
  expect(document.querySelector('.tw2-hud, .viewport--nav-mono, .viewport--nav-defocus')).toBeNull()
})

it('深空演练直链从待机开始，不创建地球渲染器，切换剖面保留同一场景', async () => {
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_300M')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled(), { timeout: 3_000 })
  expect(createRendererAsync).not.toHaveBeenCalled()
  expect(deepScene.render.mock.lastCall![0]).toMatchObject({ phase: 'HOVER_300M', t: 0 })
  expect(get<HTMLSelectElement>('.tw2-speed').options.length).toBe(10)
  get<HTMLButtonElement>('.tw2-hud .ui-top__drawer').click()
  get<HTMLButtonElement>('.tw2-drawer [role="tab"]:last-child').click()
  const max = get<HTMLSelectElement>('.tw2-hud .ui-alarm [name="maxRate"]')
  expect(max.value).toBe('')
  history.replaceState(null, '', '#/mission/TW2_SAMPLING')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(get<HTMLSelectElement>('.tw2-speed').options.length).toBe(6))
  expect(max.value).toBe('4')
  max.value = '8'
  max.dispatchEvent(new Event('change'))
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_300M')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(get<HTMLSelectElement>('.tw2-speed').options.length).toBe(10))
  expect(max.value).toBe('8')
  expect(createAsteroidScene).toHaveBeenCalledOnce()
  expect(deepScene.dispose).not.toHaveBeenCalled()
})

it('天问二号物理仿真在 0.5× 进入观察，手动选择倍速后退出', async () => {
  history.replaceState(null, '', '#/mission/TW2_SAMPLING')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled())
  const warp = get<HTMLButtonElement>('.tw2-playback .ui-autowarp-toggle')
  const toast = get('.tw2-hud .ui-alarm-toast')
  const time = get<HTMLInputElement>('.tw2-hud .ui-alarm [name="time"]')
  time.value = '3.105'
  time.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  get<HTMLButtonElement>('.tw2-hud .ui-top__drawer').click()
  get<HTMLButtonElement>('.tw2-drawer [role="tab"]:last-child').click()
  expect(warp.getAttribute('aria-pressed')).toBe('true')
  const watch = get<HTMLSelectElement>('.tw2-hud .ui-alarm__autowarp [name="watchRate"]')
  watch.value = '0.5'
  watch.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.tw2-playback [aria-keyshortcuts="Space"]').click()
  for (let i = 0; i < 5 && !toast.querySelector('.ui-alarm-toast__skip'); i++) renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(0.1, 8)
  expect(toast.textContent).toContain('0.5× 观察中')
  const select = get<HTMLSelectElement>('.tw2-speed')
  expect(select.value).toBe('0.5')
  select.value = '4'
  select.dispatchEvent(new Event('change'))
  expect(select.value).toBe('4')
  expect(warp.getAttribute('aria-pressed')).toBe('false')
  expect(toast.textContent).toBe('已手动调整倍速，自动加速已关闭')
})

it('天问二号回放在终段截停，跳转、回退和重启自动加速恢复终段保持', async () => {
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_REPLAY')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled())
  get<HTMLButtonElement>('.tw2-hud .ui-top__drawer').click()
  get<HTMLButtonElement>('.tw2-drawer [role="tab"]:last-child').click()
  const warp = get<HTMLButtonElement>('.tw2-playback .ui-autowarp-toggle')
  expect(warp.getAttribute('aria-pressed')).toBe('true')
  const settings = get('.tw2-hud .ui-alarm__autowarp')
  for (const [name, value] of [['maxRate', '512'], ['watchRate', '2'], ['holdSeconds', '30']]) {
    const select = settings.querySelector<HTMLSelectElement>(`[name="${name}"]`)!
    select.value = value
    select.dispatchEvent(new Event('change'))
  }
  const slider = get<HTMLInputElement>('.tw2-rehearsal-timeline input')
  function seek(t: string) {
    slider.value = t
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    renderFrame()
  }
  seek('14495.5')
  get<HTMLButtonElement>('.tw2-playback [aria-keyshortcuts="Space"]').click()
  renderFrame(100)
  renderFrame(100)
  renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(14496, 8)
  expect(settings.textContent).toContain('终段保持')
  expect(get<HTMLSelectElement>('.tw2-speed').value).toBe('2')
  seek('14540')
  expect(settings.textContent).toContain('终段保持')
  warp.click()
  const speed = get<HTMLSelectElement>('.tw2-speed')
  speed.value = '512'
  speed.dispatchEvent(new Event('change'))
  warp.click()
  expect(settings.textContent).toContain('终段保持')
  get<HTMLButtonElement>('.tw2-control-toggle').click()
  get<HTMLButtonElement>('.tw2-flight-control .ui-controlhud__shortcuts button').click()
  renderFrame()
  expect(deepScene.render.mock.lastCall![0].t).toBe(14535)
  expect(settings.textContent).toContain('终段保持')
  get<HTMLButtonElement>('.tw2-playback [aria-keyshortcuts="Space"]').click()
  renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(14535.2, 8)
  expect(speed.value).toBe('2')
  seek('100')
  expect(settings.textContent).toContain('待机')
  expect(get('.tw2-hud .ui-alarm-toast').textContent).toBe('')
  history.replaceState(null, '', '#/mission/TW2_SAMPLING')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(get<HTMLSelectElement>('.tw2-speed').options.length).toBe(6))
  expect(warp.getAttribute('aria-pressed')).toBe('true')
  expect(settings.querySelector<HTMLSelectElement>('[name="maxRate"]')!.value).toBe('4')
  expect(settings.querySelector<HTMLSelectElement>('[name="watchRate"]')!.value).toBe('2')
  expect(settings.querySelector<HTMLSelectElement>('[name="holdSeconds"]')!.value).toBe('30')
})

it('显式跳到回放节点会标记经过的闹钟，后续节点保持待触发', async () => {
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_REPLAY')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled())
  renderFrame()
  const slider = get<HTMLInputElement>('.tw2-rehearsal-timeline input')
  const seek = (time: number) => {
    slider.value = String(time)
    slider.dispatchEvent(new Event('input'))
  }
  get<HTMLButtonElement>('.tw2-hud .ui-top__drawer').click()
  get<HTMLButtonElement>('.tw2-drawer [role="tab"]:last-child').click()
  expect(get<HTMLButtonElement>('.tw2-playback .ui-autowarp-toggle').getAttribute('aria-pressed')).toBe('true')
  const rows = [...document.querySelectorAll('.tw2-hud .ui-alarm li')]
  for (const from of [0, 5630]) {
    seek(from)
    seek(3656)
    expect(rows.map(row => row.hasAttribute('data-triggered'))).toEqual([true, false, false, false, false, false, false])
    get<HTMLButtonElement>('.tw2-playback [aria-keyshortcuts="Space"]').click()
    renderFrame(100)
    expect(deepScene.render.mock.lastCall![0].t).toBeGreaterThan(3656)
    expect(get('.tw2-hud .ui-alarm-toast').textContent).not.toContain('到达节点')
  }
})

it('4 小时回放从后台恢复时只推进最近 100 ms', async () => {
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_REPLAY')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled())
  renderFrame()
  const speed = get<HTMLSelectElement>('.tw2-speed')
  speed.value = '512'
  speed.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.tw2-playback [aria-keyshortcuts="Space"]').click()
  renderFrame(300_000)
  expect(deepScene.render.mock.lastCall![0].t).toBeCloseTo(51.2, 8)
})

it('深空播放绑定 Enter 时，交互控件保留原生键盘激活', async () => {
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_REPLAY')
  expect(createKeybindings().setKeyboard('togglePause', 'Enter')).toBe(true)
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled())
  const hud = get('.tw2-hud')
  const link = document.createElement('a')
  link.href = '#reference'
  const toggle = document.createElement('button')
  toggle.setAttribute('role', 'switch')
  hud.append(link, toggle)
  for (const control of [get('.tw2-rail-right [data-camera]'), hud.querySelector('summary')!, link, toggle]) {
    control.focus()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    control.dispatchEvent(event)
    expect(event.defaultPrevented, control.outerHTML).toBe(false)
    renderFrame(100)
    expect(deepScene.render.mock.lastCall![0].t).toBe(0)
  }
  get('.ui-viewport').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  renderFrame(100)
  expect(deepScene.render.mock.lastCall![0].t).toBeGreaterThan(0)
})

it('鼠标点击 HUD 按钮后自动释放焦点，按 Space 正常播控且不影响地球默认关闭自动加速', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await start()
  const earthWarp = get<HTMLButtonElement>('.ui-controlbar .ui-autowarp-toggle')
  expect(earthWarp.getAttribute('aria-pressed')).toBe('false')
  const cameraBtn = get<HTMLButtonElement>('.ui-camerabar button')
  cameraBtn.focus()
  cameraBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  await Promise.resolve()
  expect(document.activeElement).not.toBe(cameraBtn)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
  renderFrame()
  expect(renderFrame(100)[3]).toBeCloseTo(4.9)
})

it('从复盘大厅启动，前后跳段并切回物理仿真时复用场景', async () => {
  history.replaceState(null, '', '#/home/TW2_REHEARSAL_REPLAY')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(deepScene.renderShowcase).toHaveBeenCalled())
  expect(get('.lobby-rail .lobby-launch-direct').textContent).toBe('开始 4h 实拍复盘')
  prepare()
  const lobby = get('.asteroid-lobby')
  expect(lobby.querySelectorAll('[data-profile]')).toHaveLength(3)
  expect(lobby.querySelector('.lobby-group')?.hasAttribute('hidden')).toBe(true)
  expect(get<HTMLButtonElement>('.asteroid-lobby .lobby-monte-carlo').disabled).toBe(true)
  get<HTMLButtonElement>('.asteroid-lobby .lobby-launch').click()
  expect(location.hash).toBe('#/mission/TW2_REHEARSAL_REPLAY')
  expect(get<HTMLSelectElement>('.tw2-speed').value).toBe('64')
  expect(deepScene.setReplayPath.mock.lastCall?.map(points => points.length)).toEqual([548, 548])
  const timeline = get('.tw2-rehearsal-timeline')
  const final = [...timeline.querySelectorAll('button')].find(button => button.textContent === '终末下降')!
  final.click()
  renderFrame()
  expect(deepScene.render.mock.lastCall![0]).toMatchObject({ t: 13310, phase: 'CO_ROTATING_DESCENT' })
  expect(deepScene.renderModelView.mock.lastCall![1]).toMatchObject({ frame: { seq: 472 }, useReconstructedPose: true })
  const slider = get<HTMLInputElement>('.tw2-rehearsal-timeline input')
  slider.value = '100.5'
  slider.dispatchEvent(new Event('input', { bubbles: true }))
  renderFrame()
  expect(deepScene.render.mock.lastCall![0]).toMatchObject({ t: 100.5, phase: 'HOVER_300M' })
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))
  expect(get('.tw2-guides-legend').hasAttribute('hidden')).toBe(true)
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }))

  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_300M')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  await vi.waitFor(() => expect(timeline.hasAttribute('hidden')).toBe(true))
  renderFrame()
  expect(deepScene.render.mock.lastCall![0]).toMatchObject({ t: 0, phase: 'HOVER_300M' })
  expect(deepScene.renderModelView.mock.lastCall![1]).toMatchObject({ useReconstructedPose: false })
  expect(createAsteroidScene).toHaveBeenCalledOnce()
  expect(createRendererAsync).not.toHaveBeenCalled()
})

it('引擎预热时更新哈希，完成后进入最新任务', async () => {
  const loading = deferred<typeof preview>()
  createRendererAsync.mockReturnValueOnce(loading.promise)
  history.replaceState(null, '', '#home/F9_RTLS')
  await import('./main')
  renderFrame()
  await vi.waitFor(() => expect(createRendererAsync).toHaveBeenCalledOnce())
  history.replaceState(null, '', '#/mission/TW2_REHEARSAL_300M')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  loading.resolve(preview)
  await vi.waitFor(() => expect(deepScene.render).toHaveBeenCalled())
  expect(location.hash).toBe('#/mission/TW2_REHEARSAL_300M')
  expect(preview.dispose).toHaveBeenCalledOnce()
})
