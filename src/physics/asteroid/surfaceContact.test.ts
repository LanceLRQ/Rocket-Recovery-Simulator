import { expect, it } from 'vitest'
import { HO3_SAMPLING_SITE, type ProbeState } from '@/core/asteroid'
import { DEG, Q, V } from '@/core/math'
import { samplerContact } from './surfaceContact'

const config = { boomStiffnessNm: 1000, boomDampingNsM: 1100, surfaceFriction: 0.5 }
const spec = { boomLengthM: 2.4, boomStrokeM: 0.45 }

// 绕采样点旋转探测器，始终令受压后的头端落在同一真实三角面。
function atSite(compression: number, tilt = 0): ProbeState {
  const n = HO3_SAMPLING_SITE.normalBody
  const axis = Q.rotate(Q.fromAxisAngle(V.anyPerpendicular(n), tilt), n)
  return {
    r: V.add(HO3_SAMPLING_SITE.positionBody, V.scale(axis, spec.boomLengthM - compression)),
    q: Q.fromVectors(V.create(0, 0, 1), axis), v: V.zero(), w: V.zero(), t: 0,
    asteroidQ: Q.identity(), asteroidOmegaBody: V.zero(), phase: 'SAMPLING_CONTACT', mProp: 120, sampleMassG: 0,
  }
}

it('真实采样面上压缩 1 cm 给出 10 N，只有合格的接触工况产生样品', () => {
  const state = atSite(0.01)
  const nominal = samplerContact(state, config, spec)
  expect(nominal.forceN).toBeCloseTo(10, 2)
  expect(nominal.sampleRateGs * 15).toBeCloseTo(100, 2)
  expect(samplerContact(atSite(0.001), config, spec).sampleRateGs).toBe(0)
  expect(samplerContact(atSite(0.01, 16 * DEG), config, spec).sampleRateGs).toBe(0)
  expect(samplerContact({ ...state, phase: 'ASCENT_RECOVERY' }, config, spec).sampleRateGs).toBe(0)
  const tangent = V.anyPerpendicular(V.normalize(nominal.force))
  const sliding = samplerContact({ ...state, v: V.scale(tangent, 0.06) }, config, spec)
  expect(sliding.sampleRateGs).toBe(0)
  expect(V.dot(sliding.force, tangent)).toBeLessThan(0)
  expect(V.length(sliding.torque)).toBeGreaterThan(0)
})

it('单边弹簧脱离岩面时无推力，触底后硬止挡限制压缩', () => {
  const lifted = samplerContact(atSite(-0.02), config, spec)
  expect(lifted.forceN).toBe(0)
  expect(lifted.boomCompressionM).toBe(0)
  const bottom = samplerContact(atSite(0.46), config, spec)
  expect(bottom.boomCompressionM).toBe(0.45)
  expect(bottom.forceN).toBeGreaterThan(600)
})
