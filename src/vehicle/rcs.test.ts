import { describe, it, expect } from 'vitest'
import { updateRcs, rcsMassFlowRate } from './rcs'
import { FALCON9_SPEC } from './falcon9'
import { rcsMaxTorquePerAxis } from './spec'

const RCS_MAX_TORQUE_PER_AXIS = rcsMaxTorquePerAxis(FALCON9_SPEC)

describe('bang-bang + 死区', () => {
  it('死区内的指令不点火', () => {
    const out = updateRcs(FALCON9_SPEC, { x: RCS_MAX_TORQUE_PER_AXIS * 0.01, y: 0, z: 0 })
    expect(out.torque).toEqual({ x: 0, y: 0, z: 0 })
    expect(out.firing).toBe(false)
  })

  it('超出死区的指令按幅值钳制到力矩上限内，符号保持一致', () => {
    const out = updateRcs(FALCON9_SPEC, { x: RCS_MAX_TORQUE_PER_AXIS * 0.5, y: -RCS_MAX_TORQUE_PER_AXIS * 0.3, z: 0 })
    expect(out.torque.x).toBeCloseTo(RCS_MAX_TORQUE_PER_AXIS * 0.5, 6)
    expect(out.torque.y).toBeCloseTo(-RCS_MAX_TORQUE_PER_AXIS * 0.3, 6)
    expect(out.firing).toBe(true)
  })

  it('超过上限的指令被钳制在力矩上限', () => {
    const out = updateRcs(FALCON9_SPEC, { x: RCS_MAX_TORQUE_PER_AXIS * 5, y: 0, z: 0 })
    expect(out.torque.x).toBeCloseTo(RCS_MAX_TORQUE_PER_AXIS, 6)
  })

  it('三轴分别独立判定死区与钳制', () => {
    const out = updateRcs(FALCON9_SPEC, { x: 0, y: RCS_MAX_TORQUE_PER_AXIS * 0.5, z: RCS_MAX_TORQUE_PER_AXIS * 0.001 })
    expect(out.torque.x).toBe(0)
    expect(out.torque.y).toBeCloseTo(RCS_MAX_TORQUE_PER_AXIS * 0.5, 6)
    expect(out.torque.z).toBe(0)
  })
})

describe('氮气流率', () => {
  it('零力矩时流率为零', () => {
    expect(rcsMassFlowRate(FALCON9_SPEC, { x: 0, y: 0, z: 0 })).toBe(0)
  })

  it('力矩越大流率越大', () => {
    const small = rcsMassFlowRate(FALCON9_SPEC, { x: RCS_MAX_TORQUE_PER_AXIS * 0.2, y: 0, z: 0 })
    const large = rcsMassFlowRate(FALCON9_SPEC, { x: RCS_MAX_TORQUE_PER_AXIS * 0.8, y: 0, z: 0 })
    expect(large).toBeGreaterThan(small)
    expect(small).toBeGreaterThan(0)
  })
})
