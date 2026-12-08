import {
  chordParts, KEYBOARD_ACTION_IDS, KEYBOARD_ACTIONS, SHORTCUT_GROUPS, XBOX_ACTIONS, XBOX_BUTTONS,
  type Keybindings, type ShortcutTone, type XboxButton,
} from '@/app/keybindings'
import { MISSION_MODULES, MISSION_PHASES, ZQ3_Y2_TIMELINE } from '@/app/missionModules'
import { SITES } from '@/core/constants'
import { NET_CATCH_LABEL, NET_RECOVERY_BURN_LABEL, type BilingualText } from '@/i18n'
import type { Phase, VehicleId } from '@/types'
import { vehicleSpec } from '@/vehicle/spec'
import { CAMERA_BUTTONS } from './cameraBar'
import { createCountryFlag } from './countryFlag'
import { bindLocale, el } from './localizedDom'
import { PHASE_LABELS, PHASE_LABELS_EN } from './panels'
import './docDiagrams.css'

type Point = readonly [x: number, y: number]

function svgNode<K extends keyof SVGElementTagNameMap>(
  parent: ParentNode,
  tag: K,
  attributes: Record<string, string | number>,
  copy?: BilingualText | string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  if (typeof copy === 'string') node.textContent = copy
  else if (copy) bindLocale(node, copy)
  parent.append(node)
  return node
}

function drawing(parent: HTMLElement, className: string, viewBox: string, label: BilingualText): SVGSVGElement {
  const svg = svgNode(parent, 'svg', { class: className, viewBox, role: 'img' })
  bindLocale(svg, label, 'aria-label')
  return svg
}

const BODY_DIAMETER = ['箭体直径', 'Body diameter'] as const
const FAIRING_DIAMETER = ['整流罩直径', 'Fairing diameter'] as const
const STACK_HEIGHT = ['全栈高度', 'Stack height'] as const
const STAGE_HEIGHT = ['回收级高度', 'Stage height'] as const

export function createVehicleBlueprintCard(vehicle: VehicleId): HTMLElement {
  const { thumbnail, titleCopy, manufacturer, profiles } = MISSION_MODULES[vehicle]
  const spec = vehicleSpec(vehicle)
  const stack = vehicle === 'STARSHIP' ? vehicleSpec('SUPER_HEAVY') : spec
  const stageOnly = vehicle === 'STARSHIP' || vehicle === 'SUPER_HEAVY'
  const [stackTop, stackBottom] = [30, 210]
  const stageSpan = (stackBottom - stackTop) * spec.length / stack.totalLength
  const stageBottom = vehicle === 'STARSHIP' ? stackTop + stageSpan : stackBottom
  const stageTop = stageBottom - stageSpan

  const card = el('figure', 'ui-doc-blueprint ui-doc-card')
  const caption = el('figcaption')
  const origin = el('div', 'ui-doc-blueprint__origin')
  origin.append(createCountryFlag(manufacturer.country), el('span', undefined, manufacturer.name))
  caption.append(el('strong', undefined, titleCopy), origin)

  const frame = el('div', 'ui-doc-blueprint__frame ui-doc-grid')
  const portrait = el('img')
  portrait.src = thumbnail
  portrait.alt = ''
  const portraitTop = stageOnly ? stageTop : stackTop
  const portraitSpan = stageOnly ? stageSpan : stackBottom - stackTop
  portrait.style.top = `${(portraitTop - 0.036 * portraitSpan) / 244 * 100}%`
  portrait.style.height = `${1.07 * portraitSpan / 244 * 100}%`
  frame.append(portrait)
  const dimensions = drawing(frame, 'ui-doc-blueprint__dimensions', '0 0 320 244', ['箭体工程尺寸', 'Vehicle dimensions'])
  const diameter = spec.diameter / spec.length * stageSpan
  const fairing = spec.fairingDiameter ?? (vehicle === 'FALCON9' ? MISSION_MODULES.FALCON9.published.fairingDiameterM : undefined)
  const bodyY = stageTop + stageSpan * 0.63
  svgNode(dimensions, 'path', { class: 'ui-doc-rule--guide', d: 'M160 8V235 M13 210H307' })
  svgNode(dimensions, 'path', {
    class: 'ui-doc-rule',
    d: `M23 ${stackTop}V${stackBottom} M16 ${stackTop}H144 M16 ${stackBottom}H144
      M17 ${stackTop + 6}l12 -12 M17 ${stackBottom + 6}l12 -12
      M255 ${stageTop}V${stageBottom} M177 ${stageTop}H263 M177 ${stageBottom}H263
      M249 ${stageTop + 6}l12 -12 M249 ${stageBottom + 6}l12 -12`,
  })
  const stackText = { x: 33, y: 121, class: 'ui-doc-dimension' }
  const stageText = { x: 246, y: (stageTop + stageBottom) / 2, 'text-anchor': 'end', class: 'ui-doc-dimension' }
  svgNode(dimensions, 'text', stackText, STACK_HEIGHT)
  svgNode(dimensions, 'text', { ...stackText, y: stackText.y + 17, class: 'ui-doc-measure' }, `${stack.totalLength} m`)
  svgNode(dimensions, 'text', stageText, STAGE_HEIGHT)
  svgNode(dimensions, 'text', { ...stageText, y: stageText.y + 17, class: 'ui-doc-measure' }, `${spec.length} m`)

  const diameterRule = (width: number, y: number) => {
    const left = 160 - width / 2
    const right = 160 + width / 2
    svgNode(dimensions, 'path', {
      class: 'ui-doc-rule',
      d: `M${left} ${y - 5}v10 M${right} ${y - 5}v10 M${left - 5} ${y}H${right + 5}`,
    })
  }
  diameterRule(diameter, bodyY)
  if (fairing !== undefined) diameterRule(diameter * fairing / spec.diameter, 59)
  svgNode(dimensions, 'text', { x: 160, y: 230, 'text-anchor': 'middle', class: 'ui-doc-measure' }, `Ø ${spec.diameter} m`)
  if (fairing !== undefined) {
    svgNode(dimensions, 'text', { x: 181, y: 54, class: 'ui-doc-dimension' }, FAIRING_DIAMETER)
    svgNode(dimensions, 'text', { x: 181, y: 70, class: 'ui-doc-measure' }, `Ø ${fairing} m`)
  }
  bindLocale(dimensions, [
    `${STACK_HEIGHT[0]} ${stack.totalLength} m，${STAGE_HEIGHT[0]} ${spec.length} m，${BODY_DIAMETER[0]} ${spec.diameter} m${fairing === undefined ? '' : `，${FAIRING_DIAMETER[0]} ${fairing} m`}`,
    `${STACK_HEIGHT[1]} ${stack.totalLength} m, ${STAGE_HEIGHT[1]} ${spec.length} m, ${BODY_DIAMETER[1]} ${spec.diameter} m${fairing === undefined ? '' : `, ${FAIRING_DIAMETER[1]} ${fairing} m`}`,
  ], 'aria-label')

  const recovery = [0, 1].map(language => [...new Set(profiles.map(profile => profile.recoveryCopy[language]))].join(' / '))
  const kpis: readonly (readonly [BilingualText, BilingualText | string])[] = [
    [vehicle === 'STARSHIP' ? ['海平面标称推力', 'Nominal sea-level thrust'] : ['标称起飞推力', 'Nominal liftoff thrust'],
      `${(spec.engine.thrustSeaLevel * spec.engineUsage.ascent / 1e6).toFixed(2)} MN`],
    [['回收级干重', 'Recovery stage dry mass'], `${spec.dryMass / 1000} t`],
    [vehicle === 'STARSHIP' ? ['再入初始推进剂', 'Initial entry propellant'] : ['推进剂装填量', 'Propellant load'], `${spec.propellantMass / 1000} t`],
    [['回收方式', 'Recovery method'], [recovery[0], recovery[1]]],
  ]
  const stats = el('dl', 'ui-doc-blueprint__stats')
  for (const [label, value] of kpis) {
    const stat = el('div')
    stat.append(el('dt', undefined, label), el('dd', undefined, value))
    stats.append(stat)
  }
  card.append(caption, frame, stats)
  return card
}

const ENGINE_LEGENDS = {
  gimbal: ['可摇摆 Raptor 3', 'Gimballed Raptor 3'],
  fixed: ['固定 Raptor 3', 'Fixed Raptor 3'],
  sea: ['海平面型 Raptor 3', 'Sea-level Raptor 3'],
  vacuum: ['真空型 Raptor', 'Vacuum Raptor'],
  primary: ['中心主着陆机 · 可摇摆', 'Center landing engine · gimballed'],
  outer: ['外圈 · 全部可摇摆', 'Outer ring · all gimballed'],
} as const

export function createEngineClusterDiagram(vehicle: VehicleId): HTMLElement {
  const { engineLayout, engine, engineNozzles } = vehicleSpec(vehicle)
  const figure = el('figure', 'ui-doc-engines ui-doc-card')
  const title: BilingualText = vehicle === 'STARSHIP'
    ? ['上面级喷管排布', 'Upper-stage nozzle layout']
    : ['一级发动机喷管排布', 'First-stage nozzle layout']
  figure.append(el('figcaption', undefined, title))
  const svg = drawing(figure, 'ui-doc-engines__drawing ui-doc-grid', '0 0 280 198', title)
  const [cx, cy] = [140, 99]
  const ringScale = 70
  const groups = new Map<string, { count: number; gimballed: number; tone: string; label: BilingualText }>()
  if (vehicle === 'FALCON_HEAVY') {
    const coreCenters = [54, 140, 226] as const
    const subRingScale = 27
    const subBulkheadR = 39
    const subNozzleR = 4.6
    let index = 0
    for (const subCx of coreCenters) {
      svgNode(svg, 'circle', { class: 'ui-doc-engine-bulkhead', cx: subCx, cy, r: subBulkheadR })
      svgNode(svg, 'circle', { class: 'ui-doc-rule--guide', cx: subCx, cy, r: subRingScale })
      for (const { radius, count } of [{ radius: 0, count: 1 }, { radius: 1, count: 8 }]) {
        for (let i = 0; i < count; i++, index++) {
          const layoutGroup = radius === 0 ? 'primary' : 'outer'
          const tone = layoutGroup === 'outer' ? 'cyan' : 'hot'
          const label = ENGINE_LEGENDS[layoutGroup]
          const entry = groups.get(layoutGroup) ?? { count: 0, gimballed: 0, tone, label }
          entry.count++
          entry.gimballed++
          groups.set(layoutGroup, entry)
          const angle = 2 * Math.PI * i / count - Math.PI / 2
          const x = subCx + radius * subRingScale * Math.cos(angle)
          const y = cy + radius * subRingScale * Math.sin(angle)
          const bell = svgNode(svg, 'g', { 'data-nozzle': index, 'data-gimballed': 'true', 'data-tone': tone, 'data-group': layoutGroup })
          svgNode(bell, 'circle', { class: 'ui-doc-nozzle__rim', cx: x, cy: y, r: subNozzleR })
          svgNode(bell, 'circle', { class: 'ui-doc-nozzle__throat', cx: x, cy: y, r: subNozzleR * 0.48 })
        }
      }
    }
  } else {
    svgNode(svg, 'circle', { class: 'ui-doc-engine-bulkhead', cx, cy, r: 89 })
    svgNode(svg, 'path', { class: 'ui-doc-rule--guide', d: `M${cx} 10V188 M51 ${cy}H229` })
    for (const { radius } of engineLayout) {
      if (radius) svgNode(svg, 'circle', { class: 'ui-doc-rule--guide', cx, cy, r: radius * ringScale })
    }

    let index = 0
    for (const { radius, count, angleOffset = 0 } of engineLayout) {
      for (let i = 0; i < count; i++, index++) {
        const movable = engine.gimballedNozzles?.includes(index) ?? index < engine.gimballedCount
        const nozzle = engineNozzles?.[index]
        let group: string
        let tone: string
        let label: BilingualText
        if (vehicle === 'NEW_GLENN') {
          group = movable ? 'restartable' : 'fixed'
          tone = movable ? 'hot' : 'steel'
          label = movable ? ['BE-4 · 可摆动、可复燃', 'BE-4 · gimballed and restartable']
            : ['BE-4 · 固定、单次点火', 'BE-4 · fixed, single start']
        } else if (nozzle) {
          group = nozzle.code
          tone = movable ? 'hot' : nozzle.restartable ? 'cyan' : 'silver'
          label = movable ? [`${nozzle.model} · 双向摇摆、多次点火`, `${nozzle.model} · two-axis gimbal, restartable`]
            : nozzle.restartable ? [`${nozzle.model} · 固定、多次点火`, `${nozzle.model} · fixed, restartable`]
              : [`${nozzle.model} · 固定、单次点火`, `${nozzle.model} · fixed, single start`]
        } else {
          const layoutGroup = vehicle === 'STARSHIP' ? (movable ? 'sea' : 'vacuum')
            : vehicle === 'SUPER_HEAVY' ? (movable ? 'gimbal' : 'fixed')
              : radius === 0 ? 'primary' : 'outer'
          group = layoutGroup
          tone = layoutGroup === 'vacuum' ? 'violet' : layoutGroup === 'fixed' ? 'steel' : layoutGroup === 'outer' ? 'cyan' : 'hot'
          label = ENGINE_LEGENDS[layoutGroup]
        }
        const entry = groups.get(group) ?? { count: 0, gimballed: 0, tone, label }
        entry.count++
        if (movable) entry.gimballed++
        groups.set(group, entry)

        const angle = 2 * Math.PI * i / count - Math.PI / 2 + angleOffset
        const x = cx + radius * ringScale * Math.cos(angle)
        const y = cy + radius * ringScale * Math.sin(angle)
        const r = group === 'vacuum' ? 14 : vehicle === 'SUPER_HEAVY' ? 7 : 9
        const bell = svgNode(svg, 'g', { 'data-nozzle': index, 'data-gimballed': String(movable), 'data-tone': tone, 'data-group': group })
        svgNode(bell, 'circle', { class: 'ui-doc-nozzle__rim', cx: x, cy: y, r })
        svgNode(bell, 'circle', { class: 'ui-doc-nozzle__throat', cx: x, cy: y, r: r * 0.48 })
      }
    }
  }
  const legend = el('ul', 'ui-doc-legend')
  for (const [group, { count, gimballed, tone, label: defaultLabel }] of groups) {
    const label = group === 'outer' && gimballed !== count
      ? [`外圈 · 仿真中 ${gimballed} 台可摇摆`, `Outer ring · ${gimballed} gimballed in the model`]
      : defaultLabel
    const item = el('li', undefined, [`${count} 台 · ${label[0]}`, `${count} × ${label[1]}`])
    item.dataset.tone = tone
    legend.append(item)
  }
  figure.append(legend)
  return figure
}

const HULL_PATHS = {
  pad: 'M-22 0H22 M-16 0v-9h32v9 M-8 -9l8 -9 8 9',
  ship: 'M-27 -10H28L20 0H-19Z M-13 -10v-5h26v5 M-29 5h9m5 0h11m5 0h11m5 0h11',
  net: 'M-28 -10H29L21 0H-20Z M-17 -10v-27h34v27 M-17 -30l34 7m-34 0 34 -7 M-29 5h14m5 0h12m5 0h15',
  tower: 'M-21 0H24 M5 0v-48h10V0 M5 -44l10 10 -10 10 10 10 -10 10 M5 -38h-25v9H4 M-20 -38v9',
} as const

// Drawing coordinates are schematic. The labeled phase order comes from the same list as the simulator HUD.
const FLIGHT_POINTS = {
  CZ10B: {
    PRELAUNCH: [30, 192], LIFTOFF: [69, 167], PITCH_KICK: [99, 131], GRAVITY_TURN: [136, 94],
    MECO: [177, 65], SEPARATION: [220, 47], FLIP: [270, 42], COAST: [336, 49],
    ENTRY_BURN: [417, 71], AERO_DESCENT: [489, 107], LANDING_BURN: [545, 154], CATCH: [570, 184],
  },
  FALCON9: {
    PRELAUNCH: [29, 180], LIFTOFF: [58, 150], PITCH_KICK: [81, 110], GRAVITY_TURN: [119, 73],
    MECO: [161, 46], SEPARATION: [206, 29], FLIP: [258, 23], BOOSTBACK: [292, 59], COAST: [322, 27],
    ENTRY_BURN: [399, 40], AERO_DESCENT: [467, 70], LANDING_BURN: [521, 115], LEG_DEPLOY: [548, 152], TOUCHDOWN: [560, 181],
  },
  FALCON_HEAVY: {
    PRELAUNCH: [29, 180], LIFTOFF: [56, 150], PITCH_KICK: [79, 112], GRAVITY_TURN: [113, 76],
    BECO: [148, 52], MECO: [186, 36], SEPARATION: [226, 26], FLIP: [272, 23], COAST: [330, 28],
    ENTRY_BURN: [404, 42], AERO_DESCENT: [470, 72], LANDING_BURN: [523, 116], LEG_DEPLOY: [549, 152], TOUCHDOWN: [560, 181],
  },
  SUPER_HEAVY: {
    PRELAUNCH: [31, 187], LIFTOFF: [57, 153], PITCH_KICK: [95, 111], GRAVITY_TURN: [155, 75], MECO: [228, 48],
    HOT_STAGING: [304, 29], FLIP: [382, 25], BOOSTBACK: [424, 59], COAST: [355, 93],
    AERO_DESCENT: [282, 109], LANDING_BURN: [216, 153], CATCH: [198, 183],
  },
  STARSHIP: {
    HYPERSONIC_ENTRY: [51, 40], BELLY_FLOP: [382, 92], LANDING_FLIP: [485, 140], LANDING_BURN: [533, 166], CATCH: [552, 187],
  },
  NEW_GLENN: {
    PRELAUNCH: [30, 192], LIFTOFF: [62, 160], PITCH_KICK: [91, 125], GRAVITY_TURN: [129, 90],
    MECO: [174, 63], SEPARATION: [220, 44], FLIP: [269, 36], COAST: [329, 40],
    ENTRY_BURN: [397, 62], AERO_DESCENT: [462, 96], LANDING_BURN: [499, 146],
    LEG_DEPLOY: [563, 156], TOUCHDOWN: [563, 183],
  },
  NEW_SHEPARD: {
    PRELAUNCH: [60, 192], LIFTOFF: [86, 164], PITCH_KICK: [112, 136], GRAVITY_TURN: [150, 100],
    MECO: [193, 67], SEPARATION: [238, 47], COAST: [306, 34], AERO_DESCENT: [401, 73],
    LANDING_BURN: [455, 131], LEG_DEPLOY: [494, 160], TOUCHDOWN: [516, 188],
  },
} as const satisfies Record<Exclude<VehicleId, 'zhuque3'>, Partial<Record<Phase, Point>>>

const FALCON_RTLS_RETURN = {
  COAST: [282, 84], ENTRY_BURN: [255, 107], AERO_DESCENT: [232, 128],
  LANDING_BURN: [212, 148], LEG_DEPLOY: [193, 168], TOUCHDOWN: [179, 187],
} as const satisfies Partial<Record<Phase, Point>>

const BURN_PHASES: readonly Phase[] = ['LIFTOFF', 'BOOSTBACK', 'ENTRY_BURN', 'LANDING_FLIP', 'LANDING_BURN']

function flightLine(svg: SVGSVGElement, points: readonly Point[], className: string, burnIndices: readonly number[] = []): void {
  const segments = points.slice(1).map(([x, y], i) => {
    const [fromX, fromY] = points[i]
    const [beforeX, beforeY] = points[i - 1] ?? points[i]
    const [afterX, afterY] = points[i + 2] ?? points[i + 1]
    return `C${fromX + (x - beforeX) / 6} ${fromY + (y - beforeY) / 6} ${x - (afterX - fromX) / 6} ${y - (afterY - fromY) / 6} ${x} ${y}`
  })
  svgNode(svg, 'path', { class: className, d: `M${points[0].join(' ')} ${segments.join(' ')}` })
  for (const i of burnIndices) {
    svgNode(svg, 'path', { class: 'ui-doc-flight--burn', d: `M${points[i].join(' ')} ${segments[i]}` })
  }
}

export function createMissionProfileDiagram(vehicle: VehicleId): HTMLElement {
  const figure = el('figure', 'ui-doc-profile')
  const title: BilingualText = vehicle === 'zhuque3'
    ? ['ZQ-3 Y2 · 双轨任务剖面', 'ZQ-3 Y2 · Dual-track flight profile']
    : ['回收飞行剖面', 'Recovery flight profile']
  const caption = el('figcaption')
  caption.append(el('strong', undefined, title), el('span', undefined, ['示意图 · 非按比例', 'Schematic · not to scale']))
  figure.append(caption)
  const svg = drawing(figure, 'ui-doc-profile__drawing ui-doc-grid', '0 0 620 236', title)
  svgNode(svg, 'path', { class: 'ui-doc-rule--guide', d: 'M20 203H600' })

  const hardware = (kind: keyof typeof HULL_PATHS, x: number, y: number, label: BilingualText | string) => {
    svgNode(svg, 'path', { class: 'ui-doc-hardware', d: HULL_PATHS[kind], transform: `translate(${x} ${y})` })
    svgNode(svg, 'text', { x: Math.max(x, 43), y: y + 17, class: 'ui-doc-diagram-label', 'text-anchor': 'middle' }, label)
  }

  if (vehicle === 'zhuque3') {
    const [{ events: [liftoff, cutoff, separation, ignition] }, { events: orbit }, { events: recovery }] = ZQ3_Y2_TIMELINE
    const [fairing, seco, , , payload, deorbit] = orbit
    const [attitude, entryStart, entryEnd, landingStart, landingEnd] = recovery
    const lift: Point = [35, 187]
    const meco: Point = [101, 120]
    const split: Point = [167, 88]
    const upper: readonly Point[] = [split, [230, 61], [313, 45], [380, 42], [475, 44], [563, 62]]
    const lower: readonly Point[] = [split, [246, 107], [320, 131], [382, 153], [467, 175], [532, 183]]
    flightLine(svg, [lift, meco, split], 'ui-doc-flight', [0])
    flightLine(svg, upper, 'ui-doc-flight', [1, 2])
    flightLine(svg, lower, 'ui-doc-flight ui-doc-flight--recovery', [2, 4])
    svgNode(svg, 'text', { x: 239, y: 96, class: 'ui-doc-diagram-label' }, ['二级入轨与离轨', 'Stage 2 orbit & deorbit'])
    svgNode(svg, 'text', { x: 186, y: 153, class: 'ui-doc-diagram-label' }, ['一子级回收', 'First-stage recovery'])
    hardware('pad', lift[0], 202, ['发射台', 'Launch pad'])
    hardware('pad', 532, 202, ['民勤着陆坪', 'Minqin landing pad'])

    const mark = ([x, y]: Point, time: string | BilingualText | undefined, name: BilingualText, dx = 0, dy = -12) => {
      const dot = svgNode(svg, 'circle', { class: 'ui-doc-milestone', cx: x, cy: y, r: 4, 'data-milestone': '' })
      svgNode(dot, 'title', {}, name)
      if (time) svgNode(svg, 'text', { x: x + dx, y: y + dy, 'text-anchor': 'middle', class: 'ui-doc-diagram-label' }, time)
    }
    mark(lift, `T0 · ${liftoff[0]}s`, liftoff[1], 44, -2)
    mark(meco, `T0+${cutoff[0]}s`, cutoff[1], -10)
    mark(split, `T0+${separation[0]}s`, separation[1], -10)
    for (const [i, [time, name]] of [ignition, fairing, seco, payload, deorbit].entries()) {
      mark(upper[i + 1], `T0+${time}s`, name)
    }
    mark(lower[1], ['调姿', 'Attitude flip'], attitude[1], 0, 20)
    mark(lower[2], `T0+${entryStart[0]}–${entryEnd[0]}s`, entryStart[1], 41)
    mark(lower[3], undefined, entryEnd[1])
    mark(lower[4], `T0+${landingStart[0]}–${landingEnd[0]}s`, landingStart[1], 38)
    mark(lower[5], undefined, landingEnd[1])
    svgNode(svg, 'text', { x: 338, y: 174, class: 'ui-doc-diagram-label' }, ['再入点火', 'Entry burn'])
    svgNode(svg, 'text', { x: 471, y: 145, class: 'ui-doc-diagram-label' }, ['着陆点火', 'Landing burn'])
    return figure
  }

  const { profiles } = MISSION_MODULES[vehicle]
  const phases: readonly Phase[] = MISSION_PHASES[profiles[0].id]
  const positions: Partial<Record<Phase, Point>> = FLIGHT_POINTS[vehicle]
  const points = phases.map(phase => positions[phase]!)
  const boostback = phases.indexOf('BOOSTBACK')
  const burnIndices = phases.flatMap((phase, i) => BURN_PHASES.includes(phase) ? [i] : [])
  const key = el('ol', 'ui-doc-profile__stages')
  const rtlsPoints: Partial<Record<Phase, Point>> = FALCON_RTLS_RETURN

  if (vehicle === 'FALCON9') {
    const downrange = MISSION_PHASES.F9_ASDS
    const returnPhases = phases.slice(boostback - 1)
    flightLine(svg, downrange.map(phase => positions[phase]!), 'ui-doc-flight',
      downrange.flatMap((phase, i) => BURN_PHASES.includes(phase) ? [i] : []))
    flightLine(svg, returnPhases.map(phase => (rtlsPoints[phase] ?? positions[phase])!), 'ui-doc-flight ui-doc-flight--alternate',
      returnPhases.flatMap((phase, i) => BURN_PHASES.includes(phase) ? [i] : []))
    hardware('pad', FALCON_RTLS_RETURN.TOUCHDOWN[0], 202, SITES.landingZone.name)
    hardware('ship', 560, 202, ['无人驳船 · ASDS', 'Drone ship · ASDS'])
  } else if (vehicle === 'FALCON_HEAVY') {
    flightLine(svg, points, 'ui-doc-flight', burnIndices)
    const sideReturn: Point[] = [
      positions.BECO!, [182, 66], [234, 76], FALCON_RTLS_RETURN.COAST,
      FALCON_RTLS_RETURN.ENTRY_BURN, FALCON_RTLS_RETURN.AERO_DESCENT,
      FALCON_RTLS_RETURN.LANDING_BURN, FALCON_RTLS_RETURN.LEG_DEPLOY, FALCON_RTLS_RETURN.TOUCHDOWN,
    ]
    flightLine(svg, sideReturn, 'ui-doc-flight ui-doc-flight--alternate', [1, 4, 6])
    hardware('pad', FALCON_RTLS_RETURN.TOUCHDOWN[0], 202, 'LZ-1 / LZ-2')
    hardware('ship', 560, 202, ['远海驳船 · OCISLY', 'Drone ship · OCISLY'])
  } else {
    if (vehicle === 'STARSHIP') svgNode(svg, 'path', {
      class: 'ui-doc-rule--guide', d: 'M51 28C171 26 285 39 380 74M51 54C169 55 277 71 382 110',
    })
    flightLine(svg, points, 'ui-doc-flight', burnIndices)
    if (vehicle === 'CZ10B') hardware('net', 570, 202, ['领航者号', 'Linghangzhe'])
    else if (vehicle === 'NEW_GLENN') hardware('ship', positions.TOUCHDOWN![0], 202, 'LPV1 Jacklyn')
    else hardware('tower', points.at(-1)![0], 202, ['Starbase 捕获塔', 'Starbase catch tower'])
  }
  if (vehicle !== 'STARSHIP') hardware('pad', points[0][0], 202, vehicle === 'NEW_GLENN' ? 'LC-36' : ['发射台', 'Launch pad'])
  else svgNode(svg, 'text', { x: 23, y: 21, class: 'ui-doc-diagram-label' }, ['再入接口', 'Entry interface'])

  function markPhase([x, y]: Point, phase: Phase, index: number, copy: BilingualText, route?: 'RTLS'): void {
    const dot = svgNode(svg, 'g', { 'data-milestone': phase })
    if (route) dot.dataset.route = route
    svgNode(dot, 'title', {}, copy)
    svgNode(dot, 'circle', { class: 'ui-doc-milestone', cx: x, cy: y, r: 10 })
    svgNode(dot, 'text', { x, y: y + 4, class: 'ui-doc-marker', 'text-anchor': 'middle' }, String(index + 1))
  }

  for (const [i, phase] of phases.entries()) {
    const copy: BilingualText = vehicle === 'CZ10B' && phase === 'CATCH' ? NET_CATCH_LABEL
      : vehicle === 'CZ10B' && phase === 'LANDING_BURN' ? NET_RECOVERY_BURN_LABEL
        : vehicle === 'NEW_GLENN' && phase === 'LANDING_BURN'
          ? ['三机船旁减速 → 单机悬停横移', 'Off-barge braking → single-engine hover and translation']
          : vehicle === 'FALCON9' && phase === 'BOOSTBACK' ? ['返场点火（仅 RTLS）', 'Boostback burn (RTLS only)']
            : [PHASE_LABELS[phase], PHASE_LABELS_EN[phase]]
    markPhase(points[i], phase, i, copy)
    const returnPoint = vehicle === 'FALCON9' ? rtlsPoints[phase] : undefined
    if (returnPoint) markPhase(returnPoint, phase, i, copy, 'RTLS')
    key.append(el('li', undefined, copy))
  }
  figure.append(key)
  return figure
}

export function createHudOverviewDiagram(): HTMLElement {
  const title: BilingualText = ['仿真界面分区导览', 'Simulator interface map']
  const figure = el('figure', 'ui-help-modal__overview ui-doc-card')
  figure.append(el('figcaption', undefined, title))
  const svg = drawing(figure, 'ui-doc-hud__drawing ui-doc-grid', '0 0 800 450', title)
  const cameraLabels = CAMERA_BUTTONS.map(({ label }) => label)
  const cameras = (start: number, end: number): BilingualText => [
    cameraLabels.slice(start, end).map(label => label[0]).join(' · '),
    cameraLabels.slice(start, end).map(label => label[1]).join(' · '),
  ]
  const regions: readonly {
    box: readonly [number, number, number, number]
    name: BilingualText
    details: readonly BilingualText[]
    hot?: boolean
  }[] = [
    { box: [20, 19, 760, 62], name: ['顶栏', 'Top Bar'], details: [
      ['返回大厅 · 阶段计数 · 工具 · 图层 · 语言 · 说明书 · 指南',
        'Lobby · Phase count · Tools · Layers · Language · Specs · Guide'],
    ] },
    { box: [20, 99, 451, 122], hot: true, name: ['飞行控制', 'Flight Controls'], details: [
      ['图层 / F · 单步 · 重跑 · 单向进度回退', 'Layers / F · Step · Reset · Backward-only rewind'],
      cameras(0, 4), cameras(4, 7),
    ] },
    { box: [552, 99, 228, 119], name: ['制导遥测', 'Guidance'], details: [
      ['图层 / G', 'Layers / G'], ['姿态、制导与飞行读数', 'Attitude & flight readouts'],
    ] },
    { box: [562, 230, 218, 91], name: ['工程观测', 'Engineering'], details: [
      ['动力 · 制导', 'Propulsion · Guidance'], ['图表 · 运行设置', 'Charts · Settings'],
    ] },
    { box: [20, 332, 760, 59], name: ['底栏控制', 'Bottom Controls'], details: [
      [`播控   /   居中倍速   /   ${cameras(0, 2)[0]} · 飞行控制开关`,
        `Playback   /   Speed   /   ${cameras(0, 2)[1]} · Flight controls toggle`],
    ] },
    { box: [20, 402, 760, 33], hot: true, name: ['转播带与任务事件弧', 'Flight Instruments & Event Arc'], details: [
      ['点击已飞位置回退', 'Click a flown point to rewind'],
    ] },
  ]
  svgNode(svg, 'path', { class: 'ui-doc-hud__scene', d: 'M28 311C223 286 484 287 776 315 M303 315Q341 282 405 279 T539 240 M384 285v-31l7-12 7 12v30 M380 282h22' })
  svgNode(svg, 'path', { class: 'ui-doc-hud__arc', d: 'M610 424Q680 407 751 422m-104-5h1m35-3h1m36 3h1' })
  const key = el('ol', 'ui-doc-hud__key')
  for (const [i, { box: [x, y, width, height], name, details, hot }] of regions.entries()) {
    const group = svgNode(svg, 'g', { class: hot ? 'ui-doc-hud__region ui-doc-hud__region--hot' : 'ui-doc-hud__region' })
    svgNode(group, 'rect', { x, y, width, height, rx: 6 })
    svgNode(group, 'text', { x: x + 13, y: y + 22, class: 'ui-doc-hud__index' }, String(i + 1))
    svgNode(group, 'text', { x: x + 36, y: y + 22, class: 'ui-doc-hud__label' }, name)
    details.forEach((copy, line) => svgNode(group, 'text', {
      x: x + (i === regions.length - 1 ? 340 : 13),
      y: y + (i === regions.length - 1 ? 22 : 44 + line * 19), class: 'ui-doc-hud__detail',
    }, copy))
    const item = el('li')
    item.append(el('strong', undefined, name))
    for (const detail of details) {
      const text = el('span', undefined, detail)
      text.className = 'ui-doc-hud__key-detail'
      item.append(text)
    }
    key.append(item)
  }
  figure.append(key)
  return figure
}

export function createKeyboardLayoutDiagram() {
  const title: BilingualText = ['键盘键位示意图', 'Keyboard layout']
  const figure = el('figure', 'ui-doc-input ui-doc-input--keyboard')
  const svg = drawing(figure, 'ui-doc-input__drawing ui-doc-grid', '0 0 760 268', title)
  svgNode(svg, 'title', {}, title)

  const keycaps = new Map<string, { group: SVGGElement; title: SVGTitleElement }[]>()

  svgNode(svg, 'rect', { class: 'ui-doc-input__body', x: 10, y: 10, width: 740, height: 248, rx: 12 })
  svgNode(svg, 'path', { class: 'ui-doc-input__detail', d: 'M610 22v224 M22 60h579' })
  svgNode(svg, 'text', { class: 'ui-doc-input__label', x: 680, y: 87, 'text-anchor': 'middle' }, ['视角', 'View'])

  type Key = string | readonly [label: string, units: number]
  const rows: readonly (readonly Key[])[] = [
    [['Esc', 1.4], ['', 0.6], 'F1', 'F2', 'F3', 'F4', ['', 0.25],
      'F5', 'F6', 'F7', 'F8', ['', 0.25], 'F9', 'F10', 'F11', 'F12'],
    ['~', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '+', ['⌫', 2]],
    [['Tab', 1.5], ...'QWERTYUIOP', '[', ']', ['\\', 1.5]],
    [['Caps', 1.75], ...'ASDFGHJKL', ';', "'", ['Enter', 2.25]],
    [['Shift', 2.25], ...'ZXCVBNM', ',', '.', '?', ['Shift', 2.75]],
    [['Ctrl', 1.25], ['Win', 1.25], ['Alt', 1.25], ['Space', 6.25], ['Alt', 1.25], ['Win', 1.25], ['Menu', 1.25], ['Ctrl', 1.25]],
  ]

  function keycap(key: string, x: number, y: number, width: number, parent = svg as SVGElement) {
    const group = svgNode(parent, 'g', { class: 'ui-doc-input__key' })
    const title = svgNode(group, 'title', {})
    svgNode(group, 'rect', { x, y, width, height: 32, rx: 4 })
    svgNode(group, 'text', { x: x + width / 2, y: y + 16 }, key)
    return { group, title }
  }

  function addKeycap(key: string, x: number, y: number, width: number): void {
    const entries = keycaps.get(key) ?? []
    entries.push(keycap(key, x, y, width))
    keycaps.set(key, entries)
  }

  for (const [index, row] of rows.entries()) {
    const y = index === 0 ? 22 : 69 + (index - 1) * 38
    let x = 22
    for (const entry of row) {
      const [key, units] = typeof entry === 'string' ? [entry, 1] : entry
      if (key) addKeycap(key, x, y, 39 * units - 4)
      x += 39 * units
    }
  }
  addKeycap('Home', 654, 107, 52)
  addKeycap('↑', 662, 183, 35)
  for (const [index, key] of ['←', '↓', '→'].entries()) addKeycap(key, 623 + index * 39, 221, 35)

  const legend = el('ul', 'ui-doc-legend ui-doc-input__legend')
  legend.setAttribute('role', 'list')
  for (const [tone, copy] of Object.entries(SHORTCUT_GROUPS)) {
    const item = el('li', undefined, copy)
    item.dataset.tone = tone
    legend.append(item)
  }
  figure.append(legend)
  const extraKeys = svgNode(svg, 'g', {})
  const keyNames: Record<string, string> = {
    Meta: 'Win', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', CapsLock: 'Caps',
    ContextMenu: 'Menu', Backquote: '~', '`': '~', '=': '+', _: '-', '/': '?',
    '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
    '{': '[', '}': ']', ':': ';', '"': "'", '<': ',', '>': '.', '|': '\\',
  }

  function update(bindings: Keybindings['keyboard']): void {
    type Highlight = { tone: ShortcutTone; label: BilingualText }
    const highlights = new Map<string, Highlight[]>([
      ['Esc', [{ tone: 'violet', label: ['关闭弹层或退出整备', 'Dismiss an overlay or exit lobby setup'] }]],
      ['Shift', [{ tone: 'cyan', label: ['视角操作速度翻倍', 'Double view input speed'] }]],
    ])
    for (const action of KEYBOARD_ACTION_IDS) {
      const chord = bindings[action]
      if (!chord) continue
      const [modifiers, key] = chordParts(chord)
      const [, tone, [zh, en]] = KEYBOARD_ACTIONS[action]
      const label: BilingualText = [`${chord} · ${zh}`, `${chord} · ${en}`]
      for (const part of new Set([key, ...modifiers, ...(key === '?' ? ['Shift'] : [])])) {
        const cap = keyNames[part] ?? part.replace(/^(?:Key|Digit)([A-Z0-9])$/, '$1')
        const entries = highlights.get(cap) ?? []
        if (part === key) entries.unshift({ tone, label })
        else entries.push({ tone, label })
        highlights.set(cap, entries)
      }
    }

    function paint({ group, title }: ReturnType<typeof keycap>, entries: readonly Highlight[]): void {
      if (entries.length) group.dataset.tone = entries[0]!.tone
      else delete group.dataset.tone
      bindLocale(title, [entries.map(({ label }) => label[0]).join(' / '), entries.map(({ label }) => label[1]).join(' / ')])
    }

    for (const [key, nodes] of keycaps) for (const node of nodes) paint(node, highlights.get(key) ?? [])
    extraKeys.replaceChildren()
    const missing = [...highlights].filter(([key]) => !keycaps.has(key))
    for (const [index, [key, entries]] of missing.entries()) {
      paint(keycap(key, 22 + (index % 4) * 180, 263 + Math.floor(index / 4) * 38, 174, extraKeys), entries)
    }
    svg.setAttribute('viewBox', `0 0 760 ${268 + Math.ceil(missing.length / 4) * 38}`)
  }
  return { element: figure, update }
}

export function createXboxControllerDiagram() {
  const title: BilingualText = ['Xbox 手柄键位示意图', 'Xbox controller layout']
  const figure = el('figure', 'ui-doc-input')
  const svg = drawing(figure, 'ui-doc-input__drawing ui-doc-grid', '-64 0 856 397', title)
  svgNode(svg, 'title', {}, title)

  for (const transform of ['translate(0 0)', 'translate(708 0) scale(-1 1)']) {
    svgNode(svg, 'path', {
      class: 'ui-doc-input__control', 'data-tone': 'cyan', transform,
      d: 'M226 117l4-21q2-12 15-12h17q12 1 13 13l2 17z',
    })
  }
  svgNode(svg, 'path', {
    class: 'ui-doc-input__body',
    d: 'M228 120C243 108 269 106 295 114C326 121 382 121 413 114C440 106 465 108 480 120C501 139 516 182 526 221C541 278 530 321 504 325C477 329 454 295 437 279C426 270 419 267 399 267H309C289 267 282 270 271 279C254 295 231 329 204 325C177 321 167 278 182 221C192 182 207 139 228 120Z',
  })
  const controls = new Map<XboxButton, SVGElement>()
  for (const [button, transform] of [['LB', 'translate(0 0)'], ['RB', 'translate(708 0) scale(-1 1)']] as const) {
    const group = svgNode(svg, 'g', { 'data-button': button, transform })
    svgNode(group, 'path', { class: 'ui-doc-input__control', d: 'M220 135Q245 103 291 113L294 125Q253 118 227 146Z' })
    svgNode(svg, 'path', { class: 'ui-doc-input__detail', d: 'M228 155q-24 38-34 96c-7 39 0 58 14 60q15 3 47-32' })
    controls.set(button, group)
  }
  svgNode(svg, 'path', { class: 'ui-doc-input__detail', d: 'M318 132h21m30 0h21 M322 255h40' })
  svgNode(svg, 'circle', { class: 'ui-doc-input__control', cx: 354, cy: 135, r: 11 })
  svgNode(svg, 'path', { class: 'ui-doc-input__detail', d: 'M347 140q7-13 14 0m-14-10q4 0 7 5q4-5 7-5' })

  const faceButtons = [
    ['L3', 254, 173, 23, 'L3'], ['R3', 392, 239, 23, 'R3'], ['View', 331, 172, 11, '▣'], ['Menu', 366, 172, 11, '≡'],
    ['X', 425, 172, 12, 'X'], ['Y', 450, 146, 12, 'Y'], ['B', 475, 172, 12, 'B'], ['A', 450, 198, 12, 'A'],
  ] as const
  for (const [button, x, y, r, label] of faceButtons) {
    const group = svgNode(svg, 'g', { 'data-button': button })
    svgNode(group, 'circle', { class: 'ui-doc-input__control', cx: x, cy: y, r })
    if (button === 'L3' || button === 'R3') svgNode(group, 'circle', { class: 'ui-doc-input__control', cx: x, cy: y, r: r - 5 })
    svgNode(group, 'text', { class: 'ui-doc-input__button', x, y }, label)
    controls.set(button, group)
  }
  svgNode(svg, 'path', {
    class: 'ui-doc-input__control', d: 'M298 207h18v18h18v18h-18v18h-18v-18h-18v-18h18Z',
  })
  for (const [button, x, y, label] of [
    ['Left', 289, 234, '←'], ['Right', 325, 234, '→'], ['Up', 307, 216, '↑'], ['Down', 307, 252, '↓'],
  ] as const) {
    const group = svgNode(svg, 'g', { 'data-button': button })
    svgNode(group, 'rect', { class: 'ui-doc-input__control', x: x - 9, y: y - 9, width: 18, height: 18, rx: 2 })
    svgNode(group, 'text', { class: 'ui-doc-input__button', x, y }, label)
    controls.set(button, group)
  }

  for (const [name, x, lead, copy] of [
    ['LT', 128, 'M128 57v13l107 17', ['拉远', 'Zoom out']],
    ['RT', 580, 'M580 57v13l-107 17', ['拉近', 'Zoom in']],
  ] as const) {
    const group = svgNode(svg, 'g', { 'data-tone': 'cyan' })
    svgNode(group, 'path', { class: 'ui-doc-input__lead', d: lead })
    svgNode(group, 'text', { class: 'ui-doc-input__label', x, y: 27, 'text-anchor': 'middle' }, name)
    svgNode(group, 'text', { class: 'ui-doc-input__copy', x, y: 48, 'text-anchor': 'middle' }, copy)
  }
  const callouts: readonly [XboxButton, Point, string, ('middle' | 'end')?][] = [
    ['LB', [270, 39], 'M270 51v21l17 13v30', 'middle'],
    ['RB', [438, 39], 'M438 51v21l-17 13v30', 'middle'],
    ['View', [185, 91], 'M194 87h96l41 41v33', 'end'],
    ['L3', [168, 149], 'M179 146h27l27 16', 'end'],
    ['Up', [168, 195], 'M179 191h104l15 17', 'end'],
    ['Left', [161, 229], 'M172 225h92l16 9', 'end'],
    ['Right', [161, 264], 'M172 260h140l13-17', 'end'],
    ['Down', [175, 298], 'M186 294h99l22-33', 'end'],
    ['Y', [546, 136], 'M537 131h-62l-15 10'],
    ['B', [546, 166], 'M537 161h-39l-11 11'],
    ['A', [546, 213], 'M537 208h-63l-12-10'],
    ['X', [546, 260], 'M537 255h-93l-19-22v-49'],
    ['R3', [546, 298], 'M537 293h-82l-45-39'],
    ['Menu', [366, 366], 'M366 346V183', 'middle'],
  ]
  const annotations = callouts.map(([button, [x, y], lead, anchor = 'start']) => {
    const group = svgNode(svg, 'g', { 'data-callout': button })
    svgNode(group, 'path', { class: 'ui-doc-input__lead', d: lead })
    const label = svgNode(group, 'text', { class: 'ui-doc-input__label ui-doc-input__binding-label', x, y, 'text-anchor': anchor })
    return { button, group, label }
  })
  const shortLabels = {
    dismissOrBack: ['关闭 / 返回', 'Close / back'],
    resetFlight: ['重置飞行', 'Reset flight'],
    toggleHelp: ['操作指南', 'Guide'],
    toggleDecisionLog: ['决策日志', 'Decision Log'],
  } as const

  function update(bindings: Keybindings['xbox']): void {
    for (const { button, group, label } of annotations) {
      const action = bindings[button]
      const [tone, fullLabel] = XBOX_ACTIONS[action]
      const [zh, en] = shortLabels[action as keyof typeof shortLabels] ?? fullLabel
      const name = XBOX_BUTTONS[button][1]
      const control = controls.get(button)!
      for (const node of [group, control]) {
        if (tone) node.dataset.tone = tone
        else delete node.dataset.tone
        node.classList.toggle('ui-doc-input__unbound', tone === null)
      }
      bindLocale(label, typeof name === 'string' ? [`${name} · ${zh}`, `${name} · ${en}`]
        : [`${name[0]} · ${zh}`, `${name[1]} · ${en}`])
    }
  }
  return { element: figure, update }
}
