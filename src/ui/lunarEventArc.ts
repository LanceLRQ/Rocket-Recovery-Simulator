import { LUNAR_FULL_DESCENT, LUNAR_LIMITS } from '@/core/lunar/lunarConstants'
import type { LunarPhase } from '@/core/lunar/types'
import { LUNAR_PHASE_LABELS, type LunarSimulation } from '@/sim/lunarSimulation'
import { clamp } from '@/core/math'
import { bi, type BilingualText } from '@/i18n'
import { ARC, arcPoint, computeMinGap, computeTargetWindow, lowPassStep, pickShownLabels, thetaOf } from './eventArcGeometry'
import { REWIND_PAUSE_HINT } from './playback'
import { broadcastButton as button, clockText, svg } from './broadcastUi'
import { X } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import './eventArc.css'
import './asteroidEventArc.css'

const { HALF, WIDTH, R, CX, TOP } = ARC

// Each profile enters the same ordered descent at a different phase.
const DESCENT: readonly LunarPhase[] = ['ORBIT_COAST', 'DEORBIT_BURN', 'TRANSFER_COAST', 'MAIN_BRAKING',
  'PITCH_UP', 'COARSE_AVOIDANCE', 'APPROACH_DESCENT', 'HOVER_SCAN', 'AVOIDANCE_TRANSLATE',
  'SLOW_DESCENT', 'FREE_FALL_TOUCHDOWN', 'TOUCHDOWN']
const ENTRY = { CE4_ORBITAL_DESCENT: 0, CE4_ELLIPTICAL_APPROACH: 2, CE4_FULL_DESCENT: 3, CE4_HOVER_HDA: 6 }

type Flight = Pick<LunarSimulation, 'config' | 'events' | 'state' | 'estimatedSchedule'>

export function lunarDecisions({ config, events, state }: Omit<Flight, 'estimatedSchedule'>) {
  let stage = ENTRY[config.profile] - 1
  return events.map(event => {
    if (event.code === 'PHASE') stage++
    const phase = event.code === 'OUTCOME' ? state.phase
      : event.code === 'GAMMA_CUTOFF' || event.code === 'FIRST_CONTACT' ? 'FREE_FALL_TOUCHDOWN' : DESCENT[stage]
    return { ...event, phase }
  })
}

export function lunarTimeline(flight: Flight) {
  const { config, state, estimatedSchedule: schedule } = flight
  const actual = lunarDecisions(flight).filter(e => e.code === 'PHASE' || e.code === 'GAMMA_CUTOFF' || e.code === 'OUTCOME')
    .map(({ phase, t }) => ({ phase, t, actual: true }))
  if (state.outcome) return actual
  // Interpolate unscheduled handovers between the simulation's scan and cutoff gates.
  const { deorbitIgnitionS, pdiIgnitionS, pitchUpS, hoverScanS, gammaCutoffS } = schedule
  const estimates: Partial<Record<LunarPhase, number>> = {
    DEORBIT_BURN: deorbitIgnitionS, TRANSFER_COAST: (deorbitIgnitionS ?? 0) + 7,
    MAIN_BRAKING: pdiIgnitionS, PITCH_UP: pitchUpS,
    COARSE_AVOIDANCE: (pitchUpS ?? 0) + LUNAR_FULL_DESCENT.pitchDurationS,
    APPROACH_DESCENT: hoverScanS - 13, HOVER_SCAN: hoverScanS - 1,
    AVOIDANCE_TRANSLATE: hoverScanS + 1.5, SLOW_DESCENT: gammaCutoffS - 18,
    FREE_FALL_TOUCHDOWN: gammaCutoffS, TOUCHDOWN: gammaCutoffS + 2 + LUNAR_LIMITS.settlingS,
  }
  let eta = state.t
  const upcoming = DESCENT.slice(ENTRY[config.profile] + actual.length).map(phase => {
    eta = Math.max(eta + 0.5, estimates[phase]!)
    return { phase, t: eta, actual: false }
  })
  return [...actual, ...upcoming]
}

const MARKERS = {
  COARSE_SCAN: ['2 km 成像', '2 km optics'], SCAN_100: ['100 m 扫描', '100 m LiDAR'],
  SCAN_45: ['45 m 复扫', '45 m rescan'], FIRST_CONTACT: ['首次触地', 'Contact'],
} as const
type ArcEvent = LunarPhase | keyof typeof MARKERS
const labelsByEvent: Record<ArcEvent, BilingualText> = { ...LUNAR_PHASE_LABELS, ...MARKERS }

function segment(first: number, last: number) {
  const a = arcPoint(first), b = arcPoint(last)
  return `M ${a.x} ${a.y} A ${R} ${R} 0 0 1 ${b.x} ${b.y}`
}

export function createLunarEventArc(onRewind: (time: number) => void) {
  const element = el('div', 'ui-arc tw2-event-arc lunar-event-arc ui-arc--interactive')
  element.setAttribute('role', 'group')
  bindLocale(element, ['任务事件轴', 'Mission timeline'], 'aria-label')
  const face = svg('svg', { class: 'ui-arc__svg', viewBox: `0 ${TOP - 40} ${WIDTH} 132` })
  const base = svg('path', { class: 'ui-arc__base', d: segment(-HALF, HALF) })
  const flown = svg('path', { class: 'ui-arc__run' })
  const hit = svg('path', { class: 'ui-arc__hit ui-arc__hit--past' })
  const dots = svg('g')
  const head = svg('path', { class: 'ui-arc__cursor', d: `M${CX} ${TOP - 9}v18` })
  face.append(base, flown, hit, dots, head)
  const clock = el('div', 'ui-arc__clock')
  const timeLabel = el('time', 'ui-arc__clock-time')
  const phaseLabel = el('div', 'ui-arc__clock-task')
  clock.append(timeLabel, phaseLabel)
  const bubble = el('div', 'ui-arc__popover tw2-arc-confirm')
  bubble.hidden = true
  const nativePopover = typeof bubble.showPopover === 'function'
  if (nativePopover) bubble.setAttribute('popover', 'manual')
  bubble.setAttribute('role', 'dialog')
  bindLocale(bubble, ['进度回退', 'Rewind'], 'aria-label')
  const detail = el('div', 'ui-arc__popover-details')
  const targetPhase = el('strong')
  const targetTime = el('time')
  detail.append(targetPhase, targetTime)
  const actions = el('div', 'ui-arc__popover-actions')
  const close = button(['关闭气泡', 'Close popover'], () => closePopover(true), X, true)
  close.classList.add('ui-arc__close')
  const confirm = button(['确认回退', 'Confirm rewind'], () => {
    if (!selection || selection.t >= now) return
    const { t } = selection
    closePopover(true)
    onRewind(t)
  })
  confirm.classList.add('ui-arc__confirm')
  actions.append(button(['取消', 'Cancel'], () => closePopover(true)), confirm)
  bubble.append(close, detail, el('p', undefined, REWIND_PAUSE_HINT), actions)
  element.append(face, clock, bubble)

  let nodes: { phase: ArcEvent; t: number; actual: boolean }[] = []
  let phases = ''
  let visuals: { dot: SVGCircleElement; text: SVGTextElement; title: SVGTitleElement }[] = []
  let selection: { t: number; from?: SVGCircleElement } | undefined
  let now = 0, width = 120

  function closePopover(restoreFocus = false) {
    if (!bubble.hidden && nativePopover) bubble.hidePopover()
    bubble.hidden = true
    if (restoreFocus) selection?.from?.focus({ preventScroll: true })
    selection = undefined
    document.removeEventListener('click', dismissOutside, true)
  }

  function dismissOutside(event: MouseEvent) {
    if (event.target instanceof Node && !bubble.contains(event.target)) closePopover()
  }

  function choose(t: number, from?: SVGCircleElement) {
    if (t >= now || t < 0) return
    selection = { t, from }
    bubble.hidden = false
    if (nativePopover) bubble.showPopover()
    const point = arcPoint(thetaOf(t, now, width))
    const bounds = face.getBoundingClientRect()
    const x = bounds.left + point.x / WIDTH * bounds.width
    bubble.style.left = `${clamp(x - bubble.offsetWidth / 2, 8, Math.max(8, window.innerWidth - bubble.offsetWidth - 8))}px`
    bubble.style.top = `${Math.max(8, bounds.top - bubble.offsetHeight - 8)}px`
    refreshTarget()
    document.addEventListener('click', dismissOutside, true)
    close.focus({ preventScroll: true })
  }

  function refreshTarget() {
    if (!selection) return
    const target = nodes.filter(n => n.actual && n.t <= selection!.t).at(-1)
    if (target) setText(targetPhase, bi(...labelsByEvent[target.phase]))
    setText(targetTime, clockText(selection.t))
  }

  hit.addEventListener('click', event => {
    const bounds = face.getBoundingClientRect()
    if (!bounds.width) return
    const x = (event.clientX - bounds.left) / bounds.width * WIDTH
    const angle = Math.asin(clamp((x - CX) / R, -1, 1))
    if (angle < 0) choose(Math.max(0, now + angle / HALF * (width / 2)))
  })

  function update(flight: Flight, timeline = lunarTimeline(flight)) {
    const { phase, t } = flight.state
    if (t < now) closePopover()
    nodes = [...timeline]
    const { coarseScanS, hoverScanS } = flight.estimatedSchedule
    for (const code of Object.keys(MARKERS) as (keyof typeof MARKERS)[]) {
      const event = flight.events.find(e => e.code === code)
      const estimate = code === 'COARSE_SCAN' ? coarseScanS : code === 'SCAN_100' ? hoverScanS : undefined
      if (event) nodes.push({ phase: code, t: event.t, actual: true })
      else if (!flight.state.outcome && estimate !== undefined) {
        nodes.push({ phase: code, t: Math.max(t + 0.5, estimate), actual: false })
      }
    }
    nodes.sort((a, b) => a.t - b.t)
    const viewportWidth = face.clientWidth || 480
    const arcWidth = 2 * R * Math.sin(HALF) * viewportWidth / WIDTH
    const target = computeTargetWindow(computeMinGap(nodes.map(node => node.t), t), arcWidth)
    width = t <= now || !phases ? target : lowPassStep(width, target)
    now = t

    const path = nodes.map(node => node.phase).join('/')
    if (path !== phases) {
      closePopover()
      phases = path
      dots.replaceChildren()
      visuals = nodes.map((node, i) => {
        const dot = svg('circle', { class: 'ui-arc__dot', 'data-arc-phase': node.phase })
        const title = svg('title')
        const text = svg('text', { class: 'ui-arc__label' })
        dot.append(title)
        dots.append(dot, text)
        dot.addEventListener('click', () => { if (nodes[i]?.actual) choose(nodes[i].t, dot) })
        dot.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          if (!nodes[i]?.actual) return
          event.preventDefault()
          choose(nodes[i].t, dot)
        })
        return { dot, text, title }
      })
    }
    const pastStart = clamp(thetaOf(0, t, width), -HALF, 0)
    const past = t > 0 ? segment(pastStart, 0) : ''
    if (flown.getAttribute('d') !== past) {
      flown.setAttribute('d', past)
      hit.setAttribute('d', past)
    }
    const positions = nodes.map(n => {
      const theta = thetaOf(n.t, t, width)
      return { theta, ...arcPoint(theta), label: bi(...labelsByEvent[n.phase]) }
    })
    const labels = pickShownLabels(positions.flatMap(({ theta, x, label }, i) => Math.abs(theta) > HALF ? []
      : [{ id: String(i), theta, x: x * viewportWidth / WIDTH, halfWidth: label.length * (/[\u3000-\u9fff]/.test(label) ? 5 : 3.1) }]))
    visuals.forEach(({ dot, text, title }, i) => {
      const { theta, x, y, label } = positions[i]!
      const node = nodes[i]!
      const visible = Math.abs(theta) <= HALF
      const rewindable = visible && node.actual && node.t < t
      dot.style.display = visible ? '' : 'none'
      text.style.display = visible && labels.has(String(i)) ? '' : 'none'
      dot.classList.toggle('ui-arc__dot--actual', node.actual)
      dot.classList.toggle('ui-arc__dot--done', rewindable)
      if (rewindable) {
        dot.setAttribute('tabindex', '0')
        dot.setAttribute('role', 'button')
      } else {
        dot.removeAttribute('tabindex')
        dot.removeAttribute('role')
      }
      dot.setAttribute('cx', String(x))
      dot.setAttribute('cy', String(y))
      text.setAttribute('x', String(clamp(x, 130, WIDTH - 130)))
      text.setAttribute('y', String(y - 25))
      text.classList.toggle('ui-arc__label--done', node.actual)
      setText(text, label)
      setText(title, `${label} · ${node.actual ? '' : bi('预计 ', 'Est. ')}${clockText(node.t)}`)
      if (dot.getAttribute('aria-label') !== title.textContent) dot.setAttribute('aria-label', title.textContent!)
    })
    setText(timeLabel, clockText(t))
    setText(phaseLabel, bi(...LUNAR_PHASE_LABELS[phase]))
    refreshTarget()
  }
  return { element, update, closePopover, get popoverOpen() { return !bubble.hidden }, dispose: closePopover }
}
