import type { LunarSimConfig } from '@/core/lunar/types'
import type { LunarCameraMode } from '@/render/lunar'
import type { AlarmCallbacks } from './alarmPanel'
import type { AutoWarpCallbacks } from './autoWarpControls'

export interface LunarHudCallbacks {
  onHome(): void
  onTogglePause(): void
  onStep(): void
  onSpeed(rate: number): void
  onRewind(seconds: number): void
  onRestart(config?: LunarSimConfig): void
  onCameraChange(mode: LunarCameraMode): void
  onResetView(): void
  onTrajectoryVisible(visible: boolean): void
  onHdaOverlayVisible(visible: boolean): void
  onObstacleEditor(trigger: HTMLElement): void
  onMonteCarlo(trigger: HTMLElement): void
  onToggleQuality(): void
  onDisclaimer(trigger: HTMLElement): void
  alarms: AlarmCallbacks
  autoWarp: AutoWarpCallbacks
}
