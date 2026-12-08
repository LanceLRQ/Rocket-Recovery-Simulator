// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { getHo3RehearsalFrames } from '@/core/asteroid/ho3Rehearsal'
import { createAsteroidSimulation } from '@/sim/asteroidSimulation'
import { createAsteroidReplay } from '@/sim/asteroidReplay'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import { getNavCameraHudTelemetry } from '@/render/asteroid/asteroidSceneController'
import { AutoWarp } from '@/sim/autoWarp'
import { createAsteroidHud, type AsteroidHudCallbacks } from './asteroidHud'
import { triggerDownload } from './download'

vi.mock('./download', () => ({ triggerDownload: vi.fn() }))

function mount(profile: 'TW2_SAMPLING' | 'TW2_REHEARSAL_300M' | 'TW2_REHEARSAL_REPLAY' = 'TW2_SAMPLING',
  autoWarp?: AsteroidHudCallbacks['autoWarp']) {
  const replay = profile === 'TW2_REHEARSAL_REPLAY' ? createAsteroidReplay() : undefined
  const sim = replay ?? createAsteroidSimulation(defaultAsteroidSimConfig(profile))
  const callbacks = {
    onHome: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(), onRestart: vi.fn(), onRewind: vi.fn(),
    onCameraChange: vi.fn(), onResetView: vi.fn(), onConfigChange: vi.fn(), onTrajectoryFrame: vi.fn(), onGuidesVisible: vi.fn(),
    onToggleQuality: vi.fn(), onDisclaimer: vi.fn(), onTrajectoryVisible: vi.fn(), onNavFilter: vi.fn(), onMonteCarlo: vi.fn(),
    onSeek: vi.fn(), onGuideVisibility: vi.fn(), autoWarp,
  } satisfies AsteroidHudCallbacks
  const hud = createAsteroidHud(callbacks)
  const { element } = hud
  document.body.append(element)
  const update = (snapshot: Parameters<typeof hud.update>[0] = sim) => hud.update(snapshot, 60,
    getNavCameraHudTelemetry(snapshot.state, snapshot.derived), replay?.rehearsal)
  update()
  const click = (label: string) => {
    const button = [...element.querySelectorAll('button')].find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)
    expect(button, label).toBeDefined()
    button!.click()
  }
  return { sim, replay, callbacks, hud, element, update, click }
}

beforeEach(() => {
  vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', '')
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })))
})
afterEach(() => {
  document.body.replaceChildren()
  resetLocaleForTests()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('天问二号任务 HUD', () => {
  it('回放播控显示双语自动加速和可跳过的实时观察提示', () => {
    const autoWarp = { onToggle: vi.fn(), onConfigChange: vi.fn(), onSkipObservation: vi.fn() }
    const { element, hud, sim, replay, callbacks } = mount('TW2_REHEARSAL_REPLAY', autoWarp)
    const toggle = element.querySelector<HTMLButtonElement>('.tw2-playback .ui-autowarp-toggle')!
    const toast = element.querySelector('.ui-alarm-toast')!
    const next = { id: 'next', timeS: 200, label: '悬停', enabled: true, triggered: false }
    const now = { ...next, id: 'now', timeS: 25, label: '下降', labelEn: 'Descent', triggered: true }
    const alarms = [now, next]
    const warp = new AutoWarp([1, 2, 4, 8, 16, 32, 64, 128, 256, 512], { watchRate: 2 })
    const update = (message?: readonly [string, string]) => hud.update(sim, 60,
      getNavCameraHudTelemetry(sim.state, sim.derived), replay?.rehearsal, alarms, message, warp.snapshot)
    update(['既有提示', 'Original toast'])
    expect(toast.textContent).toBe('既有提示')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    toggle.click()
    expect(autoWarp.onToggle).toHaveBeenCalledOnce()
    warp.setEnabled(true)
    warp.onAlarmTriggered(now, 23)
    warp.tick({ timeS: 23, wallDt: 0, alarms })
    update()
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(toast.textContent).toContain('到达节点：下降 · 2× 观察中')
    expect(toast.textContent).not.toContain('后继续加速')
    const skip = toast.querySelector('button')!
    expect(skip.textContent).toBe('立即加速(15s)')
    setLocale('en')
    expect(toggle.textContent).toBe('Auto')
    expect(toast.textContent).toContain('Reached Descent · 2× holding')
    expect(skip.textContent).toBe('Skip wait(15s)')
    skip.click()
    expect(autoWarp.onSkipObservation).toHaveBeenCalledOnce()
    expect(callbacks.onConfigChange).not.toHaveBeenCalled()
    warp.skipObservation()
    warp.tick({ timeS: 23, wallDt: 0.1, alarms })
    update()
    expect(toast.querySelector('.ui-alarm-toast__skip')).toBeNull()
    expect(toast.textContent).toContain('Auto-Warp')
    const dismiss = toast.querySelector<HTMLButtonElement>('.ui-alarm-toast__dismiss')!
    expect(dismiss).not.toBeNull()
    dismiss.click()
    expect(toast.textContent).toBe('')
    // 同一段巡航内再次刷新保持隐藏，不反复弹出
    warp.tick({ timeS: 24, wallDt: 0.5, alarms })
    update()
    expect(toast.textContent).toBe('')
    next.enabled = false
    warp.tick({ timeS: 25, wallDt: 0.1, alarms })
    update()
    expect(toast.querySelector('.ui-alarm-toast__skip')).toBeNull()
    expect(toast.textContent).toBe('')
    // 下一条新提示到来时正常恢复显示，且可通过顶栏 HUD 菜单彻底隐藏/恢复
    update(['新提示', 'New toast'])
    expect(toast.textContent).toBe('New toast')
    const notifyCheck = element.querySelector<HTMLInputElement>('.ui-top__hud-options input[name="notifications"]')!
    expect(notifyCheck.checked).toBe(true)
    expect((toast as HTMLElement).hidden).toBe(false)
    notifyCheck.click()
    expect((toast as HTMLElement).hidden).toBe(true)
    notifyCheck.click()
    expect((toast as HTMLElement).hidden).toBe(false)
    hud.dispose()
  })

  it('复盘剖面即时跳段和拖动，显示影像时钟、反演帧、512 倍速及全部遥测导出', () => {
    const { element, callbacks, click, hud } = mount('TW2_REHEARSAL_REPLAY')
    const clock = element.querySelector<HTMLTimeElement>('.tw2-rehearsal-timeline time')!
    expect(clock.textContent).toBe('2026-11-20 08:57:02')
    expect(clock.dateTime).toBe('2026-11-20T08:57:02')
    hud.selectCamera(2)
    expect(element.querySelector('[data-nav]')?.textContent).toMatch(/\n08:57:02$/)
    hud.handleShortcut('toggleCleanView')
    expect(element.querySelector('.ui-corner-hud__clock')?.textContent).toBe('08:57:02')
    hud.handleShortcut('toggleCleanView')
    const stripChildren = [...element.querySelector('.tw2-broadcast-strip')!.children]
    expect(stripChildren.indexOf(element.querySelector('.tw2-rehearsal-timeline')!))
      .toBeLessThan(stripChildren.indexOf(element.querySelector('.tw2-instrument-block')!))
    expect(element.querySelector('.tw2-compare-dock')?.textContent).toContain('实拍帧 #001')
    click('终末下降')
    expect(callbacks.onSeek).toHaveBeenLastCalledWith(13310)
    const slider = element.querySelector<HTMLInputElement>('.tw2-rehearsal-timeline input[type="range"]')!
    slider.value = '4500'
    slider.dispatchEvent(new Event('input'))
    expect(callbacks.onSeek).toHaveBeenLastCalledWith(4500)
    expect([...element.querySelectorAll<HTMLOptionElement>('[data-speed] option')].map(option => option.value))
      .toEqual(['1', '2', '4', '8', '16', '32', '64', '128', '256', '512'])
    expect([...element.querySelectorAll('.tw2-rates__quick button')].map(button => button.textContent))
      .toEqual(['1×', '4×', '16×', '64×', '512×'])
    expect([...element.querySelectorAll('.tw2-rates__more button')].map(button => button.textContent))
      .toEqual(['2×', '8×', '32×', '128×', '256×'])
    expect([...element.querySelectorAll('button')].find(button => button.textContent === '蒙特卡洛打靶')?.disabled).toBe(true)
    element.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    click('飞行图表')
    expect(element.querySelectorAll('.tw2-charts canvas')).toHaveLength(4)
    expect(element.querySelector('[data-chart="mechanics"]')?.textContent).toContain('复盘速度剖面')
    click('JSON')
    const payload = JSON.parse(vi.mocked(triggerDownload).mock.lastCall![2] as string)
    expect(payload.samples).toHaveLength(548)
    expect(payload.events).toHaveLength(8)
    hud.dispose()
  })

  it('左侧对照栏默认展开且不因右侧抽屉隐藏，右侧图例避让抽屉，底栏进度在左仪表在右且无授权文案', () => {
    const { element, callbacks, hud } = mount()
    const dock = element.querySelector<HTMLDetailsElement>('.tw2-compare-dock')!
    const legend = element.querySelector<HTMLDetailsElement>('.tw2-guides-legend')!
    const drawerButton = element.querySelector<HTMLButtonElement>('.ui-top__drawer')!
    const stripChildren = [...element.querySelector('.tw2-broadcast-strip')!.children]
    expect(stripChildren[0]!.classList.contains('tw2-event-arc')).toBe(true)
    expect(stripChildren[1]!.classList.contains('tw2-instrument-block')).toBe(true)
    expect(dock.open).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(dock.textContent).toContain('参考匹配 · REF')
    expect(dock.textContent).toContain('国家航天局（CNSA）')
    expect(dock.textContent).not.toMatch(/GPL|授权|许可|MB|离线可用/i)
    legend.querySelector<HTMLInputElement>('input[name="sun"]')!.click()
    expect(callbacks.onGuideVisibility).toHaveBeenCalledWith({ sun: false })
    expect(legend.querySelector<HTMLInputElement>('input[name="los"]')!.checked).toBe(true)
    drawerButton.click()
    expect(dock.hidden).toBe(false)
    expect(legend.hidden).toBe(true)
    drawerButton.click()
    expect(dock.hidden).toBe(false)
    expect(legend.hidden).toBe(false)
    hud.handleShortcut('toggleCleanView')
    expect(legend.hidden).toBe(true)
    expect(dock.hidden).toBe(true)
    hud.handleShortcut('toggleCleanView')
    setLocale('en')
    expect(legend.hidden).toBe(false)
    expect(dock.textContent).toContain('Current simulated navigation view')
    expect(dock.textContent).not.toMatch(/GPL|license/i)
    hud.dispose()
  })

  it('复盘默认打开并加载实拍帧，在同一张画布上切换叠层透明度和清除缓存', async () => {
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', 'https://media.example.com/tw2')
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const filename = 'pack-300m.tw2pack'
    const pack = Uint8Array.of(84, 87, 50, 80, 1, 0, 2, 0,
      0, 0, 28, 0, 0, 0, 1, 0, 0, 0, 1, 0, 29, 0, 0, 0, 1, 0, 0, 0, 42, 43)
    const manifest = { version: 1, format: 'TW2P', frameCount: 2, totalBytes: pack.length,
      chunks: [{ id: '300m', file: filename, sha256: '1234567890abcdef', start: 0, end: 1, bytes: pack.length }] }
    const fetch = vi.fn(async (url: string) => url.endsWith('/manifest.json') ? Response.json(manifest) : new Response(pack))
    vi.stubGlobal('fetch', fetch)
    const clear = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('caches', { open: vi.fn(async () => ({ match: async () => undefined, put: async () => {} })), delete: clear })
    const bitmap = { close: vi.fn() }
    const nextBitmap = { close: vi.fn() }
    let completeNext!: (image: typeof nextBitmap) => void
    const nextImage = new Promise<typeof nextBitmap>(resolve => { completeNext = resolve })
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValueOnce(bitmap).mockReturnValue(nextImage))
    const pen = { clearRect: vi.fn(), drawImage: vi.fn() }
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(pen as unknown as CanvasRenderingContext2D)

    const { element, click, hud, replay, update } = mount('TW2_REHEARSAL_REPLAY')
    const dock = element.querySelector<HTMLDetailsElement>('.tw2-compare-dock')!
    const camera = dock.querySelector<HTMLCanvasElement>('[aria-label="相机画面"]')!
    expect(dock.open).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    click('实拍与模型对照')
    expect(dock.open).toBe(true)
    await vi.waitFor(() => expect(pen.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 256, 256))
    expect(dock.textContent).toContain('影像来源：国家航天局（CNSA）')
    expect(dock.textContent).not.toContain('MB')
    expect(fetch.mock.calls.map(([url]) => url.split('/').pop())).toEqual(['manifest.json', `${filename}?v=1234567890abcdef`])
    replay!.seekTo(getHo3RehearsalFrames()[1]!.t)
    const draws = pen.drawImage.mock.calls.length
    update()
    expect(camera.hidden).toBe(false)
    expect(pen.drawImage).toHaveBeenCalledTimes(draws)
    completeNext(nextBitmap)
    await vi.waitFor(() => expect(pen.drawImage).toHaveBeenLastCalledWith(nextBitmap, 0, 0, 256, 256))
    click('叠层')
    expect(camera.parentElement?.contains(hud.modelViewCanvas!)).toBe(true)
    const opacity = dock.querySelector<HTMLInputElement>('input[type="range"]')!
    opacity.value = '25'
    opacity.dispatchEvent(new Event('input'))
    expect(camera.style.opacity).toBe('0.25')
    expect(dock.textContent).toContain('25%')
    click('并排')
    expect(camera.parentElement?.contains(hud.modelViewCanvas!)).toBe(false)
    expect(camera.style.opacity).toBe('1')
    replay!.seekTo(getHo3RehearsalFrames()[2]!.t)
    update()
    expect(camera.hidden).toBe(true)
    click('清除缓存')
    await vi.waitFor(() => expect(clear).toHaveBeenCalledWith('touchdownlab-ho3-footage-v1'))
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(nextBitmap.close).toHaveBeenCalledOnce()
    expect(dock.textContent).toContain('缓存已清除')
    hud.dispose()
  })

  it('远程地址未配置时支持选择和拖入本地 MP4，移除或离开时回收对象 URL', async () => {
    const createUrl = vi.fn().mockReturnValueOnce('blob:official-a').mockReturnValueOnce('blob:official-b')
    const revokeUrl = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }))
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    const src = vi.spyOn(HTMLMediaElement.prototype, 'src', 'set')
    const pen = { clearRect: vi.fn(), drawImage: vi.fn() }
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(pen as unknown as CanvasRenderingContext2D)
    const { element, click, hud, replay, update } = mount('TW2_REHEARSAL_REPLAY')
    const dock = element.querySelector<HTMLDetailsElement>('.tw2-compare-dock')!
    expect(dock.textContent).toContain('拖入本地 MP4')
    const file = new File(['official'], '接近小行星.mp4', { type: 'video/mp4' })
    const picker = dock.querySelector<HTMLInputElement>('input[type="file"]')!
    const choose = vi.spyOn(picker, 'click').mockImplementation(() => {})
    click('导入本地 MP4')
    expect(choose).toHaveBeenCalledOnce()
    Object.defineProperty(picker, 'files', { value: [file] })
    picker.dispatchEvent(new Event('change'))
    const video = src.mock.contexts[0] as HTMLVideoElement
    Object.defineProperties(video, { duration: { value: 10 }, readyState: { value: 2 },
      videoWidth: { value: 640 }, videoHeight: { value: 320 } })
    video.dispatchEvent(new Event('loadeddata'))
    expect(createUrl).toHaveBeenCalledWith(file)
    expect(video.muted).toBe(true)
    expect(video.playsInline).toBe(true)
    expect(pen.drawImage).toHaveBeenCalledWith(video, 0, 64, 256, 128)
    expect(dock.textContent).toContain(file.name)
    replay!.seekTo(13310)
    update()
    expect(video.currentTime).toBeCloseTo(replay!.rehearsal.frameIndex / 547 * 10)
    click('移除本地 MP4')
    expect(revokeUrl).toHaveBeenCalledWith('blob:official-a')

    const dropped = new File(['official'], '采样作业.mp4', { type: 'video/mp4' })
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [dropped] } })
    dock.querySelector('canvas[aria-label="相机画面"]')!.dispatchEvent(drop)
    expect(drop.defaultPrevented).toBe(true)
    expect(createUrl).toHaveBeenLastCalledWith(dropped)
    expect(fetch).not.toHaveBeenCalled()
    hud.dispose()
    expect(revokeUrl).toHaveBeenLastCalledWith('blob:official-b')
  })

  it('远程影像加载期间展示 loading 蒙层而非拖入提示，首帧就绪后隐藏且后台预取不遮挡画面', async () => {
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', 'https://media.example.com/tw2')
    const pack0 = Uint8Array.of(84, 87, 50, 80, 1, 0, 1, 0, 0, 0, 18, 0, 0, 0, 1, 0, 0, 0, 42)
    const pack1 = Uint8Array.of(84, 87, 50, 80, 1, 0, 1, 0, 1, 0, 18, 0, 0, 0, 1, 0, 0, 0, 43)
    const manifest = {
      version: 1, format: 'TW2P', frameCount: 2, totalBytes: pack0.length + pack1.length,
      chunks: [
        { id: 'c0', file: 'pack-0.tw2pack', sha256: '1234567890abcdef', start: 0, end: 0, bytes: pack0.length },
        { id: 'c1', file: 'pack-1.tw2pack', sha256: 'fedcba0987654321', start: 1, end: 1, bytes: pack1.length },
      ],
    }
    let resolveManifest!: (response: Response) => void
    let resolvePack0!: (response: Response) => void
    let resolvePack1!: (response: Response) => void
    const fetch = vi.fn((url: string) => {
      if (url.endsWith('/manifest.json')) return new Promise<Response>(resolve => { resolveManifest = resolve })
      if (url.includes('pack-0.tw2pack')) return new Promise<Response>(resolve => { resolvePack0 = resolve })
      return new Promise<Response>(resolve => { resolvePack1 = resolve })
    })
    vi.stubGlobal('fetch', fetch)
    const bitmap = { close: vi.fn() }
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
    const pen = { clearRect: vi.fn(), drawImage: vi.fn() }
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(pen as unknown as CanvasRenderingContext2D)

    const { element, hud, replay, update } = mount('TW2_REHEARSAL_REPLAY')
    const dock = element.querySelector<HTMLDetailsElement>('.tw2-compare-dock')!
    const loading = dock.querySelector<HTMLElement>('.tw2-compare-dock__loading')!
    const placeholder = dock.querySelector<HTMLElement>('.tw2-compare-dock__placeholder')!
    expect(loading.hidden).toBe(false)
    expect(placeholder.hidden).toBe(true)
    expect(loading.textContent).toContain('正在加载实拍影像')
    setLocale('en')
    expect(loading.textContent).toContain('Loading footage')
    setLocale('zh')

    resolveManifest(Response.json(manifest))
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(loading.hidden).toBe(false)
    expect(placeholder.hidden).toBe(true)

    resolvePack0(new Response(pack0))
    await vi.waitFor(() => expect(pen.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 256, 256))
    expect(loading.hidden).toBe(true)
    expect(placeholder.hidden).toBe(true)

    // 跳至尚未下载的第二分包时应立即重新展示 loading 蒙层
    replay!.seekTo(getHo3RehearsalFrames()[1]!.t)
    update()
    expect(loading.hidden).toBe(false)
    expect(placeholder.hidden).toBe(true)

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    resolvePack1(new Response(pack1))
    await vi.waitFor(() => expect(loading.hidden).toBe(true))
    hud.dispose()
  })

  it('关闭对照栏或返回大厅时取消请求', () => {
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', 'https://media.example.com/tw2')
    const fetch = vi.fn<typeof globalThis.fetch>((_url, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
    }))
    vi.stubGlobal('fetch', fetch)
    const { click, hud, element, update } = mount('TW2_REHEARSAL_REPLAY')
    const dock = element.querySelector<HTMLDetailsElement>('.tw2-compare-dock')!
    dock.open = false
    dock.dispatchEvent(new Event('toggle'))
    expect(fetch.mock.calls[0]![1]?.signal?.aborted).toBe(true)
    click('实拍与模型对照')
    expect(fetch).toHaveBeenCalledTimes(2)
    hud.setFlightVisible(false)
    expect(fetch.mock.calls[1]![1]?.signal?.aborted).toBe(true)
    update()
    expect(fetch).toHaveBeenCalledTimes(2)
    hud.dispose()
  })

  it('对照栏与制导、飞控互斥，抽屉遮挡或纯净画面会停掉请求与读回', () => {
    vi.stubEnv('VITE_HO3_MEDIA_BASE_URL', 'https://media.example.com/tw2')
    let narrow = false
    const compact = Object.defineProperty(new EventTarget(), 'matches', { get: () => narrow })
    vi.stubGlobal('matchMedia', (query: string) => query === '(max-width: 720px)' ? compact : { matches: false })
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}))
    vi.stubGlobal('fetch', fetch)
    const { hud, element, click, update } = mount()
    const panels = element.querySelector<HTMLElement>('.tw2-side-panels')!
    const toggle = element.querySelector<HTMLButtonElement>('.tw2-rail-right [aria-controls$="-compare"]')!
    const expectHidden = () => {
      expect(panels.hidden).toBe(true)
      expect(toggle.getAttribute('aria-pressed')).toBe('false')
      expect(hud.modelViewCanvas).toBeUndefined()
      expect(hud.tumbleView).toBeUndefined()
      expect(fetch.mock.lastCall?.[1]?.signal?.aborted).toBe(true)
      const requests = fetch.mock.calls.length
      update()
      expect(fetch).toHaveBeenCalledTimes(requests)
    }
    expect(fetch).toHaveBeenCalledOnce()
    hud.handleShortcut('toggleGuidance')
    expectHidden()
    click('飞行控制')
    expectHidden()
    toggle.click()
    expect(element.querySelector<HTMLElement>('.tw2-guidance')!.hidden).toBe(true)
    expect(element.querySelector<HTMLElement>('.tw2-flight-control')!.hidden).toBe(true)
    expect(panels.hidden).toBe(false)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(hud.modelViewCanvas).toBeDefined()
    expect(hud.tumbleView).toBeDefined()
    expect(fetch).toHaveBeenCalledTimes(2)
    element.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    expect(panels.hidden).toBe(false)
    narrow = true
    compact.dispatchEvent(new Event('change'))
    expectHidden()
    element.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    expect(panels.hidden).toBe(false)
    hud.handleShortcut('toggleCleanView')
    expectHidden()
    hud.dispose()
  })

  it('采样仿真按接触阶段的相对秒数定位本地视频', () => {
    const revokeUrl = vi.fn()
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:contact', revokeObjectURL: revokeUrl }))
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    const src = vi.spyOn(HTMLMediaElement.prototype, 'src', 'set')
    const { click, element, hud, sim, update } = mount()
    const picker = element.querySelector<HTMLInputElement>('.tw2-compare-dock input[type="file"]')!
    Object.defineProperty(picker, 'files', { value: [new File(['official'], '接触采样.mp4')] })
    picker.dispatchEvent(new Event('change'))
    const video = src.mock.contexts[0] as HTMLVideoElement
    Object.defineProperties(video, { duration: { value: 18 }, readyState: { value: 1 } })
    const contact = { t: 50, phase: 'SAMPLING_CONTACT' as const, label: '接触采样', labelEn: 'Contact sampling' }
    update({ ...sim, state: { ...sim.state, t: 54.5, phase: contact.phase },
      telemetry: { ...sim.telemetry, events: () => [...sim.telemetry.events(), contact] } })
    expect(video.currentTime).toBe(4.5)

    const dock = element.querySelector<HTMLDetailsElement>('.tw2-compare-dock')!
    dock.open = false
    dock.dispatchEvent(new Event('toggle'))
    Object.defineProperty(video, 'error', { value: { code: 3 } })
    video.dispatchEvent(new Event('error'))
    click('实拍与模型对照')
    expect(dock.textContent).toContain('无法读取此 MP4')
    expect(revokeUrl).toHaveBeenCalledWith('blob:contact')
    hud.dispose()
  })

  it('窄屏默认折叠翻滚小窗，展开后拖动观察角并双击复位', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { element, hud } = mount()
    const inset = element.querySelector<HTMLDetailsElement>('.tw2-tumble-inset')!
    expect(inset.open).toBe(false)
    expect(hud.tumbleView).toBeUndefined()
    inset.open = true
    const { canvas, angles } = hud.tumbleView!
    const initial = { ...angles }
    canvas.setPointerCapture = vi.fn()
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 10, clientY: 10 }))
    canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 20, clientY: 15 }))
    expect(angles.azimuth).toBeCloseTo(initial.azimuth - 0.15)
    expect(angles.elevation).toBeCloseTo(initial.elevation + 0.075)
    canvas.dispatchEvent(new MouseEvent('dblclick'))
    expect(angles).toEqual(initial)
    hud.dispose()
  })

  it('刷新净空警戒、任务时钟、阶段翻译和采样进度', () => {
    const { element, sim, hud, update } = mount()
    expect(element.querySelector('[data-phase]')?.textContent).toBe('悬停对准')
    sim.stepBy(1)
    const snapshot = { ...sim, state: { ...sim.state, sampleMassG: 28 },
      derived: { ...sim.derived, solarArrayMinClearanceM: 1.5 } }
    update(snapshot)
    expect(element.textContent).toContain('T+00:01')
    expect(element.querySelector('.tw2-instrument-block [data-reading="WING"]')?.getAttribute('data-severity')).toBe('warning')
    expect(element.querySelector<HTMLProgressElement>('[data-sample-progress]')?.value).toBe(28)
    snapshot.derived.solarArrayMinClearanceM = 0.95
    update(snapshot)
    expect(element.querySelector('.tw2-instrument-block [data-reading="WING"]')?.getAttribute('data-severity')).toBe('danger')
    setLocale('en')
    expect(element.querySelector('[data-phase]')?.textContent).toBe('Hover alignment')
    hud.dispose()
  })

  it('六机位与导航遥测联动，离开或释放时清除视口滤镜', () => {
    const { element, hud, sim, callbacks, update } = mount()
    const cameras = [...element.querySelectorAll<HTMLButtonElement>('.tw2-cameras [data-camera]')]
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
    click('飞行控制')
    click('单步 +0.5s')
    click('重跑')
    expect(callbacks.onRestart).not.toHaveBeenCalled()
    click('确认重跑')
    click('蒙特卡洛打靶')
    expect(callbacks.onTogglePause).toHaveBeenCalledOnce()
    expect(callbacks.onStep).toHaveBeenCalledOnce()
    expect(callbacks.onRestart).toHaveBeenCalledOnce()
    expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
    const rate = element.querySelector<HTMLSelectElement>('[data-speed]')!
    expect([...rate.options].map(o => Number(o.value))).toEqual([0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256])
    expect([...element.querySelectorAll('.tw2-rates__quick button')].map(button => button.textContent))
      .toEqual(['1×', '4×', '16×', '64×', '256×'])
    expect([...element.querySelectorAll('.tw2-rates__more button')].map(button => button.textContent))
      .toEqual(['0.5×', '2×', '8×', '32×', '128×'])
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
    element.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    const tabs = [...element.querySelectorAll<HTMLButtonElement>('.tw2-drawer [role="tab"]')]
    expect(tabs).toHaveLength(4)
    expect(element.querySelectorAll('[data-nozzle]')).toHaveLength(16)
    for (const tab of tabs) {
      tab.click()
      expect(tab.getAttribute('aria-selected')).toBe('true')
      expect(element.querySelectorAll('.tw2-drawer [role="tabpanel"]:not([hidden])')).toHaveLength(1)
    }
    const friction = element.querySelector<HTMLInputElement>('[data-param="surfaceFriction"] input')!
    friction.value = '0.7'
    friction.dispatchEvent(new Event('change', { bubbles: true }))
    expect(callbacks.onConfigChange).toHaveBeenCalledWith({ surfaceFriction: 0.7 })
    tabs[1]!.click()
    expect(element.querySelector('[role="log"]')?.textContent).toContain('00:00:00')
    tabs[2]!.click()
    expect(element.querySelectorAll('[data-chart] canvas')).toHaveLength(4)
    click('采样 CSV')
    expect(triggerDownload).toHaveBeenCalledWith(expect.stringMatching(/\.csv$/), expect.stringContaining('csv'), expect.stringContaining('time_s,'))
    click('JSON')
    expect(vi.mocked(triggerDownload).mock.lastCall?.[2]).toContain('"events"')
    hud.dispose()
  })

  it('用自绘画布显示采样时间线，并保留机位快捷键和轨迹控制的双语标签', () => {
    const pen = { clearRect: vi.fn(), beginPath: vi.fn(), lineTo: vi.fn(), moveTo: vi.fn(), stroke: vi.fn(), fillText: vi.fn(), setTransform: vi.fn(), setLineDash: vi.fn(), save: vi.fn(), restore: vi.fn(), rect: vi.fn(), clip: vi.fn(), arc: vi.fn(), fill: vi.fn() }
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(pen as unknown as CanvasRenderingContext2D)
    const { hud, element, click, sim, update, callbacks } = mount()
    sim.stepBy(2)
    update()
    element.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    click('飞行图表')
    expect(pen.clearRect).toHaveBeenCalledTimes(4)
    expect(pen.lineTo.mock.calls.length).toBeGreaterThan(30)
    expect(pen.fillText).toHaveBeenCalledWith('2 s', expect.any(Number), expect.any(Number))
    click('飞行控制')
    click('飞行轨道线')
    expect(callbacks.onTrajectoryVisible).toHaveBeenCalledWith(false)
    click('力学辅助线')
    expect(callbacks.onGuidesVisible).toHaveBeenCalledWith(false)
    const frameTrigger = element.querySelector<HTMLElement>('[aria-label="轨迹参考系"]')!
    frameTrigger.click()
    const bodyOption = element.querySelector<HTMLButtonElement>('[data-frame="BODY"]')!
    bodyOption.click()
    expect(callbacks.onTrajectoryFrame).toHaveBeenCalledWith('BODY')
    expect(frameTrigger.textContent).toBe('固连')
    setLocale('en')
    expect(frameTrigger.textContent).toBe('Body fixed')
    expect(element.querySelector('[data-camera="NAV_CAMERA"] kbd')?.textContent).toBe('3')
    expect(element.querySelector('[data-camera="NAV_CAMERA"] span')?.textContent).toBe('Nav')
    hud.dispose()
  })

  it('轨迹参考系支持方向键、首尾键、选择和 Escape 后焦点返回', () => {
    const { element, callbacks, hud } = mount()
    const menu = element.querySelector<HTMLDetailsElement>('.tw2-rail-right .tw2-frame-menu')!
    const trigger = menu.querySelector<HTMLElement>('.tw2-frame-menu__trigger')!
    const [inertial, body] = menu.querySelectorAll<HTMLButtonElement>('.tw2-frame-menu__item')
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    trigger.focus()
    press('ArrowDown')
    expect(menu.open).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(inertial)
    press('ArrowUp')
    expect(document.activeElement).toBe(body)
    press('ArrowDown')
    expect(document.activeElement).toBe(inertial)
    press('End')
    expect(document.activeElement).toBe(body)
    press('Home')
    expect(document.activeElement).toBe(inertial)
    press('Escape')
    expect(menu.open).toBe(false)
    expect(document.activeElement).toBe(trigger)
    press('ArrowUp')
    expect(document.activeElement).toBe(body)
    body!.click()
    expect(menu.open).toBe(false)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(callbacks.onTrajectoryFrame).toHaveBeenCalledExactlyOnceWith('BODY')
    hud.dispose()
  })

  it('纯净画面与独立 HUD 快捷键保留用户的显隐偏好', () => {
    const { element, hud } = mount()
    const guidance = element.querySelector<HTMLElement>('.ui-overlay-left')!
    expect(guidance.hidden).toBe(true)
    hud.handleShortcut('toggleGuidance')
    expect(guidance.hidden).toBe(false)
    hud.handleShortcut('toggleCleanView')
    expect(guidance.hidden).toBe(true)
    expect(element.querySelector<HTMLElement>('.ui-corner-hud')!.hidden).toBe(false)
    hud.handleShortcut('toggleCleanView')
    expect(guidance.hidden).toBe(false)
    hud.dispose()
  })

  it('完整日志可以筛选避撞事件，切换语言并导出完整决策 CSV', () => {
    const { element, sim, update, hud } = mount()
    const events = [...sim.telemetry.events(),
      { t: 28.5, phase: 'ABORT_ASCENT' as const, label: '判定“净空不足”', labelEn: 'Clearance, "low"' }]
    update({ ...sim, telemetry: { ...sim.telemetry, events: () => events } })
    hud.handleShortcut('toggleDecisionLog')
    const dialog = element.querySelector<HTMLDialogElement>('.tw2-decision-modal')!
    expect(dialog.open).toBe(true)
    expect(dialog.querySelectorAll('tbody tr')).toHaveLength(2)
    dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
    expect(dialog.querySelectorAll('tbody tr')).toHaveLength(1)
    setLocale('en')
    expect(dialog.querySelector('tbody')?.textContent).toContain('Clearance, "low"')
    expect(dialog.querySelector('tbody')?.textContent).not.toContain('净空不足')
    const exportButton = [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Decisions CSV')!
    vi.mocked(triggerDownload).mockClear()
    exportButton.click()
    expect(triggerDownload).toHaveBeenCalledWith(expect.stringMatching(/-decisions[.]csv$/), expect.stringContaining('csv'),
      expect.stringContaining('"Clearance, ""low"""'))
    expect(vi.mocked(triggerDownload).mock.lastCall?.[2]).toContain('HOVER_ALIGN')
    expect(hud.closeTransient()).toBe(true)
    expect(dialog.open).toBe(false)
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
    expect(element.querySelector<HTMLElement>('.tw2-side-panels')!.hidden).toBe(true)
    expect(hud.modelViewCanvas).toBeUndefined()
    expect(hud.tumbleView).toBeUndefined()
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

  it('运行设置渲染时间线闹钟面板并展示触发提示条', () => {
    const alarms = { add: vi.fn(), toggle: vi.fn(), remove: vi.fn(), restore: vi.fn() }
    const sim = createAsteroidSimulation(defaultAsteroidSimConfig('TW2_REHEARSAL_300M'))
    const hud = createAsteroidHud({
      onHome: vi.fn(), onTogglePause: vi.fn(), onStep: vi.fn(), onRestart: vi.fn(), onRewind: vi.fn(),
      onCameraChange: vi.fn(), onResetView: vi.fn(), onConfigChange: vi.fn(), onTrajectoryFrame: vi.fn(), onGuidesVisible: vi.fn(),
      onToggleQuality: vi.fn(), onDisclaimer: vi.fn(), onTrajectoryVisible: vi.fn(), onNavFilter: vi.fn(), onMonteCarlo: vi.fn(),
      onSeek: vi.fn(), onGuideVisibility: vi.fn(), alarms,
    })
    document.body.append(hud.element)
    hud.update(sim, 60, getNavCameraHudTelemetry(sim.state, sim.derived), undefined,
      [{ id: '1', timeS: 40, label: '下降至 100 m', labelEn: 'Descend to 100 m', enabled: true, triggered: false }],
      ['到达闹钟节点：下降至 100 m（已自动降回 1×）', 'Alarm reached: Descend to 100 m (speed returned to 1×)'])
    hud.element.querySelector<HTMLButtonElement>('.ui-top__drawer')!.click()
    hud.element.querySelectorAll<HTMLButtonElement>('.tw2-drawer [role="tab"]')[3]!.click()
    expect(hud.element.querySelector('.ui-alarm')?.textContent).toContain('下降至 100 m')
    expect(hud.element.querySelector('.ui-alarm-toast')?.textContent).toContain('已自动降回 1×')
    hud.element.querySelector<HTMLInputElement>('.ui-alarm__toggle')!.click()
    expect(alarms.toggle).toHaveBeenCalledWith('1')
    hud.dispose()
  })
})
