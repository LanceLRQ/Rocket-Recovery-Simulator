import { bi, COMPANION_PHASE_LABELS, COMPANION_TARGET_LABELS, type BilingualText } from '@/i18n'
import type { CompanionFocusTarget, FocusTarget } from '@/types'
import type { UiSnapshot } from './index'
import { bindLocale, el, setText } from './localizedDom'
import { formatNumber, phaseLabel } from './panels'

type MultiStatus = NonNullable<UiSnapshot['multiBooster']>
export const BOOSTER_LABELS = {
  sideLeft: ['左 · LZ-1', 'Left · LZ-1'],
  core: ['芯 · OCISLY', 'Core · OCISLY'],
  sideRight: ['右 · LZ-2', 'Right · LZ-2'],
  twin: ['双侧编队', 'Twin'],
} as const satisfies Record<FocusTarget, BilingualText>

export function boosterLabelsFor(multi?: Pick<MultiStatus, 'sideMode' | 'coreMode'>): Record<FocusTarget, BilingualText> {
  if (multi?.sideMode !== 'ASDS' && multi?.coreMode !== 'EXPENDABLE') return BOOSTER_LABELS
  return {
    sideLeft: multi.sideMode === 'ASDS' ? ['左 · ASOG', 'Left · ASOG'] : BOOSTER_LABELS.sideLeft,
    sideRight: multi.sideMode === 'ASDS' ? ['右 · JRTI', 'Right · JRTI'] : BOOSTER_LABELS.sideRight,
    core: multi.coreMode === 'EXPENDABLE' ? ['芯 · 一次性', 'Core · Exp.'] : BOOSTER_LABELS.core,
    twin: BOOSTER_LABELS.twin,
  }
}

export function boosterReadout(booster: MultiStatus['boosters']['core']) {
  const { altitudeM, outcome, phase } = booster
  const altitude = Math.abs(altitudeM) >= 1000 ? `${formatNumber(altitudeM / 1000)} km` : `${formatNumber(altitudeM)} m`
  const status = outcome?.verdict === 'EXPENDED' ? bi('弃用', 'EXP')
    : outcome ? outcome.verdict === 'HARD_LANDING' ? 'HARD' : outcome.verdict
    : phase === 'BECO' || phase === 'MECO' ? phase : phaseLabel(phase)
  return { status, altitude }
}

export function createBoosterBar(onFocus?: (target: FocusTarget) => void) {
  const element = el('div', 'ui-booster-bar')
  element.setAttribute('role', 'group')
  bindLocale(element, ['助推器焦点', 'Booster focus'], 'aria-label')
  const entries = (['sideLeft', 'core', 'sideRight', 'twin'] as const).map(id => {
    const button = el('button', 'ui-booster-bar__button')
    button.type = 'button'
    button.dataset.target = id
    const label = el('span', 'ui-booster-bar__name', BOOSTER_LABELS[id])
    const detail = el('span', 'ui-booster-bar__status')
    const phase = el('span')
    const height = el('span')
    detail.append(phase, height)
    button.append(label)
    if (id !== 'twin') button.append(detail)
    button.addEventListener('click', () => onFocus?.(id))
    element.append(button)
    return { id, button, label, phase, height }
  })
  return { element, update(multi: MultiStatus) {
    const labels = boosterLabelsFor(multi)
    for (const { id, button, label, phase, height } of entries) {
      const name = bi(...labels[id])
      if (label.textContent !== name) bindLocale(label, labels[id])
      const pressed = String(multi.focusTarget === id)
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed)
      if (id === 'twin') continue
      const booster = multi.boosters[id]
      const tone = booster.outcome?.verdict === 'SUCCESS' ? 'success'
        : booster.outcome?.verdict === 'EXPENDED' ? 'expended' : booster.outcome ? 'warning'
        : booster.enginesFiring > 0 ? 'firing' : 'idle'
      if (button.dataset.tone !== tone) button.dataset.tone = tone
      const { status, altitude } = boosterReadout(booster)
      setText(phase, status)
      setText(height, altitude)
      const title = `${name} · ${status} · ${altitude}`
      if (button.title !== title) button.title = title
    }
  } }
}

export function createCompanionBar(onFocus?: (target: CompanionFocusTarget) => void) {
  const element = el('div', 'ui-booster-bar ui-booster-bar--companion')
  element.setAttribute('role', 'group')
  bindLocale(element, ['飞行目标', 'Flight Target'], 'aria-label')
  const entries = (['booster', 'capsule'] as const).map(target => {
    const button = el('button', 'ui-booster-bar__button')
    button.type = 'button'
    button.dataset.target = target
    const info = el('span', 'ui-booster-bar__status')
    const phase = el('span')
    const altitude = el('span')
    info.append(phase, altitude)
    button.append(el('span', 'ui-booster-bar__name', COMPANION_TARGET_LABELS[target]), info)
    button.addEventListener('click', () => onFocus?.(target))
    element.append(button)
    return { target, button, phase, altitude }
  })
  return { element, update(snapshot: UiSnapshot, companion: NonNullable<UiSnapshot['companion']>) {
    const { capsule, focusTarget } = companion
    for (const { target, button, phase, altitude } of entries) {
      const isCapsule = target === 'capsule'
      const outcome = isCapsule ? capsule.outcome : snapshot.outcome
      const height = isCapsule ? capsule.altitudeM : snapshot.derived.altitude
      const status = isCapsule ? bi(...COMPANION_PHASE_LABELS[capsule.phase]) : phaseLabel(snapshot.state.phase)
      const altitudeText = Math.abs(height) >= 1000 ? `${formatNumber(height / 1000)} km` : `${formatNumber(height)} m`
      const pressed = String(target === focusTarget)
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed)
      button.disabled = isCapsule && capsule.phase === 'ATTACHED'
      button.dataset.tone = outcome ? outcome.verdict === 'SUCCESS' ? 'success' : 'warning'
        : !isCapsule && snapshot.actuator.enginesFiring > 0 ? 'firing' : 'idle'
      setText(phase, status)
      setText(altitude, altitudeText)
      const title = `${bi(...COMPANION_TARGET_LABELS[target])} · ${status} · ${altitudeText}`
      if (button.title !== title) button.title = title
    }
  } }
}
