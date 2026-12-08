// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createAsteroidSimulation } from '@/sim/asteroidSimulation'
import { createAsteroidInstruments, wingSeverity } from './asteroidInstruments'
import { numberText } from './asteroidUi'

describe('asteroid broadcast instruments', () => {
  it('normalizes negative zero so readout widths do not jitter', () => {
    expect(numberText(-0.0004, 3)).toBe('0.000')
    expect(numberText(-0.04, 1)).toBe('0.0')
    expect(numberText(-0.0006, 3)).toBe('-0.001')
  })

  it('lights individual thrusters and switches the outer ring to sample progress', () => {
    const sim = createAsteroidSimulation()
    const hud = createAsteroidInstruments()
    hud.update(sim)
    expect(hud.element.querySelectorAll('[data-thruster]')).toHaveLength(16)
    expect(hud.element.textContent).toContain('0/16')
    hud.update({ ...sim, state: { ...sim.state, sampleMassG: 42 },
      actuator: { ...sim.actuator, thrusterDuty: sim.actuator.thrusterDuty.map((_, i) => i === 3 ? 0.5 : 0) } })
    expect(hud.element.querySelector('[data-thruster="4"]')?.getAttribute('data-active')).toBe('true')
    expect(hud.element.querySelector<HTMLProgressElement>('[data-sample-progress]')?.value).toBe(42)
    expect(hud.element.textContent).toContain('42.0 g')
  })

  it('classifies the exact wing clearance boundaries', () => {
    expect([0, 1.19, 1.2, 2, 2.01].map(wingSeverity)).toEqual(['danger', 'danger', 'warning', 'warning', 'normal'])
  })
})
