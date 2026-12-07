import { expect, it } from 'vitest'
import { createFlatPadTerrain } from './index'

const up = { x: 0, y: 0, z: 1 }

it('平面的高度和有符号距离使用 ENU 的 z 轴', () => {
  expect(createFlatPadTerrain().heightAt(3, 4)).toBe(0)
  const terrain = createFlatPadTerrain(2)
  expect(terrain.kind).toBe('FLAT_PAD')
  expect(terrain.heightAt(-8, 10)).toBe(2)
  expect(terrain.normalAt(8, 9)).toEqual(up)
  for (const z of [-1, 2, 7]) {
    expect(terrain.signedDistance({ x: 3, y: 4, z })).toEqual({
      signedDistance: z - 2, closestPoint: { x: 3, y: 4, z: 2 }, normal: up, inside: z < 2,
    })
  }
})

it('射线按米限距，支持非单位方向并排除平行或背向射线', () => {
  const terrain = createFlatPadTerrain(2)
  const origin = { x: 1, y: 3, z: 6 }
  const direction = { x: 6, y: 0, z: -8 }
  expect(terrain.raycast(origin, direction, 5)).toEqual({ distance: 5, point: { x: 4, y: 3, z: 2 }, normal: up })
  expect(terrain.raycast(origin, direction, 4.9)).toBeNull()
  expect(terrain.raycast(origin, up)).toBeNull()
  expect(terrain.raycast(origin, { x: 1, y: 0, z: 0 })).toBeNull()
  expect(terrain.raycast({ x: 0, y: 0, z: 0 }, up)?.distance).toBe(2)
})
