import { expect, it } from 'vitest'
import { EARTH } from '../constants'
import { ASTEROID_2016HO3_BODY, celestialBody, CELESTIAL_BODIES, EARTH_BODY, MARS_BODY, MOON_BODY } from './index'

it('按 ID 取得四个天体，地球沿用原有物理常量', () => {
  expect(Object.keys(CELESTIAL_BODIES)).toHaveLength(4)
  for (const body of [EARTH_BODY, MOON_BODY, MARS_BODY, ASTEROID_2016HO3_BODY]) {
    expect(celestialBody(body.id)).toBe(body)
  }
  expect(EARTH_BODY).toMatchObject({ ...EARTH, kind: 'SPHEROID', hasAtmosphere: true })
  expect(MOON_BODY).toMatchObject({ equatorialRadius: 1_737_400, polarRadius: 1_737_400, hasAtmosphere: false })
  expect(MARS_BODY).toMatchObject({ polarRadius: 3_376_200, hasAtmosphere: true })
  expect(ASTEROID_2016HO3_BODY).toMatchObject({
    kind: 'TUMBLING', mu: 6.6743e-11 * 2564 * 2720, extentsM: [29.763, 19.612, 13.451],
    precessionPeriodMin: 27.826925, spinPeriodMin: 49.66973,
  })
})
