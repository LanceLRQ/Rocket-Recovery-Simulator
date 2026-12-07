import type { MissionId } from '@/types'
import { MISSIONS } from '@/vehicle/missions'

export type AppView = 'HOME' | 'SIMULATION'

export type ViewLocation =
  | { view: 'HOME'; mission?: undefined; explicitMission: false }
  | { view: AppView; mission: MissionId; explicitMission: true }

export const HOME_VEHICLE_DEFAULT_MISSIONS = [
  'CZ10B_NET_CATCH', 'ZQ3_DOWNRANGE', 'F9_RTLS', 'FH_TRIPLE', 'SH_CATCH', 'SHIP_CATCH',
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
  const [segment, id, extra] = hash.slice(1).split('/')
  const mission = extra === undefined ? MISSIONS.find(mission => mission === id) : undefined
  if (segment === 'sim') return { view: 'SIMULATION', mission: mission ?? 'CZ10B_NET_CATCH', explicitMission: true }
  if (segment === 'home' && mission) return { view: 'HOME', mission, explicitMission: true }
  return { view: 'HOME', explicitMission: false }
}

export function viewHash(view: AppView, mission: MissionId = 'CZ10B_NET_CATCH'): string {
  return view === 'HOME' ? '#home' : `#sim/${mission}`
}
