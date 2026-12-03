import { expect, it } from 'vitest'
import { DirectionalLight } from 'three'
import { ENVIRONMENT_INTENSITY, SUN_INTENSITY, TONE_MAPPING_EXPOSURE, renderPixelRatio, setSunShadowForAltitude } from './scene'

it('晴天降低直射与曝光，并用天光照亮阴影', () => {
  expect(SUN_INTENSITY).toBe(3.3)
  expect(TONE_MAPPING_EXPOSURE).toBe(1.12)
  expect(ENVIRONMENT_INTENSITY).toBe(0.8)
})

it('太阳阴影在 600 m 以上关闭，回到边界及以下时恢复', () => {
  const sun = new DirectionalLight()
  setSunShadowForAltitude(sun, 0)
  expect(sun.castShadow).toBe(true)
  setSunShadowForAltitude(sun, 600.01)
  expect(sun.castShadow).toBe(false)
  setSunShadowForAltitude(sun, 600)
  expect(sun.castShadow).toBe(true)
})

it('画质档位只限制 DPR 上限', () => {
  expect(renderPixelRatio(3, 'high')).toBe(2)
  expect(renderPixelRatio(3, 'balanced')).toBe(1.25)
  expect(renderPixelRatio(1, 'balanced')).toBe(1)
})
