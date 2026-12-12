// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createLunarSimulation } from '@/sim/lunarSimulation'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarEventArc, lunarTimeline } from './lunarEventArc'

describe('嫦娥四号弧形事件轴', () => {
  it.each([['CE4_ORBITAL_DESCENT', 12], ['CE4_ELLIPTICAL_APPROACH', 10], ['CE4_FULL_DESCENT', 9], ['CE4_HOVER_HDA', 6]] as const)(
    '%s 以当前入口为首节点，使用标称时刻预测后续阶段', (profile, phases) => {
      const sim = createLunarSimulation(defaultLunarSimConfig(profile))
      const nodes = lunarTimeline(sim)
      expect(nodes).toHaveLength(phases)
      expect(nodes[0]).toEqual({ phase: sim.state.phase, t: 0, actual: true })
      expect(nodes.slice(1).every((node, i) => !node.actual && node.t > nodes[i].t)).toBe(true)
      expect(nodes.at(-2)).toMatchObject({ phase: 'FREE_FALL_TOUCHDOWN', t: sim.estimatedSchedule.gammaCutoffS })
    })

  it('阶段按真实时间替换预计节点，点击弧段和键盘选择历史节点均须确认，回退关闭气泡', () => {
    const sim = createLunarSimulation(defaultLunarSimConfig())
    const rewind = vi.fn()
    const arc = createLunarEventArc(rewind)
    sim.stepBy(54)
    arc.update(sim)
    const nodes = lunarTimeline(sim)
    expect(nodes[2]).toEqual({ phase: 'TRANSFER_COAST', t: sim.events.find(e => e.code === 'DEORBIT_CUTOFF')!.t, actual: true })
    const dot = (phase: string) => arc.element.querySelector<SVGElement>(`[data-arc-phase="${phase}"]`)!
    dot('MAIN_BRAKING').dispatchEvent(new MouseEvent('click'))
    expect(arc.popoverOpen).toBe(false)
    expect(dot('DEORBIT_BURN').getAttribute('role')).toBe('button')
    dot('DEORBIT_BURN').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(arc.element.querySelector('.ui-arc__popover time')!.textContent).toBe('T+00:45')
    expect(rewind).not.toHaveBeenCalled()
    arc.element.querySelector<HTMLButtonElement>('.ui-arc__confirm')!.click()
    expect(rewind).toHaveBeenCalledWith(45)
    const svg = arc.element.querySelector('svg')!
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 480, 80))
    arc.element.querySelector('.ui-arc__hit--past')!.dispatchEvent(new MouseEvent('click', { clientX: 216 }))
    expect(arc.popoverOpen).toBe(true)
    arc.element.querySelector<HTMLButtonElement>('.ui-arc__confirm')!.click()
    expect(rewind.mock.lastCall![0]).toBeGreaterThan(0)
    expect(rewind.mock.lastCall![0]).toBeLessThan(54)
    dot('DEORBIT_BURN').dispatchEvent(new MouseEvent('click'))
    sim.rewindTo(3)
    arc.update(sim)
    expect(arc.popoverOpen).toBe(false)
    expect(dot('DEORBIT_BURN').classList.contains('ui-arc__dot--actual')).toBe(false)
    arc.dispose()
  })

  it('激光扫描节点从预计时刻转为实飞时刻，回退至扫描前重新预测', () => {
    const sim = createLunarSimulation(defaultLunarSimConfig('CE4_HOVER_HDA'))
    const arc = createLunarEventArc(vi.fn())
    const scan = () => arc.element.querySelector('[data-arc-phase="SCAN_100"]')!
    arc.update(sim)
    expect(scan().classList.contains('ui-arc__dot--actual')).toBe(false)
    sim.stepBy(18)
    arc.update(sim)
    expect(scan().classList.contains('ui-arc__dot--actual')).toBe(true)
    sim.rewindTo(2)
    arc.update(sim)
    expect(scan().classList.contains('ui-arc__dot--actual')).toBe(false)
    arc.dispose()
  })

  it('提前耗尽燃料后去除预计节点', () => {
    const sim = createLunarSimulation({ ...defaultLunarSimConfig('CE4_HOVER_HDA'), initialPropellantKg: 1 })
    sim.stepBy(100)
    expect(lunarTimeline(sim).at(-1)).toEqual({ t: sim.state.t, phase: 'FAILED', actual: true })
  })
})
