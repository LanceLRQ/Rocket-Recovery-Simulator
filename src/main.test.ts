// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Renderer } from '@/render'
import { computeMonteCarloSummary, type MonteCarloProgress, type MonteCarloRunResult } from '@/sim/monteCarlo'
import { missionConfig } from '@/vehicle/missions'

const preview = vi.hoisted(() => ({
  render: vi.fn<Renderer['render']>(),
  setCameraMode: vi.fn(),
  transitionFromShowcaseTo: vi.fn(),
  resetTrajectory: vi.fn(),
  rewindTo: vi.fn<Renderer['rewindTo']>(),
  setPredictedPath: vi.fn(),
  setImpactError: vi.fn(),
  setCatchMechanism: vi.fn(),
  applyConfig: vi.fn(),
  setShowcaseParallax: vi.fn(),
  setReducedMotion: vi.fn(),
  setNightMode: vi.fn(),
  setQuality: vi.fn(),
  setCameraShakeEnabled: vi.fn(),
}))
const worker = vi.hoisted(() => ({ request: vi.fn(), cancel: vi.fn() }))
const DISCLAIMER_ACK_KEY = 'landing-sim-disclaimer-ack-v1'
vi.mock('@/render', () => ({ createRenderer: () => preview }))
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
})

function renderFrame(elapsedMs = 0): Parameters<Renderer['render']> {
  nowMs += elapsedMs
  for (const draw of frames.splice(0)) draw(nowMs)
  return preview.render.mock.lastCall!
}

const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const selectedSpeed = () => get('[data-speed][aria-pressed="true"]')?.textContent

it('HUD 回退保留机位和倍速并立即暂停，回到零秒后重新进入待发倒计时', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await import('./main')
  renderFrame()
  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  get<HTMLButtonElement>('[data-group-toggle="playback"]').click()
  get<HTMLButtonElement>('.ui-controlhud [aria-keyshortcuts="ArrowRight"]').click()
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
  await import('./main')
  expect(get('.ui-root').dataset.view).toBe(view)
  expect(get<HTMLDialogElement>('.ui-disclaimer-modal').open).toBe(true)
})

it('飞行中切换语言保留倒计时、飞行时间和已打开的决策日志', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await import('./main')
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  renderFrame()
  const play = get<HTMLButtonElement>('.ui-controlbar__play')
  play.click()
  renderFrame()
  const [, , , remaining] = renderFrame(2400)
  expect(remaining).toBeCloseTo(2.6)
  const stage = get('.ui-countdown__stage')
  expect(stage.textContent).toBe('点火建压')

  get<HTMLButtonElement>('.ui-top .ui-lang-toggle').click()
  expect(stage.textContent).toBe('IGNITION')
  expect(play.textContent).toBe('Cancel')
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

it.each(['/', '#home/INVALID', '#sim/INVALID'])('%s 缺少有效任务时选择长征十号乙网系回收', async (url) => {
  history.replaceState(null, '', url)
  await import('./main')
  expect(get('.ui-top__mission').textContent).toBe('LONG MARCH 10B · 海上网系回收')
  if (url.startsWith('#sim/')) {
    expect(get('.ui-root').dataset.view).toBe('SIMULATION')
  } else {
    expect(get('.ui-root').dataset.view).toBe('HOME')
    expect(get('.lobby-vehicle[aria-pressed="true"]').dataset.vehicle).toBe('CZ10B')
  }
})

it('猎鹰 9 号大厅待机，启动自动建压；地面倒计时按墙钟，节点闹钟仍让 16× 降回 1×', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await import('./main')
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

  get<HTMLButtonElement>('.lobby-launch').click()
  expect(get('.ui-root').dataset.view).toBe('SIMULATION')
  expect(location.hash).toBe('#sim/F9_RTLS')
  expect(preview.transitionFromShowcaseTo).toHaveBeenLastCalledWith('CHASE')
  expect(renderFrame(500)[5]).toBe(0)
  const clock = get('.ui-arc__clock-time')
  const countdown = get('.ui-countdown')
  expect(clock.textContent).toBe('T-00:05')
  expect(countdown.textContent).toContain('压紧臂锁定')
  const speeds = [...document.querySelectorAll<HTMLButtonElement>('.ui-button--scale')]
  speeds.find(button => button.textContent === '16×')!.click()
  const [building, , buildingActuator] = renderFrame(2400)
  expect(building).toEqual(atPad)
  expect(buildingActuator.enginesFiring).toBe(9)
  expect(buildingActuator.throttleActual).toBeCloseTo(0.5, 9)
  expect(countdown.textContent).toContain('点火建压')
  expect(selectedSpeed()).toBe('16×')

  get<HTMLButtonElement>('.ui-controlbar__play').click()
  const [cancelled, , cancelledActuator] = renderFrame(1)
  expect(cancelled).toEqual(atPad)
  expect(cancelledActuator.enginesFiring).toBe(0)
  expect(clock.textContent).toBe('T+00:00:00')
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  renderFrame()
  const [released, , releasedActuator, remaining] = renderFrame(5000)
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
  await import('./main')
  const duration = get<HTMLInputElement>('[data-param="countdownDurationS"] input')
  expect(duration?.value).toBe('00:00:05')
  duration.value = '01:30:00'
  duration.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(renderFrame()[3]).toBe(5400)
  const [waiting, , actuator, remaining] = renderFrame(1500)
  expect(waiting.t).toBe(0)
  expect(remaining).toBe(5398.5)
  expect(actuator).toMatchObject({ enginesFiring: 0, throttleActual: 0 })
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  renderFrame()
  expect(renderFrame(100)[0].t).toBeCloseTo(0.1)

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  get<HTMLButtonElement>('.ui-controlbar__play').click()
  expect(renderFrame()[3]).toBe(5400)
})

it('首页设为零时启动直接进入飞行', async () => {
  await import('./main')
  const duration = get<HTMLInputElement>('[data-param="countdownDurationS"] input')
  expect(duration).not.toBeNull()
  duration.value = '0'
  duration.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(renderFrame()[3]).toBeUndefined()
  expect(renderFrame(100)[0].t).toBeCloseTo(0.1)
})

it('自定义闹钟触发后可重跑，切换任务时装入对应预设', async () => {
  history.replaceState(null, '', '#sim/F9_RTLS')
  await import('./main')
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
  renderFrame()
  expect(get('.ui-alarm li').textContent).toContain('自定义节点')
  expect(get('.ui-alarm li').textContent).toContain('等待中')
  expect(get('.ui-alarm-toast').textContent).toBe('')

  history.replaceState(null, '', '#sim/SHIP_CATCH')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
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

it('星舰自动执行 3 秒再入接入倒计时，跳过与返回都能结束倒计时', async () => {
  await import('./main')
  get<HTMLButtonElement>('[data-vehicle="STARSHIP"]').click()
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
  expect(location.hash).toBe('#home/SHIP_CATCH')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  expect(renderFrame(3000)[3]).toBeUndefined()
  expect(altitude.value).toBe('123')

  get<HTMLButtonElement>('.lobby-launch').click()
  renderFrame()
  get<HTMLButtonElement>('.ui-countdown__skip').click()
  renderFrame()
  expect(renderFrame(100)[0].t).toBeCloseTo(0.1)
})

it('Hash 直达与前后导航恢复剖面，打开打靶时保持待机', async () => {
  history.replaceState(null, '', '#home/F9_ASDS')
  await import('./main')
  expect(get<HTMLButtonElement>('[data-mission="F9_ASDS"]').getAttribute('aria-pressed')).toBe('true')
  get<HTMLButtonElement>('.lobby-monte-carlo').click()
  expect(location.hash).toBe('#sim/F9_ASDS')
  expect(get('.ui-root').dataset.view).toBe('SIMULATION')
  expect(get('.ui-drawer__pane--active .ui-monte-carlo')).not.toBeNull()
  expect(renderFrame(5000)[3]).toBeUndefined()
  expect(renderFrame(5000)[0].t).toBe(0)

  history.replaceState(null, '', '#home/SH_CATCH')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(get('.ui-root').dataset.view).toBe('HOME')
  expect(get<HTMLButtonElement>('[data-vehicle="SUPER_HEAVY"]').getAttribute('aria-pressed')).toBe('true')
  expect(preview.applyConfig).toHaveBeenLastCalledWith(missionConfig('SH_CATCH'))
  expect(renderFrame(3000)[0].t).toBe(0)
})

it('直选朱雀场坪同步展台和参数，切换语言保留同一剖面与展台', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  await import('./main')
  const { resetLocaleForTests } = await import('@/i18n')
  onTestFinished(resetLocaleForTests)
  const site = get('.lobby-site')
  const language = get<HTMLButtonElement>('.home-lobby .ui-lang-toggle')
  expect(site.textContent).toContain('卡纳维拉尔角')
  language.click()
  expect(site.textContent).toContain('Cape Canaveral')
  get<HTMLButtonElement>('[data-vehicle="SUPER_HEAVY"]').click()
  expect(site.textContent).toContain('Boca Chica')
  language.click()
  expect(site.textContent).toContain('博卡奇卡')

  const minqin = get<HTMLButtonElement>('.lobby-dock [data-profile="ZQ3_DOWNRANGE"]')
  expect(minqin).not.toBeNull()
  minqin.click()
  const target = get('.lobby-placement')
  expect(location.hash).toBe('#home/ZQ3_DOWNRANGE')
  expect(preview.applyConfig).toHaveBeenLastCalledWith(expect.objectContaining({
    vehicle: 'zhuque3', launchSite: expect.objectContaining({ name: 'LC-96B', biome: 'gobi_desert' }),
    targetSite: expect.objectContaining({ name: '民勤着陆坪', padShape: 'square' }),
  }))
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')
  expect(site.textContent).toContain('酒泉 LC-96B')
  expect(target.textContent).toContain('民勤')
  const configUpdates = preview.applyConfig.mock.calls.length

  language.click()
  expect(site.textContent).toContain('Jiuquan LC-96B')
  expect(target.textContent).toContain('Minqin')
  expect(minqin.textContent).toBe('Minqin Downrange')
  expect(minqin.getAttribute('aria-pressed')).toBe('true')
  expect(preview.applyConfig).toHaveBeenCalledTimes(configUpdates)

  get<HTMLButtonElement>('.lobby-dock [data-profile="ZQ3_RTLS"]').click()
  expect(location.hash).toBe('#home/ZQ3_RTLS')
  expect(preview.applyConfig).toHaveBeenLastCalledWith(expect.objectContaining({
    vehicle: 'zhuque3', targetSite: expect.objectContaining({ name: '酒泉返场坪', padHalfSize: 30 }),
  }))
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
  await import('./main')
  get<HTMLButtonElement>('.lobby-solve').click()
  expect(get('.lobby-solve-status').textContent).toContain('第 2 次')
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(worker.cancel).toHaveBeenCalledWith(42)
  get<HTMLButtonElement>('.ui-top__return').click()
  resolve({ site: { name: '测试', latitude: 27, longitude: -74, elevation: 0 }, residual: 82, converged: true })
  await promise
  expect(get('.lobby-solve-status').textContent).toContain('预置解')
  expect(preview.applyConfig.mock.lastCall?.[0].droneShipSite).toEqual(missionConfig('F9_ASDS').droneShipSite)
})

it.each([
  { converged: false, stalled: true, residual: 2.8, display: '残差地板 2.8 m' },
  { converged: false, stalled: false, residual: 12_345, display: '未收敛，已应用最优位置 12.3 km' },
])('应用驳船最优位置并报告实际状态（$display）', async ({ display, ...result }) => {
  history.replaceState(null, '', '#home/F9_ASDS')
  const site = { name: 'ASOG', latitude: 28.263, longitude: -73.468, elevation: 0 }
  const promise = Promise.resolve({ ...result, site })
  worker.request.mockReturnValueOnce({ requestId: 41, promise })
  await import('./main')
  const solve = get<HTMLButtonElement>('.lobby-solve')
  solve.click()
  expect(solve.disabled).toBe(true)
  expect(get('.lobby-solve-status').textContent).toContain('解算中')
  await promise
  expect(solve.disabled).toBe(false)
  expect(get('.lobby-solve-status').textContent).toContain(display)
  expect(preview.applyConfig).toHaveBeenLastCalledWith(expect.objectContaining({ droneShipSite: site }))
})

it('星舰 EI 解算读取当前草稿并将迭代结果回填大厅', async () => {
  history.replaceState(null, '', '#home/SHIP_CATCH')
  const entryInterface = { ...missionConfig('SHIP_CATCH').entryInterface!, altitude: 125_000 }
  const promise = Promise.resolve({ entryInterface, residual: 21_000, converged: true, elapsedMs: 12_000 })
  worker.request.mockImplementationOnce((_type, _config, onProgress) => {
    onProgress(1, 21_000)
    return { requestId: 43, promise }
  })
  await import('./main')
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

it('载入打靶样本直接进入该发 3D 倒计时，返回保留草稿并取消打靶', async () => {
  history.replaceState(null, '', '#home/F9_RTLS')
  let progress!: (update: MonteCarloProgress) => void
  let cancel!: (error: DOMException) => void
  const promise = new Promise((_, reject) => { cancel = reject })
  worker.request.mockImplementationOnce((_type, _config, onProgress) => {
    progress = onProgress
    return { requestId: 50, promise }
  })
  worker.cancel.mockImplementationOnce(() => cancel(new DOMException('已取消', 'AbortError')))
  await import('./main')
  const mass = get<HTMLInputElement>('[data-param="dryMass"] input')
  mass.value = '27000'
  mass.dispatchEvent(new Event('change'))
  get<HTMLButtonElement>('.lobby-monte-carlo').click()
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.ui-drawer button')]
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
  expect(get('.ui-root').dataset.drawer).toBe('closed')
  expect(preview.applyConfig).toHaveBeenLastCalledWith(expect.objectContaining({ dryMass: 26_000, windSpeed: 5 }))
  expect(renderFrame()[3]).toBe(5)
  get<HTMLButtonElement>('.ui-top__return').click()
  expect(mass.value).toBe('27000')
  expect(worker.cancel).toHaveBeenCalledWith(50)
  await vi.waitFor(() => expect(get('.ui-drawer').textContent).toContain('已取消'))
})

it('减少动态效果时跳过镜头推进，仿真仍自动倒计时', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn() }))
  await import('./main')
  expect(preview.setReducedMotion).toHaveBeenCalledWith(true)
  const viewport = get('.ui-viewport')
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1280, 720))
  viewport.dispatchEvent(new PointerEvent('pointermove', { clientX: 960, clientY: 180 }))
  expect(preview.setShowcaseParallax).not.toHaveBeenCalled()
  get<HTMLButtonElement>('.lobby-launch').click()
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('CHASE')
  expect(preview.transitionFromShowcaseTo).not.toHaveBeenCalled()
  expect(renderFrame()[3]).toBe(5)
})

it('大厅按 C 不切机位，进入倒计时后 C 与 Shift+C 在纯净画面同样生效', async () => {
  await import('./main')
  const press = (key: string, shiftKey = false) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
  }
  press('c')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('SHOWCASE')

  get<HTMLButtonElement>('.lobby-launch').click()
  expect(renderFrame()[3]).toBe(5)
  press('c')
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('ONBOARD')
  expect(get('.ui-camerabar [aria-pressed="true"]').textContent).toBe('2 箭载')

  press('h')
  expect(get('.ui-root').dataset.cleanHud).toBe('true')
  press('C', true)
  expect(preview.setCameraMode).toHaveBeenLastCalledWith('CHASE')
  expect(renderFrame()[3]).toBe(5)
})

it('长征十号乙渲染帧接收仿真的网系快照', async () => {
  history.replaceState(null, '', '#sim/CZ10B_NET_CATCH')
  await import('./main')
  expect(renderFrame()[4]).toMatchObject({ stage: 'STANDBY', cinchRatio: 0, hookDrop: 0 })
})
