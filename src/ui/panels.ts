/**
 * 遥测 / 姿态 / 发动机三大面板，以及顶部状态条。
 *
 * 每个面板只在创建时构建一次 DOM，update() 只改 textContent / className /
 * style，不重建节点——update() 在 60 fps 下被逐帧调用，重建 DOM 代价太高。
 */

import type {
  ActuatorState,
  DerivedState,
  FlightOutcome,
  Phase,
  RecoveryMode,
  TouchdownVerdict,
  VehicleState,
} from '@/types'
import type { StopReason } from '@/sim/simulation'
import { RAD } from '@/core/math'

const PLACEHOLDER = '—'

/** 数值格式化：NaN / Infinity 一律显示占位符，不显示 "NaN" / "Infinity"。 */
export function formatNumber(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return PLACEHOLDER
  return value.toFixed(digits)
}

/** 弧度转角度显示，同样处理 NaN / Infinity。 */
export function formatDegrees(valueRad: number, digits = 1): string {
  if (!Number.isFinite(valueRad)) return PLACEHOLDER
  return (valueRad * RAD).toFixed(digits)
}

/** 阶段中文名，供状态条、决策日志、图表共用。 */
export const PHASE_LABELS: Record<Phase, string> = {
  PRELAUNCH: '待发射',
  LIFTOFF: '起飞',
  PITCH_KICK: '程序转弯',
  GRAVITY_TURN: '重力转弯',
  MECO: '主发动机关机',
  SEPARATION: '级间分离',
  FLIP: '翻转机动',
  BOOSTBACK: '返场点火',
  COAST: '自由滑行',
  ENTRY_BURN: '再入点火',
  AERO_DESCENT: '气动下降',
  LANDING_BURN: '着陆点火',
  LEG_DEPLOY: '着陆腿展开',
  TOUCHDOWN: '触地',
  FAILED: '失败',
}

/** 阶段配色，供决策日志着色、图表阶段分界线共用。深色主题下需保证可读对比度。 */
export const PHASE_COLORS: Record<Phase, string> = {
  PRELAUNCH: '#6b7684',
  LIFTOFF: '#4f9dff',
  PITCH_KICK: '#4f9dff',
  GRAVITY_TURN: '#3ad6d0',
  MECO: '#e8c34a',
  SEPARATION: '#e8c34a',
  FLIP: '#f0954a',
  BOOSTBACK: '#f0954a',
  COAST: '#8f8fe0',
  ENTRY_BURN: '#f0954a',
  AERO_DESCENT: '#5ad86b',
  LANDING_BURN: '#5ad86b',
  LEG_DEPLOY: '#5ad86b',
  TOUCHDOWN: '#5ad86b',
  FAILED: '#ff5c5c',
}

const VERDICT_LABELS: Record<TouchdownVerdict, string> = {
  SUCCESS: '成功着陆',
  HARD_LANDING: '硬着陆',
  CRASH: '坠毁',
  MISSED_TARGET: '偏离目标',
  TIPPED_OVER: '倾覆',
  OUT_OF_FUEL: '推进剂耗尽',
}

const RECOVERY_LABELS: Record<RecoveryMode, string> = {
  RTLS: '返场着陆 (RTLS)',
  ASDS: '海上驳船 (ASDS)',
}

const STOP_REASON_LABELS: Record<Exclude<StopReason, null>, string> = {
  TOUCHDOWN: '已触地',
  FAILED: '任务失败',
  NUMERICAL: '数值发散',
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

/** 构建一行 "标签 / 值 / 单位" 结构，返回可复用的值节点引用，避免逐帧重建。 */
function valueRow(parent: HTMLElement, label: string, unit = ''): HTMLElement {
  const line = el('div', 'ui-row')
  line.appendChild(el('span', 'ui-row__label', label))
  const value = el('span', 'ui-row__value', PLACEHOLDER)
  line.appendChild(value)
  if (unit) line.appendChild(el('span', 'ui-row__unit', unit))
  parent.appendChild(line)
  return value
}

function section(title: string): { element: HTMLElement; body: HTMLElement } {
  const element = el('section', 'ui-panel')
  element.appendChild(el('h2', 'ui-panel__title', `▸ ${title}`))
  const body = el('div', 'ui-panel__body')
  element.appendChild(body)
  return { element, body }
}

// ============================================================
// 遥测面板
// ============================================================

export interface TelemetryPanel {
  element: HTMLElement
  update(state: VehicleState, derived: DerivedState): void
}

export function createTelemetryPanel(): TelemetryPanel {
  const { element, body } = section('遥测')

  const t = valueRow(body, 'T+', 's')
  const altitude = valueRow(body, '高度', 'm')
  const speed = valueRow(body, '惯性速度', 'm/s')
  const groundSpeed = valueRow(body, '对地速度', 'm/s')
  const verticalSpeed = valueRow(body, '垂直速度', 'm/s')
  const mach = valueRow(body, '马赫数')
  const dynamicPressure = valueRow(body, '动压 q̄', 'kPa')
  const axialAccel = valueRow(body, '轴向过载', 'g')
  const mass = valueRow(body, '质量', 'kg')
  const downrange = valueRow(body, '航程', 'm')

  function update(state: VehicleState, derived: DerivedState): void {
    t.textContent = formatNumber(state.t, 1)
    altitude.textContent = formatNumber(derived.altitude, 0)
    speed.textContent = formatNumber(derived.speed, 1)
    groundSpeed.textContent = formatNumber(derived.groundSpeed, 1)
    verticalSpeed.textContent = formatNumber(derived.verticalSpeed, 1)
    mach.textContent = formatNumber(derived.mach, 2)
    dynamicPressure.textContent = formatNumber(derived.dynamicPressure / 1000, 2)
    axialAccel.textContent = formatNumber(derived.axialAccel, 2)
    mass.textContent = formatNumber(derived.mass, 0)
    downrange.textContent = formatNumber(derived.downrange, 0)
  }

  return { element, update }
}

// ============================================================
// 姿态面板
// ============================================================

export interface AttitudePanel {
  element: HTMLElement
  update(state: VehicleState, derived: DerivedState): void
}

export function createAttitudePanel(): AttitudePanel {
  const { element, body } = section('姿态')

  const pitch = valueRow(body, '俯仰', '°')
  const yaw = valueRow(body, '偏航', '°')
  const roll = valueRow(body, '滚转', '°')
  // 体轴约定（docs/03 第 2 节）：+X 沿箭体轴指向头部即滚转轴；
  // 按航空常规，Y/Z 为横向轴，分别对应俯仰角速度与偏航角速度。
  const wRoll = valueRow(body, '滚转角速度', '°/s')
  const wPitch = valueRow(body, '俯仰角速度', '°/s')
  const wYaw = valueRow(body, '偏航角速度', '°/s')
  const aoa = valueRow(body, '攻角', '°')

  function update(state: VehicleState, derived: DerivedState): void {
    pitch.textContent = formatDegrees(derived.pitch, 1)
    yaw.textContent = formatDegrees(derived.yaw, 1)
    roll.textContent = formatDegrees(derived.roll, 1)
    wRoll.textContent = formatDegrees(state.w.x, 1)
    wPitch.textContent = formatDegrees(state.w.y, 1)
    wYaw.textContent = formatDegrees(state.w.z, 1)
    aoa.textContent = formatDegrees(derived.aoa, 2)
  }

  return { element, update }
}

// ============================================================
// 发动机面板
// ============================================================

export interface EnginePanel {
  element: HTMLElement
  update(actuator: ActuatorState): void
}

/**
 * 9 台发动机的外围八边形布局位置（百分比坐标），索引 0 为中心机。
 * ActuatorState 只给点火台数，不给具体台次编号，因此按台数选取一组
 * 对称的灯位点亮：1 台=中心机；3 台=中心机 + 两台正对称外围机
 * （对应实际着陆 3 机点火的对称布局）；9 台=全亮。
 */
function engineLightIndicesFor(count: 0 | 1 | 3 | 9): number[] {
  if (count === 0) return []
  if (count === 1) return [0]
  if (count === 3) return [0, 1, 5]
  return [0, 1, 2, 3, 4, 5, 6, 7, 8]
}

function createEngineMatrix(): { container: HTMLElement; lights: HTMLElement[] } {
  const container = el('div', 'ui-engine-matrix')
  const lights: HTMLElement[] = []

  const center = el('div', 'ui-engine-light ui-engine-light--center')
  center.style.left = '50%'
  center.style.top = '50%'
  container.appendChild(center)
  lights.push(center)

  const ringRadius = 36
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2 - Math.PI / 2
    const x = 50 + ringRadius * Math.cos(angle)
    const y = 50 + ringRadius * Math.sin(angle)
    const light = el('div', 'ui-engine-light')
    light.style.left = `${x}%`
    light.style.top = `${y}%`
    container.appendChild(light)
    lights.push(light)
  }

  return { container, lights }
}

function progressBar(parent: HTMLElement, label: string): { element: HTMLElement; fill: HTMLElement; text: HTMLElement } {
  const wrap = el('div', 'ui-progress')
  const header = el('div', 'ui-progress__header')
  header.appendChild(el('span', 'ui-progress__label', label))
  const text = el('span', 'ui-progress__value', PLACEHOLDER)
  header.appendChild(text)
  wrap.appendChild(header)
  const track = el('div', 'ui-progress__track')
  const fill = el('div', 'ui-progress__fill')
  track.appendChild(fill)
  wrap.appendChild(track)
  parent.appendChild(wrap)
  return { element: wrap, fill, text }
}

export function createEnginePanel(): EnginePanel {
  const { element, body } = section('发动机')

  const { container: matrix, lights } = createEngineMatrix()
  body.appendChild(matrix)
  const enginesFiringText = el('div', 'ui-engine-count', PLACEHOLDER)
  body.appendChild(enginesFiringText)

  const throttle = progressBar(body, '节流')
  const gimbalPitch = valueRow(body, 'TVC 俯仰', '°')
  const gimbalYaw = valueRow(body, 'TVC 偏航', '°')

  const gridfinWrap = el('div', 'ui-gridfin-row')
  gridfinWrap.appendChild(el('span', 'ui-row__label', '栅格翼偏角'))
  const gridfinValues: HTMLElement[] = []
  for (let i = 0; i < 4; i++) {
    const v = el('span', 'ui-gridfin-value', PLACEHOLDER)
    gridfinWrap.appendChild(v)
    gridfinValues.push(v)
  }
  body.appendChild(gridfinWrap)

  const rcs = valueRow(body, 'RCS')
  const legDeploy = progressBar(body, '着陆腿展开')
  const gridfinDeploy = progressBar(body, '栅格翼展开')

  function update(actuator: ActuatorState): void {
    const lit = new Set(engineLightIndicesFor(actuator.enginesFiring))
    lights.forEach((light, i) => {
      light.classList.toggle('ui-engine-light--on', lit.has(i))
    })
    enginesFiringText.textContent = `点火 ${actuator.enginesFiring} / 9 台`

    const throttlePct = Number.isFinite(actuator.throttleActual) ? actuator.throttleActual * 100 : NaN
    throttle.fill.style.width = `${Number.isFinite(throttlePct) ? Math.max(0, Math.min(100, throttlePct)) : 0}%`
    throttle.text.textContent = `${formatNumber(throttlePct, 0)}%`

    gimbalPitch.textContent = formatDegrees(actuator.gimbalPitch, 2)
    gimbalYaw.textContent = formatDegrees(actuator.gimbalYaw, 2)

    actuator.gridfinActual.forEach((deflect, i) => {
      const target = gridfinValues[i]
      if (target) target.textContent = formatDegrees(deflect, 1)
    })

    rcs.textContent = actuator.rcsFiring ? '喷气中' : '关闭'
    rcs.classList.toggle('ui-row__value--active', actuator.rcsFiring)

    const legPct = actuator.legDeployRatio * 100
    legDeploy.fill.style.width = `${Number.isFinite(legPct) ? Math.max(0, Math.min(100, legPct)) : 0}%`
    legDeploy.text.textContent = `${formatNumber(legPct, 0)}%`

    const finPct = actuator.gridfinDeployRatio * 100
    gridfinDeploy.fill.style.width = `${Number.isFinite(finPct) ? Math.max(0, Math.min(100, finPct)) : 0}%`
    gridfinDeploy.text.textContent = `${formatNumber(finPct, 0)}%`
  }

  return { element, update }
}

// ============================================================
// 顶部状态条
// ============================================================

export interface StatusBarUpdate {
  phase: Phase
  recoveryMode: RecoveryMode
  paused: boolean
  /** 尚未起跑。暂停徽标据此在"待发射"与"已暂停"之间切换。 */
  atStart: boolean
  outcome: FlightOutcome | null
  stopReason: StopReason
}

export interface StatusBarPanel {
  element: HTMLElement
  update(data: StatusBarUpdate): void
}

export function createStatusBar(): StatusBarPanel {
  const element = el('div', 'ui-statusbar')

  const phase = el('span', 'ui-statusbar__phase', PLACEHOLDER)
  const recoveryMode = el('span', 'ui-statusbar__recovery', PLACEHOLDER)
  const pausedBadge = el('span', 'ui-statusbar__badge ui-statusbar__badge--paused', '已暂停')
  pausedBadge.style.display = 'none'
  const stopBadge = el('span', 'ui-statusbar__badge ui-statusbar__badge--stop')
  stopBadge.style.display = 'none'

  element.appendChild(phase)
  element.appendChild(recoveryMode)
  element.appendChild(pausedBadge)
  element.appendChild(stopBadge)

  const verdictBanner = el('div', 'ui-verdict')
  verdictBanner.style.display = 'none'
  const verdictTitle = el('div', 'ui-verdict__title')
  const verdictDetail = el('div', 'ui-verdict__detail')
  verdictBanner.appendChild(verdictTitle)
  verdictBanner.appendChild(verdictDetail)
  element.appendChild(verdictBanner)

  function update(data: StatusBarUpdate): void {
    phase.textContent = `阶段：${PHASE_LABELS[data.phase] ?? data.phase}`
    recoveryMode.textContent = RECOVERY_LABELS[data.recoveryMode] ?? data.recoveryMode
    // 加载后仿真默认暂停，此时写"已暂停"会读成"有人把它停下了"。分开表述：
    // 还没动过的叫"待发射"，动过之后停下的才叫"已暂停"。
    pausedBadge.textContent = data.atStart ? '待发射' : '已暂停'
    pausedBadge.style.display = data.paused ? '' : 'none'

    if (data.stopReason && data.stopReason !== 'TOUCHDOWN') {
      stopBadge.textContent = STOP_REASON_LABELS[data.stopReason]
      stopBadge.style.display = ''
    } else {
      stopBadge.style.display = 'none'
    }

    if (data.outcome) {
      const isSuccess = data.outcome.verdict === 'SUCCESS'
      verdictBanner.style.display = ''
      verdictBanner.classList.toggle('ui-verdict--success', isSuccess)
      verdictBanner.classList.toggle('ui-verdict--fail', !isSuccess)
      verdictTitle.textContent = VERDICT_LABELS[data.outcome.verdict] ?? data.outcome.verdict
      verdictDetail.textContent =
        `触地垂速 ${formatNumber(data.outcome.verticalSpeed, 1)} m/s · ` +
        `触地水平速度 ${formatNumber(data.outcome.horizontalSpeed, 1)} m/s · ` +
        `落点偏差 ${formatNumber(data.outcome.targetMiss, 1)} m · ` +
        `倾角 ${formatDegrees(data.outcome.tiltAngle, 1)}° · ` +
        `剩余推进剂 ${formatNumber(data.outcome.propellantRemaining, 0)} kg`
    } else {
      verdictBanner.style.display = 'none'
    }
  }

  return { element, update }
}
