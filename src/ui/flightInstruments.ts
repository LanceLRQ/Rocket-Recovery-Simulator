import { clamp, RAD } from '@/core/math'
import { bi } from '@/i18n'
import type { ActuatorState, DerivedState, VehicleId } from '@/types'
import { vehicleSpec } from '@/vehicle/spec'
import { formatNumber } from './panels'
import { bindLocale } from './localizedDom'
import './flightInstruments.css'

const SVG_NS = 'http://www.w3.org/2000/svg'
const ENGINE_LABEL = ['发动机点火', 'Engine Firing'] as const

const SILHOUETTES: Record<VehicleId, string> = {
  FALCON9: 'M 46 21 H 54 V 29 L 60 26 V 34 L 54 38 V 66 L 56 71 H 44 L 46 66 V 38 L 40 34 V 26 L 46 29 Z',
  SUPER_HEAVY: 'M 44 21 H 56 V 29 L 64 25 V 34 L 56 39 V 65 L 58 71 H 42 L 44 65 V 39 L 36 34 V 25 L 44 29 Z',
  STARSHIP: 'M 50 20 Q 55 25 56 34 L 62 31 V 37 L 56 41 V 59 L 65 66 L 64 71 H 36 L 35 66 L 44 59 V 41 L 38 37 V 31 L 44 34 Q 45 25 50 20 Z',
  zhuque3: 'M 47.5 20 H 52.5 V 25 H 57 L 59 31 H 52.5 V 37 Q 55.8 41 55.8 47 V 60 Q 55.8 64 52.5 67 V 69 L 54 72 H 46 L 47.5 69 V 67 Q 44.2 64 44.2 60 V 47 Q 44.2 41 47.5 37 V 31 H 41 L 43 25 H 47.5 Z M 43.2 29.5 H 46 V 26.5 H 44.2 Z M 54 26.5 V 29.5 H 56.8 L 55.8 26.5 Z',
}

export function createFlightInstruments() {
  const element = document.createElement('div')
  element.className = 'ui-broadcast-instruments'
  element.innerHTML = `
    <div class="ui-broadcast-engine" role="group">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="ui-broadcast-engine__bezel" cx="50" cy="50" r="46" />
        <circle class="ui-broadcast-engine__throttle" cx="50" cy="50" r="46" pathLength="100"
          stroke-dasharray="100 100" stroke-dashoffset="100" transform="rotate(-90 50 50)" />
        <g class="ui-broadcast-engine__layout" />
      </svg>
      <div class="ui-broadcast-engine__readout">
        <span class="ui-broadcast-engine__type" hidden></span>
        <span class="ui-broadcast-engine__count">—</span>
      </div>
    </div>
    <div class="ui-broadcast-attitude" role="group">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="ui-broadcast-attitude__bezel" cx="50" cy="50" r="46" />
        <ellipse class="ui-broadcast-attitude__wire" cx="50" cy="50" rx="46" ry="13" />
        <ellipse class="ui-broadcast-attitude__wire" cx="50" cy="50" rx="20" ry="46" />
        <path class="ui-broadcast-attitude__ticks" d="M 50 4 v 7 M 50 89 v 7" />
        <circle class="ui-broadcast-attitude__yaw" cx="50" cy="50" r="1.8" />
        <g class="ui-broadcast-attitude__rocket">
          <path class="ui-broadcast-attitude__plume" d="M 46 73 H 54 Q 53 79 50 84 Q 47 79 46 73 Z" visibility="hidden" />
          <path class="ui-broadcast-attitude__body" fill-rule="evenodd" />
          <path class="ui-broadcast-attitude__roll" d="M 50 35 V 65" />
        </g>
      </svg>
      <span class="ui-broadcast-attitude__pitch">—</span>
    </div>`

  const engine = element.querySelector('.ui-broadcast-engine')!
  bindLocale(engine, ENGINE_LABEL, 'aria-label')
  bindLocale(element.querySelector('.ui-broadcast-attitude')!, ['箭体俯仰角', 'Vehicle Pitch'], 'aria-label')
  const layout = engine.querySelector('.ui-broadcast-engine__layout')!
  const throttleArc = engine.querySelector('.ui-broadcast-engine__throttle')!
  const engineType = engine.querySelector<HTMLElement>('.ui-broadcast-engine__type')!
  const count = engine.querySelector('.ui-broadcast-engine__count')!
  const rocket = element.querySelector<SVGGElement>('.ui-broadcast-attitude__rocket')!
  const body = rocket.querySelector('.ui-broadcast-attitude__body')!
  const plume = rocket.querySelector('.ui-broadcast-attitude__plume')!
  const rollCue = rocket.querySelector('.ui-broadcast-attitude__roll')!
  const yawCue = element.querySelector('.ui-broadcast-attitude__yaw')!
  const pitchReadout = element.querySelector('.ui-broadcast-attitude__pitch')!
  let layoutFor: VehicleId | undefined
  const dots: SVGCircleElement[] = []

  function update(
    vehicle: VehicleId,
    { pitch, yaw, roll }: Pick<DerivedState, 'pitch' | 'yaw' | 'roll'>,
    actuator: Pick<ActuatorState, 'enginesFiring' | 'throttleActual' | 'gimbalPitch' | 'gimbalYaw'>,
  ): void {
    const spec = vehicleSpec(vehicle)
    if (layoutFor !== vehicle) {
      const zhuque = vehicle === 'zhuque3'
      layout.replaceChildren()
      dots.length = 0
      for (const { radius, count: ringCount } of spec.engineLayout) {
        for (let i = 0; i < ringCount; i++) {
          const angle = i / ringCount * 2 * Math.PI - Math.PI / 2
          const dot = document.createElementNS(SVG_NS, 'circle')
          dot.setAttribute('class', 'ui-broadcast-engine__dot')
          dot.classList.toggle('ui-broadcast-engine__dot--gimballed', spec.engine.gimballedNozzles?.includes(dots.length) ?? false)
          dot.setAttribute('cx', String(50 + 30 * radius * Math.cos(angle)))
          dot.setAttribute('cy', String(44 + 30 * radius * Math.sin(angle)))
          dot.setAttribute('r', vehicle === 'SUPER_HEAVY' ? '2.1' : '3.4')
          layout.append(dot)
          dots.push(dot)
        }
      }
      engineType.hidden = !zhuque
      if (zhuque) {
        const [nameZh, nameEn] = spec.engineDisplay.name
        const [tvcZh, tvcEn] = spec.engineDisplay.tvc
        const groups = spec.engineCounts.join(' / ')
        const label = [`${nameZh} · ${tvcZh} · ${groups} 编组`, `${nameEn} · ${tvcEn} · ${groups} firing groups`] as const
        engineType.textContent = bi('TQ-12A', 'TQ-12A')
        bindLocale(engineType, label, 'title')
        bindLocale(engine, label, 'aria-label')
      } else bindLocale(engine, ENGINE_LABEL, 'aria-label')
      body.setAttribute('d', SILHOUETTES[vehicle])
      layoutFor = vehicle
    }

    const firingNozzles = spec.firingNozzles(Math.min(actuator.enginesFiring, spec.engine.count))
    const firing = firingNozzles.length
    const throttle = clamp(actuator.throttleActual, 0, 1)
    const tvcActive = Math.hypot(actuator.gimbalPitch, actuator.gimbalYaw) > 0.001
    engine.classList.toggle('ui-broadcast-engine--throttling', firing > 0 && (throttle < 1 || tvcActive))
    throttleArc.setAttribute('stroke-dashoffset', String(100 - 100 * throttle))
    for (const [index, dot] of dots.entries()) {
      dot.classList.toggle('ui-broadcast-engine__dot--lit', firingNozzles.includes(index))
    }
    // 飞船布局含真空机，仿真只驱动海平面机，所以总数取仪表实际描出的喷口。
    count.textContent = `${firing}/${dots.length}`

    const pitchDeg = pitch * RAD
    rocket.style.transform = `rotate(${90 - pitchDeg}deg)`
    yawCue.setAttribute('cx', String(50 + 38 * Math.sin(yaw)))
    rollCue.setAttribute('transform', `translate(${3 * Math.sin(roll)} 0)`)
    plume.setAttribute('visibility', firing > 0 ? 'visible' : 'hidden')
    pitchReadout.textContent = `${formatNumber(pitchDeg, 0)}°`
  }

  return { element, update }
}
