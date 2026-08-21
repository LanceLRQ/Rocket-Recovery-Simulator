// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createTickScale } from './gauges'

/** 指针元素统一放在 .ui-gauge__needle，位置写在 style.left（百分比字符串）。 */
function needleLeftPercent(root: HTMLElement): number {
  const needle = root.querySelector('.ui-gauge__needle') as HTMLElement
  return parseFloat(needle.style.left)
}

describe('createTickScale', () => {
  it('值在量程中点时指针落在 50%', () => {
    const scale = createTickScale({ label: '俯仰', min: -90, max: 90, unit: '°' })
    scale.set(0)
    expect(needleLeftPercent(scale.element)).toBeCloseTo(50, 5)
  })

  it('值在两端时指针落在 0% / 100%', () => {
    const scale = createTickScale({ label: '俯仰', min: -90, max: 90, unit: '°' })
    scale.set(-90)
    expect(needleLeftPercent(scale.element)).toBeCloseTo(0, 5)
    scale.set(90)
    expect(needleLeftPercent(scale.element)).toBeCloseTo(100, 5)
  })

  it('值超出量程时指针夹到端点，不外溢', () => {
    const scale = createTickScale({ label: '节流', min: 0, max: 100 })
    scale.set(150)
    expect(needleLeftPercent(scale.element)).toBeCloseTo(100, 5)
    scale.set(-50)
    expect(needleLeftPercent(scale.element)).toBeCloseTo(0, 5)
  })

  it('NaN / Infinity 不产生非法百分比，且数值读数显示占位符', () => {
    const scale = createTickScale({ label: '攻角', min: -20, max: 20 })
    scale.set(NaN)
    const p = needleLeftPercent(scale.element)
    expect(Number.isFinite(p)).toBe(true)
    const valueText = scale.element.querySelector('.ui-gauge__value')?.textContent
    expect(valueText).toBe('—')
    expect(valueText).not.toContain('NaN')
  })

  it('alert=true 时指针带告警样式，false 时清除', () => {
    const scale = createTickScale({ label: '节流', min: 0, max: 100 })
    scale.set(30, true)
    const needle = scale.element.querySelector('.ui-gauge__needle') as HTMLElement
    expect(needle.classList.contains('ui-gauge__needle--alert')).toBe(true)
    scale.set(30, false)
    expect(needle.classList.contains('ui-gauge__needle--alert')).toBe(false)
  })

  it('limit 在构造时生效，渲染出限值刻度与标签', () => {
    const scale = createTickScale({
      min: 0,
      max: 100,
      label: '节流',
      limit: 40,
      limitLabel: 'MIN 40',
    })
    const band = scale.element.querySelector('.ui-gauge__limit-band') as HTMLElement
    expect(band).not.toBeNull()
    expect(band.style.width).toBe('40%')
    const label = scale.element.querySelector('.ui-gauge__limit-label')
    expect(label?.textContent).toBe('MIN 40')
  })

  it('setLimit 可重建限值刻度（用户改节流下限后）', () => {
    const scale = createTickScale({ min: 0, max: 100, label: '节流', limit: 40, limitLabel: 'MIN 40' })
    scale.setLimit(60)
    let band = scale.element.querySelector('.ui-gauge__limit-band') as HTMLElement
    expect(band.style.width).toBe('60%')

    scale.setLimit(null)
    band = scale.element.querySelector('.ui-gauge__limit-band') as HTMLElement
    expect(band).toBeNull()
  })

  it('刻度线数量固定（21 条，5 条一组为主刻度）', () => {
    const scale = createTickScale({ min: 0, max: 100, label: '节流' })
    const ticks = scale.element.querySelectorAll('.ui-gauge__tick')
    expect(ticks.length).toBe(21)
    const major = scale.element.querySelectorAll('.ui-gauge__tick--major')
    expect(major.length).toBe(5)
  })

  it('update 幂等：同一数值连调两次 DOM 结果一致', () => {
    const scale = createTickScale({ min: -90, max: 90, label: '俯仰' })
    scale.set(12.34)
    const first = scale.element.innerHTML
    scale.set(12.34)
    expect(scale.element.innerHTML).toBe(first)
  })
})
