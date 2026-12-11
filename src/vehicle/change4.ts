import { MOON_BODY } from '@/core/bodies'
import { LUNAR_FULL_DESCENT, LUNAR_LANDER, LUNAR_LIDAR, LUNAR_MAIN_ENGINE, LUNAR_RCS, VON_KARMAN_SITE } from '@/core/lunar/lunarConstants'
import type { LunarProfileId, LunarSimConfig } from '@/core/lunar/types'

export const CHANGE4 = {
  id: 'CHANGE4',
  profile: 'CE4_HOVER_HDA',
  body: MOON_BODY,
  site: VON_KARMAN_SITE,
  ...LUNAR_LANDER,
  mainEngine: LUNAR_MAIN_ENGINE,
  rcs: LUNAR_RCS,
  lidar: LUNAR_LIDAR,
  initialPropellantKg: 120,
  initialAltitudeM: 200,
} as const

export function defaultLunarSimConfig(profile: LunarProfileId = CHANGE4.profile): LunarSimConfig {
  return {
    profile,
    terrainPreset: 'VON_KARMAN_NOMINAL',
    seed: 42,
    strategy: 'BASELINE_COST',
    initialPropellantKg: profile === 'CE4_FULL_DESCENT' ? LUNAR_FULL_DESCENT.initialPropellantKg : CHANGE4.initialPropellantKg,
    lidarNoiseSigmaM: CHANGE4.lidar.noiseSigmaM,
    customObstacles: [],
    timeScale: 1,
  }
}
