import type { ActuatorState, VehicleState } from '@/types'
import { bi, type BilingualText } from '@/i18n'
import { RCS_DEADBAND_FRACTION } from '@/control/allocation'
import { G0 } from '@/core/constants'
import { clamp } from '@/core/math'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import { rcsMaxTorquePerAxis, type VehicleSpec } from '@/vehicle/spec'
import { el, formatDegrees, formatNumber, section } from './panels'
import { boosterLabelsFor } from './boosterBar'
import { bindLocale, refreshLocalized } from './localizedDom'
import { createHeavyEngineBank } from './flightInstruments'
import type { UiSnapshot } from './index'
import './engineDiagram.css'

const PLACEHOLDER = '—'

/**
 * RCS 三轴的展示顺序与标签。
 *
 * 分量语义由 types.ts 的 VehicleState.w 锁定并全项目通用：
 * x = 滚转、y = 俯仰、z = 偏航。力矩类 Vec3（含 ActuatorState.rcsTorque）同此约定。
 */
const RCS_AXES: ReadonlyArray<{ key: 'x' | 'y' | 'z'; label: BilingualText }> = [
  { key: 'x', label: ['滚转', 'Roll'] },
  { key: 'y', label: ['俯仰', 'Pitch'] },
  { key: 'z', label: ['偏航', 'Yaw'] },
]

interface EngineReadings {
  thrustN: number
  massKg: number
  fuel: Readonly<Pick<VehicleState, 'mProp' | 'mRcs'>>
  initialFuel: Readonly<Pick<VehicleState, 'mProp' | 'mRcs'>>
}

interface BarRefs {
  fill: HTMLElement
  value: HTMLElement
}

/** 一行"标签 + 进度条 + 百分比"，汇总行与各台节流行共用同一结构。 */
function throttleBar(parent: HTMLElement, label: string | BilingualText, summary = false): BarRefs {
  const row = el('div', summary ? 'ui-enginediagram__bar ui-enginediagram__bar--summary' : 'ui-enginediagram__bar')
  row.appendChild(el('span', 'ui-enginediagram__bar-label', label))
  const track = el('div', 'ui-enginediagram__bar-track')
  const fill = el('div', 'ui-enginediagram__bar-fill')
  track.appendChild(fill)
  row.appendChild(track)
  const value = el('span', 'ui-enginediagram__bar-value', PLACEHOLDER)
  row.appendChild(value)
  parent.appendChild(row)
  return { fill, value }
}

/** 写入一条节流条：NaN 一律退化为 0 宽度而不是把 "NaN%" 塞进 style。 */
function setThrottleBar(bar: BarRefs, pct: number): void {
  const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0
  bar.fill.style.width = `${clamped}%`
  bar.value.textContent = Number.isFinite(pct) ? `${formatNumber(pct, 0)}%` : PLACEHOLDER
}

/**
 * 一行双向力矩条：轨道中点是零，向左为负、向右为正。
 *
 * 用双向条而不是"喷气中/关闭"一个布尔，是因为 rcsTorque 带方向和大小——
 * 翻转机动与滑行段里 RCS 是唯一的姿控手段，"往哪一边推、推多少"正是要看的东西。
 */
function torqueAxis(parent: HTMLElement, label: BilingualText): BarRefs {
  const row = el('div', 'ui-enginediagram__axis')
  row.appendChild(el('span', 'ui-enginediagram__axis-label', label))

  const track = el('div', 'ui-enginediagram__axis-track')
  // 死区带：落在这一段里的指令 allocation.ts 直接判零、根本不点火。画出来，
  // "指令不为零而这一轴纹丝不动"才读得懂是设计如此而不是卡死。
  // 死区是 ±FRACTION×量程，轨道半宽对应 50%，故左右各占 FRACTION×50%。
  const deadband = el('div', 'ui-enginediagram__axis-deadband')
  deadband.style.left = `${50 - RCS_DEADBAND_FRACTION * 50}%`
  deadband.style.width = `${RCS_DEADBAND_FRACTION * 100}%`
  track.appendChild(deadband)

  const fill = el('div', 'ui-enginediagram__axis-fill')
  track.appendChild(fill)
  row.appendChild(track)

  const value = el('span', 'ui-enginediagram__axis-value', PLACEHOLDER)
  row.appendChild(value)
  parent.appendChild(row)
  return { fill, value }
}

/** 写入一条力矩条。零与 NaN 都收敛到"空条 + 占位符"：这一轴没在喷气。 */
function setTorqueAxis(axis: BarRefs, torque: number, maxTorque: number): void {
  if (!Number.isFinite(torque) || torque === 0) {
    axis.fill.style.left = '50%'
    axis.fill.style.width = '0%'
    axis.value.textContent = PLACEHOLDER
    return
  }
  const ratio = Math.max(-1, Math.min(1, torque / maxTorque))
  const halfWidth = Math.abs(ratio) * 50
  axis.fill.style.left = `${ratio >= 0 ? 50 : 50 - halfWidth}%`
  axis.fill.style.width = `${halfWidth}%`

  const kNm = torque / 1000
  axis.value.textContent = `${kNm > 0 ? '+' : ''}${formatNumber(kNm, 1)}`
}

function fuelLevel(parent: HTMLElement, kind: 'main' | 'rcs', label: BilingualText, unit: string, divisor: number) {
  const level = el('div', 'ui-enginediagram__fuel')
  level.dataset.fuel = kind
  const header = el('div', 'ui-enginediagram__fuel-header')
  const value = el('span', 'ui-enginediagram__fuel-value', PLACEHOLDER)
  const percent = el('span', 'ui-enginediagram__fuel-percent', PLACEHOLDER)
  header.append(el('span', undefined, label), value, percent)
  const track = el('div', 'ui-enginediagram__fuel-track')
  const fill = el('div', 'ui-enginediagram__fuel-fill')
  track.append(fill)
  level.append(header, track)
  parent.append(level)
  return (mass: number, initial: number) => {
    const remaining = initial > 0 ? clamp(mass / initial, 0, 1) : NaN
    const available = Number.isFinite(remaining)
    value.textContent = Number.isFinite(mass) ? `${formatNumber(mass / divisor, divisor === 1 ? 1 : 2)} ${unit}` : PLACEHOLDER
    percent.textContent = available ? `${formatNumber(remaining * 100, 1)}%` : PLACEHOLDER
    fill.style.width = `${available ? remaining * 100 : 0}%`
    level.toggleAttribute('data-low', available && remaining <= 0.15)
  }
}

export function createEngineDiagramPanel() {
  const { element: engine, heading, body } = section(['发动机工况', 'Propulsion'])
  const element = el('div', 'ui-enginediagram')
  element.append(engine)

  const header = el('div', 'ui-enginediagram__header')
  const countText = el('div', 'ui-enginediagram__count', PLACEHOLDER)
  header.append(heading, countText)
  engine.prepend(header)

  const matrix = el('div', 'ui-engine-matrix')
  matrix.setAttribute('aria-hidden', 'true')
  body.append(matrix)
  let heavyBank: ReturnType<typeof createHeavyEngineBank> | undefined

  const legend = el('div', 'ui-enginediagram__legend')
  const engineType = el('span', 'ui-enginediagram__type')
  const sequence = el('span', 'ui-enginediagram__sequence')
  legend.append(engineType, el('span', undefined, ['● 点火', '● Firing']), el('span', undefined, ['○ 关闭', '○ Off']), sequence)
  body.append(legend)
  const focusedCore = el('div', 'ui-heavy-engine-focus')

  const stats = el('div', 'ui-enginediagram__stats')
  const thrust = el('strong', 'ui-enginediagram__stat-value')
  const thrustValue = el('span', undefined, PLACEHOLDER)
  const thrustUnit = el('span', 'ui-enginediagram__stat-unit')
  thrust.append(thrustValue, thrustUnit)
  const twr = el('strong', 'ui-enginediagram__stat-value', PLACEHOLDER)
  for (const [label, value] of [[['总推力', 'Total Thrust'], thrust], [['推重比 TWR', 'TWR'], twr]] as const) {
    const stat = el('div', 'ui-enginediagram__stat')
    stat.append(el('span', undefined, label), value)
    stats.append(stat)
  }
  body.append(stats)

  const totalBar = throttleBar(body, ['总节流', 'Throttle'], true)
  const gimbal = el('div', 'ui-enginediagram__gimbal')
  const gimbalLabel = el('span')
  const gimbalValue = el('span', 'ui-enginediagram__gimbal-value')
  gimbal.append(gimbalLabel, gimbalValue)
  body.append(gimbal)

  // 各台节流折叠区：默认折叠，原生 <details>/<summary> 自带键盘操作
  // （聚焦后 Enter/Space 即可展开），不用再手写一套按钮 + hidden 的逻辑。
  const details = document.createElement('details')
  details.className = 'ui-enginediagram__details'
  const summary = document.createElement('summary')
  // 文案必须点明"统一节流"：control/allocation.ts 的推力模型是
  // thrust = engineCount × thrustSeaLevel × throttle × thrustScale，
  // 只有一条全局节流通道，ActuatorState 也不携带逐台节流值。这里如果
  // 不说明，界面看起来像是真的测得了 9 条独立节流曲线，会误导判读。
  const SUMMARY_TEXT = ['各台节流（统一节流）', 'Per-engine Throttle (Shared Setting)'] as const
  bindLocale(summary, [`▸ ${SUMMARY_TEXT[0]}`, `▸ ${SUMMARY_TEXT[1]}`])
  summary.setAttribute('aria-expanded', 'false')
  details.appendChild(summary)
  // 不用原生默认动作直接驱动：<details> 的 toggle 事件按 HTML 规范是异步排队
  // 触发的（点击后 open 属性已同步翻转，但 toggle 事件要等一个任务之后才
  // 派发），aria-expanded 若挂在 toggle 监听上会有一帧滞后，读屏器与同步
  // 断言都会读到旧值。这里改为自己接管 click 的默认动作——preventDefault
  // 后手动翻转 open 与 aria-expanded，两者保证同一时刻一起变化。原生
  // <summary> 的键盘可达性（Enter/Space 触发 click）与此无关，照样保留。
  summary.addEventListener('click', (event) => {
    event.preventDefault()
    details.open = !details.open
    summary.setAttribute('aria-expanded', String(details.open))
    // 三角要跟着翻：默认的展开标记已被 CSS 关掉（见 engineDiagram.css），
    // 前缀字符是这里唯一的展开态视觉反馈，不翻的话展开与折叠长得一模一样。
    const prefix = details.open ? '▾' : '▸'
    bindLocale(summary, [`${prefix} ${SUMMARY_TEXT[0]}`, `${prefix} ${SUMMARY_TEXT[1]}`])
  })

  const list = el('div', 'ui-enginediagram__list')
  details.appendChild(list)
  body.appendChild(details)

  let engineLights: HTMLElement[] = []
  let engineBars: BarRefs[] = []
  let layoutFor: VehicleSpec['id'] | undefined
  function rebuildLayout(spec: VehicleSpec): void {
    element.dataset.propellant = spec.propellant.toLowerCase()
    matrix.replaceChildren()
    matrix.dataset.vehicle = spec.id
    list.replaceChildren()
    engineLights = []
    engineBars = []
    for (const ring of spec.engineLayout) {
      const radius = 38 * ring.radius
      if (radius > 0) {
        const guide = el('span', 'ui-engine-ring')
        guide.style.width = `${radius * 2}%`
        matrix.append(guide)
      }
      for (let i = 0; i < ring.count; i++) {
        const index = engineLights.length
        const angle = (i / ring.count) * Math.PI * 2 - Math.PI / 2 + (ring.angleOffset ?? 0)
        const movable = spec.engine.gimballedNozzles?.includes(index) ?? index < spec.engine.gimballedCount
        const nozzle = spec.engineNozzles?.[index]
        const light = el('span', 'ui-engine-light', nozzle?.code)
        if (nozzle) light.dataset.engineCode = nozzle.code
        light.classList.toggle('ui-engine-light--center', ring.radius === 0)
        light.classList.toggle('ui-engine-light--small', spec.id === 'SUPER_HEAVY')
        light.classList.toggle('ui-engine-light--gimballed', movable)
        light.style.left = `${50 + radius * Math.cos(angle)}%`
        light.style.top = `${50 + radius * Math.sin(angle)}%`
        const igniteDelay = index === 0 ? 0 : 25 + Math.round(125 * i / Math.max(1, ring.count - 1))
        light.style.setProperty('--ignite-delay', `${igniteDelay}ms`)
        matrix.append(light)
        engineLights.push(light)
        const label = nozzle ? `${index + 1} · ${nozzle.model}` : `M${index + 1}`
        const role = nozzle?.role ?? ring.label
        engineBars.push(throttleBar(list, role ? [`${label} ${role[0]}`, `${label} ${role[1]}`] : label))
      }
    }
    bindLocale(engineType, spec.engineDisplay.name)
    sequence.textContent = spec.engineDisplay.sequence ?? ''
    sequence.hidden = !spec.engineDisplay.sequence
    const [tvcZh, tvcEn] = spec.engineDisplay.tvc
    const groups = spec.engineCounts.join(' / ')
    bindLocale(gimbalLabel, spec.id === 'zhuque3' || spec.id === 'NEW_GLENN'
      ? [`${tvcZh} · ${groups} 编组`, `${tvcEn} · ${groups} firing groups`] : spec.engineDisplay.tvc)
    layoutFor = spec.id
  }
  rebuildLayout(FALCON9_SPEC)

  const fuel = section(['推进剂余量', 'Propellant'])
  element.append(fuel.element)
  const mainFuel = fuelLevel(fuel.body, 'main', ['主推进剂 · LOX / 燃料', 'Main Propellant · LOX / Fuel'], 't', 1000)
  const rcsFuel = fuelLevel(fuel.body, 'rcs', ['RCS 冷气', 'RCS Cold Gas'], 'kg', 1)
  const rcsSection = el('div', 'ui-enginediagram__rcs')
  const rcsHeader = el('div', 'ui-enginediagram__rcs-header')
  rcsHeader.appendChild(el('span', 'ui-enginediagram__rcs-title', ['RCS 姿控 · kN·m', 'RCS Torque · kN·m']))
  const rcsStatus = el('span', 'ui-enginediagram__rcs-status')
  rcsHeader.appendChild(rcsStatus)
  rcsSection.appendChild(rcsHeader)

  const rcsAxes = RCS_AXES.map((axis) => ({ key: axis.key, refs: torqueAxis(rcsSection, axis.label) }))
  fuel.body.appendChild(rcsSection)

  function update(actuator: ActuatorState, spec: VehicleSpec, readings?: EngineReadings, multiBooster?: UiSnapshot['multiBooster']): void {
    const multi = spec.id === 'FALCON_HEAVY' ? multiBooster : undefined
    const focus = multi?.focusTarget === 'twin' ? 'sideLeft' : multi?.focusTarget
    const focusedEngine = focus && multi ? multi.boosters[focus] : actuator
    if (multi) spec = FALCON9_SPEC
    if (layoutFor !== spec.id) rebuildLayout(spec)
    const propellant = spec.propellant.toLowerCase()
    if (element.dataset.propellant !== propellant) element.dataset.propellant = propellant
    const firingNozzles = spec.firingNozzles(Math.min(focusedEngine.enginesFiring, spec.engine.count))
    let firing = firingNozzles.length
    let displayed = engineLights.length
    if (multi && focus) {
      heavyBank ??= createHeavyEngineBank()
      if (matrix.parentNode) {
        refreshLocalized(heavyBank.element)
        matrix.replaceWith(heavyBank.element)
      }
      firing = heavyBank.update(multi.boosters)
      displayed = 27
      const coreLabel = boosterLabelsFor(multi)[focus]
      const coreKey = `${focus}:${coreLabel[0]}`
      if (focusedCore.dataset.booster !== coreKey) {
        bindLocale(focusedCore, coreLabel)
        focusedCore.dataset.booster = coreKey
      }
      if (!focusedCore.parentNode) {
        refreshLocalized(focusedCore)
        legend.after(focusedCore)
      }
    } else if (heavyBank?.element.parentNode) {
      heavyBank.element.replaceWith(matrix)
      focusedCore.remove()
    }
    const activeGroup = spec.engineDisplay.activeGroup
    countText.textContent = activeGroup
      ? bi(`点火 ${firing} / ${displayed} 台（可用${activeGroup[0]} ${spec.engine.count} 台）`,
        `Firing ${firing} / ${displayed} engines (${spec.engine.count} ${activeGroup[1]} available)`)
      : bi(`点火 ${firing} / ${displayed} 台`, `Firing ${firing} / ${displayed} engines`)
    const throttlePct = focusedEngine.throttleActual * 100
    setThrottleBar(totalBar, throttlePct)
    matrix.style.setProperty('--engine-throttle', String(Number.isFinite(throttlePct) ? clamp(focusedEngine.throttleActual, 0, 1) : 0))
    const { gimbalPitch, gimbalYaw } = actuator
    const limit = spec.engine.gimbalMax
    matrix.style.setProperty('--tvc-pitch', `${Number.isFinite(gimbalPitch) ? -3 * clamp(gimbalPitch / limit, -1, 1) : 0}px`)
    matrix.style.setProperty('--tvc-yaw', `${Number.isFinite(gimbalYaw) ? 3 * clamp(gimbalYaw / limit, -1, 1) : 0}px`)
    gimbalValue.textContent = `${bi('俯仰', 'Pitch')} ${formatDegrees(gimbalPitch, 2)}° · ${bi('偏航', 'Yaw')} ${formatDegrees(gimbalYaw, 2)}°`

    engineLights.forEach((light, index) => {
      const lit = firingNozzles.includes(index)
      light.classList.toggle('ui-engine-light--on', lit)
      setThrottleBar(engineBars[index], lit ? throttlePct : 0)
    })

    if (readings) {
      const { thrustN, massKg, fuel: current, initialFuel } = readings
      thrustValue.textContent = formatNumber(thrustN / 1000, 1)
      thrustUnit.textContent = Number.isFinite(thrustN) ? ' kN' : ''
      twr.textContent = formatNumber(thrustN / (massKg * G0), 2)
      mainFuel(current.mProp, initialFuel.mProp)
      rcsFuel(current.mRcs, initialFuel.mRcs)
    }
    rcsStatus.textContent = actuator.rcsFiring ? bi('● 喷气中', '● Firing') : bi('○ 关闭', '○ Off')
    rcsStatus.classList.toggle('ui-enginediagram__rcs-status--on', actuator.rcsFiring)
    for (const axis of rcsAxes) {
      setTorqueAxis(axis.refs, actuator.rcsTorque[axis.key], rcsMaxTorquePerAxis(spec))
    }
  }

  return { element, update }
}
