import { expect, it } from 'vitest'
import { formatClock, formatMissionClock } from './missionClock'
import { formatDecision } from '@/sim/telemetry'

it('任务时钟保留旧格式，飞船分钟不取模并处理非法值', () => {
  expect(formatClock(3661)).toBe('01:01:01')
  expect(formatMissionClock(3661)).toBe('T+01:01:01')
  expect(formatMissionClock(3661, 'STARSHIP')).toBe('EI+61:01')
  for (const value of [-1, NaN, Infinity]) expect(formatMissionClock(value, 'STARSHIP')).toBe('EI+00:00')
})

it('飞船实际决策日志采用 EI 时钟，旧日志文本保持不变', () => {
  const debug = { tGo: NaN, zem: NaN, zev: NaN, ignitionMargin: NaN, ignitionAltitude: NaN,
    impactPointError: NaN, saturated: [], iterations: 0, reason: '再入' }
  expect(formatDecision(1076, 'LANDING_BURN', debug, 0, 0, 'STARSHIP').lines[0]).toBe('EI+17:56  [LANDING_BURN]')
  expect(formatDecision(1076, 'LANDING_BURN', debug, 0, 0).lines[0]).toBe('T+ 1076.0  [LANDING_BURN]')
})
