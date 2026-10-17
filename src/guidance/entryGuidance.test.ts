import { describe, it, expect } from 'vitest'
import { entryAngleOfAttack, entryAttitude, computeOpenEntry } from './entryGuidance'
import { DEG, Q, V } from '@/core/math'
import { createSimulation } from '@/sim/simulation'
import { groundRange, siteEciPosition } from '@/physics/frames'
import { STARBASE_SITES } from '@/core/constants'
import { starshipCatchConfig } from '@/vehicle/starship'
describe('开环再入', () => {
  it('攻角排程有界', () => {
    expect(entryAngleOfAttack(30) / DEG).toBe(70)
    expect(entryAngleOfAttack(3) / DEG).toBeCloseTo(60)
  })
  it('瓦面迎风、局部参考系旋转后姿态同步旋转', () => {
    const sim = createSimulation(starshipCatchConfig(), { openEntry: true })
    const cmd = entryAttitude(sim.state, sim.derived)
    const airflow = Q.rotate(sim.state.q, sim.derived.bodyAirflow!)
    expect(V.dot(Q.rotate(cmd, { x: 0, y: 0, z: 1 }), airflow)).toBeGreaterThan(0)
    const rotation = Q.fromAxisAngle(V.normalize({ x: 1, y: 2, z: 3 }), 1)
    const rotated = { ...sim.state, r: Q.rotate(rotation, sim.state.r), q: Q.multiply(rotation, sim.state.q) }
    const actual = entryAttitude(rotated, sim.derived)
    expect(Q.angle(Q.error(actual, Q.multiply(rotation, cmd)))).toBeLessThan(1e-7)
  })
  it('开环周期计算性能低于 2ms 预算', () => {
    const sim = createSimulation(starshipCatchConfig(), { openEntry: true })
    const samples: number[] = []
    for (let i = 0; i < 1000; i++) {
      const started = performance.now()
      computeOpenEntry(sim.state, sim.derived)
      samples.push(performance.now() - started)
    }
    samples.sort((a, b) => a - b)
    expect(samples[990]).toBeLessThan(2)
  })
  it('真实物理步记录闸口 B', () => {
    const sim = createSimulation(starshipCatchConfig(), { openEntry: true })
    let peak = 0, h = 0, g = 0, maxError = 0, maxAlphaError = 0
    while (sim.state.phase === 'HYPERSONIC_ENTRY' && sim.state.t < 2000 && !sim.stopReason) {
      sim.step()
      maxError = Math.max(maxError, Q.angle(Q.error(sim.state.q, entryAttitude(sim.state, sim.derived))) / DEG)
      maxAlphaError = Math.max(maxAlphaError, Math.abs(Math.atan2(Math.abs(sim.derived.bodyAirflow!.z), sim.derived.bodyAirflow!.x) - entryAngleOfAttack(sim.derived.mach)) / DEG)
      if (sim.derived.heatFlux! > peak) { peak = sim.derived.heatFlux!; h = sim.derived.altitude }
      g = Math.max(g, sim.derived.gLoad!)
    }
    const residual = groundRange(sim.state.r, siteEciPosition(STARBASE_SITES.catch, sim.state.t))
    expect(residual).toBeLessThan(50000)
    expect(h).toBeGreaterThan(65000)
    expect(h).toBeLessThan(75000)
    expect(g).toBeGreaterThan(1.5)
    expect(g).toBeLessThan(3)
    expect(maxError).toBeLessThan(5)
    expect(maxAlphaError).toBeLessThan(5)
    expect(sim.stopReason).toBeNull()
    expect([...Object.values(sim.state.r), ...Object.values(sim.state.v), ...Object.values(sim.state.q), ...Object.values(sim.state.w)].every(Number.isFinite)).toBe(true)
    expect(sim.state.phase).toBe('BELLY_FLOP')
    expect(sim.state.mProp).toBe(20000)
    expect(sim.state.mRcs).toBeGreaterThan(1800)
    // 此处只守住 EI→Mach3 的分钟量级；EI→翻转的最终时长留待后段实现。
    expect(sim.state.t).toBeGreaterThan(12 * 60)
    expect(sim.state.t).toBeLessThan(18 * 60)
  }, 60000)
})
