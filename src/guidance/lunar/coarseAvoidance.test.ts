import { describe, expect, it } from 'vitest'
import type { OpticalCoarseObservation } from '@/core/lunar/types'
import { selectCoarseTarget } from './coarseAvoidance'

const observation: OpticalCoarseObservation = {
  t: 530, position: { x: 86, y: 42, z: 2000 }, altitudeM: 2000,
  resolution: 41, originX: -200, originY: -200, spacingM: 10,
  grayscale: new Float32Array(41 ** 2).fill(0.44),
}

const index = (x: number, y: number) => (y / 10 + 20) * 41 + (x / 10 + 20)

describe('optical coarse landing site selection', () => {
  it('masks shadows and strong contrast, and selects reachable flat ground inside the fine target area', () => {
    const grayscale = observation.grayscale.slice()
    for (let y = 10; y <= 70; y += 10) {
      for (let x = 50; x <= 110; x += 10) grayscale[index(x, y)] = 0.02
      for (let x = 140; x <= 180; x += 10) grayscale[index(x, y)] = 0.94
    }
    const { map, target } = selectCoarseTarget({ ...observation, grayscale })
    expect(map.safe[index(90, 40)]).toBe(0)
    expect(map.safe[index(140, 40)]).toBe(0)
    expect(map.safe[index(0, 0)]).toBe(1)
    expect(map.marginM[index(90, 40)]).toBe(0)
    expect(map.marginM[index(0, 0)]).toBeGreaterThan(20)
    expect(map.safe[index(-200, 0)]).toBe(0)
    expect(target).toEqual({ x: 0, y: 0 })
  })

  it('keeps an isolated fine-scale shadow available for the later lidar scan', () => {
    const grayscale = observation.grayscale.slice()
    grayscale[index(0, 0)] = 0.02
    grayscale[index(-10, 0)] = 0.02
    grayscale[index(-10, 10)] = 0.02
    const { map, target } = selectCoarseTarget({ ...observation, grayscale })
    expect(map.safe[index(0, 0)]).toBe(1)
    expect(target).toEqual({ x: 0, y: 0 })
  })

  it('leaves the approach unchanged if no coarse site is safely reachable', () => {
    const grayscale = new Float32Array(41 ** 2).fill(0.02)
    for (let y = -40; y <= 40; y += 10) {
      for (let x = -180; x <= -120; x += 10) grayscale[index(x, y)] = 0.44
    }
    const { map, target } = selectCoarseTarget({ ...observation, grayscale })
    expect(map.safe[index(-150, 0)]).toBe(1)
    expect(target).toBeUndefined()
  })
})
