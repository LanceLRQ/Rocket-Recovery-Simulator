import { describe, expect, it } from 'vitest'
import { DEG, Q, V } from '@/core/math'
import { STARSHIP_SPEC, starshipCatchConfig } from './starship'
import { starshipAero, starshipAirAngles, starshipNormalCoefficient } from './aeroModel'
import { allocateControl, allocateFlaps } from '@/control/allocation'
import { createActuatorState, updateActuator } from './actuators'
import { createSimulation } from '@/sim/simulation'
import { massProperties } from '@/physics/rigidbody'
import { aerodynamics } from '@/physics/aerodynamics'

const com = massProperties(20_000, starshipCatchConfig(), 'HYPERSONIC_ENTRY').comOffset
const flow = (deg: number, sign = 1) => ({ x: Math.cos(deg * DEG), y: 0, z: sign * Math.sin(deg * DEG) })
const neutral: [number, number, number, number] = [45 * DEG, 45 * DEG, 45 * DEG, 45 * DEG]

describe('飞船气动与真实襟翼', () => {
  it('不折叠攻角、保留迎风符号和侧滑角', () => {
    expect(starshipAirAngles(flow(120)).aoa / DEG).toBeCloseTo(120)
    expect(starshipAirAngles(flow(70, -1)).windwardSign).toBe(-1)
    expect(starshipAirAngles({ x: 1, y: 1, z: 0 }).beta / DEG).toBeCloseTo(45)
  })
  it('90 度横流非零，正背面矩反号，全部力耗散', () => {
    expect(starshipNormalCoefficient(90 * DEG, 0)).toBeCloseTo(.65 * 1.2 * 468 / 63.6)
    for (const mach of [0.5, 8]) for (const deg of [0, 60, 90, 120, 180]) {
      const a = starshipAero(STARSHIP_SPEC, flow(deg), mach, 1000, com, neutral)
      const b = starshipAero(STARSHIP_SPEC, flow(deg, -1), mach, 1000, com, neutral)
      expect(V.dot(a.forceBody, flow(deg))).toBeLessThanOrEqual(1e-6)
      expect(a.bodyMoment.y).toBeCloseTo(-b.bodyMoment.y, 6)
    }
    const closed = starshipAero(STARSHIP_SPEC, flow(90), .5, 1000, com, [0, 0, 0, 0])
    const open = starshipAero(STARSHIP_SPEC, flow(90), .5, 1000, com, [Math.PI/2, Math.PI/2, Math.PI/2, Math.PI/2])
    expect(closed.flapForce.z).toBeCloseTo(0, 6)
    expect(open.flapForce.z).toBeLessThan(0)
  })
  it.each([.5, 8])('闸口 A Mach %s：70 / 90 度襟翼独立配平，真实物理一致', mach => {
    for (const deg of [70, 90]) {
      const v = flow(deg)
      const body = starshipAero(STARSHIP_SPEC, v, mach, 1000, com, neutral).bodyMoment
      const result = allocateFlaps(STARSHIP_SPEC, V.scale(body, -1), v, mach, 1000, com, neutral)
      expect(V.length(V.add(body, result.achieved))).toBeLessThan(1)
      const physics = aerodynamics({ spec: STARSHIP_SPEC, vAir: V.scale(v, 340 * mach), rEci: V.zero(), q: Q.identity(), atmosphere: { density: 2000 / (340 * mach) ** 2, pressure: 0, temperature: 200, speedOfSound: 340 }, gridfinDeflections: [0,0,0,0], gridfinDeployRatio: 0, legDeployRatio: 0, massProps: { mass: 140000, comOffset: com, inertia: V.create(1,1,1) }, flapActual: result.angles })
      expect(V.length(physics.moment)).toBeLessThan(1)
    }
  })
  it.each([.5, 8])('Mach %s 配平后的总力 L/D 为 .3~.5', mach => {
    for (const deg of [60, 65, 70]) {
      const v = flow(deg)
      const body = starshipAero(STARSHIP_SPEC, v, mach, 1000, com, neutral).bodyMoment
      const trim = allocateFlaps(STARSHIP_SPEC, V.scale(body, -1), v, mach, 1000, com, neutral)
      const force = starshipAero(STARSHIP_SPEC, v, mach, 1000, com, trim.angles).forceBody
      const drag = -V.dot(force, v)
      const ld = V.length(V.sub(force, V.scale(v, -drag))) / drag
      expect(ld).toBeGreaterThanOrEqual(.3)
      expect(ld).toBeLessThanOrEqual(.5)
    }
  })
  it('可达三轴矩回算误差低于 1%，硬边界与作动速率有效', () => {
    const v = flow(70)
    const target = starshipAero(STARSHIP_SPEC, v, 8, 1000, com, [44*DEG,46*DEG,43*DEG,47*DEG]).flapMoment
    const allocation = allocateFlaps(STARSHIP_SPEC, target, v, 8, 1000, com, neutral)
    const initialMoment = starshipAero(STARSHIP_SPEC, v, 8, 1000, com, neutral).flapMoment
    expect(V.length(V.sub(target, allocation.achieved)) / V.length(V.sub(target, initialMoment))).toBeLessThan(.01)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(Math.abs(target[axis])).toBeGreaterThan(100)
      expect(Math.abs(target[axis] - allocation.achieved[axis]) / Math.abs(target[axis])).toBeLessThan(.01)
    }
    const current = createActuatorState(STARSHIP_SPEC)
    current.flapActual = [0, Math.PI/2, 0, Math.PI/2]
    const next = updateActuator(current, { throttle: 0, engineCount: 0, gimbalPitch: 0, gimbalYaw: 0, gridfin: [0,0,0,0], rcsTorque: V.zero(), deployGridfins: false, deployLegs: false, flap: [Math.PI, -1, Math.PI, -1] }, .1, starshipCatchConfig(), 200)
    expect(next.flapActual![0]).toBeCloseTo(2 * DEG)
    expect(next.flapActual![1]).toBeCloseTo(88 * DEG)
  })
  it('不可达残差全部交给 RCS，回算只计入下一物理步真实可达角', () => {
    const v = flow(70)
    const target = V.create(800_000, -900_000, 700_000)
    const result = allocateControl({ spec: STARSHIP_SPEC, angularAccelCmd: target, inertia: V.create(1,1,1),
      comOffset: com, dynamicPressure: 1000, engineCount: 0, throttle: 0, thrustScale: 1,
      gridfinDeployRatio: 0, bodyAirflow: v, mach: 8, flapActual: neutral, flapDt: .005 })
    const current = createActuatorState(STARSHIP_SPEC)
    current.flapActual = [...neutral]
    const actuator = updateActuator(current, { throttle: 0, engineCount: 0, gimbalPitch: 0, gimbalYaw: 0,
      gridfin: [0,0,0,0], flap: result.flap, rcsTorque: result.rcsTorque, deployGridfins: false, deployLegs: false },
      .005, starshipCatchConfig(), 200)
    const actual = starshipAero(STARSHIP_SPEC, v, 8, 1000, com, actuator.flapActual!).moment
    const residual = V.sub(target, actual)
    const limited = (n: number) => Math.abs(n) < 3000 ? 0 : Math.max(-60_000, Math.min(60_000, n))
    expect(result.rcsTorque.x).toBeCloseTo(limited(residual.x), 6)
    expect(result.rcsTorque.y).toBeCloseTo(limited(residual.y), 6)
    expect(result.rcsTorque.z).toBeCloseTo(limited(residual.z), 6)
    expect(V.length(V.sub(result.achievedTorque, V.add(actual, actuator.rcsTorque)))).toBeLessThan(1e-6)
    for (let i = 0; i < 4; i++) expect(Math.abs(actuator.flapActual![i]! - neutral[i]!)).toBeLessThanOrEqual(20 * DEG * .005 + 1e-12)
    expect(result.saturated).toContain('rcs_limit')
  })
  it('100 Hz 控制指令保持两个物理步时仍能以 20°/s 连续作动', () => {
    const state = createActuatorState(STARSHIP_SPEC)
    state.flapActual = [...neutral]
    const result = allocateControl({ spec: STARSHIP_SPEC, angularAccelCmd: V.create(8e5, -9e5, 7e5),
      inertia: V.create(1, 1, 1), comOffset: com, dynamicPressure: 1000, engineCount: 0,
      throttle: 0, thrustScale: 1, gridfinDeployRatio: 0, bodyAirflow: flow(70), mach: 8,
      flapActual: neutral, flapDt: .005 })
    const command = { throttle: 0, engineCount: 0 as const, gimbalPitch: 0, gimbalYaw: 0,
      gridfin: [0, 0, 0, 0] as [number, number, number, number], flap: result.flap,
      rcsTorque: result.rcsTorque, deployGridfins: false, deployLegs: false }
    const first = updateActuator(state, command, .005, starshipCatchConfig(), 200)
    const second = updateActuator(first, command, .005, starshipCatchConfig(), 200)
    expect(Math.max(...second.flapActual!.map((a, i) => Math.abs(a - neutral[i]!)))).toBeCloseTo(20 * DEG * .01, 10)
  })
  it('无控制周期预算时不把襟翼目标当成已达成', () => {
    const fixed = allocateFlaps(STARSHIP_SPEC, V.create(1e6,1e6,1e6), flow(70), 8, 1000, com, neutral, 0)
    expect(fixed.angles).toEqual(neutral)
    expect(fixed.achieved).toEqual(starshipAero(STARSHIP_SPEC, flow(70), 8, 1000, com, neutral).flapMoment)
  })
  it('默认飞船仿真提供真实 4 片初态', () => {
    const sim = createSimulation(starshipCatchConfig())
    expect(sim.actuator.flapActual).toHaveLength(4)
    expect(sim.state.mRcs).toBeGreaterThan(0)
  })
  it('交错求值与原地改变襟翼角不会污染后续气动力和质心力矩', () => {
    const angles: [number, number, number, number] = [...neutral]
    const first = starshipAero(STARSHIP_SPEC, flow(70), 8, 1000, com, angles)
    angles[0] += 5 * DEG
    const moved = starshipAero(STARSHIP_SPEC, flow(70), 8, 1000, com, angles)
    expect(moved.flapMoment).not.toEqual(first.flapMoment)
    const shifted = starshipAero(STARSHIP_SPEC, flow(70), 8, 1000, com + 2, angles)
    expect(shifted.forceBody).toEqual(moved.forceBody)
    expect(V.length(V.sub(V.sub(shifted.flapMoment, moved.flapMoment),
      V.cross(V.create(-2, 0, 0), moved.flapForce)))).toBeLessThan(1e-8)
    starshipAero(STARSHIP_SPEC, flow(100, -1), .5, 5000, 20, [0, Math.PI / 2, 0, Math.PI / 2])
    angles[0] = neutral[0]
    expect(starshipAero(STARSHIP_SPEC, flow(70), 8, 1000, com, angles)).toEqual(first)
  })
})
