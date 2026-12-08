import { expect, it } from 'vitest'
import { MISSIONS, missionConfig } from '@/vehicle/missions'
import { missionLobbyModel } from './missionModules'
import { PARAM_HELP } from './paramHelp'

it('各剖面的每个配置项与解算操作都有完整的中文说明', () => {
  const covered = new Set(['recoveryMode'])
  for (const mission of MISSIONS) {
    const { vehicle, groups, recoveryHelp } = missionLobbyModel(missionConfig(mission))
    const fields = groups.flatMap(group => group.fields)
    if (vehicle !== 'zhuque3' && vehicle !== 'CZ10B' && vehicle !== 'NEW_GLENN') {
      expect(recoveryHelp).toBe(PARAM_HELP.recoveryMode)
      for (const field of fields) expect(field.help).toBe(PARAM_HELP[field.id])
    }
    for (const field of fields) {
      covered.add(field.id)
    }
    for (const help of [recoveryHelp, ...fields.map(field => field.help)]) {
      for (const text of Object.values(help)) expect(text).toMatch(/[\u3400-\u9fff]/u)
    }
  }
  expect([...covered].sort()).toEqual(Object.keys(PARAM_HELP).sort())
})
