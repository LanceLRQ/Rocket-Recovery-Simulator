import { LUNAR_LANDER, LUNAR_MAIN_ENGINE } from '@/core/lunar/lunarConstants'
import { moonRadialUp } from '@/core/lunar/moonGeometry'
import type { LunarRenderFrame, LunarState } from '@/core/lunar/types'
import { clamp, RAD } from '@/core/math'
import { lunarMotion } from '@/sim/lunarSimulation'
import { CHANGE4 } from '@/vehicle/change4'
import { reading, svg, numberText } from './broadcastUi'
import { bindLocale, el, setText } from './localizedDom'
import './asteroidInstruments.css'

export function nozzleSeverity(clearance: number) {
  return clearance <= 0 ? 'danger' : clearance <= 0.25 ? 'warning' : 'normal'
}

function createDial(label: readonly [string, string]) {
  const element = el('div', 'tw2-dial lunar-dial')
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

export function createLunarInstruments() {
  const element = el('div', 'ui-broadcast-instruments lunar-instruments')
  const propulsion = createDial(['7500 N 主发与姿控', '7500 N main engine and RCS'])
  const attitude = createDial(['姿态、四腿与喷管净空', 'Attitude, legs and nozzle clearance'])
  attitude.element.dataset.reading = 'CLEAR'
  const jets = [0, 1, 2, 3].map(i => {
    const dot = svg('circle', { class: 'tw2-dial__jet', cx: i % 2 ? 72 : 28, cy: i < 2 ? 28 : 72,
      r: 3, 'data-thruster': i + 1 })
    propulsion.face.append(dot)
    return dot
  })
  const thrust = svg('text', { class: 'tw2-dial__center', x: 50, y: 49 })
  const percent = svg('text', { class: 'tw2-dial__center', x: 50, y: 62 })
  const minimum = 360 * LUNAR_MAIN_ENGINE.minN / LUNAR_MAIN_ENGINE.maxN
  propulsion.face.append(thrust, percent, svg('path', { d: 'M50 3v8', stroke: 'currentColor',
    transform: `rotate(${minimum} 50 50)` }))
  const silhouette = svg('g', { class: 'tw2-dial__probe lunar-lander' })
  silhouette.append(svg('path', { d: 'M35 39H65V55H35Z M41 39V34H58V39 M48 55L45 61H55L52 55 M51 34V26 M45 25Q51 32 57 25 M28 67L36 48 M72 67L64 48 M24 67H32 M68 67H76' }))
  attitude.face.append(svg('path', { class: 'tw2-dial__horizon', d: 'M18 69H82 M50 15V21' }), silhouette)
  const legs = [0, 1, 2, 3].map(i => {
    const bar = svg('rect', { x: 32 + 10 * i, y: 75, width: 6, height: 4, rx: 1, 'data-leg': i + 1 })
    attitude.face.append(bar)
    return bar
  })
  element.append(propulsion.element, attitude.element)
  function update(state: LunarState, frame: LunarRenderFrame, motion = lunarMotion(state, !!frame.profile)) {
    const throttle = clamp(frame.mainThrottle, 0, 1) * 100
    propulsion.ring.setAttribute('stroke-dasharray', `${throttle} 100`)
    setText(thrust, state.thrustN > 0 ? Math.round(state.thrustN) + ' N' : 'OFF')
    setText(percent, Math.round(throttle) + '%')
    setText(propulsion.readout, 'PROP ' + numberText(state.propellantKg, 1) + ' kg')
    // The model exposes signed body torques, not individual nozzle duty cycles.
    const { x, y, z } = frame.rcsThrottle
    const demand = [Math.max(x, z), Math.max(y, -z), Math.max(-y, -z), Math.max(-x, z)]
    jets.forEach((dot, i) => {
      dot.dataset.active = String(demand[i] > 0.001)
      dot.style.setProperty('--duty', String(Math.max(0, demand[i])))
    })
    const tilt = motion.tiltRad * RAD
    silhouette.setAttribute('transform', `rotate(${tilt} 50 50)`)
    attitude.element.dataset.severity = nozzleSeverity(state.nozzleClearanceM)
    attitude.ring.setAttribute('stroke-dasharray', `${100 * clamp(state.nozzleClearanceM / LUNAR_LANDER.nozzleClearanceM, 0.05, 1)} 100`)
    legs.forEach((bar, i) => {
      const leg = state.legs[i]
      const height = 3 + 7 * clamp(leg.compressionM / LUNAR_LANDER.legStrokeM, 0, 1)
      bar.dataset.active = String(leg.engaged)
      bar.setAttribute('height', String(height))
      bar.setAttribute('y', String(80 - height))
    })
    setText(attitude.readout, `TILT ${numberText(tilt, 1)}° · ${state.legs.filter(l => l.engaged).length}/4`)
  }
  return { element, update }
}

export function createLunarReadings() {
  const element = el('div', 'tw2-main-readings lunar-main-readings')
  const alt = reading(element, ['月面高', 'Altitude'], 'm', 'ALT')
  const vz = reading(element, ['垂速', 'Vertical'], 'm/s', 'V_Z')
  const vh = reading(element, ['水平速', 'Horizontal'], 'm/s', 'V_H')
  const dist = reading(element, ['距靶弧距', 'Distance'], 'km', 'DIST')
  const margin = reading(element, ['安全裕度', 'Margin'], 'm', 'MARGIN')
  const clear = reading(element, ['喷管净空', 'Clearance'], 'm', 'CLEAR')
  const stroke = el('small', 'tw2-stroke-readout')
  clear.cell.append(stroke)
  return { element, update(state: LunarState, frame: LunarRenderFrame, motion = lunarMotion(state, !!frame.profile)) {
    const { position, phase } = state
    const { verticalSpeed: vertical, horizontalSpeed: horizontal } = motion
    const km = frame.altitudeM >= 1000
    setText(alt.value, numberText(km ? frame.altitudeM / 1000 : frame.altitudeM, 2))
    setText(alt.cell.lastElementChild!, km ? 'km' : 'm')
    setText(vz.value, numberText(vertical, 2))
    setText(vh.value, numberText(horizontal, 2))
    const landing = ['SLOW_DESCENT', 'FREE_FALL_TOUCHDOWN', 'TOUCHDOWN', 'FAILED'].includes(phase)
    const high = ['ORBIT_COAST', 'DEORBIT_BURN', 'TRANSFER_COAST', 'MAIN_BRAKING', 'PITCH_UP'].includes(phase)
    dist.cell.hidden = !high
    margin.cell.hidden = high || landing
    clear.cell.hidden = !landing
    if (high) {
      const up = moonRadialUp(position)
      const angle = Math.atan2(Math.hypot(up.x, up.y), up.z)
      setText(dist.value, numberText(CHANGE4.body.equatorialRadius * angle / 1000, 2))
    } else if (landing) {
      setText(clear.value, numberText(state.nozzleClearanceM, 2))
      clear.cell.dataset.severity = nozzleSeverity(state.nozzleClearanceM)
      setText(stroke, 'MAX ' + numberText(Math.max(...state.legs.map(leg => leg.maxCompressionM)) * 100, 1) + ' cm')
    } else {
      let value = frame.target?.marginM
      const map = frame.coarseHazardMap, target = frame.coarseTarget
      if (value === undefined && map && target) {
        const col = Math.round((target.x - map.originX) / map.spacingM)
        const row = Math.round((target.y - map.originY) / map.spacingM)
        value = map.marginM[row * map.width + col]
      }
      setText(margin.value, value === undefined ? '—' : numberText(value, 2))
    }
  } }
}
