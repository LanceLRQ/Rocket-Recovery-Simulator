// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createLunarSimulation } from '@/sim/lunarSimulation'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { createLunarCharts, lunarChartSeries } from './lunarCharts'
import { createLunarHazardDock } from './lunarHazardDock'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function mockCanvas() {
  const ctx = {
    setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), fillRect: vi.fn(), moveTo: vi.fn(),
    lineTo: vi.fn(), stroke: vi.fn(), arc: vi.fn(), ellipse: vi.fn(), setLineDash: vi.fn(), fillText: vi.fn(),
  }
  vi.stubGlobal('CanvasRenderingContext2D', Object)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  return ctx
}

it('图表保留时间、速度符号和单位，按像素比绘制 4 张图并避免重复绘制', () => {
  const sim = createLunarSimulation(defaultLunarSimConfig())
  const samples = [{ ...sim.telemetry[0], t: 15, verticalSpeed: -6, horizontalSpeed: 3, altitudeM: 1200,
    thrustN: 1500, tiltRad: Math.PI / 4, nozzleClearanceM: 2 }]
  expect(lunarChartSeries(samples)).toEqual([[[[15, 1200]]], [[[15, -6]], [[15, 3]]],
    [[[15, 1500]], [[15, 20]]], [[[15, 45]], [[15, 2]]]])
  const ctx = mockCanvas()
  vi.stubGlobal('devicePixelRatio', 2)
  const charts = createLunarCharts()
  charts.update(samples)
  charts.update(samples)
  expect(ctx.setTransform).toHaveBeenCalledTimes(4)
  expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
  expect(charts.element.querySelector('canvas')!.width).toBe(600)
})

it('五层雷达按光学、激光和回退时刻切换，绘制危险边界、可达圆和候选靶心', () => {
  const ctx = mockCanvas()
  const open = vi.fn()
  const dock = createLunarHazardDock('dock', true, open)
  const sim = createLunarSimulation({ ...defaultLunarSimConfig('CE4_FULL_DESCENT'), strategy: 'FUEL_REACHABLE' })
  const selected = () => dock.element.querySelector<HTMLButtonElement>('[aria-pressed="true"]')!.dataset.layer
  dock.update(sim, sim.frame)
  expect(dock.element.textContent).toContain('2 km')
  const optical = sim.estimatedSchedule.coarseScanS! + 5
  sim.stepBy(optical)
  dock.update(sim, sim.frame)
  expect(selected()).toBe('optical')
  expect(ctx.fillRect).toHaveBeenCalled()
  expect(ctx.lineTo).toHaveBeenCalled()
  expect(ctx.ellipse).toHaveBeenCalled()
  expect(ctx.arc).toHaveBeenCalled()
  sim.stepBy(sim.estimatedSchedule.hoverScanS + 4 - sim.state.t)
  dock.update(sim, sim.frame)
  expect(selected()).toBe('elevation')
  expect(sim.selection?.target).toBeDefined()
  for (const key of ['cost', 'slopeRad', 'roughnessM', 'optical', 'elevation']) {
    dock.element.querySelector<HTMLButtonElement>(`[data-layer="${key}"]`)!.click()
    expect(selected()).toBe(key)
    expect(dock.element.querySelector('canvas')!.hidden).toBe(false)
  }
  dock.element.querySelector<HTMLButtonElement>('.ui-button--icon-only')!.click()
  expect(open).toHaveBeenCalledOnce()
  sim.rewindTo(optical)
  dock.update(sim, sim.frame)
  expect(selected()).toBe('optical')
  sim.rewindTo(0)
  dock.update(sim, sim.frame)
  expect(dock.element.querySelector('canvas')!.hidden).toBe(true)
})
