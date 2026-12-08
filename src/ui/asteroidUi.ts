import type { AsteroidPhase, AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import { HO3_REHEARSAL_PHASES } from '@/core/asteroid/ho3RehearsalData'
import { formatClock } from '@/core/missionClock'
import type { AsteroidCameraMode, AsteroidGuideVisibility, AsteroidTrajectoryFrame, getNavCameraHudTelemetry } from '@/render/asteroid'
import type { AsteroidFlightSession } from '@/sim/asteroidSimulation'
import type { BilingualText } from '@/i18n'
import type { AlarmCallbacks } from './alarmPanel'
import type { AutoWarpCallbacks } from './autoWarpControls'
import { createIcon } from './icons'
import { bindLocale, el } from './localizedDom'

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

export function asteroidClock(t: number) {
  const clock = formatClock(t)
  return 'T+' + (t < 3600 ? clock.slice(3) : clock)
}

export function numberText(value: number, digits: number) {
  if (!Number.isFinite(value)) return '—'
  const normalized = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value
  return normalized.toFixed(digits)
}

export function asteroidButton(label: BilingualText, action: () => void,
  icon?: Parameters<typeof createIcon>[0], iconOnly = false) {
  const button = el('button', 'ui-button')
  button.type = 'button'
  if (icon) {
    button.classList.add(iconOnly ? 'ui-button--icon-only' : 'ui-button--with-icon')
    button.append(createIcon(icon, { size: 16 }))
  }
  if (iconOnly) {
    bindLocale(button, label, 'aria-label')
    bindLocale(button, label, 'title')
  } else button.append(el('span', undefined, label))
  button.addEventListener('click', action)
  return button
}

export function asteroidReading(parent: HTMLElement, label: BilingualText, unit: string, code?: string) {
  const cell = el('div', 'tw2-reading')
  if (code) cell.dataset.reading = code
  const caption = el('div', 'tw2-caption')
  if (code) caption.append(el('span', 'tw2-code', code))
  caption.append(el('span', undefined, label))
  const value = el('div', 'tw2-value', '—')
  cell.append(caption, value, el('div', 'tw2-unit', unit))
  parent.append(cell)
  return { cell, value }
}

export function asteroidSvg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}
