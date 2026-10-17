/**
 * 发动机工作示意图：01 图表 Tab 里的静态可视化，用点位矩阵 + 汇总/分台
 * 节流条直观呈现"当前哪几台机在点火、节流打到多少"。
 *
 * 点位矩阵与点亮规则直接复用 panels.ts 里 02 参数 Tab 发动机面板已有的
 * createEngineMatrix() / engineLightIndicesFor()——两处画的是同一份
 * ActuatorState 快照，没有理由存在第二份点亮逻辑。
 *
 * update() 每帧调用，只改 style.width / textContent / classList，DOM
 * 结构在构造时一次性建好，不重建节点（与 gauges.ts、panels.ts 的既有
 * 约定一致，见 drawer.ts 里 Tab 内容靠 CSS 显隐而非重挂载的注释）。
 */

import type { ActuatorState } from '@/types'
import { RCS_DEADBAND_FRACTION } from '@/control/allocation'
import { rcsMaxTorquePerAxis, type VehicleSpec } from '@/vehicle/spec'
import { createEngineMatrixSlot, engineCountText, engineLightIndicesFor, formatNumber } from './panels'
import './engineDiagram.css'

const PLACEHOLDER = '—'

/**
 * RCS 三轴的展示顺序与标签。
 *
 * 分量语义由 types.ts 的 VehicleState.w 锁定并全项目通用：
 * x = 滚转、y = 俯仰、z = 偏航。力矩类 Vec3（含 ActuatorState.rcsTorque）同此约定。
 */
const RCS_AXES: ReadonlyArray<{ key: 'x' | 'y' | 'z'; label: string }> = [
  { key: 'x', label: '滚转' },
  { key: 'y', label: '俯仰' },
  { key: 'z', label: '偏航' },
]

export interface EngineDiagramPanel {
  element: HTMLElement
  update(actuator: ActuatorState, spec: VehicleSpec): void
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

interface BarRefs {
  fill: HTMLElement
  value: HTMLElement
}

/** 一行"标签 + 进度条 + 百分比"，汇总行与各台节流行共用同一结构。 */
function throttleBar(parent: HTMLElement, label: string, summary = false): BarRefs {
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
function torqueAxis(parent: HTMLElement, label: string): BarRefs {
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

export function createEngineDiagramPanel(): EngineDiagramPanel {
  const element = el('section', 'ui-panel')
  element.appendChild(el('h2', 'ui-panel__title', '▸ 发动机工作'))
  const body = el('div', 'ui-panel__body')
  element.appendChild(body)

  const matrix = createEngineMatrixSlot(body)

  const legend = el('div', 'ui-enginediagram__legend')
  legend.appendChild(el('span', undefined, '● 点火中'))
  legend.appendChild(el('span', undefined, '○ 关闭'))
  body.appendChild(legend)

  const countText = el('div', 'ui-enginediagram__count', PLACEHOLDER)
  body.appendChild(countText)

  const totalBar = throttleBar(body, '节流', true)

  // 各台节流折叠区：默认折叠，原生 <details>/<summary> 自带键盘操作
  // （聚焦后 Enter/Space 即可展开），不用再手写一套按钮 + hidden 的逻辑。
  const details = document.createElement('details')
  details.className = 'ui-enginediagram__details'
  const summary = document.createElement('summary')
  // 文案必须点明"统一节流"：control/allocation.ts 的推力模型是
  // thrust = engineCount × thrustSeaLevel × throttle × thrustScale，
  // 只有一条全局节流通道，ActuatorState 也不携带逐台节流值。这里如果
  // 不说明，界面看起来像是真的测得了 9 条独立节流曲线，会误导判读。
  const SUMMARY_TEXT = '各台节流（当前为统一节流，点火台同值）'
  summary.textContent = `▸ ${SUMMARY_TEXT}`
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
    summary.textContent = `${details.open ? '▾' : '▸'} ${SUMMARY_TEXT}`
  })

  const list = el('div', 'ui-enginediagram__list')
  details.appendChild(list)
  body.appendChild(details)

  // 各台节流条按箭型的总台数建，换箭型时重建
  let engineBars: BarRefs[] = []
  let barsFor: VehicleSpec['id'] | null = null
  function rebuildEngineBars(spec: VehicleSpec): void {
    list.replaceChildren()
    engineBars = []
    const count = spec.engineLayout.reduce((total, ring) => total + ring.count, 0)
    for (let i = 1; i <= count; i++) {
      const kind = spec.id === 'STARSHIP' ? (i <= 3 ? ' 海平面' : ' 真空') : ''
      engineBars.push(throttleBar(list, `M${i}${kind}`))
    }
    barsFor = spec.id
  }

  // ---- RCS 姿控：状态灯 + 三轴力矩双向条 ----
  const rcsSection = el('div', 'ui-enginediagram__rcs')
  const rcsHeader = el('div', 'ui-enginediagram__rcs-header')
  rcsHeader.appendChild(el('span', 'ui-enginediagram__rcs-title', 'RCS 姿控 · kN·m'))
  const rcsStatus = el('span', 'ui-enginediagram__rcs-status')
  rcsHeader.appendChild(rcsStatus)
  rcsSection.appendChild(rcsHeader)

  const rcsAxes = RCS_AXES.map((axis) => ({ key: axis.key, refs: torqueAxis(rcsSection, axis.label) }))
  body.appendChild(rcsSection)

  function update(actuator: ActuatorState, spec: VehicleSpec): void {
    matrix.update(actuator, spec)
    if (barsFor !== spec.id) rebuildEngineBars(spec)
    const lit = new Set(engineLightIndicesFor(actuator.enginesFiring, spec))

    countText.textContent = engineCountText(actuator.enginesFiring, spec)

    const throttlePct = Number.isFinite(actuator.throttleActual) ? actuator.throttleActual * 100 : NaN
    setThrottleBar(totalBar, throttlePct)

    // 每台的节流只能按"是否在点亮集合里"二值取值：点亮 → 全局节流实际值；
    // 未点亮 → 0。不存在逐台独立节流，编不出"每台不同"的数值。
    engineBars.forEach((bar, i) => {
      setThrottleBar(bar, lit.has(i) ? throttlePct : 0)
    })

    rcsStatus.textContent = actuator.rcsFiring ? '● 喷气中' : '○ 关闭'
    rcsStatus.classList.toggle('ui-enginediagram__rcs-status--on', actuator.rcsFiring)
    for (const axis of rcsAxes) {
      setTorqueAxis(axis.refs, actuator.rcsTorque[axis.key], rcsMaxTorquePerAxis(spec))
    }
  }

  return { element, update }
}
