/**
 * 旋转自适应弧形事件轴。
 *
 * 几何与自适应窗口的推导、以及两处实测踩过的自激振荡坑，见
 * docs/11-ui-c-deepening.md §3；本文件照抄 docs/ui-demo/index-v2.html 的
 * `drawArc` / `targetWindow` / `measureLabels` / `clock` 实现，不重新推导。
 *
 * 当前时刻恒定锚在弧顶（θ=0），整条弧随任务时间推进"旋转"——节点因此在屏幕
 * 上自动被拉开，不需要把标签分两层堆叠。
 */

import type { CompanionSnapshot, FlightEvent, MissionId, RecoveryMode, VehicleId } from '@/types'
import { bi, COMPANION_PHASE_LABELS, getLocale } from '@/i18n'
import { bindLocale, el, refreshLocalized, setText } from './localizedDom'
import { createIcon, X } from './icons'
import { attachTooltip } from './tooltip'
import { REWIND_PAUSE_HINT } from './playback'
import { clamp } from '@/core/math'
import { ARC, arcPoint, computeMinGap, computeTargetWindow, lowPassStep, pickShownLabels, thetaOf, type LabelCandidate } from './eventArcGeometry'
export { arcPoint, computeMinGap, computeTargetWindow, lowPassStep, pickShownLabels, thetaOf, type LabelCandidate } from './eventArcGeometry'
import { phaseLabel } from './panels'
import { formatMissionClock } from '@/core/missionClock'
import { formatCountdownClock } from '@/sim/launchCountdown'
export { formatClock } from '@/core/missionClock'
import { mergeTimeline, type ArcNode } from './nominalTimeline'
import './eventArc.css'

export interface EventArcPanel {
  element: HTMLElement
  /** 每帧调用。t 为任务时间 T+ (s) */
  update(t: number, events: readonly FlightEvent[], recoveryMode: RecoveryMode, vehicle?: VehicleId, countdownRemainingS?: number, profile?: MissionId, companion?: CompanionSnapshot): void
  /** 折叠态下弧要停止自适应缩放（省算力），由外壳调用 */
  setCollapsed(collapsed: boolean): void
  readonly popoverOpen: boolean
  closePopover(restoreFocus?: boolean): void
  dispose(): void
}

// ============================================================
// 弧心时钟
// ============================================================

/** 当前任务名小字：最后一个已经过去的节点标签，尚未起飞时用第一个节点。 */
function currentTaskLabel(nodes: readonly ArcNode[], tNow: number, recoveryMode: RecoveryMode): string {
  let label = nodes[0]?.label ?? ''
  let latestTime = -Infinity
  for (const node of nodes) {
    if (recoveryMode === 'NET_CATCH' && node.phase === 'CATCH' && !node.actual) continue
    if (node.t !== null && node.t >= latestTime && node.t <= tNow) {
      label = node.label
      latestTime = node.t
    }
  }
  return label
}

// ============================================================
// DOM 工厂
// ============================================================

const SVG_NS = 'http://www.w3.org/2000/svg'

function svgEl<K extends keyof SVGElementTagNameMap>(
  parent: SVGElement,
  tag: K,
  className?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K]
  if (className) node.setAttribute('class', className)
  parent.appendChild(node)
  return node
}

/** 两点间沿 ARC.R 的圆弧路径（SVG arc 命令），角度先钉到可视范围内。 */
function arcSegmentPath(theta0: number, theta1: number): string {
  const a = arcPoint(clamp(theta0, -ARC.HALF, ARC.HALF))
  const b = arcPoint(clamp(theta1, -ARC.HALF, ARC.HALF))
  return `M ${a.x} ${a.y} A ${ARC.R} ${ARC.R} 0 0 1 ${b.x} ${b.y}`
}

interface NodeVisual {
  id: string
  dot: SVGCircleElement
  text: SVGTextElement
  /** 标签实测像素宽度，未测出前为 0（回退按字符数估算） */
  width: number
}

export function createEventArc(onRewindTo?: (timeS: number) => void): EventArcPanel {
  const element = document.createElement('div')
  element.className = 'ui-arc'
  element.setAttribute('role', 'group')
  const timelineLabel = ['物理仿真时序', 'Sim Timeline'] as const

  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'ui-arc__svg')
  svg.setAttribute('viewBox', `0 ${ARC.TOP - 40} ${ARC.WIDTH} 160`)
  svg.setAttribute('preserveAspectRatio', 'xMidYMin meet')
  element.appendChild(svg)

  const defs = svgEl(svg, 'defs')
  const guideGrad = svgEl(defs, 'linearGradient')
  guideGrad.setAttribute('id', 'ui-arc-guide-fade')
  guideGrad.setAttribute('x1', '0%')
  guideGrad.setAttribute('y1', '0%')
  guideGrad.setAttribute('x2', '100%')
  guideGrad.setAttribute('y2', '0%')
  for (const [offset, opacity] of [['0%', '0'], ['14%', '0.16'], ['50%', '0.22'], ['86%', '0.16'], ['100%', '0']] as const) {
    const stop = svgEl(guideGrad, 'stop')
    stop.setAttribute('offset', offset)
    stop.setAttribute('stop-color', '#ffffff')
    stop.setAttribute('stop-opacity', opacity)
  }

  const arcGuide = svgEl(svg, 'path', 'ui-arc__guide')
  arcGuide.setAttribute('stroke', 'url(#ui-arc-guide-fade)')
  arcGuide.setAttribute('d', arcSegmentPath(-ARC.HALF, ARC.HALF))
  const arcBase = svgEl(svg, 'path', 'ui-arc__base')
  const arcRun = svgEl(svg, 'path', 'ui-arc__run')
  const hit = svgEl(svg, 'path', 'ui-arc__hit')
  hit.setAttribute('d', arcSegmentPath(-ARC.HALF, ARC.HALF))
  const preview = svgEl(svg, 'circle', 'ui-arc__preview')
  const previewTime = svgEl(svg, 'text', 'ui-arc__preview-time')
  svg.setAttribute('tabindex', '-1')
  hidePreview()
  const cursor = svgEl(svg, 'path', 'ui-arc__cursor')
  const cursorDot = svgEl(svg, 'circle', 'ui-arc__cursor-dot')
  cursorDot.setAttribute('r', '4.6')
  const head = arcPoint(0)
  cursor.setAttribute('d', `M ${head.x} ${head.y - 9} L ${head.x} ${head.y + 9}`)
  cursorDot.setAttribute('cx', String(head.x))
  cursorDot.setAttribute('cy', String(head.y))

  // 首帧和任务切换时，按任务时间线建立对应的 SVG 节点。
  let nodes: NodeVisual[] = []
  let currentRecoveryMode: RecoveryMode | null = null
  let currentVehicle: VehicleId | undefined

  function rebuildNodes(arcNodes: readonly ArcNode[], recoveryMode: RecoveryMode, vehicle?: VehicleId): void {
    for (const node of nodes) {
      node.dot.remove()
      node.text.remove()
    }
    nodes = arcNodes.map(({ id, phase, track }) => {
      const dot = svgEl(svg, 'circle', 'ui-arc__dot')
      dot.setAttribute('r', '3.2')
      dot.dataset.phase = phase
      dot.dataset.nodeId = id
      dot.dataset.track = track ?? 'primary'
      const text = svgEl(svg, 'text', 'ui-arc__label')
      if (track === 'companion') {
        dot.classList.add('ui-arc__dot--companion')
        text.classList.add('ui-arc__label--companion')
      }
      dot.addEventListener('click', () => chooseNode(id, dot))
      dot.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        chooseNode(id, dot)
      })
      return { id, dot, text, width: 0 }
    })
    currentRecoveryMode = recoveryMode
    currentVehicle = vehicle
    lastWindowT = null
    // 字体就绪后重测新节点，覆盖首次绘制时的宽度。
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => measureLabels()).catch(() => measureLabels())
    }
  }

  const clock = document.createElement('div')
  clock.className = 'ui-arc__clock'
  const clockTime = document.createElement('div')
  clockTime.className = 'ui-arc__clock-time'
  clockTime.textContent = 'T+00:00:00'
  const clockTask = document.createElement('div')
  clockTask.className = 'ui-arc__clock-task'
  clock.appendChild(clockTime)
  clock.appendChild(clockTask)
  const catchStatus = document.createElement('div')
  catchStatus.className = 'ui-arc__clock-task'
  clock.appendChild(catchStatus)
  element.appendChild(clock)

  const popover = el('div', 'ui-arc__popover')
  popover.hidden = true
  popover.setAttribute('role', 'dialog')
  bindLocale(popover, ['进度回退', 'Rewind'], 'aria-label')
  const nativePopover = typeof popover.showPopover === 'function'
  if (nativePopover) popover.setAttribute('popover', 'manual')
  const close = el('button', 'ui-button ui-button--icon-only ui-arc__close')
  close.type = 'button'
  close.append(createIcon(X, { size: 14 }))
  bindLocale(close, ['关闭气泡', 'Close popover'], 'aria-label')
  attachTooltip(close, ['关闭气泡', 'Close popover'], { shortcut: 'Esc', placement: 'top' })
  const details = el('div', 'ui-arc__popover-details')
  const targetPhase = el('strong')
  const targetClock = el('time')
  const rewindDuration = el('span', 'ui-arc__rewind-duration')
  details.append(targetPhase, targetClock, rewindDuration)
  const hint = el('p')
  hint.setAttribute('aria-live', 'polite')
  const actions = el('div', 'ui-arc__popover-actions')
  const confirm = el('button', 'ui-button ui-arc__confirm', ['确认回退', 'Confirm Rewind'])
  const cancel = el('button', 'ui-button ui-arc__cancel', ['取消', 'Cancel'])
  confirm.type = cancel.type = 'button'
  actions.append(cancel, confirm)
  popover.append(close, details, hint, actions)
  element.append(popover)

  let selected: { target: number; past: boolean; nodeId?: string; event?: FlightEvent; from: SVGElement; x: number; y: number } | undefined
  let currentTime = 0
  let interactive = false

  function closePopover(restoreFocus = false): void {
    const from = selected?.from
    selected = undefined
    if (popover.hidden) return
    if (nativePopover) popover.hidePopover()
    popover.hidden = true
    document.removeEventListener('click', onOutsideClick, true)
    window.removeEventListener('keydown', onEscape, true)
    if (restoreFocus) from?.focus({ preventScroll: true })
  }

  function onOutsideClick(event: MouseEvent): void {
    if (event.target instanceof Node && !popover.contains(event.target)) closePopover()
  }

  function onEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    event.stopImmediatePropagation()
    closePopover(true)
  }

  close.addEventListener('click', () => closePopover(true))
  cancel.addEventListener('click', () => closePopover(true))
  confirm.addEventListener('click', () => {
    const target = selected?.target
    if (!selected?.past || target === undefined || target >= currentTime || !interactive) return
    closePopover(true)
    onRewindTo?.(target)
  })

  function updatePopover(position = false): void {
    if (!selected) return
    const { target, past, nodeId, event, x, y } = selected
    const wasPast = !details.hidden
    details.hidden = actions.hidden = confirm.hidden = !past
    if (past) {
      const node = byId.get(nodeId ?? event?.phase ?? '')
      const label = event?.companionPhase ? bi(...COMPANION_PHASE_LABELS[event.companionPhase])
        : node?.label ?? (event ? phaseLabel(event.phase) : currentTaskLabel(arcNodes, target, currentRecoveryMode!))
      setText(targetPhase, label)
      setText(targetClock, formatMissionClock(target, currentVehicle, true))
      setText(rewindDuration, `-${Math.max(0, currentTime - target).toFixed(1)} s`)
    }
    if (past !== wasPast || !hint.textContent) bindLocale(hint, past ? REWIND_PAUSE_HINT
      : ['仅支持回退到已飞过时刻，不可向前跳转。', 'Only past flight times can be selected.'])
    if (position) {
      const rect = popover.getBoundingClientRect()
      popover.style.left = `${clamp(x - rect.width / 2, 8, Math.max(8, window.innerWidth - rect.width - 8))}px`
      popover.style.top = `${Math.max(8, y - rect.height - 10)}px`
    }
  }

  function openPopover(target: number, x: number, y: number, from: SVGElement, nodeId?: string): void {
    closePopover()
    hidePreview()
    const past = target < currentTime
    let event: FlightEvent | undefined
    if (past && nodeId === undefined && previousEvents) {
      for (let i = previousEvents.length - 1; i >= 0; i--) {
        const entry = previousEvents[i]!
        if (entry.t <= target) { event = entry; break }
      }
    }
    selected = { target, past, nodeId, event, from, x, y }
    popover.hidden = false
    if (nativePopover) popover.showPopover()
    updatePopover(true)
    document.addEventListener('click', onOutsideClick, true)
    window.addEventListener('keydown', onEscape, true)
    const firstAction = past ? cancel : close
    firstAction.focus({ preventScroll: true })
  }

  function hitPosition(event: MouseEvent) {
    const rect = svg.getBoundingClientRect()
    const scale = Math.min(rect.width / ARC.WIDTH, rect.height / 160)
    if (scale <= 0) return
    const left = rect.left + (rect.width - ARC.WIDTH * scale) / 2
    const offset = (event.clientX - left) / scale - ARC.CX
    const theta = Math.asin(clamp(offset / ARC.R, -Math.sin(ARC.HALF), Math.sin(ARC.HALF)))
    const rawTarget = currentTime + theta / ARC.HALF * winSec / 2
    if (rawTarget < -1) return
    const target = Math.max(0, rawTarget)
    const { x, y } = arcPoint(clamp(thetaOf(target, currentTime, winSec), -ARC.HALF, ARC.HALF))
    return { target, x, y, clientX: left + x * scale, clientY: rect.top + (y - ARC.TOP + 40) * scale }
  }

  function hidePreview(): void {
    preview.setAttribute('visibility', 'hidden')
    previewTime.setAttribute('visibility', 'hidden')
    hit.classList.remove('ui-arc__hit--past')
  }

  hit.addEventListener('pointermove', event => {
    const point = interactive && !selected ? hitPosition(event) : undefined
    if (!point || point.target >= currentTime) { hidePreview(); return }
    hit.classList.add('ui-arc__hit--past')
    preview.setAttribute('cx', String(point.x))
    preview.setAttribute('cy', String(point.y))
    preview.setAttribute('visibility', 'visible')
    previewTime.setAttribute('x', String(clamp(point.x, 130, ARC.WIDTH - 130)))
    previewTime.setAttribute('y', String(point.y - 34))
    previewTime.setAttribute('visibility', 'visible')
    setText(previewTime, formatMissionClock(point.target, currentVehicle, true))
  })
  hit.addEventListener('pointerleave', hidePreview)
  hit.addEventListener('click', event => {
    const point = interactive ? hitPosition(event) : undefined
    if (point) openPopover(point.target, point.clientX, point.clientY, svg)
  })

  function chooseNode(id: string, dot: SVGCircleElement): void {
    if (!interactive || !dot.hasAttribute('tabindex')) return
    const target = byId.get(id)?.t
    if (target === undefined || target === null) return
    const rect = dot.getBoundingClientRect()
    openPopover(target, rect.left + rect.width / 2, rect.top + rect.height / 2, dot, id)
  }

  let collapsed = false
  let winSec = computeTargetWindow(computeMinGap([], 0))
  // 记录上一次真正推进过窗口平滑的时刻。低通滤波每调用一次就朝目标值挪一步，
  // 若不加这道门，同一个 t 被连续 update() 两次（幂等性断言正是这么测的）
  // winSec 会继续往目标滑，第二次渲染结果就会和第一次不一样——这不是画面
  // 意义上的"动画"，只是滤波器还没收敛，必须按 t 是否真的前进来门控。
  let lastWindowT: number | null = null

  /**
   * 标签更新后测量宽度，字体就绪时再测一次。
   * jsdom 没有 `getComputedTextLength`，退回按字符数估算——与 demo 同一常数。
   */
  function measureLabels(): void {
    for (const node of nodes) {
      const label = node.text.textContent ?? ''
      try {
        node.width = node.text.getComputedTextLength()
      } catch {
        node.width = label.length * 6.4
      }
    }
  }

  let arcWidth = 0
  let labelRadius = ARC.R + 21
  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        const width = svg.getBoundingClientRect().width
        if (width <= 0 || width === arcWidth) return
        arcWidth = width
        const scale = ARC.WIDTH / width
        const topPadding = Math.max(40, 16 * scale)
        labelRadius = ARC.R + Math.max(21, 9 * scale)
        svg.setAttribute('viewBox', `0 ${ARC.TOP - topPadding} ${ARC.WIDTH} ${topPadding + 92}`)
        element.style.setProperty('--arc-svg-scale', String(scale))
        measureLabels()
      })
    : null
  resizeObserver?.observe(element)

  // 构造时 `nodes` 还是空数组（recoveryMode 要到首次 update() 才知道），字体
  // 就绪回调改由 rebuildNodes() 在建出节点后按需重新排队，这里不用再注册一次。

  function updateClock(t: number, arcNodes: readonly ArcNode[], recoveryMode: RecoveryMode, vehicle?: VehicleId, countdownRemainingS?: number, companion?: CompanionSnapshot): void {
    setText(clockTime, countdownRemainingS === undefined
      ? formatMissionClock(t, vehicle)
      : formatCountdownClock(countdownRemainingS))
    const boosterLanded = companion && byId.get('TOUCHDOWN')?.actual
    setText(clockTask, boosterLanded ? bi(...COMPANION_PHASE_LABELS[companion.phase]) : currentTaskLabel(arcNodes, t, recoveryMode))
    setText(catchStatus, vehicle === 'STARSHIP' && arcNodes.some(n => n.phase === 'CATCH' && n.t === null)
      ? bi('捕获时间待验证', 'Catch time pending') : '')
  }

  let previousProfile: MissionId | undefined
  let previousEvents: readonly FlightEvent[] | undefined
  let eventCount = -1
  let locale = getLocale()
  let arcNodes: ArcNode[] = []
  let times: number[] = []
  const byId = new Map<string, ArcNode>()

  function update(t: number, events: readonly FlightEvent[], recoveryMode: RecoveryMode, vehicle?: VehicleId, countdownRemainingS?: number, profile?: MissionId, companion?: CompanionSnapshot): void {
    const missionChanged = recoveryMode !== currentRecoveryMode || vehicle !== currentVehicle || profile !== previousProfile
    if (missionChanged || t < currentTime || countdownRemainingS !== undefined) {
      closePopover()
      hidePreview()
    }
    currentTime = t
    interactive = !!onRewindTo && !collapsed && t > 0 && countdownRemainingS === undefined
    element.classList.toggle('ui-arc--interactive', interactive)
    // 事件缓冲只追加，重置会换数组。标签和节点时刻只在事件、任务或语言变化时重算。
    const localeChanged = locale !== getLocale()
    if (missionChanged || previousEvents !== events || eventCount !== events.length || localeChanged) {
      arcNodes = mergeTimeline(events, recoveryMode, vehicle, profile)
      previousProfile = profile
      times = arcNodes.flatMap(n => n.t === null ? [] : [n.t]).sort((a, b) => a - b)
      byId.clear()
      for (const node of arcNodes) byId.set(node.id, node)
      previousEvents = events
      eventCount = events.length
      locale = getLocale()
      bindLocale(element, timelineLabel, 'aria-label')
    }
    if (missionChanged) rebuildNodes(arcNodes, recoveryMode, vehicle)

    // 折叠态停止自适应缩放：不重算窗口、不重画节点/标签，只保留时钟——
    // 这是折叠态"省算力"的全部内容，弧本身在折叠时也不可见。
    if (collapsed) {
      updateClock(t, arcNodes, recoveryMode, vehicle, countdownRemainingS, companion)
      return
    }

    let labelsChanged = false
    for (const node of nodes) {
      const label = byId.get(node.id)?.label ?? node.id
      if (node.text.textContent === label) continue
      node.text.textContent = label
      labelsChanged = true
    }
    if (labelsChanged) measureLabels()

    if (t !== lastWindowT) {
      const target = computeTargetWindow(computeMinGap(times, t))
      winSec = lowPassStep(winSec, target)
      lastWindowT = t
    }

    const capsuleTouchdown = byId.get('CAPSULE_TOUCHDOWN')
    const touchdown = capsuleTouchdown?.t != null
      ? capsuleTouchdown.actual ? capsuleTouchdown.t : Math.max(t, capsuleTouchdown.t)
      : byId.get('CATCH')?.t ?? byId.get('TOUCHDOWN')?.t ?? Math.max(t, ...times)
    arcBase.setAttribute('d', arcSegmentPath(thetaOf(0, t, winSec), thetaOf(touchdown, t, winSec)))
    const runEnd = Math.min(t, touchdown)
    arcRun.setAttribute('d', arcSegmentPath(thetaOf(0, t, winSec), thetaOf(runEnd, t, winSec)))
    arcRun.style.display = t > 0 ? '' : 'none'

    const candidates: LabelCandidate[] = []
    const thetaById = new Map<string, number>()
    for (const node of nodes) {
      const time = byId.get(node.id)?.t
      if (time === null || time === undefined) continue
      const theta = thetaOf(time, t, winSec)
      thetaById.set(node.id, theta)
      if (Math.abs(theta) > ARC.HALF * 1.02) continue
      const half = (node.width || node.text.textContent!.length * 6.4) / 2
      const { x } = arcPoint(theta, labelRadius)
      if (x - half < 0 || x + half > ARC.WIDTH) continue
      candidates.push({ id: node.id, theta, x, halfWidth: half })
    }
    const shown = pickShownLabels(candidates)

    for (const node of nodes) {
      const arcNode = byId.get(node.id)
      if (arcNode?.t === null || arcNode?.t === undefined) {
        node.dot.style.opacity = '0'
        node.dot.removeAttribute('tabindex')
        node.text.style.opacity = '0'
        node.dot.classList.remove('ui-arc__dot--actual', 'ui-arc__dot--done')
        node.text.classList.remove('ui-arc__label--done')
        continue
      }
      const theta = thetaById.get(node.id) ?? 0
      const withinArc = Math.abs(theta) <= ARC.HALF * 1.02
      const fade = withinArc ? clamp((ARC.HALF * 1.02 - Math.abs(theta)) / (ARC.HALF * 0.24), 0, 1) : 0
      const dotPoint = arcPoint(theta)

      node.dot.setAttribute('cx', String(dotPoint.x))
      node.dot.setAttribute('cy', String(dotPoint.y))
      const done = t >= arcNode.t && (recoveryMode !== 'NET_CATCH' || arcNode.phase !== 'CATCH' || arcNode.actual)
      node.dot.classList.toggle('ui-arc__dot--actual', arcNode.actual)
      node.dot.classList.toggle('ui-arc__dot--done', done)
      node.dot.style.opacity = withinArc ? String(fade) : '0'
      if (interactive && withinArc && fade > 0) {
        node.dot.setAttribute('role', 'button')
        node.dot.setAttribute('tabindex', '0')
        node.dot.setAttribute('aria-haspopup', 'dialog')
        node.dot.setAttribute('aria-label', `${arcNode.label} ${formatMissionClock(arcNode.t, vehicle, true)}`)
      } else {
        node.dot.removeAttribute('tabindex')
        node.dot.removeAttribute('role')
        node.dot.removeAttribute('aria-haspopup')
      }

      const labelPoint = arcPoint(theta, labelRadius)
      node.text.setAttribute('x', String(labelPoint.x))
      node.text.setAttribute('y', String(labelPoint.y))
      node.text.setAttribute('transform', `rotate(${(theta * 180) / Math.PI} ${labelPoint.x} ${labelPoint.y})`)
      node.text.classList.toggle('ui-arc__label--done', done)
      node.text.style.opacity = withinArc && shown.has(node.id) ? String(fade) : '0'
    }

    updateClock(t, arcNodes, recoveryMode, vehicle, countdownRemainingS, companion)
    if (selected) {
      if (localeChanged) refreshLocalized(popover)
      updatePopover(localeChanged)
    }
  }

  function setCollapsed(next: boolean): void {
    collapsed = next
    element.classList.toggle('ui-arc--collapsed', next)
    if (next) closePopover()
  }

  function dispose(): void {
    closePopover()
    resizeObserver?.disconnect()
    element.remove()
  }

  return { element, update, setCollapsed, get popoverOpen() { return !popover.hidden }, closePopover, dispose }
}
