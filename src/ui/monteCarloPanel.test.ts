// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { missionConfig } from '@/vehicle/missions'
import { computeMonteCarloSummary, type MonteCarloProgress, type MonteCarloResult, type MonteCarloRunResult } from '@/sim/monteCarlo'
import { createMonteCarloPanel, type MonteCarloCallbacks } from './monteCarloPanel'

const baseConfig = defaultSimConfig()
const shot: MonteCarloRunResult = {
  index: 1, seed: 16, verdict: 'SUCCESS', stopReason: 'TOUCHDOWN',
  eastErrorM: 3, northErrorM: 4, radialErrorM: 5,
  verticalSpeed: -1, horizontalSpeed: 2, tiltDeg: 3, propellantRemainingKg: 200,
  flightTimeS: 350, windSpeed: 5, windDirectionDeg: 75, dryMassKg: 25600, initialPropellantMassKg: 411000,
}

function setup(config = baseConfig) {
  const summary = computeMonteCarloSummary([shot])
  let resolve!: (result: MonteCarloResult) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<MonteCarloResult>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  const deferred = { promise, resolve, reject }
  let onProgress: (progress: MonteCarloProgress) => void
  const callbacks = {
    run: vi.fn((settings, notify) => {
      onProgress = notify
      return { requestId: 7, request: { ...settings, baseConfig: config }, promise: deferred.promise }
    }),
    cancel: vi.fn(() => deferred.reject(new DOMException('已取消', 'AbortError'))),
    load: vi.fn(),
    export: vi.fn(),
  } satisfies MonteCarloCallbacks
  const panel = createMonteCarloPanel(config.vehicle, callbacks)
  document.body.append(panel.element)
  const button = (label: string) =>
    [...panel.element.querySelectorAll('button')].find(node => node.textContent === label)!
  return {
    panel, button, callbacks, summary, deferred,
    tick: () => onProgress({ completed: 1, total: 20, latestRun: shot, summary }),
  }
}

afterEach(() => { document.body.replaceChildren() })

it('提交参数、流式展示结果、从列表查看和载入，再导出完整结果', async () => {
  const { panel, button, callbacks, summary, deferred, tick } = setup()
  expect(button('导出 CSV').disabled).toBe(true)
  expect(panel.element.querySelector<HTMLInputElement>('input[name="propellantSigmaPct"]')!.disabled).toBe(true)
  panel.element.querySelector<HTMLInputElement>('input[name="seed"]')!.value = '32'
  button('开始打靶').click()
  expect(callbacks.run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    samples: 20, seed: 32, dispersion: expect.objectContaining({ propellantSigmaPct: 0 }),
  }), expect.any(Function))
  expect(button('开始打靶').disabled).toBe(true)
  tick()
  expect(panel.element.querySelector('progress')!.value).toBe(1)
  expect(panel.element.textContent).toContain('100.0%')

  const select = panel.element.querySelector<HTMLSelectElement>('select[name="run"]')!
  select.value = '1'
  select.dispatchEvent(new Event('change'))
  expect(panel.element.textContent).toContain('5.00 m')
  expect(panel.element.textContent).toContain('75°')
  button('载入该发复现').click()
  expect(callbacks.load).toHaveBeenCalledWith(baseConfig, shot)

  const result = { meta: { ...callbacks.run.mock.results[0]!.value.request, cancelled: false }, summary, runs: [shot] }
  deferred.resolve(result)
  await deferred.promise
  button('导出 CSV').click()
  button('导出 JSON').click()
  expect(callbacks.export.mock.calls).toEqual([['csv', result], ['json', result]])
  panel.dispose()
})

it('校验输入，取消时保留进度和已完成样本并允许再次开始', async () => {
  const { panel, button, callbacks, deferred, tick } = setup()
  panel.setVehicle('STARSHIP')
  expect(panel.element.querySelector<HTMLInputElement>('input[name="propellantSigmaPct"]')!.disabled).toBe(false)
  const seed = panel.element.querySelector<HTMLInputElement>('input[name="seed"]')!
  seed.value = '-1'
  button('开始打靶').click()
  expect(callbacks.run).not.toHaveBeenCalled()
  seed.value = '0'
  button('开始打靶').click()
  tick()
  button('取消').click()
  expect(callbacks.cancel).toHaveBeenCalledWith(7)
  await expect(deferred.promise).rejects.toMatchObject({ name: 'AbortError' })
  expect(panel.element.textContent).toContain('已取消')
  expect(button('开始打靶').disabled).toBe(false)
  button('导出 JSON').click()
  expect(callbacks.export).toHaveBeenCalledWith('json', expect.objectContaining({
    meta: expect.objectContaining({ cancelled: true }), runs: [shot],
  }))
  panel.dispose()
})

it.each([
  ['猎鹰 9 号', baseConfig, undefined],
  ['新格伦', missionConfig('NG_ASDS'), 115.9 / 45.72],
] as const)('%s 落点图按东右北上绘制，并可点击选择样本', async (_vehicle, config, deckAspect) => {
  const { panel, button, deferred, tick } = setup(config)
  const canvas = panel.element.querySelector('canvas')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 50, 260, 210))
  const arc = vi.fn<(x: number, y: number, radius: number) => void>()
  const strokeRect = vi.fn<(x: number, y: number, width: number, height: number) => void>()
  const ctx = {
    arc, setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
    lineTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn(), strokeRect, setLineDash: vi.fn(), fill: vi.fn(),
  }
  vi.spyOn(canvas, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  panel.setVisible(true)
  button('开始打靶').click()
  tick()
  if (deckAspect !== undefined) {
    const [, , deckWidth, deckHeight] = strokeRect.mock.lastCall!
    expect(deckWidth / deckHeight).toBeCloseTo(deckAspect)
  }
  const [x, y] = arc.mock.calls.find(([, , radius]) => radius === 3)!
  expect(x).toBeGreaterThan(130)
  expect(y).toBeLessThan(105)
  canvas.dispatchEvent(new MouseEvent('click', { clientX: 20 + x, clientY: 50 + y }))
  expect(panel.element.querySelector<HTMLSelectElement>('select[name="run"]')!.value).toBe('1')
  expect(button('载入该发复现').disabled).toBe(false)
  panel.dispose()
  await expect(deferred.promise).rejects.toMatchObject({ name: 'AbortError' })
})
