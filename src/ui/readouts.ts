/**
 * 左浮层制导四项与剖面 sparkline，转播带的四只圆弧仪表。
 *
 * 仪表标签在上、大数居中、单位在下。Sparkline 只画趋势线和末端橙点。
 *
 * update() 每帧调用，只改 textContent/className/canvas 像素，不重建 DOM——
 * 唯一例外是 canvas 的像素尺寸随容器宽度变化时才会被动改写（与 charts.ts 同策略）。
 */

import { clamp } from '@/core/math'
import type { DerivedState, GuidanceCommand, VehicleState } from '@/types'
import type { TelemetryView } from '@/sim/telemetry'
import { formatNumber } from './panels'
import './readouts.css'

export interface ReadoutsPanel {
  leftElement: HTMLElement
  capsuleElement: HTMLElement
  update(
    state: VehicleState,
    derived: DerivedState,
    command: GuidanceCommand,
    telemetry: TelemetryView,
  ): void
  dispose(): void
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

// ============================================================
// 圆弧仪表
// ============================================================

interface Capsule {
  element: HTMLElement
  update(value: number, arcValue?: number): void
}

function createCapsule(label: string, unit: string, fullScale: number): Capsule {
  const element = el('div', 'ui-capsule')
  const arc = 'M 22 82 A 42 42 0 1 1 78 82'
  element.innerHTML = `
    <svg class="ui-capsule__arc" viewBox="0 0 100 100" aria-hidden="true">
      <path class="ui-capsule__track" d="${arc}" />
      <path class="ui-capsule__progress" d="${arc}" pathLength="100" stroke-dasharray="100 100" stroke-dashoffset="100" />
    </svg>`
  const progress = element.querySelector('.ui-capsule__progress')!
  const figures = el('div', 'ui-capsule__figures')
  const value = el('span', 'ui-capsule__value', '—')
  figures.append(el('span', 'ui-capsule__label', label), value, el('span', 'ui-capsule__unit', unit))
  element.appendChild(figures)

  return {
    element,
    update(reading, arcValue = reading) {
      value.textContent = formatNumber(reading, 1)
      const fraction = Number.isFinite(arcValue) ? clamp(arcValue / fullScale, 0, 1) : 0
      progress.setAttribute('stroke-dashoffset', String(100 - 100 * fraction))
    },
  }
}

// ============================================================
// 制导四项
// ============================================================

interface GuidanceRow {
  row: HTMLElement
  value: HTMLElement
}

function createGuidanceRow(label: string, unit: string): GuidanceRow {
  const row = el('div', 'ui-guidance__row')
  row.appendChild(el('span', 'ui-guidance__label', label))
  const value = el('span', 'ui-guidance__value', '—')
  row.appendChild(value)
  if (unit) row.appendChild(el('span', 'ui-guidance__unit', unit))
  return { row, value }
}

// ============================================================
// 剖面 sparkline
// ============================================================

interface Sparkline {
  wrap: HTMLElement
  canvas: HTMLCanvasElement
}

function createSparkline(label: string): Sparkline {
  const wrap = el('div', 'ui-sparkline')
  wrap.appendChild(el('span', 'ui-sparkline__label', label))
  const canvas = el('canvas', 'ui-sparkline__canvas')
  wrap.appendChild(canvas)
  return { wrap, canvas }
}

/**
 * 单条 sparkline 绘制：1.2px 白线 + 末端橙点，无坐标轴无边框无网格。
 *
 * `samples()` 最多 2000 点，先按容器宽度抽稀再画——否则密集折线在窄容器里
 * 会被抖成一坨，且逐点绘制在 60 fps 下也没有必要。
 */
function drawSparkline(canvas: HTMLCanvasElement, allValues: readonly number[]): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return // jsdom 下 getContext('2d') 返回 null，测试环境必须容错

  const dpr = window.devicePixelRatio || 1
  const width = canvas.clientWidth || 160
  const height = canvas.clientHeight || 32
  const pixelWidth = Math.max(1, Math.round(width * dpr))
  const pixelHeight = Math.max(1, Math.round(height * dpr))
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  if (allValues.length === 0) return

  // 按目标像素宽度抽稀，避免把上千个采样点全部逐一描点。
  const maxPoints = Math.max(20, Math.floor(width))
  const step = Math.max(1, Math.floor(allValues.length / maxPoints))
  const values: number[] = []
  for (let i = 0; i < allValues.length; i += step) values.push(allValues[i]!)
  if (values[values.length - 1] !== allValues[allValues.length - 1]) {
    values.push(allValues[allValues.length - 1]!)
  }
  if (values.length < 2) return

  let min = Infinity
  let max = -Infinity
  for (const v of values) {
    if (v < min) min = v
    if (v > max) max = v
  }
  if (max - min < 1e-9) max = min + 1

  const pad = 2
  const x = (i: number) => (i / (values.length - 1)) * width
  const y = (v: number) => height - pad - ((v - min) / (max - min)) * (height - pad * 2)

  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 1.2
  ctx.beginPath()
  values.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))))
  ctx.stroke()

  ctx.fillStyle = '#FF8A1E'
  ctx.beginPath()
  ctx.arc(x(values.length - 1), y(values[values.length - 1]!), 2.4, 0, Math.PI * 2)
  ctx.fill()
}

// ============================================================
// createReadouts
// ============================================================

export function createReadouts(): ReadoutsPanel {
  // ---- 左浮层：制导四项 ----
  const leftElement = el('div', 'ui-readouts-left')

  const guidance = el('div', 'ui-guidance')
  const tGo = createGuidanceRow('t_go', 's')
  const zem = createGuidanceRow('ZEM', 'm')
  const zev = createGuidanceRow('ZEV', 'm/s')
  const margin = createGuidanceRow('减速余量', 'm/s')
  guidance.appendChild(tGo.row)
  guidance.appendChild(zem.row)
  guidance.appendChild(zev.row)
  guidance.appendChild(margin.row)
  leftElement.appendChild(guidance)

  // ---- 左浮层：3 条剖面 sparkline ----
  const sparklines = el('div', 'ui-sparklines')
  const altitudeSpark = createSparkline('高度')
  const speedSpark = createSparkline('速度')
  const propellantSpark = createSparkline('推进剂')
  sparklines.appendChild(altitudeSpark.wrap)
  sparklines.appendChild(speedSpark.wrap)
  sparklines.appendChild(propellantSpark.wrap)
  leftElement.appendChild(sparklines)

  // ---- 转播带右侧：速度、高度、下降率、航程 ----
  const capsuleElement = el('div', 'ui-capsules')
  const speedCapsule = createCapsule('SPEED', 'm/s', 2500)
  const altitudeCapsule = createCapsule('ALTITUDE', 'km', 150)
  const descentCapsule = createCapsule('DESCENT', 'm/s', 500)
  const downrangeCapsule = createCapsule('DOWNRANGE', 'km', 100)
  capsuleElement.appendChild(speedCapsule.element)
  capsuleElement.appendChild(altitudeCapsule.element)
  capsuleElement.appendChild(descentCapsule.element)
  capsuleElement.appendChild(downrangeCapsule.element)

  function update(
    _state: VehicleState,
    derived: DerivedState,
    command: GuidanceCommand,
    telemetry: TelemetryView,
  ): void {
    // SPEED 胶囊显示的是广播层的"对地速度"，不是 ECI 惯性速度——
    // 后者含地球自转牵连（卡纳维拉尔角约 409 m/s），箭体停在地面上时
    // derived.speed 仍是这个非零常数，而 derived.groundSpeed 才会归零。
    // 同一类参考系错误已在 docs/06 的 D12 / E54 栽过一次（速度-高度图）。
    speedCapsule.update(derived.groundSpeed)
    altitudeCapsule.update(derived.altitude / 1000)
    descentCapsule.update(derived.verticalSpeed, Math.abs(derived.verticalSpeed))
    downrangeCapsule.update(derived.downrange / 1000)

    const debug = command.debug
    tGo.value.textContent = formatNumber(debug.tGo, 1)
    zem.value.textContent = formatNumber(debug.zem, 1)
    zev.value.textContent = formatNumber(debug.zev, 1)
    margin.value.textContent = formatNumber(debug.ignitionMargin, 1)

    // 约束饱和时这四项同属一次决策，一起转橙——不逐字段拆分哪条约束对应
    // 哪个数字，那种精细归因意义不大，反而增加读者的解码负担。
    const alert = debug.saturated.length > 0
    tGo.row.classList.toggle('ui-guidance__row--alert', alert)
    zem.row.classList.toggle('ui-guidance__row--alert', alert)
    zev.row.classList.toggle('ui-guidance__row--alert', alert)
    margin.row.classList.toggle('ui-guidance__row--alert', alert)

    if (leftElement.hidden) return
    const samples = telemetry.samples()
    drawSparkline(altitudeSpark.canvas, samples.map((s) => s.derived.altitude))
    drawSparkline(speedSpark.canvas, samples.map((s) => s.derived.groundSpeed))
    drawSparkline(propellantSpark.canvas, samples.map((s) => s.state.mProp))
  }

  function dispose(): void {
    // 无事件监听、无计时器，留空以满足接口；canvas 由 DOM 移除时一并回收。
  }

  return { leftElement, capsuleElement, update, dispose }
}
