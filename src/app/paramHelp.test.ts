import { expect, it } from 'vitest'
import { MISSIONS, missionConfig } from '@/vehicle/missions'
import { missionLobbyModel } from './missionModules'
import { PARAM_HELP } from './paramHelp'

it('各剖面的每个配置项与解算操作都有完整的中文说明', () => {
  const covered = new Set(['recoveryMode'])
  for (const mission of MISSIONS) {
    const { groups, recoveryHelp } = missionLobbyModel(missionConfig(mission))
    expect(recoveryHelp).toBe(PARAM_HELP.recoveryMode)
    for (const field of groups.flatMap(group => group.fields)) {
      covered.add(field.id)
      expect(field.help).toBe(PARAM_HELP[field.id])
    }
  }
  expect([...covered].sort()).toEqual(Object.keys(PARAM_HELP).sort())
  for (const help of Object.values(PARAM_HELP)) {
    for (const property of ['title', 'summary', 'effectUp', 'effectDown', 'nominal'] as const) {
      expect(help[property]).toMatch(/[\u3400-\u9fff]/u)
    }
  }
})
