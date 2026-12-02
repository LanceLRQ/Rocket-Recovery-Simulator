import { expect, it } from 'vitest'
import { entryCorridor, reverseEntryBank } from './entryPredictor'
it('速度收窄横程走廊且反转保留迟滞', () => {
  expect(entryCorridor(7000)).toBeGreaterThan(entryCorridor(1000))
  expect(reverseEntryBank(1, 0, 7000)).toBe(1)
  expect(reverseEntryBank(1, 50000, 7000)).toBe(-1)
  expect(reverseEntryBank(-1, 0, 7000)).toBe(-1)
  expect(reverseEntryBank(1, 50000, 7000, 10)).toBe(1)
  expect(reverseEntryBank(1, 50000, 7000, 31)).toBe(-1)
})

import { createEntryPredictor, ENTRY_BANK_MAX, ENTRY_BANK_RATE } from './entryPredictor'
import { createClosedEntry } from './entryClosedLoop'
import { createSimulation } from '@/sim/simulation'
import { starshipCatchConfig, STARSHIP_SPEC } from '@/vehicle/starship'
import { createEnvironmentModel, createGuidanceFrames, altitudeOf } from '@/physics'
import { EARTH, STARBASE_SITES } from '@/core/constants'
import { DEG, V } from '@/core/math'
import { starshipSymmetricTrim, starshipAero } from '@/vehicle/aeroModel'

function setup() {
  const config = starshipCatchConfig(), sim = createSimulation(config, { openEntry: true })
  return { sim, ctx: { config, env: createEnvironmentModel(config), frames: createGuidanceFrames(), targetSite: STARBASE_SITES.catch } }
}
it('倾侧减少航程，交接状态与90度下落末点分别返回', () => {
  const {sim,ctx} = setup(), p = createEntryPredictor(ctx, sim.derived.comOffset)
  p.refresh(sim.derived.mach, sim.derived.flapAngles!)
  const zero = p.predict(sim.state, sim.derived.mass, 0)
  const bank = p.predict(sim.state, sim.derived.mass, 20 * DEG)
  expect(bank.along).toBeGreaterThan(zero.along)
  expect(zero.t).toBeGreaterThan(zero.handoff.t)
  expect(altitudeOf(zero.r)).toBeCloseTo(1000, -1)
  const handoffAlt = altitudeOf(zero.handoff.r)
  const handoffAir = ctx.frames.airRelativeVelocity!(zero.handoff.r, zero.handoff.v, V.zero())
  const handoffMach = V.length(handoffAir) / ctx.env.atmosphere(handoffAlt).speedOfSound
  expect(handoffMach <= 3.05 || handoffAlt <= 30_100).toBe(true)
  expect(zero.steps).toBeLessThan(1800)
})
it.each([1000, 900])('已到达或低于翻转预报高度 %i m 时直接返回当前状态', altitude => {
  const { sim, ctx } = setup()
  const r = ctx.frames.siteEciPosition({ ...ctx.targetSite, elevation: altitude }, 0)
  const v = V.add(V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, r), V.scale(ctx.frames.localUp(r), -80))
  const state = { ...sim.state, r, v }
  const frames = { ...ctx.frames, altitudeOf: () => altitude }
  const prediction = createEntryPredictor({ ...ctx, frames }, sim.derived.comOffset).predict(state, sim.derived.mass, 0)
  expect(prediction.r).toEqual(r)
  expect(prediction.v).toEqual(v)
  expect(prediction.t).toBe(state.t)
  expect(Number.isFinite(prediction.error)).toBe(true)
})
it('零相对空速时不产生 NaN/Infinity 加速度，且空速恢复后仍保持有效升力方向', () => {
  const { sim, ctx } = setup()
  const r = ctx.frames.siteEciPosition({ ...ctx.targetSite, elevation: 5000 }, 0)
  const v = V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, r)
  const p = createEntryPredictor(ctx, sim.derived.comOffset)
  p.refresh(0, sim.derived.flapAngles!, 0, 80 * DEG)
  const nose = ctx.frames.enuVectorToEci({ x: 1, y: 0, z: 0 }, ctx.targetSite, 0)
  const a = p.predict({ ...sim.state, r, v }, sim.derived.mass, 0, 0, true, { nose, bank: 0 }, 1000)
  const b = p.predict({ ...sim.state, r, v }, sim.derived.mass, 0, 0, true, { nose, bank: Math.PI / 2 }, 1000)
  expect(Number.isFinite(a.error)).toBe(true)
  expect(Number.isFinite(a.r.x) && Number.isFinite(a.r.y) && Number.isFinite(a.r.z)).toBe(true)
  expect(V.length(V.sub(a.r, b.r))).toBeGreaterThan(10)
})
it('对称配平使用同源模型消除俯仰矩', () => {
  const angles = starshipSymmetricTrim(STARSHIP_SPEC, 70 * DEG, 20, 28.2714, [Math.PI/4,Math.PI/4,Math.PI/4,Math.PI/4])
  const result = starshipAero(STARSHIP_SPEC, {x:Math.cos(70*DEG),y:0,z:Math.sin(70*DEG)},20,1,28.2714,angles)
  expect(Math.abs(result.moment.y)).toBeLessThan(.001)
  expect(angles.every(a => a >= 0 && a <= Math.PI/2)).toBe(true)
})
it('规范对称气动表不受襟翼历史漂移干扰，且腹降攻角变化对落点预报有可观测效果', () => {
  const { sim, ctx } = setup(), shared = createEntryPredictor(ctx, sim.derived.comOffset)
  const nominal = [...sim.derived.flapAngles!] as [number, number, number, number]
  const skewed: [number, number, number, number] = [85 * DEG, 55 * DEG, 8 * DEG, 26 * DEG]
  shared.refresh(sim.derived.mach, nominal, 0, 90 * DEG)
  const basePrediction = shared.predict(sim.state, sim.derived.mass, 0)
  shared.refresh(sim.derived.mach, skewed, 0, 90 * DEG)
  expect(shared.predict(sim.state, sim.derived.mass, 0)).toEqual(basePrediction)

  const errors = [90, 85, 95].map(alpha => {
    shared.refresh(sim.derived.mach, nominal, 0, alpha * DEG)
    const fresh = createEntryPredictor(ctx, sim.derived.comOffset)
    fresh.refresh(sim.derived.mach, nominal, 0, alpha * DEG)
    const prediction = shared.predict(sim.state, sim.derived.mass, 0)
    expect(prediction).toEqual(fresh.predict(sim.state, sim.derived.mass, 0))
    return prediction.error
  })
  expect(new Set(errors).size).toBe(3)
})
it('进入有效动压区后倾侧命令非零、严格受限速与上界约束，且预测按1Hz缓存', () => {
  const { sim, ctx } = setup(), guidance = createClosedEntry(ctx)
  // 推进到已进入有效气动区（q >= 150 Pa）的高能状态，确保目标倾侧确实非零变化。
  const settledState = { ...sim.state, t: 260 }
  const settledDerived = { ...sim.derived, dynamicPressure: 500 }
  const first = guidance.compute(settledState, settledDerived)
  const second = guidance.compute({ ...settledState, t: 260.1 }, settledDerived)
  const third = guidance.compute({ ...settledState, t: 260.2 }, settledDerived)
  expect(Math.abs(first.debug.entryPrediction!.targetBank)).toBeGreaterThan(1 * DEG)
  expect(Math.abs(first.debug.entryPrediction!.targetBank)).toBeLessThanOrEqual(ENTRY_BANK_MAX)
  expect(second.debug.entryPrediction!.targetBank).toBe(first.debug.entryPrediction!.targetBank)
  expect(third.debug.entryPrediction!.targetBank).toBe(first.debug.entryPrediction!.targetBank)
  const deltaBank = Math.abs(second.debug.entryPrediction!.bank - first.debug.entryPrediction!.bank)
  expect(deltaBank).toBeGreaterThan(0)
  expect(deltaBank).toBeLessThanOrEqual(ENTRY_BANK_RATE * .1 + 1e-10)
  expect(Number.isFinite(second.qCmd.w)).toBe(true)
})
