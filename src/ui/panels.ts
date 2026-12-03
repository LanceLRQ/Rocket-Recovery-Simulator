/**
 * 飞行遥测、姿态与顶部状态条。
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
  FlightVerdict,
  VehicleId,
} from '@/types'
import type { StopReason } from '@/sim/simulation'
import { RAD } from '@/core/math'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import type { VehicleSpec } from '@/vehicle/spec'
import { createTickScale } from './gauges'
import './readouts.css'

const PLACEHOLDER = '—'

/** 数值格式化：NaN / Infinity 一律显示占位符，不显示 "NaN" / "Infinity"。 */
export function formatNumber(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return PLACEHOLDER
  const text = value.toFixed(digits)
  // 舍入到全零时去掉负号：触地瞬间高度是 −0.003 m，按 1 位小数会显示成
  // "−0.0"，读起来像"负高度"这种不存在的量，实际只是舍入伪影。
  return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text
}

/** 弧度转角度显示，同样处理 NaN / Infinity。 */
export function formatDegrees(valueRad: number, digits = 1): string {
  if (!Number.isFinite(valueRad)) return PLACEHOLDER
  return (valueRad * RAD).toFixed(digits)
}

/** 阶段中文名，供状态条、决策日志、图表共用。 */
export const PHASE_LABELS: Record<Phase, string> = {
  HYPERSONIC_ENTRY: '高超声速再入',
  BELLY_FLOP: '腹部朝下下落',
  LANDING_FLIP: '着陆翻转',
  PRELAUNCH: '待发射',
  LIFTOFF: '起飞',
  PITCH_KICK: '程序转弯',
  GRAVITY_TURN: '重力转弯',
  MECO: '主发动机关机',
  HOT_STAGING: '热分离',
  SEPARATION: '级间分离',
  FLIP: '翻转机动',
  BOOSTBACK: '返场点火',
  COAST: '自由滑行',
  ENTRY_BURN: '再入点火',
  AERO_DESCENT: '气动下降',
  LANDING_BURN: '着陆点火',
  LEG_DEPLOY: '着陆腿展开',
  TOUCHDOWN: '触地',
  CATCH: '塔臂捕获',
  FAILED: '失败',
}

/**
 * 阶段配色，供决策日志着色、图表阶段分界线共用。
 *
 * **是一条从暗到亮的单色阶梯，不是彩虹**：全页零强调色，橙只留给异常，所以阶段
 * 进展用明度而非色相表达——越接近触地越亮，`FAILED` 是唯一的橙。此前每个阶段
 * 各占一个色相（蓝/青/黄/绿/紫），那套值经由决策日志与图表分界线两条路把旧主题
 * 漏进画面，实测图表 canvas 里采到 `#4F9DFF` 等四种旧色。
 */
export const PHASE_COLORS: Record<Phase, string> = {
  HYPERSONIC_ENTRY: '#b9c0c7',
  BELLY_FLOP: '#d7dbe0',
  LANDING_FLIP: '#e6e9ec',
  PRELAUNCH: '#4a545f',
  LIFTOFF: '#6e7a88',
  PITCH_KICK: '#6e7a88',
  GRAVITY_TURN: '#828d99',
  MECO: '#96a0aa',
  HOT_STAGING: '#96a0aa',
  SEPARATION: '#96a0aa',
  FLIP: '#a5aeb7',
  BOOSTBACK: '#a5aeb7',
  COAST: '#b9c0c7',
  ENTRY_BURN: '#c8ced4',
  AERO_DESCENT: '#d7dbe0',
  LANDING_BURN: '#e6e9ec',
  LEG_DEPLOY: '#f2f4f5',
  TOUCHDOWN: '#ffffff',
  CATCH: '#ffffff',
  FAILED: '#ff8a1e',
}

const VERDICT_LABELS: Record<FlightVerdict, string> = {
  SUCCESS: '成功着陆',
  HARD_LANDING: '硬着陆',
  CRASH: '坠毁',
  MISSED_TARGET: '偏离目标',
  TIPPED_OVER: '倾覆',
  OUT_OF_FUEL: '推进剂耗尽',
  CAUGHT: '塔臂捕获成功',
  HARD_CATCH: '硬捕获',
  MISSED_ARMS: '未夹住',
  ARM_STRIKE: '撞上夹臂',
  TOWER_STRIKE: '撞塔',
}

const RECOVERY_LABELS: Record<RecoveryMode, string> = {
  RTLS: '返场着陆 (RTLS)',
  ASDS: '海上驳船 (ASDS)',
  TOWER_CATCH: '塔臂捕获',
}

const STOP_REASON_LABELS: Record<Exclude<StopReason, null>, string> = {
  TOUCHDOWN: '已触地',
  CATCH: '已捕获',
  FAILED: '任务失败',
  NUMERICAL: '数值发散',
}

export function el<K extends keyof HTMLElementTagNameMap>(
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

export function section(title: string): { element: HTMLElement; body: HTMLElement } {
  const element = el('section', 'ui-panel')
  element.appendChild(el('h2', 'ui-panel__title', title))
  const body = el('div', 'ui-panel__body')
  element.appendChild(body)
  return { element, body }
}

// ============================================================
// 遥测面板
// ============================================================

export function createTelemetryPanel() {
  const { element, body } = section('飞行遥测')
  body.classList.add('ui-observations')
  const altitude = valueRow(body, '高度', 'm')
  const speed = valueRow(body, '对地速度', 'm/s')
  const verticalSpeed = valueRow(body, '垂直速度', 'm/s')
  const dynamicPressure = valueRow(body, '动压 q', 'kPa')

  function update(derived: DerivedState): void {
    altitude.textContent = formatNumber(derived.altitude, 0)
    speed.textContent = formatNumber(derived.groundSpeed, 1)
    verticalSpeed.textContent = formatNumber(derived.verticalSpeed, 1)
    dynamicPressure.textContent = formatNumber(derived.dynamicPressure / 1000, 2)
  }

  return { element, update }
}

export function createAttitudePanel() {
  const { element, body } = section('姿态与气动面')
  const pitch = createTickScale({ label: '俯仰', min: -90, max: 90, unit: '°' })
  const aoa = createTickScale({ label: '攻角', min: -20, max: 20, unit: '°' })
  body.append(pitch.element, aoa.element)

  const angles = el('div', 'ui-observations')
  const yaw = valueRow(angles, '偏航', '°')
  const roll = valueRow(angles, '滚转', '°')
  body.append(angles)

  const gear = el('div', 'ui-attitude__surfaces')
  const legs = valueRow(gear, '着陆腿', '%')
  const fins = valueRow(gear, '栅格翼展开', '%')
  const finAngles = valueRow(gear, '栅格翼偏角', '°')
  const flaps = valueRow(gear, '襟翼偏角', '°')
  flaps.title = '前左 / 前右 / 后左 / 后右'
  body.append(gear)

  function update(derived: DerivedState, actuator: ActuatorState, spec: VehicleSpec = FALCON9_SPEC): void {
    pitch.set(derived.pitch * RAD)
    aoa.set(derived.aoa * RAD)
    yaw.textContent = formatDegrees(derived.yaw)
    roll.textContent = formatDegrees(derived.roll)

    legs.parentElement!.hidden = spec.landingLegs.count === 0
    fins.parentElement!.hidden = finAngles.parentElement!.hidden = spec.gridFin.count === 0
    flaps.parentElement!.hidden = !spec.flaps
    legs.textContent = formatNumber(actuator.legDeployRatio * 100, 0)
    fins.textContent = formatNumber(actuator.gridfinDeployRatio * 100, 0)
    finAngles.textContent = actuator.gridfinActual.slice(0, spec.gridFin.count).map(angle => formatDegrees(angle, 0)).join(' / ')
    flaps.textContent = actuator.flapActual?.map(angle => formatDegrees(angle, 0)).join(' / ') ?? PLACEHOLDER
  }

  return { element, update }
}

// ============================================================
// 顶部状态条
// ============================================================

export interface StatusBarUpdate {
  vehicle?: VehicleId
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
    pausedBadge.textContent = data.atStart ? (data.vehicle === 'STARSHIP' ? '待再入' : '待发射') : '已暂停'
    pausedBadge.style.display = data.paused ? '' : 'none'

    if (data.stopReason && data.stopReason !== 'TOUCHDOWN' && data.stopReason !== 'CATCH') {
      stopBadge.textContent = STOP_REASON_LABELS[data.stopReason]
      stopBadge.style.display = ''
    } else {
      stopBadge.style.display = 'none'
    }

    if (data.outcome) {
      const isSuccess = data.outcome.verdict === 'SUCCESS' || data.outcome.verdict === 'CAUGHT'
      verdictBanner.style.display = ''
      verdictBanner.classList.toggle('ui-verdict--success', isSuccess)
      verdictBanner.classList.toggle('ui-verdict--fail', !isSuccess)
      verdictTitle.textContent = VERDICT_LABELS[data.outcome.verdict] ?? data.outcome.verdict
      const offset = data.outcome.catchOffset
      // 塔臂捕获的偏差按夹臂的两个方向分开报：闭合轴 ±1.5 m、沿臂 ±4 m 两条判据宽窄
      // 不同，合成一个"落点偏差"看不出卡在哪一边（docs/13 §7.8）
      verdictDetail.textContent =
        offset !== undefined
          ? `到达竖速 ${formatNumber(data.outcome.verticalSpeed, 1)} m/s · ` +
            `横速 ${formatNumber(data.outcome.horizontalSpeed, 1)} m/s · ` +
            `闭合轴偏差 ${formatNumber(offset.closing, 2)} m · ` +
            `沿臂偏差 ${formatNumber(offset.alongArm, 2)} m · ` +
            `倾角 ${formatDegrees(data.outcome.tiltAngle, 1)}° · ` +
            `剩余推进剂 ${formatNumber(data.outcome.propellantRemaining, 0)} kg`
          : `触地垂速 ${formatNumber(data.outcome.verticalSpeed, 1)} m/s · ` +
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
