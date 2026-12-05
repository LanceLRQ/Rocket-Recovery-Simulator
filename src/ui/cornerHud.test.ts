// @vitest-environment jsdom
import { expect, it, onTestFinished } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { missionConfig } from '@/vehicle/missions'
import { createCornerHud } from './cornerHud'
import { refreshLocalized } from './localizedDom'

const frame = {
  state: { t: 75, phase: 'AERO_DESCENT' },
  derived: { groundSpeed: 627.4, altitude: 12_500, verticalSpeed: -304.8, downrange: 6_200, pitch: Math.PI / 4, yaw: 0, roll: 0 },
  actuator: { enginesFiring: 3, throttleActual: 0.4, gimbalPitch: 0, gimbalYaw: 0 },
  config: missionConfig('F9_RTLS'),
} as const

it('显示四项实时读数、俯仰和任务时钟，切换英文后所有标签同步刷新', () => {
  onTestFinished(resetLocaleForTests)
  const hud = createCornerHud()
  const { element } = hud
  expect(element.getAttribute('aria-label')).toBe('极简角标')
  hud.update(frame)
  const values = () => [...element.querySelectorAll('.ui-telemetry-reading__value')].map(node => node.textContent)
  expect(values()).toEqual(['627.4', '12.5', '-304.8', '6.2'])
  expect(element.querySelector('.ui-corner-hud__clock')?.textContent).toBe('T+01:15')
  expect(element.querySelector('.ui-corner-hud__phase')?.textContent).toBe('气动下降')
  expect(element.querySelector('.ui-broadcast-attitude__pitch')?.textContent).toBe('45.0°')
  expect(element.querySelector<SVGGElement>('.ui-broadcast-attitude__rocket')?.style.transform).toBe('rotate(45deg)')

  setLocale('en')
  refreshLocalized(element)
  expect(element.getAttribute('aria-label')).toBe('Minimal Corner HUD')
  hud.update({ ...frame, countdownRemainingS: 2, derived: { ...frame.derived, groundSpeed: 0, pitch: 0 } })
  expect(values()[0]).toBe('0.0')
  expect(element.querySelector('.ui-corner-hud__clock')?.textContent).toBe('T-00:02')
  expect(element.querySelector('.ui-corner-hud__phase')?.textContent).toBe('Aerodynamic Descent')
  expect(element.querySelector('.ui-broadcast-attitude__pitch')?.textContent).toBe('0.0°')
  expect(element.textContent).not.toMatch(/\p{Script=Han}/u)
})

it.each([
  ['F9_RTLS', 9, 3, 'kerosene'],
  ['CZ10B_NET_CATCH', 7, 3, 'kerosene'],
  ['SH_CATCH', 33, 3, 'methane'],
  ['SHIP_CATCH', 6, 3, 'methane'],
  ['ZQ3_RTLS', 9, 3, 'methane'],
] as const)('%s 显示 %i 个喷口并点亮 %i 台，停机后熄灭', (mission, count, firing, propellant) => {
  const hud = createCornerHud()
  const config = missionConfig(mission)
  const engine = hud.element.querySelector('.ui-broadcast-engine')!
  const plume = hud.element.querySelector('.ui-broadcast-attitude__plume')!
  hud.update({ ...frame, config })
  expect(hud.element.querySelector('.ui-corner-hud__instruments')?.getAttribute('data-propellant')).toBe(propellant)
  expect(engine.querySelectorAll('.ui-broadcast-engine__dot')).toHaveLength(count)
  expect(engine.querySelectorAll('.ui-broadcast-engine__dot--lit')).toHaveLength(firing)
  expect(engine.querySelector('.ui-broadcast-engine__throttle')?.getAttribute('stroke-dashoffset')).toBe('60')
  expect(plume.getAttribute('visibility')).toBe('visible')
  hud.update({ ...frame, config, actuator: { ...frame.actuator, enginesFiring: 0, throttleActual: 0 } })
  expect(engine.querySelectorAll('.ui-broadcast-engine__dot--lit')).toHaveLength(0)
  expect(plume.getAttribute('visibility')).toBe('hidden')
})
