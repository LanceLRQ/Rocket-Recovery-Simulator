import { describe, expect, it } from 'vitest'
import { V } from '@/core/math'
import {
  createParachuteSystemState, NEW_SHEPARD_CAPSULE_CHUTES, stepParachuteSystem,
  type ParachuteSystemSpec,
} from './parachute'

const nominal = NEW_SHEPARD_CAPSULE_CHUTES
const input = {
  density: 1.08, soundSpeed: 336, altitudeAgl: 2500, verticalSpeed: -50,
  velocity: V.create(0, 0, -50), wind: V.zero(),
}

describe('通用降落伞系统', () => {
  it('按下降、高度、马赫数和动压联合触发，平滑充气并切减速伞', () => {
    const stowed = createParachuteSystemState(nominal)
    for (const conditions of [
      { verticalSpeed: 0 }, { altitudeAgl: 2601 }, { velocity: V.create(0, 0, -300) },
      { density: 20 },
    ]) {
      expect(stepParachuteSystem(nominal, stowed, { ...input, ...conditions }, 0.1).state).toEqual(stowed)
    }
    const early = stepParachuteSystem(nominal, stowed, input, 0.18)
    expect(early.state.stages[0]).toMatchObject({ status: 'DEPLOYING' })
    expect(early.state.stages[0]!.inflation).toBeCloseTo(0.028)
    const half = stepParachuteSystem(nominal, early.state, input, 0.72)
    expect(half.state.stages[0]!.inflation).toBeCloseTo(0.5)
    expect(half.dragForce.z).toBeGreaterThan(early.dragForce.z)
    const full = stepParachuteSystem(nominal, half.state, input, 0.9)
    expect(full.state.stages[0]).toMatchObject({ status: 'INFLATED', inflation: 1 })
    expect(full.cdArea).toBeCloseTo(2 * nominal.stages[0]!.referenceArea * nominal.stages[0]!.dragCoefficient)
    const main = stepParachuteSystem(nominal, full.state, { ...input, altitudeAgl: 1200 }, 0.1)
    expect(main.state.stages.map(stage => stage.status)).toEqual(['CUT', 'DEPLOYING'])
    expect(main.cdArea).toBeLessThan(full.cdArea)
    expect(stowed.stages.map(stage => stage.status)).toEqual(['STOWED', 'STOWED'])
  })

  it('载人舱在风中以主伞终速飘降，由一次反推减速触地', () => {
    const dt = 0.005
    const mass = 4500
    const g = 9.8
    let state = createParachuteSystemState(nominal)
    let velocity = V.create(0, 0, -50)
    let height = 2600
    let drift = 0
    let peakRetro = 0
    let drogueSpeed = 0
    let mainSpeed = 0
    const wind = V.create(6)
    for (let i = 0; i < 60_000 && height > 0; i++) {
      const result = stepParachuteSystem(nominal, state, {
        ...input, altitudeAgl: height, verticalSpeed: velocity.z, velocity, wind,
      }, dt)
      const previous = velocity
      const air = V.sub(velocity, wind)
      const bodyDrag = V.scale(air, -0.5 * input.density * V.length(air) * 11.34 * 1.15)
      const acceleration = V.add(V.scale(V.add(result.dragForce, bodyDrag), 1 / mass),
        V.create(0, 0, result.retroThrust / mass - g))
      velocity = V.add(velocity, V.scale(acceleration, dt))
      height += (previous.z + velocity.z) * dt / 2
      drift += velocity.x * dt
      if (height > 1210 && height < 1250) drogueSpeed = -velocity.z
      if (height > 10 && height < 20) mainSpeed = -velocity.z
      peakRetro = Math.max(peakRetro, result.retroThrust)
      state = result.state
    }
    expect(height).toBeLessThanOrEqual(0)
    expect(drogueSpeed).toBeGreaterThan(35)
    expect(drogueSpeed).toBeLessThan(42)
    expect(mainSpeed).toBeGreaterThan(6)
    expect(mainSpeed).toBeLessThan(8)
    expect(drift).toBeGreaterThan(500)
    expect(velocity.x).toBeCloseTo(6)
    expect(peakRetro).toBe(nominal.retroCushion!.thrust)
    expect(Math.abs(velocity.z)).toBeLessThan(2)
    expect(stepParachuteSystem(nominal, { ...state, retroStatus: 'SPENT' }, {
      ...input, altitudeAgl: 1,
    }, dt).retroActive).toBe(false)
  })

  it('在低密度大气中以马赫门限触发单级超音速 DGB 伞', () => {
    const mars: ParachuteSystemSpec = { stages: [{
      id: 'dgb', canopyCount: 1, referenceArea: 200, dragCoefficient: 0.62, inflationDuration: 1,
      deployAltitudeAgl: 12_000, maxDeployMach: 2.1, maxDeployDynamicPressure: 900, openingLoadFactor: 1.4,
    }] }
    const stowed = createParachuteSystemState(mars)
    const highMach = { ...input, density: 0.006, soundSpeed: 230, altitudeAgl: 10_000,
      velocity: V.create(0, 0, -490), verticalSpeed: -490 }
    expect(stepParachuteSystem(mars, stowed, highMach, 0.5).state).toEqual(stowed)
    const velocity = V.create(0, 0, -470)
    const open = stepParachuteSystem(mars, stowed, { ...highMach, velocity, verticalSpeed: velocity.z }, 0.5)
    expect(open.state.stages[0]).toMatchObject({ status: 'DEPLOYING', inflation: 0.5 })
    expect(open.cdArea).toBeCloseTo(200 * 0.62 * 0.5 * 1.4)
    expect(open.dragForce.z).toBeCloseTo(0.5 * highMach.density * 470 ** 2 * open.cdArea)
    expect(open.retroActive).toBe(false)
  })
})
