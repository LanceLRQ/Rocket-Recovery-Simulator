import { clamp, RAD } from '@/core/math'
import { TIANWEN2_SPEC } from '@/vehicle/tianwen2'
import { asteroidSvg as svg, numberText, type AsteroidFlight } from './asteroidUi'
import { bindLocale, el, setText } from './localizedDom'
import './asteroidInstruments.css'

export function wingSeverity(clearance: number) {
  return clearance < 1.2 ? 'danger' : clearance <= 2 ? 'warning' : 'normal'
}

function createDial(label: readonly [string, string]) {
  const element = el('div', 'tw2-dial')
  const face = svg('svg', { viewBox: '0 0 100 100', role: 'img' })
  bindLocale(face, label, 'aria-label')
  face.append(svg('circle', { class: 'tw2-dial__face', cx: 50, cy: 50, r: 45 }))
  for (let i = 0; i < 48; i++) {
    face.append(svg('line', { class: 'tw2-dial__tick', x1: 50, y1: 8, x2: 50, y2: i % 4 ? 11 : 14,
      transform: `rotate(${i * 7.5} 50 50)` }))
  }
  const ring = svg('circle', { class: 'tw2-dial__ring', cx: 50, cy: 50, r: 45, pathLength: 100,
    transform: 'rotate(-90 50 50)' })
  face.append(ring)
  const readout = el('div', 'tw2-dial__readout')
  element.append(face, readout)
  return { element, face, readout, ring }
}

export function createAsteroidInstruments(compact = false) {
  const element = el('div', 'ui-broadcast-instruments tw2-instruments')
  const propulsion = createDial(['姿轨控推力器与采样进度', 'RCS thrusters and sample progress'])
  const attitude = createDial(['姿态与太阳翼净空', 'Attitude and wing clearance'])
  attitude.element.dataset.reading = 'WING'
  const indices = TIANWEN2_SPEC.thrusters.map((jet, i) => {
    const { x, y, z } = jet.directionBody
    return { i, group: x ? (x > 0 ? 0 : 3) : y ? (y > 0 ? 1 : 4) : (z > 0 ? 2 : 5) }
  }).sort((a, b) => a.group - b.group)
  const dots = indices.map(({ i, group }, slot) => {
    const angle = Math.PI * 2 * slot / indices.length - Math.PI / 2
    const dot = svg('circle', { class: 'tw2-dial__jet', cx: 50 + 28 * Math.cos(angle),
      cy: 50 + 28 * Math.sin(angle), r: 2.8, 'data-thruster': i + 1, 'data-group': group })
    propulsion.face.append(dot)
    return { dot, i }
  })
  const center = svg('text', { class: 'tw2-dial__center', x: 50, y: 53 })
  center.textContent = 'RCS'
  propulsion.face.append(center)
  const silhouette = svg('g', { class: 'tw2-dial__probe' })
  silhouette.append(
    svg('path', { d: 'M43 35H57L65 43V56L57 64H43L35 56V43Z M19 50H35 M65 50H81 M50 64V76L46 80H54L50 76' }),
    svg('circle', { cx: 22, cy: 50, r: 11 }), svg('circle', { cx: 78, cy: 50, r: 11 }),
    svg('path', { d: 'M16 42V58 M22 39V61 M28 42V58 M72 42V58 M78 39V61 M84 42V58' }),
  )
  attitude.face.append(svg('path', { class: 'tw2-dial__horizon', d: 'M25 69H75 M50 23V30' }), silhouette)
  const progress = el('progress', 'tw2-sample-progress')
  if (!compact) {
    progress.dataset.sampleProgress = ''
    bindLocale(progress, ['采样完成度', 'Sample progress'], 'aria-label')
    propulsion.element.append(progress)
  }
  element.append(propulsion.element, attitude.element)

  function update({ state, derived, actuator, config }: Pick<AsteroidFlight, 'state' | 'derived' | 'actuator' | 'config'>) {
    const sampling = state.phase === 'SAMPLING_CONTACT' || state.sampleMassG > 0
    const fraction = sampling ? state.sampleMassG / config.targetSampleMassG
      : config.initialPropellantKg > 0 ? state.mProp / config.initialPropellantKg : 0
    propulsion.ring.setAttribute('stroke-dasharray', `${clamp(fraction, 0, 1) * 100} 100`)
    propulsion.element.dataset.sampling = String(sampling)
    if (!compact) {
      progress.max = config.targetSampleMassG
      progress.value = state.sampleMassG
      progress.hidden = !sampling
    }
    let active = 0
    for (const { dot, i } of dots) {
      const duty = actuator.thrusterDuty[i] ?? 0
      active += Number(duty > 0)
      dot.dataset.active = String(duty > 0)
      dot.style.setProperty('--duty', String(duty))
    }
    setText(center, sampling ? 'TAG' : 'RCS')
    setText(propulsion.readout, sampling ? `SAMPLE ${numberText(state.sampleMassG, 1)} g` : `RCS 25N · ${active}/16`)
    const clearance = derived.solarArrayMinClearanceM
    const tilt = derived.tiltAngleRad * RAD
    attitude.element.dataset.severity = wingSeverity(clearance)
    attitude.ring.setAttribute('stroke-dasharray', `${Math.max(12, clamp(clearance / 4, 0, 1) * 100)} 100`)
    silhouette.setAttribute('transform', `rotate(${tilt} 50 50)`)
    setText(attitude.readout, `TILT ${numberText(tilt, 1)}° · WING ${numberText(clearance, 1)}m`)
  }
  return { element, update }
}
