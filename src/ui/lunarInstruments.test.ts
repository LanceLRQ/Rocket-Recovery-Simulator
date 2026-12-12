// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { createLunarSimulation } from '@/sim/lunarSimulation'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarInstruments, createLunarReadings, nozzleSeverity } from './lunarInstruments'

it('四象限姿控、主发关机、节流、姿态和四腿信号随真实状态更新', () => {
  const sim = createLunarSimulation(defaultLunarSimConfig())
  const dials = createLunarInstruments()
  dials.update(sim.state, sim.frame)
  expect(dials.element.querySelectorAll('svg[role="img"]')).toHaveLength(2)
  expect(dials.element.textContent).toContain('OFF')
  expect(dials.element.textContent).toContain('1390.0 kg')
  sim.stepBy(47)
  dials.update(sim.state, { ...sim.frame, rcsThrottle: { x: 0.5, y: 0, z: 0 } })
  expect(dials.element.querySelectorAll('[data-thruster]')).toHaveLength(4)
  expect(dials.element.querySelectorAll('[data-thruster][data-active="true"]')).toHaveLength(1)
  expect(parseFloat(dials.element.querySelector('.tw2-dial__ring')!.getAttribute('stroke-dasharray')!)).toBeCloseTo(100)
  expect(dials.element.textContent).toContain('7500 N')
  expect(dials.element.querySelector('.lunar-lander')?.getAttribute('transform')).toMatch(/^rotate\(\d+/)
  const hover = createLunarSimulation(defaultLunarSimConfig('CE4_HOVER_HDA'))
  hover.stepBy(120)
  dials.update(hover.state, hover.frame)
  expect(dials.element.querySelectorAll('[data-leg][data-active="true"]')).toHaveLength(4)
  expect([-0.1, 0, 0.1, 0.25, 0.26].map(nozzleSeverity)).toEqual(['danger', 'danger', 'warning', 'warning', 'normal'])
})

it('ALT 切换 km / m，第四格按飞行阶段显示弧距、裕度或净空及最大压缩', () => {
  const sim = createLunarSimulation(defaultLunarSimConfig())
  const { element, update } = createLunarReadings()
  const visible = () => [...element.querySelectorAll<HTMLElement>('[data-reading]:not([hidden])')].map(n => n.dataset.reading)
  update(sim.state, sim.frame)
  expect(visible()).toEqual(['ALT', 'V_Z', 'V_H', 'DIST'])
  expect(element.querySelector('[data-reading="ALT"]')!.textContent).toContain('100.00km')
  const hover = createLunarSimulation(defaultLunarSimConfig('CE4_HOVER_HDA'))
  hover.stepBy(16)
  update(hover.state, hover.frame)
  expect(visible().at(-1)).toBe('MARGIN')
  expect(element.querySelector('[data-reading="MARGIN"] .tw2-value')!.textContent).toBe(hover.frame.target!.marginM.toFixed(2))
  expect(element.querySelector('[data-reading="ALT"] .tw2-unit')!.textContent).toBe('m')
  hover.stepBy(90)
  update(hover.state, hover.frame)
  expect(visible().at(-1)).toBe('CLEAR')
  expect(element.querySelector('.tw2-stroke-readout')!.textContent).toContain('cm')
})
