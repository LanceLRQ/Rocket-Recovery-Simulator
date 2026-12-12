import { MOON_BODY } from '@/core/bodies'
import { LUNAR_FULL_DESCENT, LUNAR_HOVER, LUNAR_ORBIT, LUNAR_LANDER, LUNAR_LIDAR, LUNAR_MAIN_ENGINE, LUNAR_RCS, VON_KARMAN_SITE } from '@/core/lunar/lunarConstants'
import type { LunarProfileId, LunarSimConfig } from '@/core/lunar/types'

export const CHANGE4 = {
  id: 'CHANGE4',
  profile: 'CE4_ORBITAL_DESCENT',
  body: MOON_BODY,
  site: VON_KARMAN_SITE,
  ...LUNAR_LANDER,
  mainEngine: LUNAR_MAIN_ENGINE,
  rcs: LUNAR_RCS,
  lidar: LUNAR_LIDAR,
  initialPropellantKg: LUNAR_ORBIT.initialPropellantKg,
  initialAltitudeM: LUNAR_ORBIT.altitudeM,
} as const

export function defaultLunarSimConfig(profile: LunarProfileId = CHANGE4.profile): LunarSimConfig {
  return {
    profile,
    terrainPreset: 'VON_KARMAN_NOMINAL',
    seed: 42,
    strategy: 'BASELINE_COST',
    initialPropellantKg: {
      CE4_ORBITAL_DESCENT: CHANGE4.initialPropellantKg,
      CE4_ELLIPTICAL_APPROACH: LUNAR_ORBIT.approachPropellantKg,
      CE4_FULL_DESCENT: LUNAR_FULL_DESCENT.initialPropellantKg,
      CE4_HOVER_HDA: LUNAR_HOVER.initialPropellantKg,
    }[profile],
    lidarNoiseSigmaM: CHANGE4.lidar.noiseSigmaM,
    customObstacles: [],
    timeScale: 1,
  }
}
