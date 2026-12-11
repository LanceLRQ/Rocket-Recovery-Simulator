import { describe, expect, it } from 'vitest'
import type { LidarScanObservation, LunarNavigation } from '@/core/lunar/types'
import { DEG, Q, V } from '@/core/math'
import { createLunarGuidanceState, updateLunarGuidance } from './hdaGuidance'

const nav: LunarNavigation = {
  t: 13, position: { x: 0, y: 0, z: 100 }, velocity: { x: 0, y: 0, z: 0 },
  attitude: Q.identity(), angularVelocity: { x: 0, y: 0, z: 0 },
  propellantKg: 98, altitudeM: 100, gammaCutoff: false,
}
function scan(altitudeM: number, rock: boolean): LidarScanObservation {
  const resolution = 96
  const spacingM = altitudeM === 100 ? 0.55 : 0.25
  return {
    t: altitudeM === 100 ? 13 : 29,
    position: { ...nav.position, z: altitudeM }, attitude: nav.attitude, altitudeM, resolution, spacingM, durationS: 0.25,
    returns: Array.from({ length: resolution * resolution }, (_, i) => {
      const x = (i % resolution - 48) * spacingM, y = (Math.floor(i / resolution) - 48) * spacingM
      return { flag: 'VALID', point: { x, y, z: rock && Math.hypot(x, y) <= 0.6 ? 0.3 : 0 } }
    }),
  }
}

describe('lunar HDA guidance', () => {
  it('reassesses the original target at 45 m and changes it only for a rescan strategy', () => {
    const hover = { nav, phase: 'HOVER_SCAN', phaseSince: 2, strategy: 'DUAL_SCAN_DIVERT' } as const
    const request = updateLunarGuidance(createLunarGuidanceState(), hover)
    expect(request.requestScan).toBe('SCAN_100')
    const selected = updateLunarGuidance(request.memory, { ...hover, phaseSince: 5, scan: scan(100, false) })
    expect(selected.memory.target).toMatchObject({ x: 0, y: 0 })
    expect(selected.readyToTranslate).toBe(true)
    const translation = {
      nav: { ...nav, t: 29, altitudeM: 45, position: { ...nav.position, z: 45 } },
      phase: 'AVOIDANCE_TRANSLATE', phaseSince: 14, strategy: 'DUAL_SCAN_DIVERT',
    } as const
    const rescan = updateLunarGuidance(selected.memory, translation)
    expect(rescan.requestScan).toBe('SCAN_45')
    const staleScan = updateLunarGuidance(rescan.memory, { ...translation, scan: scan(100, false) })
    expect(staleScan.memory.rescanApplied).toBe(false)
    expect(staleScan.events).toHaveLength(0)
    const reroute = updateLunarGuidance(staleScan.memory, { ...translation, scan: scan(45, true) })
    expect(reroute.events[0]!.code).toBe('RETARGET_DIVERT')
    expect(Math.hypot(reroute.memory.target!.x, reroute.memory.target!.y)).toBeGreaterThan(3)
    const commandedDownrange = Q.rotate(reroute.command.attitude, V.create(0, 0, 1))
    expect(Math.acos(commandedDownrange.z)).toBeLessThanOrEqual(16 * DEG + 1e-10)
    const steep = scan(45, false)
    const unsafe = updateLunarGuidance(rescan.memory, {
      ...translation,
      scan: { ...steep, returns: steep.returns.map(({ point }) =>
        ({ flag: 'VALID', point: { ...point!, z: 0.28 * point!.x } })) },
    })
    expect(unsafe.events[0]?.code).toBe('NO_TARGET')
    expect(unsafe.memory.target).toBe(selected.memory.target)
    const baseline = updateLunarGuidance(selected.memory, { ...translation, strategy: 'BASELINE_COST' })
    expect(baseline.requestScan).toBeUndefined()
    expect(baseline.memory.target).toEqual(selected.memory.target)
  })
})
