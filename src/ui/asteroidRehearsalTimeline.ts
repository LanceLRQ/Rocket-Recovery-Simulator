import { formatRehearsalClock, getHo3RehearsalFrames, HO3_REHEARSAL_DURATION_S, HO3_REHEARSAL_PHASES,
  type AsteroidPhase } from '@/core/asteroid'
import { V } from '@/core/math'
import { asteroidButton, asteroidSvg as svg } from './asteroidUi'
import { bindLocale, el, setText } from './localizedDom'
import './asteroidRehearsalTimeline.css'

const STAGE_LABELS = [
  ['300 m 悬停', '300 m hover'], ['下降 0.10 m/s', 'Descent 0.10 m/s'], ['100 m 悬停', '100 m hover'],
  ['逼近 0.05 m/s', 'Approach 0.05 m/s'], ['34 m 悬停', '34 m hover'], ['终末 0.09 m/s', 'Final 0.09 m/s'],
  ['复飞 0.29 m/s', 'Ascent 0.29 m/s'], ['270 m 悬停', '270 m hover'],
] as const

export function createAsteroidRehearsalTimeline(onSeek: (time: number) => void) {
  const element = el('section', 'tw2-rehearsal-timeline')
  bindLocale(element, ['4 小时距离与时间剖面', 'Four-hour range and altitude timeline'], 'aria-label')
  const header = el('header', 'tw2-rehearsal-timeline__header')
  const clock = el('time')
  bindLocale(clock, ['影像时钟', 'Footage clock'], 'aria-label')
  const key = el('div', 'tw2-rehearsal-timeline__key')
  key.append(el('span', undefined, ['质心距', 'Range']), el('span', undefined, ['表面高', 'Altitude']))
  header.append(clock, key)

  const plot = el('div', 'tw2-rehearsal-timeline__plot')
  const width = 1000, height = 62
  const x = (t: number) => width * t / HO3_REHEARSAL_DURATION_S
  const graph = svg('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' })
  for (const span of HO3_REHEARSAL_PHASES.slice(1)) {
    graph.append(svg('line', { class: 'tw2-rehearsal-timeline__boundary', x1: x(span.t0), x2: x(span.t0), y1: 0, y2: height }))
  }
  const frames = getHo3RehearsalFrames()
  const values = frames.map(frame => V.length(frame.probeInertial))
  const ceiling = Math.max(...values)
  for (const [kind, points] of [['range', values], ['altitude', frames.map(frame => frame.altitudeM)]] as const) {
    graph.append(svg('polyline', { class: `tw2-rehearsal-timeline__${kind}`, 'vector-effect': 'non-scaling-stroke',
      points: points.map((value, i) => `${x(frames[i]!.t).toFixed(2)},${(height - 4 - (height - 8) * value / ceiling).toFixed(2)}`).join(' ') }))
  }
  const cursor = el('i', 'tw2-rehearsal-timeline__cursor')
  cursor.setAttribute('aria-hidden', 'true')
  const slider = el('input')
  slider.type = 'range'
  slider.min = '0'
  slider.max = String(HO3_REHEARSAL_DURATION_S)
  slider.step = '0.1'
  slider.value = '0'
  bindLocale(slider, ['复盘时间', 'Replay time'], 'aria-label')
  slider.oninput = () => onSeek(slider.valueAsNumber)
  plot.append(graph, cursor, slider)

  const stages = el('ol', 'tw2-rehearsal-timeline__stages')
  const labels = HO3_REHEARSAL_PHASES.map((span, i) => {
    const label = el('li', undefined, STAGE_LABELS[i]!)
    bindLocale(label, [span.labelZh, span.labelEn], 'title')
    stages.append(label)
    return label
  })
  const jumps = el('div', 'tw2-rehearsal-timeline__jumps')
  for (const [index, label] of [[0, ['300 m', '300 m']], [2, ['100 m', '100 m']], [4, ['34 m', '34 m']],
    [5, ['终末下降', 'Final descent']], [6, ['复飞', 'Ascent']]] as const) {
    const time = HO3_REHEARSAL_PHASES[index]!.t0
    jumps.append(asteroidButton(label, () => onSeek(time)))
  }
  element.append(header, plot, stages, jumps)
  let previousPhase: AsteroidPhase | undefined
  let previousTime = -1
  return { element, update(t: number, phase: AsteroidPhase) {
    if (t !== previousTime) {
      const footageTime = formatRehearsalClock(t)
      setText(clock, footageTime)
      clock.dateTime = footageTime.replace(' ', 'T')
      slider.setAttribute('aria-valuetext', footageTime)
      if (Math.abs(slider.valueAsNumber - t) > 0.049) slider.value = String(t)
      cursor.style.left = `${100 * t / HO3_REHEARSAL_DURATION_S}%`
      previousTime = t
    }
    if (phase !== previousPhase) {
      HO3_REHEARSAL_PHASES.forEach((span, i) => {
        if (span.phase === phase) labels[i]!.setAttribute('aria-current', 'step')
        else labels[i]!.removeAttribute('aria-current')
      })
      previousPhase = phase
    }
  } }
}
