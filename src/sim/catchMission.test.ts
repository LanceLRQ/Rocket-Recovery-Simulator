/**
 * 超重塔臂捕获端到端验收（docs/13 §7.10）。
 *
 * 默认跑标称与干重扫描（§7.6.3，节流下限推重比跨过 1 的两侧）。鲁棒性矩阵 18 组要跑好几
 * 分钟，按需开启：`CATCH_MATRIX=1 pnpm vitest run src/sim/catchMission.test.ts`。
 */

import { describe, expect, it } from 'vitest'
import type { FlightEvent, SimConfig } from '@/types'
import { EARTH, TIMING, TOWER } from '@/core/constants'
import { Q, V } from '@/core/math'
import { CATCH_LIMITS } from './catch'
import { SUPER_HEAVY_SPEC, superHeavyCatchConfig } from '@/vehicle/superHeavy'
import { createSimulation } from './simulation'

function fly(patch: Partial<SimConfig> = {}) {
  const sim = createSimulation({ ...superHeavyCatchConfig(), ...patch })
  while (sim.stopReason === null && sim.state.t < 900) sim.step()
  return sim
}

function eventTime(events: readonly FlightEvent[], label: string): number {
  const event = events.find((e) => e.label.startsWith(label))
  if (event === undefined) throw new Error(`没有事件 ${label}`)
  return event.t
}

describe('超重塔臂捕获 · 标称', () => {
  const sim = createSimulation(superHeavyCatchConfig())
  while (sim.stopReason === null && sim.state.phase !== 'CATCH' && sim.state.t < 900) sim.step()
  const atCatch = sim.derived
  const carriageAtCatch = sim.catchMechanism!
  sim.step()
  const firstBufferStep = sim.derived
  const carriageAtBufferStep = sim.catchMechanism!
  sim.stepBy(1.2 - TIMING.physicsDt)
  const stopAtEndOfStroke = sim.stopReason
  const carriageAfterStroke = sim.catchMechanism!
  sim.stepBy(0.8)
  const outcome = sim.outcome!
  const events = sim.telemetry.events()

  it('判决 CAUGHT，锁止当步与缓冲期间均贴合导轨，停稳后结束仿真', () => {
    expect(sim.stopReason).toBe('CATCH')
    expect(stopAtEndOfStroke).toBeNull()
    expect(sim.catchMechanism!.carriageHeight).toBe(carriageAfterStroke.carriageHeight)
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.actuator.throttleActual).toBe(0)
    expect(V.length(V.sub(Q.rotate(sim.state.q, sim.state.w), V.create(0, 0, EARTH.rotationRate)))).toBeLessThan(1e-8)
    expect(outcome.verdict).toBe('CAUGHT')
    expect(Math.abs(outcome.catchOffset!.closing)).toBeLessThan(CATCH_LIMITS.closingOffset)
    expect(Math.abs(outcome.catchOffset!.alongArm)).toBeLessThan(CATCH_LIMITS.alongArmOffset)
    expect(Math.abs(outcome.verticalSpeed)).toBeLessThan(CATCH_LIMITS.softVerticalSpeed)
    expect(outcome.horizontalSpeed).toBeLessThan(CATCH_LIMITS.softHorizontalSpeed)
    expect(outcome.tiltAngle).toBeLessThan(CATCH_LIMITS.softTilt)
    expect(outcome.propellantRemaining).toBeGreaterThan(0)

    expect(carriageAtCatch.armOpenAngle).toBe(0)
    expect(atCatch.enuPosition.x).toBeCloseTo(0, 9)
    expect(atCatch.enuPosition.z).toBeCloseTo(0, 8)
    expect(firstBufferStep.enuPosition.z).toBeLessThan(atCatch.enuPosition.z)
    expect(firstBufferStep.enuPosition.z + SUPER_HEAVY_SPEC.catchPinHeight! + TOWER.catchPlaneHeight)
      .toBeCloseTo(carriageAtBufferStep.carriageHeight, 8)
    expect(sim.state.t - eventTime(events, 'Catch')).toBeCloseTo(2, 3)
    expect(sim.derived.enuPosition.z).toBeCloseTo(-0.8, 8)
    expect(sim.derived.groundSpeed).toBeCloseTo(0, 8)
    expect(sim.derived.pitch).toBeCloseTo(Math.PI / 2, 9)
    expect(sim.stepBy(TIMING.physicsDt)).toBe(0)
  })

  it('阶段依次经过超重的转移表', () => {
    const labels = events.map((e) => e.label)
    expect(labels).toEqual([
      'Liftoff',
      'Pitch Kick',
      'Gravity Turn',
      'MECO',
      'Hot Staging',
      'Flip Maneuver Start',
      'Boostback Burn Ignition',
      'Coast Start',
      'Aero Descent Start',
      'Landing Burn Ignition',
      'Catch - CAUGHT',
    ])
  })

  it('MECO、热分离、着陆点火、捕获时刻与 Flight 5 参考时间线相差 ±20% 内（§3.6）', () => {
    const within = (t: number, reference: number) => Math.abs(t / reference - 1)
    expect(within(eventTime(events, 'MECO'), 153)).toBeLessThan(0.2)
    expect(within(eventTime(events, 'Hot Staging'), 161)).toBeLessThan(0.2)
    expect(within(eventTime(events, 'Landing Burn Ignition'), 393)).toBeLessThan(0.2)
    expect(within(eventTime(events, 'Catch'), 416)).toBeLessThan(0.2)
  })

  it('MECO 时剩余推进剂在 8%~15%（§7.2 回收预算）', () => {
    const meco = events.find((e) => e.label === 'MECO')!
    // 事件快照只有总质量：减去干重与仍挂着的上面级
    const upper = 120_000 + 1_600_000 + 20_000
    const fraction = (meco.snapshot.mass - 250_000 - upper) / 3_650_000
    expect(fraction).toBeGreaterThan(0.08)
    expect(fraction).toBeLessThan(0.15)
  })
})

describe('超重塔臂捕获 · 干重扫描（§7.6.3）', () => {
  // 220 t：节流下限推重比远大于 1；300 t：捕获时推重比小于 1，能悬停
  for (const dryMass of [220_000, 250_000, 275_000, 300_000]) {
    // 单次飞行约 2 s，全量并行跑时会慢到默认 5 s 超时之外
    it(`干重 ${dryMass / 1000} t：CAUGHT`, () => {
      expect(fly({ dryMass }).outcome?.verdict).toBe('CAUGHT')
    }, 60_000)
  }
})

describe.runIf(process.env.CATCH_MATRIX === '1')('超重塔臂捕获 · 鲁棒性矩阵（§7.10）', () => {
  it('风 0/10 m/s（装订 0.8）× 推力 ±3% × 干重 ±5%：无撞塔撞臂，夹住占比 ≥ 80%', () => {
    const verdicts: string[] = []
    for (const windSpeed of [0, 10]) {
      for (const thrustScale of [0.97, 1, 1.03]) {
        for (const dry of [0.95, 1, 1.05]) {
          const wind = windSpeed > 0 ? { windEnabled: true, windSpeed, windEstimateScale: 0.8 } : {}
          verdicts.push(fly({ ...wind, thrustScale, dryMass: 250_000 * dry }).outcome!.verdict)
        }
      }
    }
    const caught = verdicts.filter((v) => v === 'CAUGHT' || v === 'HARD_CATCH').length
    expect(verdicts.filter((v) => v === 'TOWER_STRIKE' || v === 'ARM_STRIKE')).toEqual([])
    expect(caught / verdicts.length).toBeGreaterThanOrEqual(0.8)
  }, 1_800_000)
})
