// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { AsteroidFlightEvent } from '@/core/asteroid/types'
import { asteroidTimeline, createAsteroidEventArc } from './asteroidEventArc'

const initial: AsteroidFlightEvent = { t: 0, phase: 'HOVER_ALIGN', label: '悬停', labelEn: 'Hover' }
const descent: AsteroidFlightEvent = { t: 50, phase: 'CO_ROTATING_DESCENT', label: '下降', labelEn: 'Descent' }

describe('asteroid event arc', () => {
  it('uses actual timestamps, corrects the next estimate and removes the nominal path on abort', () => {
    const nodes = asteroidTimeline('TW2_SAMPLING', descent.phase, 60, 260, [initial, descent])
    expect(nodes.slice(0, 3)).toMatchObject([
      { t: 0, actual: true }, { t: 50, actual: true }, { t: 320, actual: false },
    ])
    const abort: AsteroidFlightEvent = { ...descent, t: 80, phase: 'ABORT_ASCENT' }
    expect(asteroidTimeline('TW2_SAMPLING', abort.phase, 80, 10, [initial, descent, abort]).map(n => n.phase))
      .toEqual(['HOVER_ALIGN', 'CO_ROTATING_DESCENT', 'ABORT_ASCENT', 'COMPLETE'])
  })

  it('requires confirmation and clears a pending selection when history rewinds', () => {
    const rewind = vi.fn()
    const arc = createAsteroidEventArc(rewind)
    arc.update('TW2_SAMPLING', descent.phase, 60, 260, [initial, descent])
    const past = arc.element.querySelector<SVGElement>('[data-arc-phase="HOVER_ALIGN"]')!
    past.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(arc.element.textContent).toContain('T+00:00')
    expect(rewind).not.toHaveBeenCalled()
    arc.element.querySelector<HTMLButtonElement>('.ui-arc__confirm')!.click()
    expect(rewind).toHaveBeenCalledWith(0)
    past.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    arc.update('TW2_SAMPLING', initial.phase, 0, 50, [initial])
    expect(arc.popoverOpen).toBe(false)
    arc.dispose()
  })
})
