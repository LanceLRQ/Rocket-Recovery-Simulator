import { formatMissionClock } from '@/core/missionClock'
import { bi, NET_CATCH_LABEL, NET_RECOVERY_BURN_LABEL } from '@/i18n'
import { formatCountdownClock } from '@/sim/launchCountdown'
import type { ActuatorState, DerivedState, SimConfig, VehicleState } from '@/types'
import { createFlightInstruments } from './flightInstruments'
import type { UiSnapshot } from './index'
import { bindLocale, el, setText } from './localizedDom'
import { phaseLabel } from './panels'
import { createTelemetryReadings } from './readouts'
import './cornerHud.css'

export function createCornerHud() {
  const element = el('div', 'ui-corner-hud')
  element.setAttribute('role', 'group')
  bindLocale(element, ['极简角标', 'Minimal Corner HUD'], 'aria-label')
  const telemetry = el('div', 'ui-corner-hud__telemetry')
  const mission = el('div', 'ui-corner-hud__mission')
  const clock = el('time', 'ui-corner-hud__clock')
  const phase = el('span', 'ui-corner-hud__phase')
  const readings = createTelemetryReadings()
  const instruments = createFlightInstruments()
  instruments.element.classList.add('ui-corner-hud__instruments')
  mission.append(clock, phase)
  telemetry.append(mission, readings.element)
  element.append(telemetry, instruments.element)

  function update({ state, derived, actuator, config, countdownRemainingS, multiBooster }: {
    state: Pick<VehicleState, 't' | 'phase'>
    derived: Pick<DerivedState, 'groundSpeed' | 'altitude' | 'verticalSpeed' | 'downrange' | 'pitch' | 'yaw' | 'roll'>
    actuator: Pick<ActuatorState, 'enginesFiring' | 'throttleActual' | 'gimbalPitch' | 'gimbalYaw'>
    config: Pick<SimConfig, 'vehicle' | 'recoveryMode'>
    countdownRemainingS?: number
    multiBooster?: UiSnapshot['multiBooster']
  }): void {
    const { vehicle, recoveryMode } = config
    setText(clock, countdownRemainingS === undefined
      ? formatMissionClock(state.t, vehicle, true)
      : formatCountdownClock(countdownRemainingS))
    const netPhase = recoveryMode !== 'NET_CATCH' ? undefined
      : state.phase === 'CATCH' ? NET_CATCH_LABEL
      : state.phase === 'LANDING_BURN' ? NET_RECOVERY_BURN_LABEL : undefined
    setText(phase, netPhase ? bi(netPhase[0], netPhase[1]) : phaseLabel(state.phase))
    readings.update(derived)
    instruments.update(vehicle, derived, actuator, multiBooster)
  }

  return { element, update }
}
