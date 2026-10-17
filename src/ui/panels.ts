/**
 * 遥测 / 姿态 / 发动机三大面板，以及顶部状态条。
 *
 * 每个面板只在创建时构建一次 DOM，update() 只改 textContent / className /
 * style，不重建节点——update() 在 60 fps 下被逐帧调用，重建 DOM 代价太高。
 */

import type {
  ActuatorState,
  DerivedState,
  EngineCount,
  FlightOutcome,
  Phase,
  RecoveryMode,
  FlightVerdict,
  VehicleState,
  VehicleId,
} from '@/types'
import type { StopReason } from '@/sim/simulation'
import { RAD } from '@/core/math'
import { formatMissionClock } from '@/core/missionClock'
import { FALCON9_SPEC } from '@/vehicle/falcon9'
import type { VehicleSpec } from '@/vehicle/spec'
import { createTickScale, type TickScale } from './gauges'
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
  update(state: VehicleState, derived: DerivedState, vehicle?: VehicleId): void
}

export function createTelemetryPanel(): TelemetryPanel {
  const { element, body } = section('遥测')

  const t = valueRow(body, 'T+', 's')
  const tLabel = t.parentElement!.querySelector('.ui-row__label')!
  const tUnit = t.parentElement!.querySelector('.ui-row__unit')!
  const altitude = valueRow(body, '高度', 'm')
  const speed = valueRow(body, '惯性速度', 'm/s')
  const groundSpeed = valueRow(body, '对地速度', 'm/s')
  const verticalSpeed = valueRow(body, '垂直速度', 'm/s')
  const mach = valueRow(body, '马赫数')
  const dynamicPressure = valueRow(body, '动压 q̄', 'kPa')
  const axialAccel = valueRow(body, '轴向过载', 'g')
  const mass = valueRow(body, '质量', 'kg')
  const downrange = valueRow(body, '航程', 'm')
  const heating = el('div')
  heating.hidden = true
  body.appendChild(heating)
  const heatFlux = valueRow(heating, '驻点热流', 'kW/m²')
  const heatLoad = valueRow(heating, '累计热载', 'MJ/m²')
  const gLoad = valueRow(heating, '非引力过载', 'g')

  function update(state: VehicleState, derived: DerivedState, vehicle?: VehicleId): void {
    heating.hidden = derived.heatFlux === undefined
    heatFlux.textContent = formatNumber((derived.heatFlux ?? 0) / 1000, 2)
    heatLoad.textContent = formatNumber((derived.heatLoad ?? 0) / 1e6, 3)
    gLoad.textContent = formatNumber(derived.gLoad ?? 0, 2)
    tLabel.textContent = vehicle === 'STARSHIP' ? '再入计时' : 'T+'
    tUnit.textContent = vehicle === 'STARSHIP' ? '' : 's'
    t.textContent = vehicle === 'STARSHIP' ? formatMissionClock(state.t, vehicle) : formatNumber(state.t, 1)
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

  // 俯仰 / 攻角是姿态里最需要"一眼看出偏离量级"的两项，doc 10 §1 症状 3
  // 点名的正是这里——纯文本行给不出量程感，改用带 tick 的标尺。
  const pitch = createTickScale({ label: '俯仰', min: -90, max: 90, unit: '°' })
  body.appendChild(pitch.element)
  const aoa = createTickScale({ label: '攻角', min: -20, max: 20, unit: '°' })
  body.appendChild(aoa.element)

  const yaw = valueRow(body, '偏航', '°')
  const roll = valueRow(body, '滚转', '°')
  // 体轴约定（docs/03 第 2 节）：+X 沿箭体轴指向头部即滚转轴；
  // 按航空常规，Y/Z 为横向轴，分别对应俯仰角速度与偏航角速度。
  const wRoll = valueRow(body, '滚转角速度', '°/s')
  const wPitch = valueRow(body, '俯仰角速度', '°/s')
  const wYaw = valueRow(body, '偏航角速度', '°/s')

  function update(state: VehicleState, derived: DerivedState): void {
    const pitchDeg = derived.pitch * RAD
    pitch.set(Number.isFinite(pitchDeg) ? pitchDeg : NaN)
    const aoaDeg = derived.aoa * RAD
    aoa.set(Number.isFinite(aoaDeg) ? aoaDeg : NaN)

    yaw.textContent = formatDegrees(derived.yaw, 1)
    roll.textContent = formatDegrees(derived.roll, 1)
    wRoll.textContent = formatDegrees(state.w.x, 1)
    wPitch.textContent = formatDegrees(state.w.y, 1)
    wYaw.textContent = formatDegrees(state.w.z, 1)
  }

  return { element, update }
}

// ============================================================
// 发动机面板
// ============================================================

export interface EnginePanel {
  element: HTMLElement
  /** `spec` 决定点位排布与总台数，换箭型时点位矩阵随之重建 */
  update(actuator: ActuatorState, spec?: VehicleSpec): void
  /** 节流标尺的限值刻度可由用户改的节流下限（SimConfig.throttleMin）重建。 */
  setThrottleLimit(limitPct: number | null): void
}

/**
 * 点火 `count` 台时点亮哪几盏灯。ActuatorState 只给点火台数，不给具体台次编号：
 *
 * - 猎鹰 9 号（中心 1 + 外围 8，索引 0 为中心机）按台数选一组对称灯位：1 台=中心机；
 *   3 台=中心机 + 两台正对称外围机（对应实际着陆 3 机点火的对称布局）；9 台=全亮。
 * - 其余箭型按环序点亮前 `count` 台（超重：中心 3 → 中环 10 → 外环 20），与
 *   `VehicleSpec.engineLayout` 的约定一致。
 */
export function engineLightIndicesFor(count: EngineCount, spec: VehicleSpec = FALCON9_SPEC): number[] {
  if (count <= 0) return []
  if (spec.id !== 'FALCON9') return Array.from({ length: Math.min(count, spec.engine.count) }, (_, i) => i)
  if (count === 1) return [0]
  if (count === 3) return [0, 1, 5]
  return [0, 1, 2, 3, 4, 5, 6, 7, 8]
}

/** 外环在矩阵里的半径（百分比坐标） */
const ENGINE_MATRIX_RADIUS = 36

/** 按 `spec.engineLayout` 画点位矩阵；台数多时灯缩小，免得外环挤成一圈色带。 */
export function createEngineMatrix(spec: VehicleSpec = FALCON9_SPEC): { container: HTMLElement; lights: HTMLElement[] } {
  const container = el('div', 'ui-engine-matrix')
  const lights: HTMLElement[] = []
  const small = spec.engine.count > 9

  for (const ring of spec.engineLayout) {
    for (let i = 0; i < ring.count; i++) {
      const centerLight = ring.radius === 0
      const light = el('div', centerLight ? 'ui-engine-light ui-engine-light--center' : 'ui-engine-light')
      if (small) light.classList.add('ui-engine-light--small')
      const angle = (i / ring.count) * Math.PI * 2 - Math.PI / 2
      light.style.left = `${50 + ENGINE_MATRIX_RADIUS * ring.radius * Math.cos(angle)}%`
      light.style.top = `${50 + ENGINE_MATRIX_RADIUS * ring.radius * Math.sin(angle)}%`
      container.appendChild(light)
      lights.push(light)
    }
  }

  return { container, lights }
}

/**
 * 点位矩阵的挂载槽：换箭型时原地换一份新矩阵，其余时候只切换灯的亮灭（不重建节点）。
 * 发动机面板与 01 图表 Tab 的工作示意图共用。
 */
export function createEngineMatrixSlot(parent: HTMLElement): { update(actuator: ActuatorState, spec: VehicleSpec): void } {
  let specId: VehicleSpec['id'] = FALCON9_SPEC.id
  let matrix = createEngineMatrix(FALCON9_SPEC)
  parent.appendChild(matrix.container)

  function update(actuator: ActuatorState, spec: VehicleSpec): void {
    if (spec.id !== specId) {
      const next = createEngineMatrix(spec)
      matrix.container.replaceWith(next.container)
      matrix = next
      specId = spec.id
    }
    const lit = new Set(engineLightIndicesFor(actuator.enginesFiring, spec))
    matrix.lights.forEach((light, i) => {
      light.classList.toggle('ui-engine-light--on', lit.has(i))
    })
  }

  return { update }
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

export function engineCountText(count: number, spec: VehicleSpec): string {
  return spec.id === 'STARSHIP'
    ? `点火 ${count} / 6 台（可用海平面机 3 台）`
    : `点火 ${count} / ${spec.engine.count} 台`
}

export function createEnginePanel(): EnginePanel {
  const { element, body } = section('发动机')

  const matrix = createEngineMatrixSlot(body)
  const enginesFiringText = el('div', 'ui-engine-count', PLACEHOLDER)
  body.appendChild(enginesFiringText)

  // 节流标尺：斜线禁区标出 throttleMin，指令被夹到下限时指针转橙——
  // 这是"约束饱和"这个全局唯一橙色用途在发动机面板上的落地。
  const throttle: TickScale = createTickScale({ label: '节流', min: 0, max: 100, unit: '%' })
  body.appendChild(throttle.element)
  let throttleLimitPct: number | null = null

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

  function update(actuator: ActuatorState, spec: VehicleSpec = FALCON9_SPEC): void {
    matrix.update(actuator, spec)
    enginesFiringText.textContent = engineCountText(actuator.enginesFiring, spec)
    // 超重 3 片栅格翼、没有着陆腿：多出来的偏角格与着陆腿进度条不显示
    gridfinValues.forEach((value, i) => {
      value.hidden = i >= spec.gridFin.count
    })
    legDeploy.element.hidden = spec.landingLegs.count === 0

    const throttlePct = Number.isFinite(actuator.throttleActual) ? actuator.throttleActual * 100 : NaN
    // 指令被夹到下限的判据：实际节流已经压在限值上（留 0.1% 的浮点容差）。
    const pinnedToFloor =
      throttleLimitPct !== null && Number.isFinite(throttlePct) && throttlePct <= throttleLimitPct + 0.1
    throttle.set(throttlePct, pinnedToFloor)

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

  function setThrottleLimit(limitPct: number | null): void {
    throttleLimitPct = limitPct
    throttle.setLimit(limitPct)
  }

  return { element, update, setThrottleLimit }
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
