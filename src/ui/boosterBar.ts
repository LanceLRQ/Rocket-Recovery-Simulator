import { bi, type BilingualText } from '@/i18n'
import type { FocusTarget } from '@/types'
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

export function boosterReadout(booster: MultiStatus['boosters']['core']) {
  const { altitudeM, outcome, phase } = booster
  const altitude = Math.abs(altitudeM) >= 1000 ? `${formatNumber(altitudeM / 1000)} km` : `${formatNumber(altitudeM)} m`
  const status = outcome ? outcome.verdict === 'HARD_LANDING' ? 'HARD' : outcome.verdict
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
    return { id, button, phase, height }
  })
  return { element, update(multi: MultiStatus) {
    for (const { id, button, phase, height } of entries) {
      const pressed = String(multi.focusTarget === id)
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed)
      if (id === 'twin') continue
      const booster = multi.boosters[id]
      const tone = booster.outcome?.verdict === 'SUCCESS' ? 'success' : booster.outcome ? 'warning'
        : booster.enginesFiring > 0 ? 'firing' : 'idle'
      if (button.dataset.tone !== tone) button.dataset.tone = tone
      const { status, altitude } = boosterReadout(booster)
      setText(phase, status)
      setText(height, altitude)
      const title = `${bi(BOOSTER_LABELS[id][0], BOOSTER_LABELS[id][1])} · ${status} · ${altitude}`
      if (button.title !== title) button.title = title
    }
  } }
}
