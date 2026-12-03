import { expect, it } from 'vitest'
import { predictEntryReference, type EntryReferenceSeed } from './entry-reference'
import { STARBASE_SITES } from '@/core/constants'
import { starshipCatchConfig } from '@/vehicle/starship'
import fixture from './fixtures/entryReference.json'

// 939cf0b 的完整仿真在100/300/450/600s附近冻结倾侧，保存真实时钟下的交接状态。
// 只把起点和固定目标传给预测器，终态不参与预测。
// 六自由度长程回归仅检查数值；单例等待上限不作为实时制导性能门槛。
for (const scenario of fixture.cases) {
  for (const [index, profile] of scenario.profiles.entries()) {
    it(`${scenario.dryMass / 1000}t 从${scenario.seed.state.t.toFixed(1)}s起固定剖面${index}与六自由度交接一致`, () => {
      const config = { ...starshipCatchConfig(), dryMass: scenario.dryMass }
      const seed = structuredClone(scenario.seed) as unknown as EntryReferenceSeed
      const before = structuredClone(seed)
      const result = predictEntryReference({ config, targetSite: STARBASE_SITES.catch }, seed, profile.targetBank, profile.initialBank)
      expect(result.reachedHandoff).toBe(true)
      expect(result.state).toEqual(profile.end)
      expect(seed).toEqual(before)
    }, 30_000)
  }
}
