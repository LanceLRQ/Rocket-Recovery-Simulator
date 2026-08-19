import { describe, expect, it } from 'vitest'
import { PHASES } from '@/types'
import type { Phase } from '@/types'
import { trajectoryColorBucket, trajectoryColorForPhase } from './trajectory'

describe('trajectoryColorBucket', () => {
  it('覆盖 PHASES 中的全部阶段，不遗漏', () => {
    for (const phase of PHASES) {
      expect(() => trajectoryColorBucket(phase)).not.toThrow()
    }
  })

  it('上升相关阶段归为 ascent', () => {
    const ascentPhases: Phase[] = ['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO']
    for (const phase of ascentPhases) {
      expect(trajectoryColorBucket(phase)).toBe('ascent')
    }
  })

  it('滑行/返场相关阶段归为 coast', () => {
    const coastPhases: Phase[] = ['SEPARATION', 'FLIP', 'BOOSTBACK', 'COAST']
    for (const phase of coastPhases) {
      expect(trajectoryColorBucket(phase)).toBe('coast')
    }
  })

  it('再入相关阶段归为 reentry', () => {
    expect(trajectoryColorBucket('ENTRY_BURN')).toBe('reentry')
    expect(trajectoryColorBucket('AERO_DESCENT')).toBe('reentry')
  })

  it('着陆相关阶段归为 landing', () => {
    const landingPhases: Phase[] = ['LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN']
    for (const phase of landingPhases) {
      expect(trajectoryColorBucket(phase)).toBe('landing')
    }
  })

  it('FAILED 独立分组，不与四个标称分组混淆', () => {
    const bucket = trajectoryColorBucket('FAILED')
    expect(bucket).toBe('failed')
    expect(bucket).not.toBe('ascent')
    expect(bucket).not.toBe('coast')
    expect(bucket).not.toBe('reentry')
    expect(bucket).not.toBe('landing')
  })
})

describe('trajectoryColorForPhase', () => {
  it('同一分组内所有阶段返回相同颜色', () => {
    const a = trajectoryColorForPhase('LIFTOFF')
    const b = trajectoryColorForPhase('GRAVITY_TURN')
    expect(a.getHex()).toBe(b.getHex())
  })

  it('不同分组返回不同颜色', () => {
    const ascent = trajectoryColorForPhase('LIFTOFF')
    const coast = trajectoryColorForPhase('COAST')
    const reentry = trajectoryColorForPhase('ENTRY_BURN')
    const landing = trajectoryColorForPhase('TOUCHDOWN')
    const colors = new Set([ascent.getHex(), coast.getHex(), reentry.getHex(), landing.getHex()])
    expect(colors.size).toBe(4)
  })
})
