// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createKeybindings } from '@/app/keybindings'
import type { LunarSceneController } from '@/render/lunar'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarMission } from './lunarMission'

afterEach(() => { document.body.replaceChildren(); resetLocaleForTests(); vi.restoreAllMocks() })

function mountMission(config = defaultLunarSimConfig('CE4_HOVER_HDA')) {
  setLocale('zh')
  const root = document.createElement('main')
  const viewport = document.createElement('div')
  root.append(viewport)
  document.body.append(root)
  const scene = {
    render: vi.fn<LunarSceneController['render']>(), setTerrain: vi.fn(), reset: vi.fn(),
    setCameraMode: vi.fn(), resetView: vi.fn(), setTrajectoryVisible: vi.fn(), setHdaOverlayVisible: vi.fn(), dispose: vi.fn(),
  }
  const onFlight = vi.fn(), applied = vi.fn()
  const bindings = createKeybindings()
  const mission = createLunarMission(viewport, scene as unknown as LunarSceneController, config, vi.fn(), onFlight, applied,
    vi.fn(), vi.fn(), bindings)
  return { root, viewport, bindings, scene, mission, config, onFlight, applied }
}

it('挂载独立飞行 HUD，单步和切换机位后可确认障碍并重跑', () => {
  const { root, scene, mission, config, onFlight, applied } = mountMission()
  const hud = root.querySelector<HTMLElement>('.lunar-hud')!
  const button = (copy: string) => [...root.querySelectorAll('button')].find(node => node.textContent === copy)!

  mission.home()
  expect(hud.hidden).toBe(true)
  expect(scene.setCameraMode).toHaveBeenLastCalledWith('ORBIT')
  mission.start(config, false)
  expect(onFlight).toHaveBeenCalledOnce()
  expect(hud.hidden).toBe(false)
  button('飞行控制').click()
  button('单步 +0.5s').click()
  expect(scene.render.mock.lastCall![0].t).toBe(0.5)
  hud.querySelector<HTMLButtonElement>('[data-camera="SPLIT"]')!.click()
  expect(scene.setCameraMode).toHaveBeenLastCalledWith('SPLIT')

  button('布放月面障碍').click()
  const editor = root.querySelector<HTMLDialogElement>('.lunar-obstacle-editor')!
  expect(editor.open).toBe(true)
  editor.querySelector('canvas')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  button('确认').click()
  expect(applied).toHaveBeenCalledWith(expect.objectContaining({
    customObstacles: [expect.objectContaining({ kind: 'BOULDER', x: 0, y: 0 })],
  }))
  expect(onFlight).toHaveBeenCalledTimes(2)
  expect(scene.render.mock.lastCall![0].t).toBe(0)
  const terrain = scene.setTerrain.mock.lastCall![0]
  expect(terrain.obstacles.some((entry: { id: string }) => entry.id === 'custom-1')).toBe(true)
  mission.frame(0.1, 60)
  expect(scene.render.mock.lastCall![0].t).toBe(0.1)
  mission.dispose()
  expect(scene.dispose).toHaveBeenCalledOnce()
  expect(root.querySelector('.lunar-hud')).toBeNull()
})

it('完整下降默认自动加速，手动选择倍速后立即交还控制权', () => {
  const { root, scene, mission, config } = mountMission(defaultLunarSimConfig('CE4_FULL_DESCENT'))
  const speed = root.querySelector<HTMLSelectElement>('select[aria-label="播放倍速"]')!
  const auto = root.querySelector<HTMLButtonElement>('.ui-autowarp-toggle')!
  mission.start(config, true)
  expect(auto?.getAttribute('aria-pressed')).toBe('true')
  expect(Array.from(speed.options).map(option => Number(option.value))).toEqual([0.25, 0.5, 1, 2, 4, 8, 16, 32])
  root.querySelector<HTMLButtonElement>('.ui-alarm-toast__skip')!.click()
  for (let i = 0; i < 30; i++) mission.frame(0.1, 10)
  expect(speed.value).toBe('32')
  speed.value = '0.5'
  speed.dispatchEvent(new Event('change'))
  expect(auto.getAttribute('aria-pressed')).toBe('false')
  const at = scene.render.mock.lastCall![0].t
  mission.frame(0.1, 10)
  expect(scene.render.mock.lastCall![0].t - at).toBeCloseTo(0.05)
  mission.dispose()
})

it('完整下降在四个关键节点前回到 1×，并在激光首扫时切回精避障图层', () => {
  const { root, scene, mission, config } = mountMission(defaultLunarSimConfig('CE4_FULL_DESCENT'))
  const radar = root.querySelector<HTMLCanvasElement>('.lunar-hazard-dock canvas')!
  const activeLayer = () => root.querySelector('.lunar-hazard-dock .lunar-radar__tabs [aria-pressed="true"]')?.getAttribute('data-layer')
  mission.start(config, true)
  expect(activeLayer()).toBe('optical')
  expect(radar.hidden).toBe(true)

  const watchTimes = new Map<string, number>()
  const rates: { timeS: number; rate: number }[] = []
  let previous = scene.render.mock.lastCall![0]
  for (let i = 0; i < 6500 && previous.phase !== 'TOUCHDOWN' && previous.phase !== 'FAILED'; i++) {
    mission.frame(0.1, 10)
    const frame = scene.render.mock.lastCall![0]
    rates.push({ timeS: previous.t, rate: (frame.t - previous.t) / 0.1 })
    if (frame.phase === 'PITCH_UP' && previous.phase !== 'PITCH_UP') watchTimes.set('pitch-up', frame.t)
    if (frame.opticalScan && !previous.opticalScan) {
      watchTimes.set('optical', frame.t)
      expect(activeLayer()).toBe('optical')
      expect(radar.hidden).toBe(false)
    }
    if (frame.scanStartedAt !== undefined && previous.scanStartedAt === undefined) {
      watchTimes.set('LiDAR', frame.t)
      expect(activeLayer()).toBe('elevation')
    }
    if (frame.gammaCutoff && !previous.gammaCutoff) watchTimes.set('cutoff', frame.t)
    previous = frame
  }
  expect(previous.phase).toBe('TOUCHDOWN')
  expect([...watchTimes.keys()]).toEqual(['pitch-up', 'optical', 'LiDAR', 'cutoff'])
  const pitchUp = watchTimes.get('pitch-up')!
  expect(rates.filter(sample => sample.timeS >= pitchUp - 22 && sample.timeS < pitchUp)
    .some(sample => Math.abs(sample.rate - 16) < 0.01)).toBe(true)
  for (const timeS of watchTimes.values()) {
    const approachRates = rates.filter(sample => sample.timeS >= timeS - 1 && sample.timeS < timeS)
    expect(approachRates.length).toBeGreaterThan(1)
    for (const sample of approachRates) expect(sample.rate).toBeCloseTo(1)
  }

  root.querySelector<HTMLButtonElement>('.tw2-control-toggle')!.click()
  const timeline = root.querySelector<HTMLInputElement>('.lunar-flight-control [data-rewind]')!
  timeline.value = String(watchTimes.get('optical')! + 1)
  timeline.dispatchEvent(new Event('change'))
  root.querySelector<HTMLButtonElement>('.tw2-control-toggle')!.click()
  expect(activeLayer()).toBe('optical')
  expect(radar.hidden).toBe(false)
  mission.dispose()
}, 15_000)

it('开场和回退零秒均以 1× 观察，暂停不消耗倒计时，跳过仅对本次生效', () => {
  const { root, scene, mission, config } = mountMission(defaultLunarSimConfig())
  const toast = root.querySelector<HTMLElement>('.ui-alarm-toast')!
  const speed = root.querySelector<HTMLSelectElement>('select[data-speed]')!
  const time = () => scene.render.mock.lastCall![0].t
  mission.start(config, true)
  expect(toast.dataset.tone).toBe('observe')
  expect(toast.textContent).toContain('任务开始')
  expect(toast.textContent).toContain('立即加速(15s)')
  setLocale('en')
  expect(toast.textContent).toContain('Mission start')
  expect(toast.textContent).toContain('Skip wait')
  setLocale('zh')
  for (let i = 1; i <= 150; i++) {
    mission.frame(.1, 10)
    expect(time()).toBeCloseTo(i / 10, 6)
    expect(speed.value).toBe('1')
    expect(toast.dataset.tone).toBe('observe')
  }
  mission.frame(.1, 10)
  expect(Number(speed.value)).toBeGreaterThan(1)
  key('f')
  const rewind = root.querySelector<HTMLInputElement>('[data-rewind]')!
  rewind.value = '0'
  rewind.dispatchEvent(new Event('change'))
  key('f')
  expect(time()).toBe(0)
  expect(speed.value).toBe('1')
  mission.frame(.1, 10)
  expect(toast.textContent).toContain('立即加速(15s)')
  key(' ')
  for (let i = 0; i < 12; i++) mission.frame(.1, 10)
  expect(time()).toBeCloseTo(1.2)
  expect(toast.textContent).toContain('立即加速(14s)')
  toast.querySelector<HTMLButtonElement>('.ui-alarm-toast__skip')!.click()
  mission.frame(.1, 10)
  expect(Number(speed.value)).toBeGreaterThan(1)
  expect(time()).toBeGreaterThan(1.3)
  mission.start(config, true)
  mission.frame(.1, 10)
  expect(time()).toBeCloseTo(.1)
  expect(toast.textContent).toContain('立即加速(15s)')
  mission.dispose()
})

it('开场观察固定 1×，工程面板的观察倍速从后续节点生效', () => {
  const { root, scene, mission, config } = mountMission(defaultLunarSimConfig())
  mission.start(config, true)
  key('e')
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[3].click()
  const watch = root.querySelector<HTMLSelectElement>('[name=watchRate]')!
  watch.value = '2'
  watch.dispatchEvent(new Event('change'))
  const time = () => scene.render.mock.lastCall![0].t
  for (let i = 0; i < 150; i++) mission.frame(.1, 10)
  expect(time()).toBeCloseTo(15)
  for (let i = 0; i < 100 && time() < 45; i++) mission.frame(.1, 10)
  expect(time()).toBeGreaterThanOrEqual(45)
  expect(root.querySelector<HTMLSelectElement>('[data-speed]')!.value).toBe('2')
  mission.start(config, true)
  mission.frame(.1, 10)
  expect(time()).toBeCloseTo(.1)
  expect(root.querySelector('.ui-alarm-toast')!.textContent).toContain('1× 观察中')
  mission.dispose()
})

it.each([['CE4_ORBITAL_DESCENT', 64, 7], ['CE4_ELLIPTICAL_APPROACH', 64, 6]] as const)(
  '%s 使用多节点闹钟，巡航达到 %i× 并在点火前降至 1×', (profile, maxRate, count) => {
    const { root, scene, mission, config } = mountMission(defaultLunarSimConfig(profile))
    mission.start(config, true)
    const speed = root.querySelector<HTMLSelectElement>('select[aria-label="播放倍速"]')!
    root.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[3].click()
    const alarms = () => root.querySelectorAll('.ui-alarm__row')
    expect(alarms()).toHaveLength(count)
    expect(alarms()[0].querySelector('.ui-alarm__time')?.textContent).toBe('T+00:00')
    expect(alarms()[0].textContent).toContain('任务开始')
    expect(alarms()[0].querySelector('.ui-alarm__status')?.textContent).toBe('已触发')
    expect(alarms()[1].querySelector('.ui-alarm__status')?.textContent).toBe('等待中')
    expect(Number(Array.from(speed.options).at(-1)?.value)).toBe(maxRate)
    const toggle = root.querySelector<HTMLInputElement>('.ui-alarm__toggle')!
    toggle.click()
    expect(toggle.checked).toBe(false)
    root.querySelector<HTMLButtonElement>('.ui-alarm__restore')!.click()
    const form = root.querySelector<HTMLFormElement>('.lunar-hud .ui-alarm__form')!
    form.querySelector('input')!.value = '12'
    form.requestSubmit()
    expect(alarms()).toHaveLength(count + 1)
    alarms()[1].querySelector<HTMLButtonElement>('.ui-alarm__remove')!.click()
    expect(alarms()).toHaveLength(count)
    let peak = 1
    let previous = scene.render.mock.lastCall![0]
    const ignitions = []
    for (let i = 0; i < 1500 && previous.phase !== 'MAIN_BRAKING'; i++) {
      mission.frame(.1, 10)
      const frame = scene.render.mock.lastCall![0]
      peak = Math.max(peak, Number(speed.value))
      if (frame.phase !== previous.phase && (frame.phase === 'MAIN_BRAKING' || frame.phase === 'DEORBIT_BURN')) {
        expect(frame.t - previous.t).toBeCloseTo(.1, 5)
        expect(alarms()[ignitions.length + 1].querySelector('.ui-alarm__status')?.textContent).toBe('已触发')
        ignitions.push(frame.phase)
      }
      previous = frame
    }
    expect(peak).toBe(maxRate)
    expect(ignitions).toEqual(profile === 'CE4_ORBITAL_DESCENT' ? ['DEORBIT_BURN', 'MAIN_BRAKING'] : ['MAIN_BRAKING'])
    mission.dispose()
  })

function key(key: string, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

it('支持键盘和画布双击，输入框、原生按钮、对话框、大厅及释放后不抢占按键', () => {
  const { root, viewport, mission, config, scene, bindings, onFlight } = mountMission()
  const canvas = document.createElement('canvas')
  viewport.append(canvas)
  expect(key('.')).toBe(false)
  mission.start(config, false)
  expect(key(' ')).toBe(true)
  mission.frame(0.1, 60)
  expect(scene.render.mock.lastCall![0].t).toBeCloseTo(0.1)
  expect(key('.')).toBe(true)
  mission.frame(0.1, 60)
  expect(scene.render.mock.lastCall![0].t).toBeCloseTo(0.6)
  for (const [i, mode] of ['FOLLOW', 'LCAM', 'HEATMAP', 'SURFACE', 'ORBIT', 'SPLIT'].entries()) {
    expect(key(String(i + 1))).toBe(true)
    expect(scene.setCameraMode).toHaveBeenLastCalledWith(mode)
  }
  key('0')
  key('Home')
  canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  expect(scene.resetView).toHaveBeenCalledTimes(3)
  key('f')
  const control = root.querySelector<HTMLElement>('.lunar-flight-control')!
  expect(control.hidden).toBe(false)
  expect(key('r', control.querySelector('input')!)).toBe(false)
  expect(key(' ', control.querySelector('button')!)).toBe(false)
  key('f')
  key('g')
  expect(root.querySelector<HTMLElement>('.lunar-guidance')!.hidden).toBe(false)
  key('e')
  expect(root.querySelector<HTMLElement>('.lunar-drawer')!.hidden).toBe(false)
  key('h')
  expect(root.querySelector<HTMLElement>('.lunar-hud')!.dataset.clean).toBe('true')
  key('h')
  key('l')
  expect(root.querySelector<HTMLDialogElement>('.lunar-decision-modal')!.open).toBe(true)
  expect(key('r')).toBe(false)
  expect(key('Escape')).toBe(true)
  const menu = root.querySelector<HTMLDetailsElement>('.ui-top__tools')!
  menu.open = true
  expect(key('Escape')).toBe(true)
  expect(menu.open).toBe(false)
  key('r')
  expect(root.querySelector<HTMLDialogElement>('.ui-reset-confirm')!.open).toBe(true)
  expect(onFlight).toHaveBeenCalledOnce()
  key('Escape')
  bindings.setKeyboard('step', 'K')
  expect(key('.')).toBe(false)
  expect(key('k')).toBe(true)
  bindings.reset('keyboard')
  mission.home()
  expect(key(' ')).toBe(false)
  mission.dispose()
  canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  expect(scene.resetView).toHaveBeenCalledTimes(3)
})

it('悬停默认手动，1× 自定义闹钟、自动观察跳过和暂停时按墙钟过期的提示均生效', () => {
  const { root, mission, config, scene } = mountMission()
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  mission.start(config, true)
  const auto = root.querySelector<HTMLButtonElement>('.ui-autowarp-toggle')!
  expect(auto.getAttribute('aria-pressed')).toBe('false')
  const toast = root.querySelector('.ui-alarm-toast')!
  key('e')
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[3].click()
  const form = root.querySelector<HTMLFormElement>('.ui-alarm__form')!
  form.querySelector<HTMLInputElement>('[name=time]')!.value = '0.2'
  form.querySelector<HTMLInputElement>('[name=label]')!.value = '悬停检查'
  form.requestSubmit()
  for (let i = 0; i < 3; i++) mission.frame(.1, 60)
  expect(toast.textContent).toContain('悬停检查')
  auto.click()
  expect(auto.getAttribute('aria-pressed')).toBe('true')
  for (let i = 0; i < 150 && !toast.querySelector('.ui-alarm-toast__skip'); i++) mission.frame(.1, 60)
  expect(toast.textContent).toContain('立即加速')
  toast.querySelector<HTMLButtonElement>('.ui-alarm-toast__skip')!.click()
  expect(toast.textContent).not.toContain('立即加速')
  key(']')
  expect(auto.getAttribute('aria-pressed')).toBe('false')
  expect(toast.textContent).toContain('已手动调整倍速')
  key('[')
  key(' ')
  const time = scene.render.mock.lastCall![0].t
  now.mockReturnValue(4600)
  mission.frame(.1, 60)
  expect(toast.textContent).toBe('')
  expect(scene.render.mock.lastCall![0].t).toBe(time)
  mission.dispose()
})

it('调参重跑同步大厅配置、地形和飞行，普通重跑保留参数，复位恢复该剖面默认值', () => {
  const { mission, root, config, scene, applied, onFlight } = mountMission()
  mission.start(config, false)
  key('e')
  root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[3].click()
  const seed = root.querySelector<HTMLInputElement>('.lunar-params [name=seed]')!
  const click = (label: string) => [...root.querySelectorAll('button')].find(node => node.textContent === label)!.click()
  seed.value = '373'
  seed.dispatchEvent(new Event('change'))
  const terrain = scene.setTerrain.mock.lastCall![0]
  click('应用并重跑')
  key('Escape')
  expect(applied).not.toHaveBeenCalled()
  click('应用并重跑')
  click('确认重跑')
  expect(applied).toHaveBeenLastCalledWith({ ...config, seed: 373 })
  expect(scene.setTerrain.mock.lastCall![0]).not.toBe(terrain)
  key('r')
  click('确认重跑')
  expect(seed.value).toBe('373')
  click('复位重跑')
  click('确认重跑')
  expect(applied).toHaveBeenLastCalledWith(config)
  expect(seed.value).toBe('42')
  expect(onFlight).toHaveBeenCalledTimes(4)
  mission.dispose()
})
