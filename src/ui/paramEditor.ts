/**
 * 参数实时编辑面板。
 *
 * UI 不持有配置真值：本模块只维护一份用于渲染控件当前值的本地镜像
 * （初值取自 initialConfig），每次改动都整份通过 callbacks.onConfigChange
 * 回传给装配层，由装配层决定如何应用（例如 recoveryMode 触发的重置）。
 */

import type { MissionId, SimConfig } from '@/types'
import type { CameraMode, RenderQuality } from '@/render'
import type { UiCallbacks } from './index'
import { DEG } from '@/core/math'
import { SITES } from '@/core/constants'
import { solveEntryInterface } from '@/sim/entryInterfacePlacement'
import { missionConfig, missionOf } from '@/vehicle/missions'
import { vehicleSpec } from '@/vehicle/spec'

export interface ParamEditorPanel {
  element: HTMLElement
  /**
   * 外部（广播层机位按键组 / 数字快捷键）改了机位时，同步这里下拉的显示值。
   * 只改 `select.value`、不派发 `change` 事件——派发了会再触发一次下面的
   * onChange，从而再调一次 callbacks.onCameraChange，和调用方那一侧的调用
   * 叠在一起变成回环（两处入口互相把对方带跑）。
   */
  setCameraMode(mode: CameraMode): void
  setTimeScale(timeScale: number): void
  applyConfig(config: SimConfig): void
  selectMission(mission: MissionId): void
}

/**
 * 机位下拉的类名。只用于样式与测试定位，**不是跨模块契约**——广播层按键组
 * 与这个下拉的同步走 `DrawerPanel.setCameraMode` 的对象引用透传，不靠类名摸
 * DOM，改类名不会悄悄弄断同步。
 */
const CAMERA_SELECT_CLASS = 'ui-paramEditor__cameraSelect'
let nextQualitySelectId = 0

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

function field(parent: HTMLElement, label: string): HTMLElement {
  const wrap = el('div', 'ui-field')
  wrap.appendChild(el('label', 'ui-field__label', label))
  parent.appendChild(wrap)
  return wrap
}

function addSelect<T extends string>(
  parent: HTMLElement,
  label: string,
  options: ReadonlyArray<{ value: T; label: string }>,
  initial: T,
  onChange: (value: T) => void,
  id?: string,
): HTMLSelectElement {
  const wrap = field(parent, label)
  const select = el('select', 'ui-field__select')
  if (id) {
    select.id = id
    wrap.querySelector('label')!.htmlFor = id
  }
  for (const opt of options) {
    const optionEl = el('option', undefined, opt.label)
    optionEl.value = opt.value
    select.appendChild(optionEl)
  }
  select.value = initial
  select.addEventListener('change', () => onChange(select.value as T))
  wrap.appendChild(select)
  return select
}

function addRange(
  parent: HTMLElement,
  label: string,
  options: { min: number; max: number; step: number; initial: number; format?: (v: number) => string },
  onChange: (value: number) => void,
): { input: HTMLInputElement; setValue: (v: number) => void } {
  const wrap = field(parent, label)
  const header = el('div', 'ui-field__row')
  const valueText = el('span', 'ui-field__value', (options.format ?? String)(options.initial))
  header.appendChild(valueText)
  wrap.appendChild(header)

  const input = el('input', 'ui-field__range')
  input.type = 'range'
  input.min = String(options.min)
  input.max = String(options.max)
  input.step = String(options.step)
  input.value = String(options.initial)
  input.addEventListener('input', () => {
    const value = Number(input.value)
    valueText.textContent = (options.format ?? String)(value)
    onChange(value)
  })
  wrap.appendChild(input)

  return {
    input,
    setValue: (v: number) => {
      input.value = String(v)
      valueText.textContent = (options.format ?? String)(v)
    },
  }
}

function addNumber(
  parent: HTMLElement,
  label: string,
  options: { min?: number; max?: number; step?: number; initial: number },
  onChange: (value: number) => void,
): HTMLInputElement {
  const wrap = field(parent, label)
  const input = el('input', 'ui-field__number')
  input.type = 'number'
  if (options.min !== undefined) input.min = String(options.min)
  if (options.max !== undefined) input.max = String(options.max)
  if (options.step !== undefined) input.step = String(options.step)
  input.value = String(options.initial)
  input.addEventListener('change', () => {
    const value = Number(input.value)
    if (Number.isFinite(value)) onChange(value)
  })
  wrap.appendChild(input)
  return input
}

function addCheckbox(
  parent: HTMLElement,
  label: string,
  initial: boolean,
  onChange: (value: boolean) => void,
): HTMLInputElement {
  const wrap = el('div', 'ui-field ui-field--checkbox')
  const labelEl = el('label', 'ui-field__label')
  const input = el('input')
  input.type = 'checkbox'
  input.checked = initial
  labelEl.appendChild(input)
  labelEl.appendChild(document.createTextNode(label))
  wrap.appendChild(labelEl)
  parent.appendChild(wrap)
  input.addEventListener('change', () => onChange(input.checked))
  return input
}

export const MISSION_OPTIONS: ReadonlyArray<{ value: MissionId; label: string }> = [
  { value: 'F9_RTLS', label: '猎鹰 9 号 · 返场着陆 (RTLS)' },
  { value: 'F9_ASDS', label: '猎鹰 9 号 · 海上驳船 (ASDS)' },
  { value: 'SHIP_CATCH', label: '飞船 · 塔臂捕获' },
  { value: 'SH_CATCH', label: '超重助推器 · 塔臂捕获' },
]

const LANDING_ENGINE_OPTIONS: ReadonlyArray<{ value: '1' | '3'; label: string }> = [
  { value: '1', label: '1 台（中心机）' },
  { value: '3', label: '3 台' },
]

const CAMERA_OPTIONS: ReadonlyArray<{ value: CameraMode; label: string }> = [
  { value: 'CHASE', label: '跟随视角' },
  { value: 'ONBOARD', label: '箭载视角' },
  { value: 'PAD', label: '地面机位' },
  { value: 'ORBIT', label: '自由环绕' },
  { value: 'SPLIT', label: '分屏' },
  { value: 'ENTRY', label: '再入追踪' },
]

/** 星舰基地才有的塔顶机位（没有塔的布景选它会回落到地面机位） */
const TOWER_CAMERA_OPTION: { value: CameraMode; label: string } = { value: 'TOWER', label: '塔顶机位' }

/** 箭型相关控件的取值范围 */
const VEHICLE_RANGES = {
  FALCON9: { dryMass: { min: 15_000, max: 35_000, step: 100 }, payload: { min: 0, max: 23_000, step: 500 } },
  STARSHIP: { dryMass: { min: 100_000, max: 150_000, step: 1_000 }, payload: { min: 0, max: 0, step: 1 } },
  SUPER_HEAVY: { dryMass: { min: 200_000, max: 300_000, step: 1_000 }, payload: { min: 0, max: 100_000, step: 1_000 } },
} as const

export function createParamEditorPanel(
  initialConfig: SimConfig,
  callbacks: UiCallbacks,
): ParamEditorPanel {
  const element = el('section', 'ui-panel ui-paramEditor')
  element.appendChild(el('h2', 'ui-panel__title', '▸ 参数编辑器'))
  const body = el('div', 'ui-panel__body ui-paramEditor__body')
  element.appendChild(body)

  // 本地配置镜像，只用于渲染控件当前值，不作为仿真真值。
  let config: SimConfig = {
    ...initialConfig,
    gains: {
      ...initialConfig.gains,
      attitudeKp: { ...initialConfig.gains.attitudeKp },
      attitudeKd: { ...initialConfig.gains.attitudeKd },
    },
  }

  function emit(patch: Partial<SimConfig>): void {
    config = { ...config, ...patch }
    callbacks.onConfigChange(patch)
  }

  // 机位与夜间模式跨任务保留：重建面板时按当前值回填，不随任务重置
  let cameraMode: CameraMode = 'CHASE'
  let nightMode = false
  let renderQuality: RenderQuality = 'high'
  const qualitySelectId = `render-quality-${++nextQualitySelectId}`
  let cameraSelect: HTMLSelectElement | null = null

  function build(): void {
    body.replaceChildren()
    addSelect(body, '任务', MISSION_OPTIONS, missionOf(config), selectMission)

    const isFalcon = config.vehicle === 'FALCON9'
    const isShip = config.vehicle === 'STARSHIP'
    const ranges = VEHICLE_RANGES[config.vehicle]

    if (config.vehicle === 'STARSHIP' && config.entryInterface) {
      body.appendChild(el('div', 'ui-paramEditor__subheading', '飞船再入（重跑后生效）'))
      const ei = config.entryInterface
      for (const [key, label, scale] of [
        ['altitude', 'EI 高度 (km)', 1000], ['speed', 'EI 惯性速度 (m/s)', 1],
        ['flightPathAngle', 'EI 航迹角 (°)', DEG], ['heading', 'EI 航向 (°)', DEG],
      ] as const) {
        addNumber(body, label, { initial: ei[key] / scale, step: 0.1 }, value => {
          emit({ entryInterface: { ...config.entryInterface!, [key]: value * scale } })
        })
      }
      const solve = el('button', 'ui-button', '重新解算 EI')
      const status = el('div', 'ui-field__value', '目标：Mach3/30km 交接点地面投影；容差 50 km')
      status.setAttribute('role', 'status')
      solve.type = 'button'
      solve.addEventListener('click', async () => {
        solve.disabled = true
        status.textContent = '正在离线解算，每次迭代约 16 秒…'
        const snapshot = config
        try {
          const onProgress = (iteration: number, residual: number) => {
            status.textContent = `第 ${iteration} 次：交接投影残差 ${(residual / 1000).toFixed(1)} km`
          }
          const result = await (callbacks.onSolveEntryInterface
            ? callbacks.onSolveEntryInterface(snapshot, onProgress)
            : solveEntryInterface(snapshot, { onProgress }))
          if (config !== snapshot) {
            status.textContent = '参数已改变，请按当前参数重新解算'
          } else {
            emit({ entryInterface: result.entryInterface })
            status.textContent = `${result.converged ? '已收敛' : result.stalled ? '停滞，返回最优' : '达到迭代上限'}：残差 ${(result.residual / 1000).toFixed(1)} km，${(result.elapsedMs / 1000).toFixed(1)} 秒；重置后生效`
          }
        } catch (error) {
          status.textContent = error instanceof Error ? error.message : String(error)
        } finally { solve.disabled = false }
      })
      body.append(solve, status)
    }

    // 超重固定走 13 → 3 两档（docs/13 §7.5），台数下拉只对猎鹰 9 号有意义
    if (isFalcon) {
      addSelect(body, '着陆发动机台数', LANDING_ENGINE_OPTIONS, config.landingEngineCount === 3 ? '3' : '1', (value) => {
        emit({ landingEngineCount: value === '3' ? 3 : 1 })
      })
    }

    addRange(
      body,
      '节流下限',
      { min: 0.3, max: 0.7, step: 0.01, initial: config.throttleMin, format: (v) => `${Math.round(v * 100)}%` },
      (value) => emit({ throttleMin: value }),
    )

    addNumber(body, isShip ? '飞船干质量 (kg)' : isFalcon ? '一级干质量 (kg)' : '助推器干质量 (kg)', { ...ranges.dryMass, initial: config.dryMass }, (value) => {
      emit({ dryMass: value })
    })

    if (isShip) {
      const capacity = vehicleSpec(config.vehicle).propellantMass
      const input = addNumber(body, '着陆推进剂 (t，重跑后生效)', {
        min: 0, max: capacity / 1000, step: 0.1,
        initial: (config.initialPropellantMass ?? capacity) / 1000,
      }, value => {
        if (input.value.trim() !== '' && value >= 0 && value <= capacity / 1000) {
          emit({ initialPropellantMass: value * 1000 })
        }
      })
    }

    addRange(
      body,
      '推力偏差系数',
      { min: 0.8, max: 1.2, step: 0.01, initial: config.thrustScale, format: (v) => v.toFixed(2) },
      (value) => emit({ thrustScale: value }),
    )

    if (config.vehicle === 'STARSHIP') {
      addRange(body, '大气密度偏差', {
        min: 0.9, max: 1.1, step: 0.01, initial: config.atmosphereDensityScale ?? 1,
        format: (value) => `${((value - 1) * 100).toFixed(0)}%`,
      }, (value) => {
        if (Number.isFinite(value) && value > 0) emit({ atmosphereDensityScale: Math.min(1.1, Math.max(0.9, value)) })
      })
    }

    const windSpeedControl = addRange(
      body,
      '地面风速 (m/s)',
      { min: 0, max: 30, step: 0.5, initial: config.windSpeed, format: (v) => v.toFixed(1) },
      (value) => emit({ windSpeed: value }),
    )
    windSpeedControl.input.disabled = !config.windEnabled

    addCheckbox(body, '启用风场扰动', config.windEnabled, (checked) => {
      windSpeedControl.input.disabled = !checked
      emit({ windEnabled: checked })
    })

    addCheckbox(body, '启用 J2 摄动', config.j2Enabled, (checked) => {
      emit({ j2Enabled: checked })
    })

    // 倍速与飞行控制（开始/暂停/单步/重跑）都在顶部控制栏，此处不再重复放一份——
    // 同一个量两处控件各持一份镜像，改其中一个另一个就显示错值。

    // ---- 任务剖面 ----
    // 决定"往哪飞、带多重"，与下面"上升段弹道整定"决定的"飞多平"正交。
    if (!isShip) {
      body.appendChild(el('div', 'ui-paramEditor__subheading', '任务剖面（重跑后生效）'))

      addRange(
        body,
        '发射方位角',
        {
          min: 0,
          max: 359,
          step: 1,
          initial: config.launchAzimuth / DEG,
          // 正北 0、顺时针为正的标准航向约定；同时标出方位便于对照。
          format: (v) => `${v.toFixed(0)}° ${['北', '东北', '东', '东南', '南', '西南', '西', '西北'][Math.round(v / 45) % 8]}`,
        },
        (value) => emit({ launchAzimuth: value * DEG }),
      )

      addNumber(body, '载荷质量 (kg)', { ...ranges.payload, initial: config.payloadMass }, (value) => {
        emit({ payloadMass: value })
      })
    }

    // ---- 塔臂捕获（docs/13 §7.5、§7.6.4）----
    if (config.recoveryMode === 'TOWER_CATCH') {
      body.appendChild(el('div', 'ui-paramEditor__subheading', '塔臂捕获（重跑后生效）'))
      addRange(
        body,
        isShip ? '3 → 1 台切换速度' : '13 → 3 台切换速度',
        { min: 40, max: 80, step: 1, initial: config.catchSwitchSpeed, format: (v) => `${v.toFixed(0)} m/s` },
        (value) => emit({ catchSwitchSpeed: value }),
      )
      addRange(
        body,
        '偏置横移距离',
        { min: 0, max: 40, step: 1, initial: config.catchDivertOffset, format: (v) => (v === 0 ? '关闭' : `${v.toFixed(0)} m`) },
        (value) => emit({ catchDivertOffset: value }),
      )
    }

    // ---- 驳船布放 ----
    // 只对 ASDS 有意义：LZ-1 是真实固定设施，驳船则按每次任务的弹道布放。
    const droneWrap = field(body, '驳船布放')
    const droneStatus = el('div', 'ui-field__value')
    droneStatus.setAttribute('role', 'status')
    const droneButton = el('button', 'ui-button', '按弹道解算位置')
    droneButton.type = 'button'
    droneWrap.appendChild(droneStatus)
    droneWrap.appendChild(droneButton)

    function describeDroneSite(): string {
      const site = config.droneShipSite
      if (!site) return '固定默认位置（未按弹道布放）'
      // 预置解要与"本次真解出来的"区分开：`SITES.droneShipSolved` 只对默认参数
      // 成立，用户改了质量/推力/增益或开了风之后它就失配了，而面板上一串坐标
      // 看不出这个差别。按引用判等即可——它是 `as const` 冻结对象，任何解算
      // 结果都是 `offsetSite` 新建的对象，不会误命中。
      if (site === SITES.droneShipSolved) {
        return `${site.latitude.toFixed(3)}°, ${site.longitude.toFixed(3)}°（默认参数的预置解）`
      }
      return `${site.latitude.toFixed(3)}°, ${site.longitude.toFixed(3)}°`
    }

    function syncDroneRow(): void {
      const isAsds = config.recoveryMode === 'ASDS'
      droneWrap.hidden = !isAsds
      droneButton.disabled = !isAsds
      droneStatus.textContent = describeDroneSite()
    }

    droneButton.addEventListener('click', () => {
      // 先让浏览器呈现忙碌状态，兼容直接执行解算的同步回调。
      const snapshot = config
      droneButton.disabled = true
      droneStatus.textContent = '解算中…（数秒）'
      requestAnimationFrame(async () => {
        try {
          if (config !== snapshot) {
            droneStatus.textContent = '参数已改变，请按当前参数重新解算'
            return
          }
          const result = await callbacks.onSolveDroneShipPlacement()
          if (config !== snapshot) {
            droneStatus.textContent = '参数已改变，请按当前参数重新解算'
            return
          }
          config = { ...config, droneShipSite: result.site }
          const where = describeDroneSite()
          if (result.converged) {
            droneStatus.textContent = `${where}（残差 ${result.residual.toFixed(0)} m）`
          } else if (result.stalled) {
            droneStatus.textContent = `${where}（已达残差地板 ${result.residual.toFixed(1)} m）`
          } else {
            droneStatus.textContent = `${where}（未收敛，残差 ${(result.residual / 1000).toFixed(1)} km）`
          }
        } catch (error) {
          droneStatus.textContent = error instanceof Error ? error.message : String(error)
        } finally {
          droneButton.disabled = config.recoveryMode !== 'ASDS'
        }
      })
    })

    syncDroneRow()

    // ---- 上升段弹道整定 ----
    // 这两个门限决定 MECO 时的飞行路径角、高度与余料，是上升段弹道形状的主控参数。
    // 改动只在下次飞行生效（本次飞行的 PITCH_KICK 阶段可能已经过去），点重跑即可。
    if (!isShip) {
      const ascentHeader = el('div', 'ui-paramEditor__subheading', '上升段弹道（重跑后生效）')
      body.appendChild(ascentHeader)

      addRange(
        body,
        'Pitch Kick 偏置',
        { min: 1, max: 25, step: 0.5, initial: config.pitchKickAngle / DEG, format: (v) => `${v.toFixed(1)}°` },
        (value) => emit({ pitchKickAngle: value * DEG }),
      )

      addRange(
        body,
        '引力转弯触发',
        { min: 1, max: 25, step: 0.5, initial: config.gravityTurnTrigger / DEG, format: (v) => `${v.toFixed(1)}°` },
        (value) => emit({ gravityTurnTrigger: value * DEG }),
      )
    }

    const gainsHeader = el('div', 'ui-paramEditor__subheading', '姿态控制增益（default，实时生效）')
    body.appendChild(gainsHeader)

    addRange(
      body,
      '比例增益 Kp',
      { min: 0, max: 10, step: 0.1, initial: config.gains.attitudeKp.default, format: (v) => v.toFixed(1) },
      (value) => {
        emit({
          gains: {
            ...config.gains,
            attitudeKp: { ...config.gains.attitudeKp, default: value },
          },
        })
      },
    )

    addRange(
      body,
      '微分增益 Kd',
      { min: 0, max: 15, step: 0.1, initial: config.gains.attitudeKd.default, format: (v) => v.toFixed(1) },
      (value) => {
        emit({
          gains: {
            ...config.gains,
            attitudeKd: { ...config.gains.attitudeKd, default: value },
          },
        })
      },
    )

    const cameraOptions = isFalcon ? CAMERA_OPTIONS : [...CAMERA_OPTIONS, TOWER_CAMERA_OPTION]
    cameraSelect = addSelect(body, '相机视角', cameraOptions, cameraMode, (value) => {
      cameraMode = value
      callbacks.onCameraChange(value)
    })
    cameraSelect.classList.add(CAMERA_SELECT_CLASS)

    addSelect<RenderQuality>(body, '渲染画质', [
      { value: 'high', label: '高画质' },
      { value: 'balanced', label: '流畅优先' },
    ], renderQuality, (value) => {
      renderQuality = value
      callbacks.onRenderQualityChange?.(value)
    }, qualitySelectId)

    addCheckbox(body, '夜间模式', nightMode, (checked) => {
      nightMode = checked
      callbacks.onNightModeChange(checked)
    })
  }

  build()

  function selectMission(mission: MissionId): void {
    // 换任务时按新箭型重建整套参数控件，保留播放倍速。
    config = { ...missionConfig(mission), timeScale: config.timeScale }
    callbacks.onMissionChange(config)
    build()
  }

  function setCameraMode(mode: CameraMode): void {
    cameraMode = mode
    if (cameraSelect) cameraSelect.value = mode
  }

  return {
    element,
    setCameraMode,
    selectMission,
    applyConfig(next) {
      config = { ...next }
      build()
    },
    setTimeScale(timeScale) { config.timeScale = timeScale },
  }
}
