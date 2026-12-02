import { expect, it } from 'vitest'
import { DirectionalLight } from 'three'
import { renderPixelRatio, setSunShadowForAltitude } from './scene'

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
