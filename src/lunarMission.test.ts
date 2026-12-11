// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import type { LunarSceneController } from '@/render/lunar'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarMission } from './lunarMission'

afterEach(() => { document.body.replaceChildren(); resetLocaleForTests() })

function mountMission(config = defaultLunarSimConfig()) {
  setLocale('zh')
  const root = document.createElement('main')
  const viewport = document.createElement('div')
  root.append(viewport)
  document.body.append(root)
  const scene = {
    render: vi.fn<LunarSceneController['render']>(), setTerrain: vi.fn(), reset: vi.fn(),
    setCameraMode: vi.fn(), dispose: vi.fn(),
  }
  const onFlight = vi.fn(), applied = vi.fn()
  const mission = createLunarMission(viewport, scene as unknown as LunarSceneController, config, vi.fn(), onFlight, applied)
  return { root, scene, mission, config, onFlight, applied }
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
  button('单步').click()
  expect(scene.render.mock.lastCall![0].t).toBe(0.005)
  const camera = hud.querySelector<HTMLSelectElement>('select[aria-label="机位"]')!
  camera.value = 'SPLIT'
  camera.dispatchEvent(new Event('change'))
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
  const auto = root.querySelector<HTMLButtonElement>('.lunar-hud__auto-warp')!
  mission.start(config, true)
  expect(auto?.getAttribute('aria-pressed')).toBe('true')
  expect(Array.from(speed.options).map(option => Number(option.value))).toEqual([0.25, 0.5, 1, 2, 4, 8, 16, 32])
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
  const radar = root.querySelector<HTMLCanvasElement>('.lunar-hud__radar')!
  const activeLayer = () => root.querySelector('.lunar-hud__radar-tabs [aria-pressed="true"]')?.getAttribute('data-layer')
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

  const timeline = root.querySelector<HTMLInputElement>('.lunar-hud__footer input[type="range"]')!
  timeline.value = String(watchTimes.get('optical')! + 1)
  timeline.dispatchEvent(new Event('change'))
  expect(activeLayer()).toBe('optical')
  expect(radar.hidden).toBe(false)
  mission.dispose()
}, 15_000)
