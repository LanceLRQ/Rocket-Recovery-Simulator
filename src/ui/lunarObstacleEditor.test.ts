// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarObstacleEditor } from './lunarObstacleEditor'

afterEach(() => { document.body.replaceChildren(); resetLocaleForTests() })

it('点击布置和删除，以及确认前取消，都只改变编辑草稿', () => {
  setLocale('zh')
  const apply = vi.fn()
  const editor = createLunarObstacleEditor(apply)
  document.body.append(editor.element)
  const config = defaultLunarSimConfig()
  editor.open(config)
  const canvas = editor.element.querySelector('canvas')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 300, 300))
  const button = (text: string) => [...editor.element.querySelectorAll('button')].find(b => b.textContent === text)!
  const mouse = (button: number, x: number, y: number) =>
    canvas.dispatchEvent(new MouseEvent('pointerdown', { button, clientX: x, clientY: y }))
  mouse(0, 160, 170)
  expect(editor.element.textContent).toContain('1 个自定义障碍')
  expect(apply).not.toHaveBeenCalled()
  mouse(2, 160, 170)
  expect(editor.element.textContent).toContain('0 个自定义障碍')
  mouse(0, 160, 170)
  editor.dismiss()
  editor.open(config)
  expect(editor.element.textContent).toContain('0 个自定义障碍')
  canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  button('确认').click()
  expect(apply).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ kind: 'BOULDER', x: 0, y: 0, radiusM: 1.3, heightM: 0.9 }),
  ])
  expect(editor.element.open).toBe(false)
  expect(config.customObstacles).toEqual([])
  editor.dispose()
})

it('自动随机预览在相同任务配置中可复现，并限制在选定区域', () => {
  setLocale('en')
  const apply = vi.fn()
  const editor = createLunarObstacleEditor(apply)
  document.body.append(editor.element)
  const config = defaultLunarSimConfig()
  const button = (text: string) => [...editor.element.querySelectorAll('button')].find(b => b.textContent === text)!
  for (let i = 0; i < 2; i++) {
    editor.open(config)
    editor.element.querySelectorAll('select')[2].value = 'origin'
    button('Randomize').click()
    expect(editor.element.textContent).toContain('8 custom obstacles')
    button('Apply').click()
  }
  const samples = apply.mock.calls[0][0]
  expect(samples).toEqual(apply.mock.calls[1][0])
  expect(samples.every(({ x, y }: { x: number; y: number }) => Math.max(Math.abs(x), Math.abs(y)) <= 9)).toBe(true)
  editor.dispose()
})
