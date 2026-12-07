import type { AsteroidFlightEvent, AsteroidPhase, AsteroidProfileId } from '@/core/asteroid/types'
import { clamp } from '@/core/math'
import { bi } from '@/i18n'
import { ARC, arcPoint, computeMinGap, computeTargetWindow, lowPassStep, pickShownLabels, thetaOf } from './eventArcGeometry'
import { REWIND_PAUSE_HINT } from './playback'
import { ASTEROID_PHASES, ASTEROID_PROFILES, asteroidButton, asteroidClock, asteroidSvg as svg } from './asteroidUi'
import { X } from './icons'
import { bindLocale, el, setText } from './localizedDom'
import './eventArc.css'
import './asteroidEventArc.css'

const { HALF, WIDTH, R, CX, TOP } = ARC

// Broadcast estimates for later legs. The next leg uses the live guidance ETA when available.
const NOMINAL_SECONDS: Partial<Record<AsteroidPhase, number>> = {
  HOVER_300M: 40, DESCENT_100M: 2000, HOVER_100M: 40, APPROACH_34M: 1800,
  HOVER_ALIGN: 50, CO_ROTATING_DESCENT: 290, SAMPLING_CONTACT: 30, ASCENT_RECOVERY: 145, ABORT_ASCENT: 145,
}

export function asteroidTimeline(profile: AsteroidProfileId, phase: AsteroidPhase, time: number, tGo: number,
  events: readonly AsteroidFlightEvent[]) {
  const actual = events.filter(event => event.t <= time).map(event => ({ phase: event.phase, t: event.t, actual: true }))
  if (actual.at(-1)?.phase !== phase) actual.push({ phase, t: time, actual: true })
  const path = ASTEROID_PROFILES[profile]
  const diverted = actual.some(node => node.phase === 'ABORT_ASCENT')
  const remaining = phase === 'ABORT_ASCENT' ? ['COMPLETE' as const]
    : phase === 'FAILED' || diverted || !path.includes(phase) ? [] : path.slice(path.indexOf(phase) + 1)
  const since = actual.at(-1)!.t
  let eta = time + Math.max(1, tGo > 0 ? tGo : since + (NOMINAL_SECONDS[phase] ?? 0) - time)
  return [...actual, ...remaining.map(next => {
    const node = { phase: next, t: eta, actual: false }
    eta += next === 'HOVER_ALIGN' && profile === 'TW2_REHEARSAL_300M' ? 180 : (NOMINAL_SECONDS[next] ?? 0)
    return node
  })]
}

function segment(first: number, last: number) {
  const a = arcPoint(first), b = arcPoint(last)
  return `M ${a.x} ${a.y} A ${R} ${R} 0 0 1 ${b.x} ${b.y}`
}

export function createAsteroidEventArc(onRewind: (time: number) => void) {
  const element = el('div', 'ui-arc tw2-event-arc ui-arc--interactive')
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
  const close = asteroidButton(['关闭气泡', 'Close popover'], () => closePopover(true), X, true)
  close.classList.add('ui-arc__close')
  const confirm = asteroidButton(['确认回退', 'Confirm rewind'], () => {
    if (!selection || selection.t >= now) return
    const { t } = selection
    closePopover(true)
    onRewind(t)
  })
  confirm.classList.add('ui-arc__confirm')
  actions.append(asteroidButton(['取消', 'Cancel'], () => closePopover(true)), confirm)
  bubble.append(close, detail, el('p', undefined, REWIND_PAUSE_HINT), actions)
  element.append(face, clock, bubble)

  let nodes: ReturnType<typeof asteroidTimeline> = []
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
    if (target) setText(targetPhase, bi(...ASTEROID_PHASES[target.phase]))
    setText(targetTime, asteroidClock(selection.t))
  }

  hit.addEventListener('click', event => {
    const bounds = face.getBoundingClientRect()
    if (!bounds.width) return
    const x = (event.clientX - bounds.left) / bounds.width * WIDTH
    const angle = Math.asin(clamp((x - CX) / R, -1, 1))
    if (angle < 0) choose(Math.max(0, now + angle / HALF * (width / 2)))
  })

  function update(profile: AsteroidProfileId, phase: AsteroidPhase, t: number, tGo: number,
    events: readonly AsteroidFlightEvent[]) {
    if (t < now) closePopover()
    nodes = asteroidTimeline(profile, phase, t, tGo, events)
    const viewportWidth = face.clientWidth || 480
    const arcWidth = 2 * R * Math.sin(HALF) * viewportWidth / WIDTH
    const target = computeTargetWindow(computeMinGap(nodes.map(node => node.t), t), arcWidth)
    width = t <= now ? target : lowPassStep(width, target)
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
      return { theta, ...arcPoint(theta), label: bi(...ASTEROID_PHASES[n.phase]) }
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
      setText(title, `${label} · ${node.actual ? '' : bi('预计 ', 'Est. ')}${asteroidClock(node.t)}`)
      if (dot.getAttribute('aria-label') !== title.textContent) dot.setAttribute('aria-label', title.textContent!)
    })
    setText(timeLabel, asteroidClock(t))
    setText(phaseLabel, bi(...ASTEROID_PHASES[phase]))
    refreshTarget()
  }
  return { element, update, closePopover, get popoverOpen() { return !bubble.hidden }, dispose: closePopover }
}
