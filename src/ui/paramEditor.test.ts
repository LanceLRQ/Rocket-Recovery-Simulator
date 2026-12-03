// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createViewSettings } from './paramEditor'

it('模拟设置保留画质、灯光和机位，并随载具提供塔顶机位', () => {
  const callbacks = { onCameraChange: vi.fn(), onRenderQualityChange: vi.fn(), onNightModeChange: vi.fn() }
  const settings = createViewSettings('FALCON9', callbacks)
  document.body.append(settings.element)
  const select = settings.element.querySelector<HTMLSelectElement>('.ui-paramEditor__cameraSelect')!
  const quality = settings.element.querySelectorAll('select')[1]!
  const night = settings.element.querySelector('input')!
  expect([...select.options].map(option => option.value)).not.toContain('TOWER')
  expect(quality.value).toBe('high')
  expect(quality.labels?.[0]?.textContent).toContain('渲染画质')
  expect(night.checked).toBe(false)
  quality.value = 'balanced'
  quality.dispatchEvent(new Event('change'))
  night.click()
  expect(callbacks.onRenderQualityChange).toHaveBeenCalledExactlyOnceWith('balanced')
  expect(callbacks.onNightModeChange).toHaveBeenCalledExactlyOnceWith(true)
  settings.setVehicle('STARSHIP')
  expect([...select.options].map(option => option.value)).toContain('TOWER')
  expect([...select.options].map(option => option.value)).toContain('ENTRY')
  expect(quality.value).toBe('balanced')
  settings.setCameraMode('ORBIT')
  expect(select.value).toBe('ORBIT')
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  night.click()
  expect(callbacks.onNightModeChange).toHaveBeenLastCalledWith(false)
  settings.element.remove()
})
