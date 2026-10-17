import { it, expect } from 'vitest'
import { solveEntryInterface } from './entryInterfacePlacement'
import { starshipCatchConfig } from '@/vehicle/starship'
import { STARBASE_SITES } from '@/core/constants'
it('保留最优候选与其残差，检测停滞和上限', async () => {
  let n = 0
  const cfg = starshipCatchConfig()
  const result = await solveEntryInterface(cfg, { tolerance: 1, evaluate: async () => ({ latitude: STARBASE_SITES.catch.latitude + ++n, longitude: STARBASE_SITES.catch.longitude }) })
  expect(result.stalled).toBe(true)
  expect(result.entryInterface).toEqual(cfg.entryInterface)
  expect(result.residual).toBeGreaterThan(100000)
  expect(result.iterations).toBe(3)
  const capped = await solveEntryInterface(cfg, { maxIterations: 1, evaluate: async () => ({ latitude: 0, longitude: 0 }) })
  expect(capped.converged).toBe(false)
  expect(capped.stalled).toBe(false)
})
it('完整6DoF从大于50km偏差收敛并返回配对残差', async () => {
  const cfg = starshipCatchConfig()
  cfg.entryInterface = { ...cfg.entryInterface!, latitude: 38.863497014983324, longitude: -146.67656786741532 }
  const residuals: number[] = []
  const result = await solveEntryInterface(cfg, { maxIterations: 2, onProgress: (_, residual) => residuals.push(residual) })
  expect(residuals[0]).toBeGreaterThan(50000)
  expect(result.residual).toBe(residuals[1])
  expect(result.residual).toBeLessThan(50000)
  expect(result.iterations).toBe(2)
  expect(result.converged).toBe(true)
  expect(result.entryInterface.latitude).toBeCloseTo(starshipCatchConfig().entryInterface!.latitude, 8)
  expect(result.entryInterface.longitude).toBeCloseTo(starshipCatchConfig().entryInterface!.longitude, 8)
}, 60000)
