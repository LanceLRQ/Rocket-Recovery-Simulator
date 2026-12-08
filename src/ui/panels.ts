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
import { bi, NET_CATCH_MISSION_LABEL, NET_CATCH_VERDICT_LABELS, NET_RECOVERY_BURN_LABEL, NG_ASDS_MISSION_LABEL, ZQ3_RECOVERY_LABELS, type BilingualText } from '@/i18n'
import { RAD } from '@/core/math'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import type { VehicleSpec } from '@/vehicle/spec'
import type { UiSnapshot } from './index'
import { createTickScale } from './gauges'
import { ArrowLeft, createIcon, Rewind, RotateCcw } from './icons'
import { bindLocale, el, refreshLocalized, setText } from './localizedDom'
import './readouts.css'
import './falconHeavyInstruments.css'

export { el } from './localizedDom'

const PLACEHOLDER = '—'

export const HEAVY_CORES = [
  { id: 'sideLeft', label: ['左助推器', 'Left booster'], short: ['左', 'Left'], site: 'LZ-1' },
  { id: 'core', label: ['中心芯级', 'Center core'], short: ['芯', 'Core'], site: 'OCISLY' },
  { id: 'sideRight', label: ['右助推器', 'Right booster'], short: ['右', 'Right'], site: 'LZ-2' },
] as const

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
  BECO: '侧助推器关机',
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

export const PHASE_LABELS_EN: Record<Phase, string> = {
  HYPERSONIC_ENTRY: 'Hypersonic Entry',
  BELLY_FLOP: 'Belly Flop',
  LANDING_FLIP: 'Landing Flip',
  PRELAUNCH: 'Standby',
  LIFTOFF: 'Liftoff',
  PITCH_KICK: 'Pitch Kick',
  GRAVITY_TURN: 'Gravity Turn',
  BECO: 'Booster Engine Cutoff',
  MECO: 'Main Engine Cutoff',
  HOT_STAGING: 'Hot Staging',
  SEPARATION: 'Stage Separation',
  FLIP: 'Flip Maneuver',
  BOOSTBACK: 'Boostback Burn',
  COAST: 'Coast',
  ENTRY_BURN: 'Entry Burn',
  AERO_DESCENT: 'Aerodynamic Descent',
  LANDING_BURN: 'Landing Burn',
  LEG_DEPLOY: 'Leg Deployment',
  TOUCHDOWN: 'Touchdown',
  CATCH: 'Tower Catch',
  FAILED: 'Failed',
}

export function phaseLabel(phase: Phase): string {
  return bi(PHASE_LABELS[phase], PHASE_LABELS_EN[phase]) ?? phase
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
  BECO: '#96a0aa',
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

export const VERDICT_LABELS: Record<FlightVerdict, BilingualText> = {
  EXPENDED: ['按计划弃用', 'Expended'],
  SUCCESS: ['成功着陆', 'Successful Landing'],
  HARD_LANDING: ['硬着陆', 'Hard Landing'],
  CRASH: ['坠毁', 'Crash'],
  MISSED_TARGET: ['偏离目标', 'Missed Target'],
  TIPPED_OVER: ['倾覆', 'Tip-over'],
  OUT_OF_FUEL: ['推进剂耗尽', 'Out of Propellant'],
  CAUGHT: ['塔臂捕获成功', 'Successful Tower Catch'],
  HARD_CATCH: ['硬捕获', 'Hard Catch'],
  MISSED_ARMS: ['未夹住', 'Missed Arms'],
  ARM_STRIKE: ['撞上夹臂', 'Arm Strike'],
  TOWER_STRIKE: ['撞塔', 'Tower Strike'],
}

const RECOVERY_LABELS: Record<RecoveryMode, BilingualText> = {
  RTLS: ['返场着陆 (RTLS)', 'Return to Launch Site (RTLS)'],
  ASDS: ['海上驳船 (ASDS)', 'Drone Ship (ASDS)'],
  TOWER_CATCH: ['塔臂捕获', 'Tower Catch'],
  NET_CATCH: NET_CATCH_MISSION_LABEL,
}

const STOP_REASON_LABELS: Record<Exclude<StopReason, null>, BilingualText> = {
  TOUCHDOWN: ['已触地', 'Touchdown'],
  CATCH: ['已捕获', 'Captured'],
  FAILED: ['任务失败', 'Mission Failed'],
  NUMERICAL: ['数值发散', 'Numerical Divergence'],
}

/** 构建一行 "标签 / 值 / 单位" 结构，返回可复用的值节点引用，避免逐帧重建。 */
function valueRow(parent: HTMLElement, label: BilingualText, unit = ''): HTMLElement {
  const line = el('div', 'ui-row')
  line.appendChild(el('span', 'ui-row__label', label))
  const value = el('span', 'ui-row__value', PLACEHOLDER)
  line.appendChild(value)
  if (unit) line.appendChild(el('span', 'ui-row__unit', unit))
  parent.appendChild(line)
  return value
}

export function section(title: string | BilingualText): { element: HTMLElement; heading: HTMLElement; body: HTMLElement } {
  const element = el('section', 'ui-panel')
  const heading = el('h2', 'ui-panel__title', title)
  const body = el('div', 'ui-panel__body')
  element.append(heading, body)
  return { element, heading, body }
}

// ============================================================
// 遥测面板
// ============================================================

export function createTelemetryPanel() {
  const { element, body } = section(['飞行遥测', 'Flight Telemetry'])
  body.classList.add('ui-observations')
  const altitude = valueRow(body, ['高度', 'Altitude'], 'm')
  const speed = valueRow(body, ['对地速度', 'Ground Speed'], 'm/s')
  const verticalSpeed = valueRow(body, ['垂直速度', 'Vertical Speed'], 'm/s')
  const dynamicPressure = valueRow(body, ['动压 q', 'Dynamic Pressure q'], 'kPa')

  function update(derived: DerivedState): void {
    altitude.textContent = formatNumber(derived.altitude, 0)
    speed.textContent = formatNumber(derived.groundSpeed, 1)
    verticalSpeed.textContent = formatNumber(derived.verticalSpeed, 1)
    dynamicPressure.textContent = formatNumber(derived.dynamicPressure / 1000, 2)
  }

  return { element, update }
}

export function createAttitudePanel() {
  const { element, body } = section(['姿态与气动面', 'Attitude & Control Surfaces'])
  const pitch = createTickScale({ label: ['俯仰', 'Pitch'], min: -90, max: 90, unit: '°' })
  const aoa = createTickScale({ label: ['攻角', 'Angle of Attack'], min: -20, max: 20, unit: '°' })
  body.append(pitch.element, aoa.element)

  const angles = el('div', 'ui-observations')
  const yaw = valueRow(angles, ['偏航', 'Yaw'], '°')
  const roll = valueRow(angles, ['滚转', 'Roll'], '°')
  const dynamicPressure = valueRow(angles, ['动压 q', 'Dynamic Pressure q'], 'kPa')
  const mach = valueRow(angles, ['马赫数', 'Mach'], 'Ma')
  body.append(angles)

  const gear = el('div', 'ui-attitude__surfaces')
  const legs = valueRow(gear, ['着陆腿', 'Landing Legs'], '%')
  const fins = valueRow(gear, ['栅格翼展开', 'Grid Fin Deployment'], '%')
  const finAngles = valueRow(gear, ['栅格翼偏角', 'Grid Fin Deflection'], '°')
  let forwardFins = false
  const flaps = valueRow(gear, ['襟翼偏角', 'Flap Deflection'], '°')
  bindLocale(flaps, ['前左 / 前右 / 后左 / 后右', 'Front left / Front right / Rear left / Rear right'], 'title')
  body.append(gear)

  function update(derived: DerivedState, actuator: ActuatorState, spec: VehicleSpec = FALCON9_SPEC): void {
    pitch.set(derived.pitch * RAD)
    aoa.set(derived.aoa * RAD)
    yaw.textContent = formatDegrees(derived.yaw)
    roll.textContent = formatDegrees(derived.roll)
    dynamicPressure.textContent = formatNumber(derived.dynamicPressure / 1000, 2)
    mach.textContent = formatNumber(derived.mach, 2)

    legs.parentElement!.hidden = spec.landingLegs.count === 0
    const hasForwardFins = spec.id === 'NEW_GLENN'
    if (forwardFins !== hasForwardFins) {
      forwardFins = hasForwardFins
      bindLocale(finAngles.previousElementSibling!, forwardFins ? ['前舵偏角', 'Forward Fin Deflection'] : ['栅格翼偏角', 'Grid Fin Deflection'])
    }
    fins.parentElement!.hidden = spec.gridFin.count === 0 || forwardFins
    finAngles.parentElement!.hidden = spec.gridFin.count === 0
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
  multiBooster?: UiSnapshot['multiBooster']
  phase: Phase
  recoveryMode: RecoveryMode
  paused: boolean
  atStart: boolean
  outcome: FlightOutcome | null
  stopReason: StopReason
  flightTimeS?: number
}

export interface StatusBarActions {
  onRetry?(): void
  onRewindLast?(): void
  onReturnHome?(): void
}

export interface StatusBarPanel {
  element: HTMLElement
  update(data: StatusBarUpdate): void
}

function createHeavyResult() {
  const element = el('div', 'ui-heavy-result')
  const summary = el('div', 'ui-heavy-result__summary')
  const rate = el('strong')
  const stagger = el('strong')
  for (const [label, value] of [[['回收成功率', 'Recovery rate'], rate], [['双侧触地间隔', 'Side touchdown interval'], stagger]] as const) {
    const field = el('span')
    field.append(el('span', undefined, label), value)
    summary.append(field)
  }
  const table = el('table')
  bindLocale(table, ['三箭着陆结果', 'Booster landing results'], 'aria-label')
  const header = table.createTHead().insertRow()
  header.append(el('th', undefined, ['着陆点', 'Landing site']))
  const sites = HEAVY_CORES.map(({ id, label, site }) => {
    const th = el('th')
    th.scope = 'col'
    th.dataset.booster = id
    const subheader = el('small', undefined, site)
    th.append(el('span', undefined, label), subheader)
    header.append(th)
    return subheader
  })
  const body = table.createTBody()
  const fields = [
    ['verdict', ['判决', 'Verdict']], ['targetMiss', ['落点偏差', 'Landing error']],
    ['verticalSpeed', ['触地垂速', 'Vertical speed']], ['tiltAngle', ['倾角', 'Tilt']],
    ['propellantRemaining', ['推进剂余量', 'Propellant']], ['touchdownTimeS', ['触地时刻', 'Touchdown']],
  ] as const
  const rows = fields.map(([key, label]) => {
    const row = body.insertRow()
    row.dataset.metric = key
    const th = el('th', undefined, label)
    th.scope = 'row'
    row.append(th)
    return HEAVY_CORES.map(() => row.insertCell())
  })
  element.append(table, summary)

  function update(multi: NonNullable<UiSnapshot['multiBooster']>, outcomes: NonNullable<typeof multi.multiOutcome>) {
    const recoveries = HEAVY_CORES.filter(({ id }) => outcomes[id].verdict !== 'EXPENDED').length
    let successes = 0
    let severity = 'success'
    HEAVY_CORES.forEach(({ id, site }, column) => {
      const landingSite = id === 'core' && multi.coreMode === 'EXPENDABLE' ? bi('一次性弃用', 'Expendable')
        : id !== 'core' && multi.sideMode === 'ASDS' ? (id === 'sideLeft' ? 'ASOG' : 'JRTI') : site
      setText(sites[column], landingSite)
      const outcome = outcomes[id]
      const cell = rows[0][column]
      if (cell.dataset.verdict !== outcome.verdict) {
        cell.replaceChildren(el('span', undefined, VERDICT_LABELS[outcome.verdict]), el('small', undefined, outcome.verdict))
        cell.dataset.verdict = outcome.verdict
      }
      if (outcome.verdict === 'SUCCESS') successes++
      else if (outcome.verdict === 'HARD_LANDING') {
        if (severity === 'success') severity = 'hard'
      } else if (outcome.verdict !== 'EXPENDED') severity = 'fail'
      const touchdown = multi.boosters[id].touchdownTimeS
      const values = [
        `${formatNumber(outcome.targetMiss, 1)} m`, `${formatNumber(outcome.verticalSpeed, 1)} m/s`,
        `${formatDegrees(outcome.tiltAngle, 1)}°`, `${formatNumber(outcome.propellantRemaining / 1000, 2)} t`,
        touchdown === null ? PLACEHOLDER : `T+${formatNumber(touchdown, 2)} s`,
      ]
      values.forEach((value, index) => {
        const key = fields[index + 1][0]
        const show = outcome.verdict !== 'EXPENDED' || key === 'propellantRemaining'
        setText(rows[index + 1][column], show ? value : PLACEHOLDER)
      })
    })
    const left = multi.boosters.sideLeft.touchdownTimeS
    const right = multi.boosters.sideRight.touchdownTimeS
    setText(stagger, left === null || right === null ? PLACEHOLDER : `${formatNumber(Math.abs(right - left), 2)} s`)
    setText(rate, `${successes}/${recoveries} · ${formatNumber(successes * 100 / recoveries, successes % recoveries ? 1 : 0)}%`)
    return severity
  }
  return { element, update }
}

export function createStatusBar(actions?: StatusBarActions): StatusBarPanel {
  const element = el('div', 'ui-statusbar')

  const phase = el('span', 'ui-statusbar__phase', PLACEHOLDER)
  const recoveryMode = el('span', 'ui-statusbar__recovery', PLACEHOLDER)
  const pausedBadge = el('span', 'ui-statusbar__badge ui-statusbar__badge--paused', ['已暂停', 'Paused'])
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
  verdictBanner.append(verdictTitle, verdictDetail)
  const verdictActions = el('div', 'ui-verdict__actions')

  function addAction(callback: (() => void) | undefined, icon: Parameters<typeof createIcon>[0], text: BilingualText) {
    if (!callback) return
    const button = el('button', 'ui-button ui-button--with-icon')
    button.type = 'button'
    const label = el('span')
    button.append(createIcon(icon, { size: 14 }), label)
    button.addEventListener('click', () => callback())
    verdictActions.append(button)
    return { button, label, text }
  }

  const retry = addAction(actions?.onRetry, RotateCcw, ['重飞一次', 'Retry'])
  const rewind = addAction(actions?.onRewindLast, Rewind, ['回看 -15s', 'Replay -15s'])
  const lobby = addAction(actions?.onReturnHome, ArrowLeft, ['换任务', 'Lobby'])
  const actionButtons = [retry, rewind, lobby]
  if (verdictActions.childElementCount > 0) verdictBanner.append(verdictActions)
  element.appendChild(verdictBanner)
  let previousDetail = ''
  let heavyResult: ReturnType<typeof createHeavyResult> | undefined

  function update(data: StatusBarUpdate): void {
    const netCatch = data.recoveryMode === 'NET_CATCH'
    let phaseName = phaseLabel(data.phase)
    if (netCatch) {
      if (data.phase === 'LANDING_BURN') phaseName = bi(...NET_RECOVERY_BURN_LABEL)
      if (data.phase === 'CATCH') phaseName = data.stopReason === 'CATCH'
        ? bi('已稳定悬吊', 'Suspended')
        : bi('悬吊缓冲', 'Settling')
      if (data.phase === 'TOUCHDOWN' && data.outcome?.verdict === 'TOWER_STRIKE') phaseName = bi('回收终止', 'Recovery Ended')
    }
    setText(phase, `${bi('阶段：', 'Phase: ')}${phaseName}`)
    const recovery = data.vehicle === 'zhuque3'
      ? ZQ3_RECOVERY_LABELS[data.recoveryMode === 'ASDS' ? 'ZQ3_DOWNRANGE' : 'ZQ3_RTLS']
      : data.vehicle === 'NEW_GLENN' ? NG_ASDS_MISSION_LABEL : RECOVERY_LABELS[data.recoveryMode]
    setText(recoveryMode, bi(...recovery))
    setText(pausedBadge, bi('已暂停', 'Paused'))
    pausedBadge.style.display = data.paused && !data.stopReason ? '' : 'none'

    if (data.stopReason && data.stopReason !== 'TOUCHDOWN' && data.stopReason !== 'CATCH') {
      stopBadge.textContent = bi(...STOP_REASON_LABELS[data.stopReason])
      stopBadge.style.display = ''
    } else {
      stopBadge.style.display = 'none'
    }

    const multi = data.vehicle === 'FALCON_HEAVY' ? data.multiBooster : undefined
    const outcome = multi ? null : data.outcome
    if (outcome || multi?.multiOutcome) {
      const canRewind = (data.flightTimeS ?? 0) > 1
      if (rewind) rewind.button.hidden = !canRewind
      verdictActions.hidden = !(retry || lobby || (rewind && canRewind))
      for (const action of actionButtons) {
        if (action) setText(action.label, bi(...action.text))
      }
    }
    if (multi?.multiOutcome) {
      heavyResult ??= createHeavyResult()
      if (verdictDetail.parentNode) {
        refreshLocalized(heavyResult.element)
        verdictDetail.replaceWith(heavyResult.element)
      }
      const severity = heavyResult.update(multi, multi.multiOutcome)
      verdictBanner.className = `ui-verdict ui-verdict--multi ui-verdict--${severity}`
      verdictBanner.style.display = ''
      setText(verdictTitle, multi.coreMode === 'EXPENDABLE' ? bi('重型猎鹰任务结果', 'Falcon Heavy Mission Result')
        : bi('三箭回收结果', 'Falcon Heavy recovery'))
    } else if (outcome) {
      if (heavyResult?.element.parentNode) heavyResult.element.replaceWith(verdictDetail)
      const { verdict, catchOffset: offset } = outcome
      const severity = verdict === 'EXPENDED' ? 'neutral' : verdict === 'SUCCESS' || verdict === 'CAUGHT' ? 'success'
        : verdict === 'HARD_LANDING' || verdict === 'HARD_CATCH' ? 'hard' : 'fail'
      verdictBanner.style.display = ''
      verdictBanner.className = `ui-verdict ui-verdict--${severity}`
      const verdictLabel = (netCatch ? NET_CATCH_VERDICT_LABELS[verdict] : undefined) ?? VERDICT_LABELS[verdict]
      verdictTitle.textContent = verdict === 'SUCCESS'
        ? bi('TOUCHDOWN CONFIRMED · 成功着陆', 'TOUCHDOWN CONFIRMED')
        : bi(...verdictLabel)

      // 网捕偏差量到井字框中心，塔臂捕获沿导轨的两轴显示。
      const metrics = [
        [bi('垂速', 'Vertical Speed'), `${formatNumber(outcome.verticalSpeed, 1)} m/s`],
        [bi('横速', 'Horizontal Speed'), `${formatNumber(outcome.horizontalSpeed, 1)} m/s`],
        ...(offset ? [
          [netCatch ? bi('挂钩东向偏置', 'Hook East Offset') : bi('闭合轴偏差', 'Closing-axis Error'), `${formatNumber(offset.closing, 2)} m`],
          [netCatch ? bi('挂钩北向偏置', 'Hook North Offset') : bi('沿臂偏差', 'Along-arm Error'), `${formatNumber(offset.alongArm, 2)} m`],
        ] : [[netCatch ? bi('目标偏差', 'Target Offset') : bi('偏差', 'Landing Error'), `${formatNumber(outcome.targetMiss, 1)} m`]]),
        [bi('倾角', 'Tilt'), `${formatDegrees(outcome.tiltAngle, 1)}°`],
        [bi('余料', 'Propellant'), outcome.propellantRemaining >= 1000
          ? `${formatNumber(outcome.propellantRemaining / 1000, 2)} t`
          : `${formatNumber(outcome.propellantRemaining, 0)} kg`],
      ] as const
      const detail = metrics.map(([label, value]) => `${label} ${value}`).join('\n')
      if (detail !== previousDetail) {
        verdictDetail.replaceChildren(...metrics.map(([label, value]) => {
          const field = el('span')
          field.append(`${label} `, el('strong', undefined, value))
          return field
        }))
        previousDetail = detail
      }
    } else {
      verdictBanner.style.display = 'none'
      if (heavyResult?.element.parentNode) {
        heavyResult.element.replaceWith(verdictDetail)
        verdictBanner.classList.remove('ui-verdict--multi')
      }
    }
  }

  return { element, update }
}
