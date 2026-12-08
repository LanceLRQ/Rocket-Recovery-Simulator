import { describe, expect, it } from 'vitest'
import { ATMOSPHERE, G0 } from '@/core/constants'
import { Q, V } from '@/core/math'
import { targetSiteFor } from '@/core/sites'
import type { DerivedState, VehicleState } from '@/types'
import { missionConfig } from '@/vehicle/missions'
import { minLandingTWR, staticTipOverAngle, tipsOver, vehicleSpec } from '@/vehicle/spec'
import { createLandingGuidance } from './landing'
import { approximateFrames } from './predictor'

function landingState(): VehicleState {
  return { t: 0, r: V.zero(), v: V.zero(), q: Q.identity(), w: V.zero(), mProp: 5_000, mRcs: 100, phase: 'LANDING_BURN' }
}

function kinematics(x: number, y: number, h: number, vx = 0, vy = 0, vz = 0): DerivedState {
  const speed = Math.hypot(vx, vy, vz)
  return {
    altitude: h, terminalHeight: h, downrange: 0, speed, groundSpeed: speed, verticalSpeed: vz,
    mach: 0, dynamicPressure: 0, axialAccel: 0, aoa: 0, mass: 123_000, airDensity: 1.225,
    pitch: 0, yaw: 0, roll: 0, enuPosition: V.create(x, y, h), enuVelocity: V.create(vx, vy, vz),
    comOffset: 28, inertia: V.create(760_000, 34_000_000, 34_000_000),
  }
}

function guidance() {
  const config = missionConfig('NG_ASDS')
  return createLandingGuidance({
    config, targetSite: targetSiteFor(config), frames: approximateFrames,
    env: {
      gravityMagnitude: () => G0,
      dragAcceleration: () => 0,
      atmosphere: () => ({ density: 1.225, pressure: ATMOSPHERE.seaLevelPressure, temperature: 288, speedOfSound: 340 }),
      wind: V.zero,
    },
  })
}

describe('新格伦悬停着陆制导', () => {
  it('三机段瞄准船舷南侧 48 m，减速后锁存单机', () => {
    const land = guidance()
    const state = landingState()
    const approach = land.compute(state, kinematics(0, 0, 900, 0, 0, -160))
    expect(approach.engineCount).toBe(3)
    expect(approach.debug.hoverLandingStage).toBe('APPROACH_3ENG')
    expect(approach.debug.hoverLandingAimpoint).toEqual({ x: 0, y: -48 })
    expect(approach.aCmd.y).toBeLessThan(0)
    const handoff = land.compute(state, kinematics(0, -48, 270, 0, 0, -54))
    expect(handoff.engineCount).toBe(1)
    expect(handoff.debug.hoverLandingStage).toBe('HOVER_TRANSLATE')
    expect(land.compute(state, kinematics(0, -48, 250, 0, 0, -56)).engineCount).toBe(1)
  })

  it('从悬停平面反解点火高度，下降越快越早需要点火', () => {
    const land = guidance()
    const slow = land.ignitionAltitude(kinematics(0, -48, 900, 0, 0, -54))
    const fast = land.ignitionAltitude(kinematics(0, -48, 900, 0, 0, -160))
    expect(slow).toBeGreaterThan(42)
    expect(fast).toBeGreaterThan(slow + 100)
  })

  it('单机在 42 m 短暂悬停后，边缓降至 18 m 边从船舷侧平滑移入甲板中心', () => {
    const land = guidance()
    const state = landingState()
    let x = 0
    let y = -48
    let altitude = 42
    let vx = 0
    let vy = 0
    let vz = 0
    for (let i = 0; i < 2_000; i++) {
      const command = land.compute(state, kinematics(x, y, altitude, vx, vy, vz))
      expect(command.engineCount).toBe(1)
      if (command.debug.hoverLandingStage === 'FINAL_DESCENT') break
      expect(command.debug.hoverLandingStage).toBe('HOVER_TRANSLATE')
      vx += command.aCmd.x * 0.02
      vy += command.aCmd.y * 0.02
      vz += (command.aCmd.z - G0) * 0.02
      x += vx * 0.02
      y += vy * 0.02
      altitude += vz * 0.02
      state.t += 0.02
    }
    expect(land.compute(state, kinematics(x, y, altitude, vx, vy, vz)).debug.hoverLandingStage).toBe('FINAL_DESCENT')
    expect(state.t).toBeGreaterThan(6)
    expect(state.t).toBeLessThan(18)
    expect(Math.hypot(x, y)).toBeLessThan(2.5)
    expect(Math.hypot(vx, vy)).toBeLessThan(0.8)
    expect(altitude).toBeGreaterThan(14)
    expect(altitude).toBeLessThan(23)
  })

  it('BE-4 最低油门低于平衡推力，正负垂速误差在平衡油门两侧修正', () => {
    const spec = vehicleSpec('NEW_GLENN')
    expect(spec).toBeDefined()
    expect(minLandingTWR(spec, { residualPropellant: 5_000 })).toBeCloseTo(0.811, 3)
    const land = guidance()
    const state = landingState()
    const hover = land.compute(state, kinematics(0, -48, 42))
    expect(hover.throttle).toBeCloseTo(0.493, 3)
    expect(land.compute(state, kinematics(0, -48, 42, 0, 0, 1)).throttle).toBeLessThan(hover.throttle)
    expect(land.compute(state, kinematics(0, -48, 42, 0, 0, -1)).throttle).toBeGreaterThan(hover.throttle)
  })

  it('六腿沿相邻脚连线的静态倾覆半宽为 8.44375 m', () => {
    const spec = vehicleSpec('NEW_GLENN')
    expect(spec).toBeDefined()
    const input = { mass: 123_000, comHeight: 28, transverseInertia: 34_000_000, horizontalSpeed: 0 }
    const limit = Math.atan2(8.4437476869, input.comHeight)
    expect(staticTipOverAngle(spec, input.comHeight)).toBeCloseTo(limit, 10)
    expect(tipsOver(spec, { ...input, tiltAngle: limit - 0.001 })).toBe(false)
    expect(tipsOver(spec, { ...input, tiltAngle: limit + 0.001 })).toBe(true)
  })
})
