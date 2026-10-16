import { describe, it, expect } from 'vitest'
import { firingEngineIndices, perEngineIntensity } from './plume'

describe('尾焰点火台数映射', () => {
  it('台数与参与点火的发动机索引一一对应（0 = 中心机）', () => {
    expect(firingEngineIndices(0)).toEqual([])
    expect(firingEngineIndices(1)).toEqual([0])
    expect(firingEngineIndices(3)).toHaveLength(3)
    expect(firingEngineIndices(3)).toContain(0)
    expect(firingEngineIndices(9)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('3 台点火时两台外圈机关于中心对称（外圈 8 台按 45° 均布，索引差 4 = 相隔 180°）', () => {
    const [, a, b] = firingEngineIndices(3)
    expect(Math.abs(a! - b!)).toBe(4)
  })

  it('单台亮度随台数递减，但台数越多总亮度仍越高（叠加不能反而变暗）', () => {
    const counts = [1, 3, 9] as const
    const single = counts.map((n) => perEngineIntensity(n))
    const total = counts.map((n) => perEngineIntensity(n) * n)
    expect(single[0]).toBeGreaterThan(single[1]!)
    expect(single[1]).toBeGreaterThan(single[2]!)
    expect(total[1]).toBeGreaterThan(total[0]!)
    expect(total[2]).toBeGreaterThan(total[1]!)
  })
})
