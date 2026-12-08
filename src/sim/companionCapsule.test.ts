import { describe, expect, it } from 'vitest'
import { TIMING } from '@/core/constants'
import { Q, V } from '@/core/math'
import { CORN_RANCH_LZ } from '@/core/sites'
import { createInitialState, enuToEci, enuVectorToEci, siteEciVelocity } from '@/physics'
import { newShepardConfig } from '@/vehicle/newShepard'
import { CAPSULE_SEPARATION_SPEED_MS, createCompanionCapsule } from './companionCapsule'

const config = newShepardConfig()
const initial = createInitialState(config)

describe('伴随载人舱', () => {
  it('在箭顶刚性附着，分离瞬间只施加一次轴向冲量', () => {
    const capsule = createCompanionCapsule(initial, config)
    const axis = Q.rotate(initial.q, V.create(1))
    expect(capsule.snapshot.phase).toBe('ATTACHED')
    expect(V.length(V.sub(capsule.snapshot.state.r, initial.r))).toBeCloseTo(14.5, 6)
    const attached = capsule.snapshot.state
    const separated = { ...initial, phase: 'SEPARATION' as const }
    capsule.step(separated, config)
    expect(capsule.snapshot.phase).toBe('COASTING')
    expect(capsule.snapshot.state.r).toEqual(attached.r)
    expect(V.length(V.sub(V.sub(capsule.snapshot.state.v, attached.v), V.scale(axis, CAPSULE_SEPARATION_SPEED_MS)))).toBeLessThan(1e-9)
    const velocity = capsule.snapshot.state.v
    capsule.step({ ...separated, t: TIMING.physicsDt }, config)
    expect(V.length(V.sub(capsule.snapshot.state.v, velocity))).toBeLessThan(0.1)
  })

  it('恢复开伞过程的全部状态，并复现带风下降与反推结局', () => {
    const configWithWind = { ...config, windEnabled: true, windSpeed: 5 }
    const site = CORN_RANCH_LZ
    let booster = { ...initial, phase: 'SEPARATION' as const,
      r: enuToEci(V.create(0, 0, 2650), site, 0),
      v: V.add(siteEciVelocity(site, 0), enuVectorToEci(V.create(0, 0, -60), site, 0)),
    }
    const capsule = createCompanionCapsule(booster, configWithWind)
    capsule.step(booster, configWithWind)
    const advance = (toS: number) => {
      while (booster.t < toS && capsule.snapshot.phase !== 'TOUCHDOWN') {
        booster = { ...booster, t: booster.t + TIMING.physicsDt }
        capsule.step(booster, configWithWind)
      }
    }
    advance(2)
    expect(capsule.snapshot.phase).toBe('DROGUE_DESCENT')
    expect(capsule.snapshot.chuteState[0]!.inflation).toBeGreaterThan(0)
    expect(capsule.snapshot.chuteState[0]!.inflation).toBeLessThan(1)
    const frame = capsule.exportSnapshot()
    const boosterFrame = booster
    advance(240)
    const final = capsule.snapshot
    expect(final.phase).toBe('TOUCHDOWN')
    expect(final.outcome?.verdict).toBe('SUCCESS')
    expect(final.distanceFromPadM).toBeGreaterThan(100)
    capsule.restoreSnapshot(frame)
    booster = boosterFrame
    advance(240)
    expect(capsule.snapshot).toEqual(final)
  })
})
