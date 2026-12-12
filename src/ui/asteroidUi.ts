import type { AsteroidPhase, AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import { HO3_REHEARSAL_PHASES } from '@/core/asteroid/ho3RehearsalData'
import type { AsteroidCameraMode, AsteroidGuideVisibility, AsteroidTrajectoryFrame, getNavCameraHudTelemetry } from '@/render/asteroid'
import type { AsteroidFlightSession } from '@/sim/asteroidSimulation'
import type { BilingualText } from '@/i18n'
import type { AlarmCallbacks } from './alarmPanel'
import type { AutoWarpCallbacks } from './autoWarpControls'
export {
  broadcastButton as asteroidButton, clockText as asteroidClock, numberText,
  reading as asteroidReading, svg as asteroidSvg,
} from './broadcastUi'

export type AsteroidFlight = Pick<AsteroidFlightSession,
  'state' | 'derived' | 'command' | 'actuator' | 'config' | 'outcome' | 'telemetry' | 'paused'>
export type AsteroidNavTelemetry = ReturnType<typeof getNavCameraHudTelemetry>

export interface AsteroidHudCallbacks {
  onHome(): void
  onTogglePause(): void
  onStep(): void
  onRestart(): void
  onRewind(seconds: number): void
  onSeek(seconds: number): void
  onConfigChange(patch: Partial<AsteroidSimConfig>): void
  onCameraChange(mode: AsteroidCameraMode): void
  onResetView(): void
  onTrajectoryFrame(frame: AsteroidTrajectoryFrame): void
  onTrajectoryVisible(visible: boolean): void
  onGuidesVisible(visible: boolean): void
  onGuideVisibility(guides: Partial<AsteroidGuideVisibility>): void
  onNavFilter(mono: boolean, defocus: boolean): void
  onMonteCarlo(): void
  onToggleQuality(): void
  onDisclaimer(trigger: HTMLElement): void
  alarms?: AlarmCallbacks
  autoWarp?: AutoWarpCallbacks
}

export const ASTEROID_PHASES: Record<AsteroidPhase, BilingualText> = {
  HOVER_300M: ['300 m 悬停', '300 m hover'], DESCENT_100M: ['下降至 100 m', 'Descend to 100 m'],
  HOVER_100M: ['100 m 悬停', '100 m hover'], APPROACH_34M: ['逼近 34 m', 'Approach 34 m'],
  HOVER_ALIGN: ['悬停对准', 'Hover alignment'], CO_ROTATING_DESCENT: ['随动垂降', 'Co-rotating descent'],
  SAMPLING_CONTACT: ['接触采样', 'Contact sampling'], ASCENT_RECOVERY: ['复飞', 'Ascent recovery'],
  ABORT_ASCENT: ['避撞撤离', 'Abort ascent'], COMPLETE: ['完成', 'Complete'], FAILED: ['失败', 'Failed'],
}

export const ASTEROID_PROFILES: Record<AsteroidProfileId, readonly AsteroidPhase[]> = {
  TW2_SAMPLING: ['HOVER_ALIGN', 'CO_ROTATING_DESCENT', 'SAMPLING_CONTACT', 'ASCENT_RECOVERY', 'COMPLETE'],
  TW2_REHEARSAL_300M: ['HOVER_300M', 'DESCENT_100M', 'HOVER_100M', 'APPROACH_34M',
    'HOVER_ALIGN', 'CO_ROTATING_DESCENT', 'ASCENT_RECOVERY', 'COMPLETE'],
  TW2_REHEARSAL_REPLAY: HO3_REHEARSAL_PHASES.map(span => span.phase),
}

export const ASTEROID_CAMERAS = [
  ['ASTEROID_CHASE', ['追踪', 'Chase']], ['ASTEROID_FIXED', ['固连', 'Fixed']],
  ['NAV_CAMERA', ['导航', 'Nav']], ['SAMPLER_CAM', ['采样', 'Sampler']],
  ['SELFIE_CAM', ['自拍', 'Selfie']], ['ASTEROID_SPLIT', ['分屏', 'Split']],
] as const satisfies ReadonlyArray<readonly [AsteroidCameraMode, BilingualText]>
