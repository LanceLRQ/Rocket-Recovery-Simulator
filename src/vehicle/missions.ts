/**
 * 任务 = 箭型 + 回收方式（docs/13 §4.1）。UI 的"任务"下拉只暴露这里列出的组合。
 */

import type { MissionId, SimConfig } from '@/types'
import { defaultSimConfig } from './falcon9'
import { starshipCatchConfig } from './starship'
import { superHeavyCatchConfig } from './superHeavy'

export const MISSIONS: readonly MissionId[] = ['F9_RTLS', 'F9_ASDS', 'SH_CATCH', 'SHIP_CATCH']

/** 任务的整套默认配置。`F9_RTLS` 与 `defaultSimConfig()` 逐字段相同。 */
export function missionConfig(mission: MissionId): SimConfig {
  switch (mission) {
    case 'F9_RTLS':
      return defaultSimConfig()
    case 'F9_ASDS':
      return { ...defaultSimConfig(), recoveryMode: 'ASDS' }
    case 'SHIP_CATCH':
      return starshipCatchConfig()
    case 'SH_CATCH':
      return superHeavyCatchConfig()
  }
}

/** 由配置反查任务。 */
export function missionOf(config: SimConfig): MissionId {
  if (config.vehicle === 'STARSHIP') {
    if (config.recoveryMode !== 'TOWER_CATCH') throw new Error('飞船只支持塔臂捕获任务')
    return 'SHIP_CATCH'
  }
  if (config.vehicle === 'SUPER_HEAVY') return 'SH_CATCH'
  return config.recoveryMode === 'ASDS' ? 'F9_ASDS' : 'F9_RTLS'
}
