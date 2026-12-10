// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  arcPoint,
  computeMinGap,
  computeTargetWindow,
  createEventArc,
  formatClock,
  lowPassStep,
  pickShownLabels,
  thetaOf,
  type LabelCandidate,
} from './eventArc'
import { mergeTimeline } from './nominalTimeline'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createSimulation } from '@/sim/simulation'
import type { FlightEvent } from '@/types'
import { missionConfig } from '@/vehicle/missions'

const HALF = 0.235

it('倒计时显示 T− 时钟，归零后的下一帧恢复任务时钟', () => {
  const panel = createEventArc()
  const clock = panel.element.querySelector('.ui-arc__clock-time')!
  panel.update(0, [], 'RTLS', 'FALCON9', 4.99)
  expect(clock.textContent).toBe('T-00:05')
  panel.setCollapsed(true)
  panel.update(0, [], 'RTLS', 'FALCON9', 0)
  expect(clock.textContent).toBe('T-00:00')
  panel.update(0.01, [], 'RTLS', 'FALCON9')
  expect(clock.textContent).toBe('T+00:00:00')
  panel.dispose()
})

it('飞船 EI 时钟展示标称五阶段与捕获节点，切换任务会重建', ({ onTestFinished }) => {
  setLocale('en')
  const panel = createEventArc()
  onTestFinished(() => { panel.dispose(); resetLocaleForTests() })
  panel.update(1076, [], 'TOWER_CATCH', 'STARSHIP')
  expect(panel.element.querySelector('.ui-arc__clock-time')!.textContent).toBe('EI+17:56')
  expect(panel.element.textContent).not.toContain('捕获时间待验证')
  const labels = [...panel.element.querySelectorAll('.ui-arc__label')].map(n => n.textContent)
  expect(labels).toEqual(['ENTRY', 'BELLY', 'FLIP', 'LANDING', 'CATCH'])
  const catchDot = panel.element.querySelectorAll('.ui-arc__dot')[4]!
  expect(catchDot.classList.contains('ui-arc__dot--done')).toBe(false)
  expect(catchDot.classList.contains('ui-arc__dot--actual')).toBe(false)
  expect(panel.element.innerHTML).not.toMatch(/NaN|Infinity/)
  panel.update(1087, [{ t: 1087, phase: 'CATCH', label: 'caught', snapshot: snapshot() }], 'TOWER_CATCH', 'STARSHIP')
  expect(catchDot.classList.contains('ui-arc__dot--actual')).toBe(true)
  panel.update(0, [], 'TOWER_CATCH', 'SUPER_HEAVY')
  expect(panel.element.querySelectorAll('.ui-arc__dot').length).toBe(8)
  expect(panel.element.querySelector('.ui-arc__clock-time')!.textContent).toBe('T+00:00:00')
  panel.update(3661, [], 'TOWER_CATCH', 'STARSHIP')
  expect(panel.element.querySelector('.ui-arc__clock-time')!.textContent).toBe('EI+61:01')
})

it('同一任务切换语言后更新节点和物理仿真时序标识', ({ onTestFinished }) => {
  const panel = createEventArc()
  onTestFinished(() => { panel.dispose(); resetLocaleForTests() })
  const events: FlightEvent[] = []
  const label = () => panel.element.querySelector('.ui-arc__label')!.textContent
  panel.update(0, events, 'RTLS', 'FALCON9')
  expect(label()).toBe('起飞')
  expect(panel.element.getAttribute('aria-label')).toBe('物理仿真时序')
  setLocale('en')
  panel.update(0, events, 'RTLS', 'FALCON9')
  expect(label()).toBe('LIFTOFF')
  expect(panel.element.getAttribute('aria-label')).toBe('Sim Timeline')
})

it('过去弧段与节点可确认回退，未来半弧与取消动作不回调', ({ onTestFinished }) => {
  setLocale('en')
  const rewind = vi.fn()
  const panel = createEventArc(rewind)
  document.body.append(panel.element)
  onTestFinished(() => { panel.dispose(); resetLocaleForTests() })
  const svg = panel.element.querySelector<SVGSVGElement>('svg')!
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 500, 1560, 160))
  const events: FlightEvent[] = [
    { t: 98, phase: 'MECO', label: 'Main Engine Cutoff', snapshot: snapshot() },
    { t: 101, phase: 'SEPARATION', label: 'Stage Separation', snapshot: snapshot() },
  ]
  panel.update(120, events, 'RTLS', 'FALCON9')
  const hit = panel.element.querySelector('.ui-arc__hit')!
  const popover = panel.element.querySelector<HTMLElement>('.ui-arc__popover')!
  const clickArc = (theta: number) => hit.dispatchEvent(new MouseEvent('click', {
    bubbles: true, clientX: Math.round(arcPoint(theta).x), clientY: 550,
  }))

  clickArc(-0.01)
  expect(popover.hidden).toBe(false)
  expect(popover.textContent).toContain('Separation')
  expect(popover.textContent).toMatch(/T\+01:\d\d/)
  expect(popover.textContent).toMatch(/-\d+\.\d s/)
  popover.querySelector<HTMLButtonElement>('.ui-arc__cancel')!.click()
  expect(popover.hidden).toBe(true)
  expect(rewind).not.toHaveBeenCalled()

  const meco = panel.element.querySelector<SVGCircleElement>('[data-phase="MECO"]')!
  meco.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(popover.textContent).toContain('T+01:38')
  popover.querySelector<HTMLButtonElement>('.ui-arc__confirm')!.click()
  expect(rewind).toHaveBeenCalledExactlyOnceWith(98)

  clickArc(0.1)
  expect(popover.textContent).toContain('past flight')
  expect(popover.querySelector<HTMLButtonElement>('.ui-arc__confirm')!.hidden).toBe(true)
  document.body.click()
  expect(popover.hidden).toBe(true)
  clickArc(-0.03)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(popover.hidden).toBe(true)
  clickArc(-0.03)
  panel.update(0, [], 'RTLS', 'FALCON9', 4)
  expect(popover.hidden).toBe(true)
  clickArc(-0.03)
  expect(popover.hidden).toBe(true)
  expect(rewind).toHaveBeenCalledTimes(1)
})

function snapshot() {
  return { altitude: 0, speed: 0, mach: 0, dynamicPressure: 0, mass: 0 }
}

it('网系事件弧以实际判定替换标称捕获节点，并即时切换双语', ({ onTestFinished }) => {
  const panel = createEventArc()
  onTestFinished(() => { panel.dispose(); resetLocaleForTests() })
  const task = panel.element.querySelector('.ui-arc__clock-task')!
  panel.update(546, [], 'NET_CATCH', 'CZ10B')
  expect(panel.element.textContent).toContain('网系捕获')
  expect(task.textContent).toBe('回收点火')

  const events: FlightEvent[] = [{ t: 548, phase: 'CATCH', label: 'Catch - HARD_CATCH', snapshot: snapshot() }]
  panel.update(548, events, 'NET_CATCH', 'CZ10B')
  expect(task.textContent).toBe('网系硬捕获')
  expect(panel.element.querySelectorAll('.ui-arc__dot--actual')).toHaveLength(1)
  setLocale('en')
  panel.update(548, events, 'NET_CATCH', 'CZ10B')
  expect(task.textContent).toBe('Hard Net Catch')
})

it('新谢泼德以独立节点显示载人舱事件，从标称空心点切到实测点并支持回退', ({ onTestFinished }) => {
  const rewind = vi.fn()
  const panel = createEventArc(rewind)
  onTestFinished(() => { panel.dispose(); resetLocaleForTests() })
  setLocale('zh')
  document.body.append(panel.element)
  const events: FlightEvent[] = []
  panel.update(525, events, 'RTLS', 'NEW_SHEPARD')
  const dot = (id: string) => panel.element.querySelector<SVGCircleElement>(`[data-node-id="${id}"]`)!
  const drogue = dot('CAPSULE_DROGUE')
  const main = dot('CAPSULE_MAIN_CHUTE')
  const booster = dot('TOUCHDOWN')
  const touchdown = dot('CAPSULE_TOUCHDOWN')
  expect(panel.element.querySelectorAll('.ui-arc__dot')).toHaveLength(9)
  expect(panel.element.querySelectorAll('.ui-arc__dot--companion[data-track="companion"]')).toHaveLength(3)
  expect(panel.element.querySelectorAll('.ui-arc__label--companion')).toHaveLength(3)
  expect(panel.element.querySelector('[data-phase="LEG_DEPLOY"]')).toBeNull()
  expect(main.classList.contains('ui-arc__dot--actual')).toBe(false)
  expect(booster.dataset.track).toBe('primary')

  events.push(
    { t: 484, phase: 'LANDING_BURN', companionPhase: 'DROGUE_DESCENT', label: 'Drogue', snapshot: snapshot() },
    { t: 499, phase: 'TOUCHDOWN', label: 'Booster Touchdown', snapshot: snapshot() },
    { t: 517.5, phase: 'TOUCHDOWN', companionPhase: 'MAIN_CHUTE_DESCENT', label: 'Main', snapshot: snapshot() },
  )
  panel.update(525, events, 'RTLS', 'NEW_SHEPARD')
  expect([drogue, booster, main].every(node => node.classList.contains('ui-arc__dot--actual'))).toBe(true)
  expect(touchdown.classList.contains('ui-arc__dot--actual')).toBe(false)
  expect(main.getAttribute('aria-label')).toBe('主伞展开 T+08:37')

  main.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  const popover = panel.element.querySelector<HTMLElement>('.ui-arc__popover')!
  expect(popover.hidden).toBe(false)
  expect(popover.querySelector('strong')?.textContent).toBe('主伞展开')
  expect(popover.querySelector('time')?.textContent).toBe('T+08:37')
  setLocale('en')
  panel.update(525, events, 'RTLS', 'NEW_SHEPARD')
  expect(popover.querySelector('strong')?.textContent).toBe('MAIN CHUTE')
  popover.querySelector<HTMLButtonElement>('.ui-arc__confirm')!.click()
  expect(rewind).toHaveBeenCalledExactlyOnceWith(517.5)

  panel.update(500, events.slice(0, 2), 'RTLS', 'NEW_SHEPARD')
  expect(main.classList.contains('ui-arc__dot--actual')).toBe(false)
  panel.update(0, [], 'RTLS', 'FALCON9')
  expect(panel.element.querySelectorAll('.ui-arc__dot')).toHaveLength(8)
  expect(panel.element.querySelector('.ui-arc__dot--companion')).toBeNull()
})

it('新谢泼德弧心在推进触地后显示载人舱相位，弧线在实测载人舱触地处结束', ({ onTestFinished }) => {
  const panel = createEventArc()
  onTestFinished(() => { panel.dispose(); resetLocaleForTests() })
  setLocale('zh')
  const companion = createSimulation(missionConfig('NS_SUBORBITAL')).companion!
  const events: FlightEvent[] = [
    { t: 498.865, phase: 'TOUCHDOWN', label: 'Booster Touchdown', snapshot: snapshot() },
    { t: 515.05, phase: 'TOUCHDOWN', companionPhase: 'MAIN_CHUTE_DESCENT', label: 'Main', snapshot: snapshot() },
    { t: 659.815, phase: 'TOUCHDOWN', companionPhase: 'RETRO_CUSHION', label: 'Retro', snapshot: snapshot() },
  ]
  const task = panel.element.querySelector('.ui-arc__clock-task')!
  panel.update(659.815, events, 'RTLS', 'NEW_SHEPARD', undefined, 'NS_SUBORBITAL', { ...companion, phase: 'RETRO_CUSHION' })
  expect(task.textContent).toBe('反推缓冲')
  events.push({ t: 660.068, phase: 'TOUCHDOWN', companionPhase: 'TOUCHDOWN', label: 'Capsule Touchdown', snapshot: snapshot() })
  panel.update(660.1, events, 'RTLS', 'NEW_SHEPARD', undefined, 'NS_SUBORBITAL', { ...companion, phase: 'TOUCHDOWN' })
  expect(task.textContent).toBe('触地')
  const capsule = panel.element.querySelector('[data-node-id="CAPSULE_TOUCHDOWN"]')!
  expect(capsule.classList.contains('ui-arc__dot--actual')).toBe(true)
  const end = ` ${capsule.getAttribute('cx')} ${capsule.getAttribute('cy')}`
  expect(panel.element.querySelector('.ui-arc__base')!.getAttribute('d')?.endsWith(end)).toBe(true)
  expect(panel.element.querySelector('.ui-arc__run')!.getAttribute('d')?.endsWith(end)).toBe(true)
})

describe('computeMinGap / computeTargetWindow —— 固定前瞻窗，不自激振荡', () => {
  // 合成示例时间线，只用来测纯函数的窗口/间隔计算，不代表真实标称值
  // （真实标称值见 nominalTimeline.ts，随剖面/整定变化）。
  const times = [0, 147.5, 151.5, 192.5, 395, 435, 470, 480]

  it('是纯函数：同一个 t 反复调用结果不变（不依赖调用历史）', () => {
    const g1 = computeMinGap(times, 120)
    const g2 = computeMinGap(times, 120)
    const g3 = computeMinGap(times, 120)
    expect(g1).toBe(g2)
    expect(g2).toBe(g3)
  })

  it('远离所有事件时使用固定兜底间隔，窗口钉在上限，不会因为"当前窗口大小"再放大', () => {
    // t=270 距 BOOSTBACK(192.5) 与 ENTRY_BURN(395) 都超过 30s 前瞻窗，
    // 但两者构成的区间 [192.5,395] 仍与 [240,300] 求交，因而被算入。
    const gapAt270 = computeMinGap(times, 270)
    const gapAt271 = computeMinGap(times, 271)
    // 相邻 1s 的 minGap 应该完全一致（同一对区间在求交），不应有跳变
    expect(gapAt270).toBe(gapAt271)
  })

  it('窗口宽度沿全程扫描时不出现"收窄→放大→再收窄"的短距离往复', () => {
    let winSec = computeTargetWindow(computeMinGap(times, 0))
    const series: number[] = [winSec]
    for (let t = 1; t <= 500; t++) {
      const target = computeTargetWindow(computeMinGap(times, t))
      winSec = lowPassStep(winSec, target)
      series.push(winSec)
    }
    // 低通滤波后的序列变化方向翻转次数应远小于采样点数——真正的自激振荡
    // 会导致几乎每一步都在变号（往复），这里用一个宽松上限做回归守卫。
    let reversals = 0
    for (let i = 2; i < series.length; i++) {
      const prevDelta = series[i - 1]! - series[i - 2]!
      const delta = series[i]! - series[i - 1]!
      if (Math.sign(prevDelta) !== 0 && Math.sign(delta) !== 0 && Math.sign(prevDelta) !== Math.sign(delta)) {
        reversals++
      }
    }
    expect(reversals).toBeLessThan(20)
  })

  it('窗口收窄时可视事件数必须 ≥2：相邻两个标称事件的中点处，两者都应落在可视范围内', () => {
    for (let i = 1; i < times.length; i++) {
      const a = times[i - 1]!
      const b = times[i]!
      const mid = (a + b) / 2
      const target = computeTargetWindow(computeMinGap(times, mid))
      const thetaA = thetaOf(a, mid, target)
      const thetaB = thetaOf(b, mid, target)
      expect(Math.abs(thetaA)).toBeLessThanOrEqual(HALF * 1.02)
      expect(Math.abs(thetaB)).toBeLessThanOrEqual(HALF * 1.02)
    }
  })

  it('LOOKAHEAD ≤ 最小窗口半宽（35s），否则会为画面外的事件提前放大', () => {
    const LOOKAHEAD = 30
    const minHalfWindow = computeTargetWindow(0) / 2 // minGap=0 时窗口取下限 70
    expect(LOOKAHEAD).toBeLessThanOrEqual(minHalfWindow)
  })

  it('间隔换算：minGap 越小，目标窗口越窄（放大倍数越高）', () => {
    const wide = computeTargetWindow(160)
    const narrow = computeTargetWindow(5)
    expect(narrow).toBeLessThan(wide)
    expect(narrow).toBeGreaterThanOrEqual(70)
    expect(wide).toBeLessThanOrEqual(460)
  })
})

describe('thetaOf / arcPoint', () => {
  it('当前时刻恒在弧顶（θ=0）', () => {
    expect(thetaOf(100, 100, 200)).toBe(0)
  })

  it('未来事件在正 θ 一侧，过去事件在负 θ 一侧', () => {
    expect(thetaOf(150, 100, 200)).toBeGreaterThan(0)
    expect(thetaOf(50, 100, 200)).toBeLessThan(0)
  })

  it('θ=0 时映射到弧顶正上方（x = CX）', () => {
    const p = arcPoint(0)
    expect(p.x).toBeCloseTo(780, 5)
  })
})

describe('pickShownLabels —— 让位而非分环堆叠', () => {
  it('不重叠的标签全部保留', () => {
    const cands: LabelCandidate[] = [
      { id: 'a', theta: -0.1, x: 100, halfWidth: 20 },
      { id: 'b', theta: 0, x: 300, halfWidth: 20 },
      { id: 'c', theta: 0.1, x: 500, halfWidth: 20 },
    ]
    const shown = pickShownLabels(cands)
    expect(shown).toEqual(new Set(['a', 'b', 'c']))
  })

  it('重叠时保留离当前时刻更近的一个，最终结果两两不重叠', () => {
    const cands: LabelCandidate[] = [
      { id: 'far', theta: 0.2, x: 500, halfWidth: 60 },
      { id: 'near', theta: 0.02, x: 520, halfWidth: 60 }, // 与 far 重叠
      { id: 'clear', theta: 0.05, x: 900, halfWidth: 60 },
    ]
    const shown = pickShownLabels(cands)
    expect(shown.has('near')).toBe(true)
    expect(shown.has('far')).toBe(false)
    expect(shown.has('clear')).toBe(true)

    // 断言最终 shown 集合两两不重叠
    const kept = cands.filter((c) => shown.has(c.id))
    for (let i = 0; i < kept.length; i++) {
      for (let j = i + 1; j < kept.length; j++) {
        const gap = Math.abs(kept[i]!.x - kept[j]!.x)
        expect(gap).toBeGreaterThanOrEqual(kept[i]!.halfWidth + kept[j]!.halfWidth)
      }
    }
  })

  it('BOOSTBACK(9 字符) 与 SEP(3 字符) 用真实宽度而非字符数估算，宽窄标签的避让阈值不同', () => {
    const boostback: LabelCandidate = { id: 'BOOSTBACK', theta: 0, x: 100, halfWidth: 45 }
    const sep: LabelCandidate = { id: 'SEP', theta: 0.01, x: 100 + 45 + 10, halfWidth: 15 }
    // 间距 55，若都按 sep 的窄宽度估算会误判为不碰撞；用真实宽度应判碰撞
    const shown = pickShownLabels([boostback, sep])
    expect(shown.size).toBe(1)
  })
})

describe('formatClock', () => {
  it('T+HH:MM:SS 格式，负数/非法值钉在 0', () => {
    expect(formatClock(0)).toBe('00:00:00')
    expect(formatClock(3661)).toBe('01:01:01')
    expect(formatClock(-5)).toBe('00:00:00')
    expect(formatClock(NaN)).toBe('00:00:00')
  })
})

describe('createEventArc —— DOM 工厂', () => {
  it('update() 是幂等的：同一快照连续调用两次，innerHTML 逐字节相同', () => {
    const panel = createEventArc()
    const events: FlightEvent[] = [
      { t: 12, phase: 'LIFTOFF', label: 'Liftoff', snapshot: snapshot() },
    ]
    panel.update(120, events, 'RTLS')
    const first = panel.element.innerHTML
    panel.update(120, events, 'RTLS')
    const second = panel.element.innerHTML
    expect(second).toBe(first)
    panel.dispose()
  })

  it('折叠态下 update() 不重算弧几何：折叠前后弧路径 d 属性保持折叠前最后一次的值', () => {
    const panel = createEventArc()
    const events: FlightEvent[] = []
    panel.update(50, events, 'RTLS')
    const baseline = panel.element.querySelector('.ui-arc__base')!.getAttribute('d')
    panel.setCollapsed(true)
    panel.update(400, events, 'RTLS') // 时间大幅推进，若还在重算几何，d 应该变化
    const collapsedD = panel.element.querySelector('.ui-arc__base')!.getAttribute('d')
    expect(collapsedD).toBe(baseline)
    panel.dispose()
  })

  it('已发生的阶段画实心点（ui-arc__dot--actual），未发生的不带该类名', () => {
    const panel = createEventArc()
    const events: FlightEvent[] = [{ t: 5, phase: 'LIFTOFF', label: 'Liftoff', snapshot: snapshot() }]
    panel.update(5, events, 'RTLS')
    const dots = Array.from(panel.element.querySelectorAll('.ui-arc__dot'))
    const actualDots = dots.filter((d) => d.classList.contains('ui-arc__dot--actual'))
    expect(actualDots.length).toBe(1)
    panel.dispose()
  })

  it('dispose() 后 element 从文档移除且不再抛异常', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const panel = createEventArc()
    container.appendChild(panel.element)
    panel.dispose()
    expect(container.contains(panel.element)).toBe(false)
    container.remove()
  })

  it('与 mergeTimeline 集成：ASDS 与 RTLS 弧顶（当前时刻附近）绘制结果不报错', () => {
    const panel = createEventArc()
    const nodes = mergeTimeline([], 'ASDS')
    expect(() => panel.update(nodes[1]!.t, [], 'ASDS')).not.toThrow()
    panel.dispose()
  })

  it('节点数随剖面变化：ASDS 比 RTLS 少一个节点（不画不会发生的 BOOSTBACK）', () => {
    const rtlsPanel = createEventArc()
    rtlsPanel.update(100, [], 'RTLS')
    const rtlsDots = rtlsPanel.element.querySelectorAll('.ui-arc__dot').length
    rtlsPanel.dispose()

    const asdsPanel = createEventArc()
    asdsPanel.update(100, [], 'ASDS')
    const asdsDots = asdsPanel.element.querySelectorAll('.ui-arc__dot').length
    asdsPanel.dispose()

    expect(rtlsDots).toBe(mergeTimeline([], 'RTLS').length)
    expect(asdsDots).toBe(mergeTimeline([], 'ASDS').length)
    expect(asdsDots).toBeLessThan(rtlsDots)
  })

  it('剖面切换（同一 panel 实例先 RTLS 后 ASDS）会重建节点集合，不残留上一剖面的节点', () => {
    const panel = createEventArc()
    panel.update(100, [], 'RTLS')
    expect(panel.element.querySelectorAll('.ui-arc__dot').length).toBe(mergeTimeline([], 'RTLS').length)
    panel.update(100, [], 'ASDS')
    expect(panel.element.querySelectorAll('.ui-arc__dot').length).toBe(mergeTimeline([], 'ASDS').length)
    panel.dispose()
  })
})
