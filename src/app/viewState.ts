import type { MissionId } from '@/types'
import { MISSIONS } from '@/vehicle/missions'

export type AppView = 'HOME' | 'SIMULATION'

export interface ViewLocation {
  view: AppView
  mission: MissionId
}

export function readViewLocation(hash: string): ViewLocation {
  const [segment, id] = hash.slice(1).split('/')
  return { view: segment === 'sim' ? 'SIMULATION' : 'HOME', mission: MISSIONS.find(mission => mission === id) ?? 'CZ10B_NET_CATCH' }
}

export function viewHash(view: AppView, mission: MissionId): string {
  return `#${view === 'HOME' ? 'home' : 'sim'}/${mission}`
}
