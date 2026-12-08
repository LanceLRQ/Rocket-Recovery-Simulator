import { clamp, RAD } from '@/core/math'
import type { ActuatorState, DerivedState, VehicleId } from '@/types'
import { vehicleSpec } from '@/vehicle/spec'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import type { UiSnapshot } from './index'
import { formatNumber, HEAVY_CORES } from './panels'
import { bindLocale, el, refreshLocalized, setText } from './localizedDom'
import './flightInstruments.css'

const SVG_NS = 'http://www.w3.org/2000/svg'
const ENGINE_LABEL = ['发动机点火', 'Engine Firing'] as const
const ENGINE_CODE: Record<VehicleId, string> = {
  FALCON9: 'M1D',
  FALCON_HEAVY: 'M1D×27',
  SUPER_HEAVY: 'RAPTOR',
  STARSHIP: 'RAPTOR',
  zhuque3: 'TQ-12A',
  CZ10B: 'YF-100N/P/L',
  NEW_GLENN: 'BE-4',
  NEW_SHEPARD: 'BE-3PM',
}

const BOOSTER_SILHOUETTE = 'M 46 21 H 54 V 29 L 60 26 V 34 L 54 38 V 66 L 56 71 H 44 L 46 66 V 38 L 40 34 V 26 L 46 29 Z'

const SILHOUETTES: Record<VehicleId, string> = {
  FALCON9: BOOSTER_SILHOUETTE,
  FALCON_HEAVY: BOOSTER_SILHOUETTE,
  CZ10B: 'M 46 21 H 54 V 26 L 59 24 V 33 L 54 35 V 39 H 58 V 42 H 54 V 67 L 55 71 H 45 L 46 67 V 42 H 42 V 39 H 46 V 35 L 41 33 V 24 L 46 26 Z',
  SUPER_HEAVY: 'M 44 21 H 56 V 29 L 64 25 V 34 L 56 39 V 65 L 58 71 H 42 L 44 65 V 39 L 36 34 V 25 L 44 29 Z',
  STARSHIP: 'M 50 20 Q 55 25 56 34 L 62 31 V 37 L 56 41 V 59 L 65 66 L 64 71 H 36 L 35 66 L 44 59 V 41 L 38 37 V 31 L 44 34 Q 45 25 50 20 Z',
  zhuque3: 'M 47 20 H 53 V 25 H 57 L 59 31 H 53 V 47 L 58.5 56 V 66 L 53 63 V 69 L 54 72 H 46 L 47 69 V 63 L 41.5 66 V 56 L 47 47 V 31 H 41 L 43 25 H 47 Z M 43.2 29.5 H 46 V 26.5 H 44.2 Z M 54 26.5 V 29.5 H 56.8 L 55.8 26.5 Z',
  NEW_GLENN: 'M45 20H55V25L62 27L64 33L55 32V48L61 57V67H56L58 72H42L44 67H39V57L45 48V32L36 33L38 27L45 25Z',
  NEW_SHEPARD: 'M50 20Q54 20 57 31H58V35H55V59L60 66V70H54V72H46V70H40V66L45 59V35H42V31H43Q46 20 50 20Z',
}

/** 广播仪表与工程抽屉使用同一套独立三芯 Octaweb。 */
export function createHeavyEngineBank() {
  const element = el('div', 'ui-heavy-engine-bank')
  const groups = HEAVY_CORES.map(({ id, label, short }) => {
    const group = el('figure', 'ui-heavy-engine-bank__core')
    group.dataset.booster = id
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('viewBox', '-50 -50 100 100')
    svg.setAttribute('aria-hidden', 'true')
    const dots: SVGCircleElement[] = []
    for (const ring of FALCON9_SPEC.engineLayout) {
      for (let i = 0; i < ring.count; i++) {
        const angle = 2 * Math.PI * i / ring.count - Math.PI / 2
        const dot = document.createElementNS(SVG_NS, 'circle')
        dot.setAttribute('class', 'ui-heavy-engine-bank__dot ui-broadcast-engine__dot')
        dot.setAttribute('cx', String(33 * ring.radius * Math.cos(angle)))
        dot.setAttribute('cy', String(33 * ring.radius * Math.sin(angle)))
        dot.setAttribute('r', ring.radius ? '8' : '11')
        svg.append(dot)
        dots.push(dot)
      }
    }
    const caption = el('figcaption')
    const value = el('span', 'ui-heavy-engine-bank__value')
    caption.append(el('span', undefined, short), value)
    group.append(svg, caption)
    bindLocale(group, label, 'aria-label')
    element.append(group)
    return { id, group, dots, value, firing: -1, throttle: -1 }
  })

  function update(boosters: NonNullable<UiSnapshot['multiBooster']>['boosters']) {
    let total = 0
    for (const group of groups) {
      const { enginesFiring, throttleActual } = boosters[group.id]
      const throttle = clamp(throttleActual, 0, 1)
      if (group.firing !== enginesFiring) {
        const nozzles = FALCON9_SPEC.firingNozzles(enginesFiring)
        group.dots.forEach((dot, index) => {
          dot.classList.toggle('ui-heavy-engine-bank__dot--lit', nozzles.includes(index))
          dot.classList.toggle('ui-broadcast-engine__dot--lit', nozzles.includes(index))
        })
        group.firing = enginesFiring
      }
      if (group.throttle !== throttle) {
        group.group.style.setProperty('--engine-throttle', String(throttle))
        group.throttle = throttle
      }
      setText(group.value, `${enginesFiring}/9 · ${formatNumber(throttle * 100, 0)}%`)
      total += enginesFiring
    }
    return total
  }
  return { element, update }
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
        <span class="ui-broadcast-engine__type"></span>
        <span aria-hidden="true">·</span>
        <span class="ui-broadcast-engine__count">—</span>
      </div>
    </div>
    <div class="ui-broadcast-attitude" role="group">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="ui-broadcast-attitude__bezel" cx="50" cy="50" r="46" />
        <ellipse class="ui-broadcast-attitude__wire" cx="50" cy="50" rx="46" ry="15" />
        <path class="ui-broadcast-attitude__ticks" d="M 50 8 V 92" />
        <circle class="ui-broadcast-attitude__yaw" cx="50" cy="50" r="1.8" />
        <g class="ui-broadcast-attitude__rocket">
          <path class="ui-broadcast-attitude__plume" d="M 46 73 H 54 Q 53 79 50 84 Q 47 79 46 73 Z" visibility="hidden" />
          <path class="ui-broadcast-attitude__body" fill-rule="evenodd" />
          <path class="ui-broadcast-attitude__roll" d="M 50 35 V 65" />
        </g>
      </svg>
      <div class="ui-broadcast-attitude__readout"><span class="ui-broadcast-attitude__label"></span> <span class="ui-broadcast-attitude__pitch">—</span></div>
    </div>`

  const engine = element.querySelector('.ui-broadcast-engine')!
  bindLocale(engine, ENGINE_LABEL, 'aria-label')
  bindLocale(element.querySelector('.ui-broadcast-attitude')!, ['箭体俯仰角', 'Vehicle Pitch'], 'aria-label')
  bindLocale(element.querySelector('.ui-broadcast-attitude__label')!, ['俯仰', 'PITCH'])
  const layout = engine.querySelector<SVGGElement>('.ui-broadcast-engine__layout')!
  const singleDial = engine.querySelector('svg')!
  let heavyBank: ReturnType<typeof createHeavyEngineBank> | undefined
  const throttleArc = engine.querySelector('.ui-broadcast-engine__throttle')!
  const engineType = engine.querySelector('.ui-broadcast-engine__type')!
  const count = engine.querySelector('.ui-broadcast-engine__count')!
  const rocket = element.querySelector<SVGGElement>('.ui-broadcast-attitude__rocket')!
  const body = rocket.querySelector('.ui-broadcast-attitude__body')!
  const plume = rocket.querySelector('.ui-broadcast-attitude__plume')!
  const rollCue = rocket.querySelector('.ui-broadcast-attitude__roll')!
  const yawCue = element.querySelector('.ui-broadcast-attitude__yaw')!
  const pitchReadout = element.querySelector('.ui-broadcast-attitude__pitch')!
  let layoutFor: VehicleId | 'coupled' | undefined
  let lastEngineCount = -1
  let firing = 0
  const dots: SVGCircleElement[] = []

  function update(
    vehicle: VehicleId,
    { pitch, yaw, roll }: Pick<DerivedState, 'pitch' | 'yaw' | 'roll'>,
    actuator: Pick<ActuatorState, 'enginesFiring' | 'throttleActual' | 'gimbalPitch' | 'gimbalYaw'>,
    multiBooster?: UiSnapshot['multiBooster'],
  ): void {
    const multi = vehicle === 'FALCON_HEAVY' ? multiBooster : undefined
    const coupled = multi?.coupled === true
    const spec = multi ? FALCON9_SPEC : vehicleSpec(vehicle)
    const layoutKey = coupled ? 'coupled' : spec.id
    if (layoutFor !== layoutKey) {
      if (coupled) {
        heavyBank ??= createHeavyEngineBank()
        refreshLocalized(heavyBank.element)
        singleDial.replaceWith(heavyBank.element)
      } else {
        heavyBank?.element.replaceWith(singleDial)
      }
      element.dataset.propellant = spec.propellant.toLowerCase()
      layout.replaceChildren()
      dots.length = 0
      for (const { radius, count: ringCount, angleOffset = 0 } of spec.engineLayout) {
        for (let i = 0; i < ringCount; i++) {
          const angle = i / ringCount * 2 * Math.PI - Math.PI / 2 + angleOffset
          const dot = document.createElementNS(SVG_NS, 'circle')
          dot.setAttribute('class', 'ui-broadcast-engine__dot')
          dot.classList.toggle('ui-broadcast-engine__dot--center', radius === 0)
          dot.classList.toggle('ui-broadcast-engine__dot--gimballed', spec.engine.gimballedNozzles?.includes(dots.length) ?? false)
          dot.setAttribute('cx', String(50 + 30 * radius * Math.cos(angle)))
          dot.setAttribute('cy', String(50 + 30 * radius * Math.sin(angle)))
          dot.setAttribute('r', vehicle === 'SUPER_HEAVY' ? '2.4' : radius === 0 ? '8' : '5.5')
          const igniteDelay = dots.length === 0 ? 0 : 25 + Math.round(125 * i / Math.max(1, ringCount - 1))
          dot.style.setProperty('--ignite-delay', `${igniteDelay}ms`)
          layout.append(dot)
          dots.push(dot)
        }
      }
      engineType.textContent = coupled ? ENGINE_CODE.FALCON_HEAVY : ENGINE_CODE[spec.id]
      if (vehicle === 'zhuque3' || vehicle === 'CZ10B' || vehicle === 'NEW_GLENN') {
        const [nameZh, nameEn] = spec.engineDisplay.name
        const [tvcZh, tvcEn] = spec.engineDisplay.tvc
        const groups = spec.engineCounts.join(' / ')
        const label = [`${nameZh} · ${tvcZh} · ${groups} 编组`, `${nameEn} · ${tvcEn} · ${groups} firing groups`] as const
        bindLocale(engineType, label, 'title')
        bindLocale(engine, label, 'aria-label')
      } else {
        bindLocale(engineType, spec.engineDisplay.name, 'title')
        bindLocale(engine, ENGINE_LABEL, 'aria-label')
      }
      body.setAttribute('d', SILHOUETTES[vehicle])
      layoutFor = layoutKey
      lastEngineCount = -1
    }

    const focusedEngine = multi?.boosters[multi.focusTarget === 'twin' ? 'sideLeft' : multi.focusTarget] ?? actuator
    const engineCount = Math.min(focusedEngine.enginesFiring, spec.engine.count)
    if (coupled && heavyBank) {
      firing = heavyBank.update(multi.boosters)
      setText(count, `${firing}/27`)
      plume.setAttribute('visibility', firing > 0 ? 'visible' : 'hidden')
    } else if (lastEngineCount !== engineCount) {
      const nozzles = spec.firingNozzles(engineCount)
      firing = nozzles.length
      for (let i = 0; i < dots.length; i++) {
        dots[i]!.classList.toggle('ui-broadcast-engine__dot--lit', nozzles.includes(i))
      }
      // 飞船的总数包含真空机，取仪表实际描出的喷口数。
      count.textContent = `${firing}/${dots.length}`
      plume.setAttribute('visibility', firing > 0 ? 'visible' : 'hidden')
      lastEngineCount = engineCount
    }
    const throttle = clamp(focusedEngine.throttleActual, 0, 1)
    if (multi && !coupled) layout.style.setProperty('--engine-throttle', String(throttle))
    else if (layout.style.length) layout.style.removeProperty('--engine-throttle')
    engine.classList.toggle('ui-broadcast-engine--single-core', !!multi && !coupled)
    const tvcActive = Math.hypot(actuator.gimbalPitch, actuator.gimbalYaw) > 0.001
    engine.classList.toggle('ui-broadcast-engine--throttling', firing > 0 && (throttle < 1 || tvcActive))
    const offset = String(100 - 100 * throttle)
    if (throttleArc.getAttribute('stroke-dashoffset') !== offset) throttleArc.setAttribute('stroke-dashoffset', offset)

    const pitchDeg = pitch * RAD
    rocket.style.transform = `rotate(${90 - pitchDeg}deg)`
    yawCue.setAttribute('cx', String(50 + 38 * Math.sin(yaw)))
    rollCue.setAttribute('transform', `translate(${3 * Math.sin(roll)} 0)`)
    setText(pitchReadout, `${formatNumber(pitchDeg, 1)}°`)
  }

  return { element, update }
}
