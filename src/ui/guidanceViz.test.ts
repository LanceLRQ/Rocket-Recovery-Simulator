// @vitest-environment jsdom
import { expect, it, onTestFinished } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import type { GuidanceDebug } from '@/types'
import { createGuidanceViz } from './guidanceViz'
import { refreshLocalized } from './localizedDom'

const empty: GuidanceDebug = {
  tGo: NaN, zem: NaN, zev: NaN, ignitionMargin: NaN, ignitionAltitude: NaN,
  impactPointError: NaN, saturated: [], iterations: 0, reason: '',
}

it('实时显示悬停着陆阶段的双语决策理由，离开阶段后隐藏', () => {
  onTestFinished(resetLocaleForTests)
  const panel = createGuidanceViz()
  panel.update({ ...empty, hoverLandingStage: 'APPROACH_3ENG',
    reason: '船旁安全点（−65 m）', reasonEn: 'Off-barge aimpoint (−65 m)' })
  expect(panel.element.textContent).toContain('船旁安全点（−65 m）')
  setLocale('en')
  refreshLocalized(panel.element)
  expect(panel.element.textContent).toContain('Off-barge aimpoint (−65 m)')
  panel.update(empty)
  expect(panel.element.querySelector<HTMLElement>('.ui-guidance__reason')?.hidden).toBe(true)
})

it('用东向和北向分量画出靶盘矢量，并显示水平距离与求解状态', () => {
  const panel = createGuidanceViz()
  const point = panel.element.querySelector('.ui-guidance__point')!
  panel.update({
    ...empty,
    projection: { kind: 'impact', offset: { x: 30, y: 40 }, converged: true },
  })
  const east = Number(point.getAttribute('cx'))
  const north = Number(point.getAttribute('cy'))
  panel.update({ ...empty, projection: { kind: 'impact', offset: { x: -30, y: -40 } } })
  expect(east).toBeGreaterThan(Number(point.getAttribute('cx')))
  expect(north).toBeLessThan(Number(point.getAttribute('cy')))
  expect(panel.element.textContent).toContain('50.0 m')
  panel.update({ ...empty, projection: { kind: 'zem', offset: { x: 0, y: 0 }, converged: true } })
  expect(panel.element.textContent).toContain('已收敛')
  panel.update(empty)
  expect(point.closest('[visibility="hidden"]')).not.toBeNull()
  expect(panel.element.textContent).toContain('暂无预报')
  expect(panel.element.textContent).not.toMatch(/NaN|Infinity/)
})

it('显示 t_go、ZEM、ZEV 与星舰热流，点火余量从零线向两侧绘制', () => {
  const panel = createGuidanceViz()
  const debug = { ...empty, tGo: 12, zem: 150, zev: 41, ignitionMargin: -25 }
  panel.update(debug, 280_000)
  const margin = panel.element.querySelector<HTMLElement>('.ui-guidance__margin-fill')!
  expect(parseFloat(margin.style.left)).toBeLessThan(50)
  expect(panel.element.textContent).toContain('12.0 s')
  expect(panel.element.textContent).toContain('150.0 m')
  expect(panel.element.textContent).toContain('41.0 m/s')
  expect(panel.element.textContent).toContain('280.0 kW/m²')
  panel.update({ ...debug, ignitionMargin: 0 })
  expect(margin.style.width).toBe('0%')
  panel.update({ ...debug, ignitionMargin: 25 })
  expect(margin.style.left).toBe('50%')
  expect(parseFloat(margin.style.width)).toBeGreaterThan(0)
  expect(panel.element.querySelector<HTMLElement>('.ui-guidance__entry')!.hidden).toBe(true)
})
