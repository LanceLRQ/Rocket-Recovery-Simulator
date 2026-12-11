// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import type { LunarSceneController } from '@/render/lunar'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarMission } from './lunarMission'

afterEach(() => { document.body.replaceChildren(); resetLocaleForTests() })

it('挂载独立飞行 HUD，单步和切换机位后可确认障碍并重跑', () => {
  setLocale('zh')
  const root = document.createElement('main')
  const viewport = document.createElement('div')
  root.append(viewport)
  document.body.append(root)
  const scene = {
    render: vi.fn<LunarSceneController['render']>(), setTerrain: vi.fn(), reset: vi.fn(),
    setCameraMode: vi.fn(), dispose: vi.fn(),
  }
  const config = defaultLunarSimConfig()
  const onHome = vi.fn(), onFlight = vi.fn(), applied = vi.fn()
  const mission = createLunarMission(viewport, scene as unknown as LunarSceneController, config, onHome, onFlight, applied)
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
