import type { AsteroidProfileId } from '@/core/asteroid/types'
import { LUNAR_PROFILES, type LunarProfileId } from '@/core/lunar/types'
import type { MissionId } from '@/types'
import { MISSIONS } from '@/vehicle/missions'

export type AppView = 'HOME' | 'SIMULATION'

export const DEFAULT_LUNAR_MISSION = LUNAR_PROFILES[0]
export type RoutedMission = MissionId | AsteroidProfileId | LunarProfileId

export function isAsteroidProfile(id: string | undefined): id is AsteroidProfileId {
  return id === 'TW2_SAMPLING' || id === 'TW2_REHEARSAL_300M' || id === 'TW2_REHEARSAL_REPLAY'
}

export function isLunarProfile(id: string | undefined): id is LunarProfileId {
  return LUNAR_PROFILES.some(profile => profile === id)
}

export type ViewLocation =
  | { view: 'HOME'; mission?: undefined; explicitMission: false }
  | { view: AppView; mission: RoutedMission; explicitMission: true }

export const HOME_VEHICLE_DEFAULT_MISSIONS = [
  'CZ10B_NET_CATCH', 'ZQ3_DOWNRANGE', 'F9_RTLS', 'FH_TRIPLE', 'SH_CATCH', 'SHIP_CATCH', 'NG_ASDS', 'NS_SUBORBITAL',
] as const satisfies readonly MissionId[]

const LAST_HOME_MISSION = 'rrs:lastHomeMission'
type HomeStorage = Pick<Storage, 'getItem' | 'setItem'>

export function rememberHomeMission(storage: Pick<Storage, 'setItem'> | null | undefined, mission: MissionId): void {
  try { storage?.setItem(LAST_HOME_MISSION, mission) } catch { /* Storage can be disabled. */ }
}

export function pickRandomHomeMission(storage?: HomeStorage | null, rng = Math.random): MissionId {
  let last: string | null | undefined
  try { last = storage?.getItem(LAST_HOME_MISSION) } catch { /* Use the full pool if storage is unavailable. */ }
  if (last === 'F9_ASDS') last = 'F9_RTLS'
  if (last === 'ZQ3_RTLS') last = 'ZQ3_DOWNRANGE'
  if (last === 'FH_EXPENDABLE_CORE' || last === 'FH_TRIPLE_ASDS' || last === 'FH_DUAL_ASDS_EXPENDABLE') last = 'FH_TRIPLE'
  const candidates = HOME_VEHICLE_DEFAULT_MISSIONS.filter(mission => mission !== last)
  const mission = candidates[Math.floor(rng() * candidates.length)]!
  rememberHomeMission(storage, mission)
  return mission
}

export function readViewLocation(hash: string): ViewLocation {
  const [, domainView, profile, extraSegment] = hash.split('/')
  if (hash.startsWith('#/') && extraSegment === undefined && (isAsteroidProfile(profile) || isLunarProfile(profile)) &&
      (domainView === 'home' || domainView === 'mission')) {
    return { view: domainView === 'home' ? 'HOME' : 'SIMULATION', mission: profile, explicitMission: true }
  }
  const [segment, id, extra] = hash.slice(1).split('/')
  const mission = extra === undefined ? MISSIONS.find(mission => mission === id) : undefined
  if (segment === 'sim') return { view: 'SIMULATION', mission: mission ?? 'CZ10B_NET_CATCH', explicitMission: true }
  if (segment === 'home' && mission) return { view: 'HOME', mission, explicitMission: true }
  return { view: 'HOME', explicitMission: false }
}

export function viewHash(view: AppView, mission: RoutedMission = 'CZ10B_NET_CATCH'): string {
  if (isAsteroidProfile(mission) || isLunarProfile(mission)) return `#/${view === 'HOME' ? 'home' : 'mission'}/${mission}`
  return view === 'HOME' ? '#home' : `#sim/${mission}`
}
