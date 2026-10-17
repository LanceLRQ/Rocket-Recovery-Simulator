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

import { createEntryPredictor } from './entryPredictor'
import { createClosedEntry } from './entryClosedLoop'
import { createSimulation } from '@/sim/simulation'
import { starshipCatchConfig, STARSHIP_SPEC } from '@/vehicle/starship'
import { createEnvironmentModel, createGuidanceFrames, altitudeOf } from '@/physics'
import { EARTH, STARBASE_SITES } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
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
  expect(altitudeOf(zero.handoff.r)).toBeGreaterThan(30000)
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
it('对称配平使用同源模型消除俯仰矩', () => {
  const angles = starshipSymmetricTrim(STARSHIP_SPEC, 70 * DEG, 20, 28.2714, [Math.PI/4,Math.PI/4,Math.PI/4,Math.PI/4])
  const result = starshipAero(STARSHIP_SPEC, {x:Math.cos(70*DEG),y:0,z:Math.sin(70*DEG)},20,1,28.2714,angles)
  expect(Math.abs(result.moment.y)).toBeLessThan(.001)
  expect(angles.every(a => a >= 0 && a <= Math.PI/2)).toBe(true)
})
it('连续改变下落攻角后，再入预报与独立建表相同，襟翼原地更新也会生效', () => {
  const { sim, ctx } = setup(), shared = createEntryPredictor(ctx, sim.derived.comOffset)
  const flaps = [...sim.derived.flapAngles!] as [number, number, number, number]
  const results: number[] = []
  for (const [alpha, changeFlap] of [[90, false], [85, false], [95, true]] as const) {
    if (changeFlap) flaps[0] += .2
    shared.refresh(sim.derived.mach, flaps, 0, alpha * DEG)
    const fresh = createEntryPredictor(ctx, sim.derived.comOffset)
    fresh.refresh(sim.derived.mach, flaps, 0, alpha * DEG)
    const prediction = shared.predict(sim.state, sim.derived.mass, 0)
    expect(prediction).toEqual(fresh.predict(sim.state, sim.derived.mass, 0))
    results.push(prediction.error)
  }
  expect(new Set(results).size).toBe(3)
})
it('倾侧命令有界且按0.3度每秒连续更新，预测按1Hz缓存', () => {
  const {sim,ctx} = setup(), guidance = createClosedEntry(ctx)
  const first = guidance.compute(sim.state,sim.derived)
  const second = guidance.compute({...sim.state,t:.1},sim.derived)
  expect(Math.abs(second.debug.entryPrediction!.bank-first.debug.entryPrediction!.bank)).toBeLessThanOrEqual(.03*DEG+1e-10)
  expect(second.debug.entryPrediction!.targetBank).toBe(first.debug.entryPrediction!.targetBank)
  expect(Math.abs(second.debug.entryPrediction!.targetBank)).toBeLessThanOrEqual(80*DEG)
  expect(Q.angle(Q.error(second.qCmd,first.qCmd))).toBeLessThanOrEqual(.031*DEG)
  expect(Number.isFinite(second.qCmd.w)).toBe(true)
})
