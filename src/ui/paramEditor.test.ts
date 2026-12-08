// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createViewSettings } from './paramEditor'

it('模拟设置同步四项画面控制，并随载具提供塔顶机位', () => {
  const callbacks = {
    onCameraChange: vi.fn(), onRenderQualityChange: vi.fn(), onNightModeChange: vi.fn(),
    onCameraShakeChange: vi.fn(), onSootEnabledChange: vi.fn(),
  }
  const settings = createViewSettings('FALCON9', callbacks)
  document.body.append(settings.element)
  const select = settings.element.querySelector<HTMLSelectElement>('.ui-paramEditor__cameraSelect')!
  const quality = settings.element.querySelectorAll('select')[1]!
  const [night, shake, soot] = [...settings.element.querySelectorAll('input')]
  settings.setPreferences({ night: false, quality: 'high', shake: true, soot: false, muted: false, volume: 0.75 })
  expect([...select.options].map(option => option.value)).not.toContain('TOWER')
  expect(quality.value).toBe('high')
  expect(quality.labels?.[0]?.textContent).toContain('渲染画质')
  expect(night.checked).toBe(false)
  expect(shake.checked).toBe(true)
  expect(soot.checked).toBe(false)
  expect(callbacks.onCameraShakeChange).not.toHaveBeenCalled()
  quality.value = 'balanced'
  quality.dispatchEvent(new Event('change'))
  night.click()
  shake.click()
  soot.click()
  expect(callbacks.onRenderQualityChange).toHaveBeenCalledExactlyOnceWith('balanced')
  expect(callbacks.onNightModeChange).toHaveBeenCalledExactlyOnceWith(true)
  expect(callbacks.onCameraShakeChange).toHaveBeenCalledExactlyOnceWith(false)
  expect(callbacks.onSootEnabledChange).toHaveBeenCalledExactlyOnceWith(true)
  settings.setVehicle('STARSHIP')
  expect([...select.options].map(option => option.value)).toContain('TOWER')
  expect([...select.options].map(option => option.value)).toContain('ENTRY')
  expect(quality.value).toBe('balanced')
  settings.setCameraMode('ORBIT')
  expect(select.value).toBe('ORBIT')
  expect(callbacks.onCameraChange).not.toHaveBeenCalled()
  settings.setVehicle('NEW_GLENN')
  expect([...select.options].map(option => option.value)).not.toContain('TOWER')
  night.click()
  expect(callbacks.onNightModeChange).toHaveBeenLastCalledWith(false)
  settings.element.remove()
})
