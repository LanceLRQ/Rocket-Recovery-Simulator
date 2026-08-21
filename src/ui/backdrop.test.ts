import { describe, expect, it } from 'vitest'
import { nextSeed } from './backdrop'

describe('nextSeed', () => {
  it('是纯函数：同一输入永远给出同一输出', () => {
    expect(nextSeed(20260821)).toBe(nextSeed(20260821))
  })

  it('从固定种子推进的序列是确定性的（重绘不闪的前提）', () => {
    const run = (): number[] => {
      let s = 20260821
      const out: number[] = []
      for (let i = 0; i < 20; i++) {
        s = nextSeed(s)
        out.push(s)
      }
      return out
    }
    expect(run()).toEqual(run())
  })

  it('不同种子给出不同序列（避免所有 canvas 颗粒长得一样）', () => {
    expect(nextSeed(1)).not.toBe(nextSeed(2))
  })
})
