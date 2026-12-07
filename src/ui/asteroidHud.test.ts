// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { createAsteroidSimulation } from '@/sim/asteroidSimulation'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import { getNavCameraHudTelemetry } from '@/render/asteroid/asteroidSceneController'
import { createAsteroidHud, type AsteroidHudCallbacks } from './asteroidHud'
import { triggerDownload } from './download'

vi.mock('./download', () => ({ triggerDownload: vi.fn() }))

function mount(profile: 'TW2_SAMPLING' | 'TW2_REHEARSAL_300M' = 'TW2_SAMPLING') {
  const sim = createAsteroidSimulation(defaultAsteroidSimConfig(profile))
  const callbacks = {
    onHome: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(), onRestart: vi.fn(), onRewind: vi.fn(),
    onCameraChange: vi.fn(), onConfigChange: vi.fn(), onTrajectoryFrame: vi.fn(), onGuidesVisible: vi.fn(),
    onToggleQuality: vi.fn(), onTrajectoryVisible: vi.fn(), onNavFilter: vi.fn(), onMonteCarlo: vi.fn(),
  } satisfies AsteroidHudCallbacks
  const hud = createAsteroidHud(callbacks)
  const { element } = hud
  document.body.append(element)
  const update = (snapshot = sim) => hud.update(snapshot, 60, getNavCameraHudTelemetry(snapshot.state, snapshot.derived))
  update()
  const click = (label: string) => {
    const button = [...element.querySelectorAll('button')].find(b => b.textContent?.trim() === label)
    expect(button, label).toBeDefined()
    button!.click()
  }
  return { sim, callbacks, hud, element, update, click }
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  document.body.replaceChildren()
  resetLocaleForTests()
  vi.restoreAllMocks()
})

describe('天问二号任务 HUD', () => {
  it('刷新净空警戒、任务时钟、阶段翻译和采样进度', () => {
    const { element, sim, hud, update } = mount()
    expect(element.querySelector('[data-phase]')?.textContent).toBe('悬停对准')
    sim.stepBy(1)
    const snapshot = { ...sim, state: { ...sim.state, sampleMassG: 28 },
      derived: { ...sim.derived, solarArrayMinClearanceM: 1.5 } }
    update(snapshot)
    expect(element.textContent).toContain('T+00:00:01')
    expect(element.querySelector('[data-reading="WING"]')?.getAttribute('data-severity')).toBe('warning')
    expect(element.querySelector<HTMLProgressElement>('[data-sample-progress]')?.value).toBe(28)
    snapshot.derived.solarArrayMinClearanceM = 0.95
    update(snapshot)
    expect(element.querySelector('[data-reading="WING"]')?.getAttribute('data-severity')).toBe('danger')
    setLocale('en')
    expect(element.querySelector('[data-phase]')?.textContent).toBe('Hover alignment')
    hud.dispose()
  })

  it('六机位与导航遥测联动，离开或释放时清除视口滤镜', () => {
    const { element, hud, sim, callbacks, update } = mount()
    const cameras = [...element.querySelectorAll<HTMLButtonElement>('[data-camera]')]
    expect(cameras).toHaveLength(6)
    cameras[2]!.click()
    expect(callbacks.onCameraChange).toHaveBeenCalledWith('NAV_CAMERA')
    const nav = element.querySelector<HTMLElement>('[data-nav]')!
    expect(nav.hidden).toBe(false)
    expect(nav.textContent).toMatch(/SEQ.*FOCUS F4/s)
    for (const [height, near] of [[12, false], [11.99, true]] as const) {
      update({ ...sim, derived: { ...sim.derived, surfaceAltitudeM: height } })
      expect(callbacks.onNavFilter).toHaveBeenLastCalledWith(true, near)
    }
    hud.selectCamera(5)
    expect(nav.hidden).toBe(true)
    expect(callbacks.onNavFilter).toHaveBeenLastCalledWith(false, false)
    hud.selectCamera(2)
    hud.dispose()
    expect(callbacks.onNavFilter).toHaveBeenLastCalledWith(false, false)
    expect(document.body.contains(element)).toBe(false)
  })

  it('播放、回退、剖面倍速以及蒙特卡洛入口传递给任务控制器', () => {
    const { sim, click, element, callbacks, update, hud } = mount('TW2_REHEARSAL_300M')
    click('暂停')
    click('+1 s')
    click('重跑')
    click('蒙特卡洛打靶')
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
    expect(callbacks.onStep).toHaveBeenCalledOnce()
    expect(callbacks.onRestart).toHaveBeenCalledOnce()
    expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
    const rate = element.querySelector<HTMLSelectElement>('[data-speed]')!
    expect([...rate.options].map(o => Number(o.value))).toEqual([0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256])
    rate.value = '128'
    rate.dispatchEvent(new Event('change'))
    expect(callbacks.onConfigChange).toHaveBeenCalledWith({ timeScale: 128 })
    sim.stepBy(2)
    update()
    const range = element.querySelector<HTMLInputElement>('[data-rewind]')!
    range.value = '1'
    range.dispatchEvent(new Event('change'))
    expect(callbacks.onRewind).toHaveBeenCalledWith(1)
    sim.reset(defaultAsteroidSimConfig())
    update()
    expect([...rate.options].at(-1)?.value).toBe('16')
    hud.dispose()
  })

  it('按需展示四个工程面板，可访问点火矩阵、日志、曲线、导出和实时参数', () => {
    const { element, click, callbacks, hud } = mount()
    click('工程抽屉')
    const tabs = [...element.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs).toHaveLength(4)
    expect(element.querySelectorAll('[data-nozzle]')).toHaveLength(16)
    for (const tab of tabs) {
      tab.click()
      expect(tab.getAttribute('aria-selected')).toBe('true')
      expect(element.querySelectorAll('[role="tabpanel"]:not([hidden])')).toHaveLength(1)
    }
    const friction = element.querySelector<HTMLInputElement>('[data-param="surfaceFriction"] input')!
    friction.value = '0.7'
    friction.dispatchEvent(new Event('change', { bubbles: true }))
    expect(callbacks.onConfigChange).toHaveBeenCalledWith({ surfaceFriction: 0.7 })
    tabs[1]!.click()
    expect(element.querySelector('[role="log"]')?.textContent).toContain('00:00:00')
    tabs[2]!.click()
    expect(element.querySelectorAll('canvas')).toHaveLength(3)
    click('CSV')
    expect(triggerDownload).toHaveBeenCalledWith(expect.stringMatching(/\.csv$/), expect.stringContaining('csv'), expect.stringContaining('time_s,'))
    click('JSON')
    expect(vi.mocked(triggerDownload).mock.lastCall?.[2]).toContain('"events"')
    hud.dispose()
  })

  it('用自绘画布显示采样时间线，并保留机位快捷键和轨迹控制的双语标签', () => {
    const pen = { clearRect: vi.fn(), beginPath: vi.fn(), lineTo: vi.fn(), moveTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn() }
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(pen as unknown as CanvasRenderingContext2D)
    const { hud, element, click, sim, update, callbacks } = mount()
    sim.stepBy(2)
    update()
    click('工程抽屉')
    click('飞行图表')
    expect(pen.clearRect).toHaveBeenCalledTimes(3)
    expect(pen.lineTo.mock.calls.length).toBeGreaterThan(40)
    expect(pen.fillText).toHaveBeenCalledWith('2 s', expect.any(Number), expect.any(Number))
    click('轨迹')
    expect(callbacks.onTrajectoryVisible).toHaveBeenCalledWith(false)
    click('力学辅助线')
    expect(callbacks.onGuidesVisible).toHaveBeenCalledWith(false)
    const frame = element.querySelector<HTMLSelectElement>('[aria-label="轨迹参考系"]')!
    frame.value = 'BODY'
    frame.dispatchEvent(new Event('change'))
    expect(callbacks.onTrajectoryFrame).toHaveBeenCalledWith('BODY')
    setLocale('en')
    expect(element.querySelector('[data-camera="NAV_CAMERA"] kbd')?.textContent).toBe('3')
    expect(element.querySelector('[data-camera="NAV_CAMERA"] span')?.textContent).toBe('Nav')
    hud.dispose()
  })

  it('终局横幅保留真实接触数据，回退、重跑和返回操作可用', () => {
    const { element, sim, update, click, callbacks, hud } = mount()
    const outcome = {
      verdict: 'SAMPLING_SUCCESS' as const, durationS: 90, contactDurationS: 12, touchdown: {
        t: 45, normalSpeedMs: 0.082, lateralSlipMs: 0.002, tiltAngleDeg: 0.82, siteErrorM: 0.3,
      }, maxBoomCompressionM: 0.22, minSolarArrayClearanceM: 1.6, minSurfaceAltitudeM: 2.4,
      finalSurfaceAltitudeM: 45, sampleMassG: 105.2, propellantUsedKg: 2,
    }
    update({ ...sim, state: { ...sim.state, t: 90, phase: 'COMPLETE' }, outcome })
    const result = element.querySelector<HTMLElement>('[data-result]')!
    expect(result.hidden).toBe(false)
    expect(result.textContent).toContain('采样成功')
    expect(result.textContent).toContain('0.082')
    expect(result.textContent).toContain('105.2')
    click('回退复盘')
    expect(callbacks.onRewind.mock.lastCall?.[0]).toBeLessThan(45)
    click('重新模拟')
    expect(callbacks.onRestart).toHaveBeenCalledOnce()
    result.querySelectorAll('button')[2]!.click()
    expect(callbacks.onHome).toHaveBeenCalledOnce()
    update()
    expect(result.hidden).toBe(true)
    hud.dispose()
  })
})
