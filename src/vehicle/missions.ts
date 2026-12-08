/**
 * 任务 = 箭型 + 回收方式（docs/13 §4.1）。UI 的"任务"下拉只暴露这里列出的组合。
 */

import type { MissionId, SimConfig, VehicleId } from '@/types'
import { MISSION_PROFILES } from '@/core/sites'
import { defaultSimConfig } from './falcon9'
import { falconHeavyDualAsdsExpendableConfig, falconHeavyExpendableCoreConfig, falconHeavyTripleAsdsConfig, falconHeavyTripleConfig } from './falconHeavy'
import { starshipCatchConfig } from './starship'
import { superHeavyCatchConfig } from './superHeavy'
import { zhuque3Config } from './zhuque3'
import { cz10bConfig } from './cz10b'
import { newGlennConfig } from './newGlenn'
import { newShepardConfig } from './newShepard'

export const MISSIONS = Object.keys(MISSION_PROFILES) as readonly MissionId[]
const vehicleConfig: Record<VehicleId, (recoveryMode: SimConfig['recoveryMode']) => SimConfig> = {
  FALCON9: defaultSimConfig,
  FALCON_HEAVY: () => falconHeavyTripleConfig(),
  SUPER_HEAVY: superHeavyCatchConfig,
  STARSHIP: starshipCatchConfig,
  zhuque3: zhuque3Config,
  CZ10B: cz10bConfig,
  NEW_GLENN: newGlennConfig,
  NEW_SHEPARD: newShepardConfig,
}

/** 任务的整套默认配置。`F9_RTLS` 与 `defaultSimConfig()` 逐字段相同。 */
export function missionConfig(mission: MissionId): SimConfig {
  if (mission === 'FH_DUAL_ASDS_EXPENDABLE') return falconHeavyDualAsdsExpendableConfig()
  if (mission === 'FH_EXPENDABLE_CORE') return falconHeavyExpendableCoreConfig()
  if (mission === 'FH_TRIPLE_ASDS') return falconHeavyTripleAsdsConfig()
  const profile = MISSION_PROFILES[mission]
  return { ...vehicleConfig[profile.vehicle](profile.recoveryMode), ...profile }
}

/** 每个箭型登记的首个任务是其默认构型。 */
export function defaultConfig(vehicle: VehicleId): SimConfig {
  return missionConfig(MISSIONS.find(id => MISSION_PROFILES[id].vehicle === vehicle)!)
}

/** 由配置反查任务。 */
export function missionOf(config: Pick<SimConfig, 'vehicle' | 'recoveryMode' | 'heavySideMode' | 'heavyCoreMode'>): MissionId {
  if (config.vehicle === 'STARSHIP') {
    if (config.recoveryMode !== 'TOWER_CATCH') throw new Error('飞船只支持塔臂捕获任务')
    return 'SHIP_CATCH'
  }
  if (config.vehicle === 'FALCON_HEAVY') {
    if (config.heavyCoreMode === 'EXPENDABLE') return config.heavySideMode === 'ASDS' ? 'FH_DUAL_ASDS_EXPENDABLE' : 'FH_EXPENDABLE_CORE'
    return config.heavySideMode === 'ASDS' ? 'FH_TRIPLE_ASDS' : 'FH_TRIPLE'
  }
  if (config.vehicle === 'SUPER_HEAVY') return 'SH_CATCH'
  if (config.vehicle === 'CZ10B') return 'CZ10B_NET_CATCH'
  if (config.vehicle === 'NEW_GLENN') {
    if (config.recoveryMode !== 'ASDS') throw new Error('新格伦只支持海上回收任务')
    return 'NG_ASDS'
  }
  if (config.vehicle === 'NEW_SHEPARD') {
    if (config.recoveryMode !== 'RTLS') throw new Error('新谢泼德只支持亚轨道双体回收任务')
    return 'NS_SUBORBITAL'
  }
  if (config.vehicle === 'zhuque3') return config.recoveryMode === 'ASDS' ? 'ZQ3_DOWNRANGE' : 'ZQ3_RTLS'
  return config.recoveryMode === 'ASDS' ? 'F9_ASDS' : 'F9_RTLS'
}
