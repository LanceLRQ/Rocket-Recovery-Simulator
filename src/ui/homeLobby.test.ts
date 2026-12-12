// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import type { LunarProfileId, LunarSimConfig } from '@/core/lunar/types'
import type { ReadyLobbyDomain } from './homeLobbyDomains'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import { missionConfig } from '@/vehicle/missions'
import type { MissionId, SimConfig } from '@/types'
import { createHomeLobby } from './homeLobby'

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function mount(mission: MissionId = 'F9_RTLS') {
  const callbacks = {
    onDomainChange: vi.fn<(domain: ReadyLobbyDomain) => void>(),
    onAsteroidProfileChange: vi.fn<(profile: AsteroidProfileId) => void>(),
    onLunarProfileChange: vi.fn<(profile: LunarProfileId) => void>(),
    onLunarConfigChange: vi.fn<(patch: Partial<LunarSimConfig>) => void>(),
    onAsteroidConfigChange: vi.fn<(patch: Partial<AsteroidSimConfig>) => void>(),
    onMissionChange: vi.fn<(mission: MissionId) => void>(), onConfigChange: vi.fn(),
    onRestoreDefaults: vi.fn(), onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    onNightModeChange: vi.fn(), onRenderQualityChange: vi.fn(), onCameraShakeChange: vi.fn(),
  }
  const mastheadSpecsButton = document.createElement('button')
  mastheadSpecsButton.className = 'test-specs'
  const lobby = createHomeLobby({ vehicles: Object.values(MISSION_MODULES), model: missionLobbyModel(missionConfig(mission)), mastheadSpecsButton, callbacks })
  document.body.append(lobby.element)
  lobby.setActive(true)
  callbacks.onMissionChange.mockImplementation(next => lobby.update(missionLobbyModel(missionConfig(next))))
  cleanups.push(() => { lobby.dispose(); lobby.element.remove() })
  return { lobby, callbacks, root: lobby.element }
}

const click = (root: HTMLElement, selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click()
const press = (key: string, target: EventTarget = window, shiftKey = false) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
const currentVehicle = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>('.lobby-rail [data-vehicle][aria-current="true"]')
const visibleVehicles = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLButtonElement>('.lobby-rail [data-vehicle]:not([hidden])')].map(row => row.dataset.vehicle)

it('地球机库按任务模块顺序显示 8 款载具的 SVG、国旗和单行回收标注', () => {
  const { root } = mount()
  const rows = [...root.querySelectorAll('.lobby-rail button[data-vehicle]')]
  expect(visibleVehicles(root)).toEqual(['CZ10B', 'zhuque3', 'FALCON9', 'FALCON_HEAVY', 'SUPER_HEAVY', 'STARSHIP', 'NEW_GLENN', 'NEW_SHEPARD'])
  const thumbnails = rows.map(row => row.querySelector<HTMLImageElement>('img')?.src)
  expect(thumbnails).toEqual(Object.values(MISSION_MODULES).map(module => module.thumbnail))
  expect(thumbnails.every(url => /^(data:image\/svg\+xml[,;])|\.svg$/.test(url ?? ''))).toBe(true)
  expect(rows.map(row => row.querySelector('[data-country]')?.getAttribute('data-country')))
    .toEqual(['CN', 'CN', 'US', 'US', 'US', 'US', 'US', 'US'])
  expect(rows[2]?.querySelector('svg[data-country="US"]')?.querySelectorAll('polygon')).toHaveLength(50)
  expect(rows[0]?.querySelector('svg[data-country="CN"]')?.querySelectorAll('polygon')).toHaveLength(5)
  expect(rows.map(row => row.querySelector('.lobby-vehicle__mode > :not([hidden])')?.textContent))
    .toEqual(['网捕', '2 剖面', '2 剖面', '4 剖面', '塔臂捕获', '再入捕获', '悬停海收', '双体伞降'])
  expect(root.querySelector('.lobby-dock, .lobby-dots, .lobby-card, .lobby-vehicle__badge')).toBeNull()
})

it.each([
  ['land', ['zhuque3', 'FALCON9', 'FALCON_HEAVY', 'SUPER_HEAVY', 'STARSHIP', 'NEW_SHEPARD']],
  ['sea', ['CZ10B', 'FALCON9', 'FALCON_HEAVY', 'NEW_GLENN']],
  ['catch', ['CZ10B', 'SUPER_HEAVY', 'STARSHIP']],
  ['suborbital', ['NEW_SHEPARD']],
] as const)('回收筛选 %s 于可见列表内选择与循环', (filter, expected) => {
  const { root, lobby } = mount('NS_SUBORBITAL')
  click(root, `[data-filter="${filter}"]`)
  expect(root.querySelector(`[data-filter="${filter}"]`)?.getAttribute('aria-selected')).toBe('true')
  expect(visibleVehicles(root)).toEqual(expected)
  const current = currentVehicle(root)!
  expect(expected).toContain(current.dataset.vehicle)
  current.focus()
  press('ArrowDown', current)
  const next = expected[(expected.findIndex(id => id === current.dataset.vehicle) + 1) % expected.length]
  expect(currentVehicle(root)?.dataset.vehicle).toBe(next)
  expect(document.activeElement).toBe(currentVehicle(root))
  press('ArrowUp', currentVehicle(root)!)
  expect(currentVehicle(root)).toBe(current)
  lobby.cycle(1)
  expect(currentVehicle(root)?.dataset.vehicle).toBe(next)
  click(root, '[data-filter="all"]')
  expect(visibleVehicles(root)).toHaveLength(8)
})

it.each([
  ['F9_RTLS', ['F9_RTLS', 'F9_ASDS']],
  ['ZQ3_DOWNRANGE', ['ZQ3_DOWNRANGE', 'ZQ3_RTLS']],
  ['FH_TRIPLE', ['FH_TRIPLE', 'FH_EXPENDABLE_CORE', 'FH_DUAL_ASDS_EXPENDABLE', 'FH_TRIPLE_ASDS']],
] as const)('%s 的剖面可从机库直接切换', (initial, profiles) => {
  const { root, lobby, callbacks } = mount(initial)
  const seg = root.querySelector<HTMLElement>('.lobby-profile-seg')!
  expect(seg.hidden).toBe(false)
  expect(seg.dataset.rows).toBe(profiles.length === 4 ? '2' : '1')
  expect([...seg.querySelectorAll<HTMLButtonElement>('button')].map(button => button.dataset.profile)).toEqual(profiles)
  for (const profile of profiles.slice(1)) {
    const choice = seg.querySelector<HTMLButtonElement>(`[data-profile="${profile}"]`)!
    choice.focus()
    choice.click()
    expect(callbacks.onMissionChange).toHaveBeenLastCalledWith(profile)
    expect(seg.querySelector('[aria-pressed="true"]')).toBe(choice)
    expect(document.activeElement).toBe(choice)
    expect(lobby.stage).toBe('select')
  }
})

it('机库主操作与 confirm 一步启动，任务整备独立打开并可返回', () => {
  const { root, lobby, callbacks } = mount()
  click(root, '.lobby-rail .lobby-launch-direct')
  lobby.confirm()
  expect(callbacks.onLaunch).toHaveBeenCalledTimes(2)
  expect(lobby.stage).toBe('select')
  click(root, '.lobby-rail .lobby-select')
  expect(lobby.stage).toBe('prepare')
  expect(root.querySelector('.lobby-rail')?.hasAttribute('inert')).toBe(true)
  lobby.confirm()
  expect(callbacks.onLaunch).toHaveBeenCalledTimes(3)
  press('Escape')
  expect(lobby.stage).toBe('select')
  expect(document.activeElement).toBe(root.querySelector('.lobby-select'))
})

it('新格伦进入 Jacklyn 海上任务，可解算船位和打靶', () => {
  const { root, callbacks, lobby } = mount('CZ10B_NET_CATCH')
  cleanups.push(resetLocaleForTests)
  click(root, '[data-vehicle="NEW_GLENN"]')
  const row = currentVehicle(root)!
  expect(row.getAttribute('aria-label')).toBe('新格伦')
  expect(row.querySelector('.lobby-vehicle__mode > :not([hidden])')?.textContent).toBe('悬停海收')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('NG_ASDS')
  click(root, '.lobby-select')
  const placement = root.querySelector('[data-param="solveDroneShipSite"]')!
  expect(placement.textContent).toContain('Jacklyn')
  const solve = [...placement.querySelectorAll('button')].find(button => button.textContent === '解算 Jacklyn 船位')!
  solve.click()
  expect(callbacks.onSolve).toHaveBeenCalledExactlyOnceWith('solveDroneShipSite')
  click(root, '.lobby-monte-carlo')
  expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
  setLocale('en')
  lobby.refreshLocale()
  expect(row.getAttribute('aria-label')).toBe('New Glenn')
  expect(row.querySelector('.lobby-vehicle__mode > :not([hidden])')?.textContent).toBe('Hover sea')
  expect(placement.textContent).toContain('Compute Jacklyn Position')
})

it('更多设置保留原生画质下拉，并在外部按下、Escape、横屏或整备时关闭', () => {
  const { root, callbacks } = mount()
  const masthead = root.querySelector<HTMLElement>('.lobby-masthead')!
  const more = masthead.querySelector<HTMLButtonElement>('.lobby-masthead__more-toggle')!
  const secondary = masthead.querySelector<HTMLElement>('.lobby-masthead__secondary')!
  const quality = secondary.querySelector<HTMLSelectElement>('.lobby-preview__select-wrap > select.lobby-preview__select')!
  expect(more.getAttribute('aria-controls')).toBe(secondary.id)
  expect(more.getAttribute('aria-expanded')).toBe('false')
  more.click()
  expect(masthead.dataset.menuOpen).toBe('true')
  expect(more.getAttribute('aria-expanded')).toBe('true')
  quality.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(more.getAttribute('aria-expanded')).toBe('true')
  quality.value = 'balanced'
  quality.dispatchEvent(new Event('change'))
  expect(callbacks.onRenderQualityChange).toHaveBeenCalledWith('balanced')
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(more.getAttribute('aria-expanded')).toBe('false')
  more.click()
  quality.focus()
  press('Escape', quality)
  expect(more.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(more)
  more.click()
  vi.stubGlobal('innerWidth', 844)
  cleanups.push(() => vi.unstubAllGlobals())
  window.dispatchEvent(new Event('resize'))
  expect(more.getAttribute('aria-expanded')).toBe('false')
  press('ArrowRight')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('FH_TRIPLE')
  more.click()
  click(root, '.lobby-select')
  expect(root.dataset.stage).toBe('prepare')
  expect(more.getAttribute('aria-expanded')).toBe('false')
})

it('预览偏好双向同步，非地球域隐藏地球专用工具', async () => {
  const { root, callbacks, lobby } = mount()
  const night = root.querySelector<HTMLButtonElement>('[aria-label="夜间光照"]')!
  const shake = root.querySelector<HTMLButtonElement>('[aria-label="镜头微震"]')!
  const specs = root.querySelector<HTMLButtonElement>('.test-specs')!
  const quality = root.querySelector<HTMLSelectElement>('.lobby-preview__select')!
  lobby.setPreferences({ night: true, shake: false, quality: 'balanced', muted: false, volume: 1 })
  expect(night.getAttribute('aria-pressed')).toBe('true')
  expect(shake.getAttribute('aria-pressed')).toBe('false')
  expect(quality.value).toBe('balanced')
  expect(root.querySelector('.lobby-preview__select-label')?.textContent).toBe('流畅优先')
  night.click()
  shake.click()
  expect(callbacks.onNightModeChange).toHaveBeenCalledExactlyOnceWith(false)
  expect(callbacks.onCameraShakeChange).toHaveBeenCalledExactlyOnceWith(true)
  await lobby.setAsteroidConfig(defaultAsteroidSimConfig())
  click(root, '.lobby-domain[data-domain="ASTEROID_SAMPLING"]')
  expect([night.hidden, shake.hidden, specs.hidden, quality.hidden]).toEqual([true, true, true, false])
  click(root, '.lobby-domain[data-domain="EARTH_ROCKET"]')
  await lobby.setAsteroidConfig(null)
  expect([night.hidden, shake.hidden, specs.hidden]).toEqual([false, false, false])
  expect(night.getAttribute('aria-pressed')).toBe('true')
  expect(quality.value).toBe('balanced')
})

it('加载期间标记当前载具并锁住两种操作，失败后恢复已就绪场景', () => {
  const { root, callbacks, lobby } = mount('CZ10B_NET_CATCH')
  lobby.setLoading(true, 'F9_RTLS')
  expect(currentVehicle(root)?.dataset.vehicle).toBe('FALCON9')
  expect(currentVehicle(root)?.getAttribute('aria-busy')).toBe('true')
  expect(currentVehicle(root)?.querySelector('.lobby-vehicle__loading')?.textContent).toContain('加载')
  expect(root.querySelector('.lobby-horizon')?.textContent).toContain('LC-39A')
  for (const action of root.querySelectorAll<HTMLButtonElement>('.lobby-launch-direct, .lobby-select')) {
    expect(action.disabled).toBe(true)
    expect(action.getAttribute('aria-busy')).toBe('true')
    action.click()
  }
  expect(lobby.stage).toBe('select')
  expect(callbacks.onLaunch).not.toHaveBeenCalled()
  press('ArrowDown')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('FH_TRIPLE')
  lobby.setLoading(false, 'CZ10B_NET_CATCH', ['载具加载失败，请重试。', 'Vehicle load failed. Try again.'])
  expect(currentVehicle(root)?.dataset.vehicle).toBe('CZ10B')
  expect(currentVehicle(root)?.getAttribute('aria-busy')).not.toBe('true')
  expect(root.querySelector('.lobby-notice')?.textContent).toContain('载具加载失败')
  click(root, '.lobby-select')
  expect(lobby.stage).toBe('prepare')
})

it('手机底栏打开底部抽屉，Esc、遮罩、关闭按钮和选箭均可收起', () => {
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  cleanups.push(() => vi.unstubAllGlobals())
  const { root, callbacks } = mount()
  const dock = root.querySelector<HTMLElement>('.lobby-mobile-dock')!
  const trigger = dock.querySelector<HTMLButtonElement>('[aria-controls]')!
  const rail = root.querySelector('.lobby-rail')!
  expect(rail.hasAttribute('inert')).toBe(true)
  click(dock, '.lobby-launch-direct')
  expect(callbacks.onLaunch).toHaveBeenCalledOnce()
  for (const dismiss of [
    () => press('Escape'),
    () => click(root, '.lobby-sheet-scrim'),
    () => click(root, '.lobby-rail__close'),
    () => click(root, '[data-vehicle="STARSHIP"]'),
  ]) {
    trigger.click()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(root.dataset.sheet).toBe('open')
    expect(rail.getAttribute('role')).toBe('dialog')
    expect(rail.getAttribute('aria-modal')).toBe('true')
    const close = rail.querySelector<HTMLButtonElement>('.lobby-rail__close')!
    expect(document.activeElement).toBe(close)
    press('Tab', close, true)
    expect(document.activeElement).toBe(rail.querySelector('.lobby-select'))
    dismiss()
    expect(rail.hasAttribute('inert')).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  }
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('SHIP_CATCH')
  click(dock, '.lobby-select')
  expect(root.dataset.stage).toBe('prepare')
  press('Escape')
  expect(document.activeElement).toBe(dock.querySelector('.lobby-select'))
})

it('整备栏切换剖面并按任务显示参数，重选时记住已选剖面', () => {
  const { root, callbacks } = mount()
  click(root, '.lobby-select')
  expect(root.querySelector<HTMLElement>('.lobby-setup')?.hidden).toBe(false)
  expect(root.querySelector('.lobby-rail')?.hasAttribute('inert')).toBe(true)
  expect(root.querySelectorAll('dl.lobby-specs dt')).toHaveLength(4)
  expect(root.querySelector('[data-param="solveDroneShipSite"]')).toBeNull()
  click(root, '[data-mission="F9_ASDS"]')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('F9_ASDS')
  expect(root.querySelector('[data-param="solveDroneShipSite"]')).not.toBeNull()
  click(root, '.lobby-back')
  click(root, '[data-vehicle="SUPER_HEAVY"]')
  expect(root.querySelector('[data-param="catchDivertOffset"]')).not.toBeNull()
  expect(root.querySelector('[data-param="landingEngineCount"]')).toBeNull()
  click(root, '[data-vehicle="STARSHIP"]')
  expect(root.querySelector('[data-param="entryAltitude"]')).not.toBeNull()
  expect(root.querySelector('[data-param="launchAzimuth"]')).toBeNull()
  expect(root.querySelector('details')!.open).toBe(false)
  click(root, '[data-vehicle="FALCON9"]')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('F9_ASDS')
})

it('重型猎鹰按双侧与芯级选择任务，开放全部四种组合并保留键盘焦点', () => {
  const { root, callbacks, lobby } = mount('FH_TRIPLE')
  const row = root.querySelector<HTMLElement>('.lobby-profile')!
  const heavy = root.querySelector('[data-vehicle="FALCON_HEAVY"]')!
  const option = (id: string) => row.querySelector<HTMLButtonElement>(`[data-heavy-option="${id}"]`)!
  const picked = () => [...row.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map(node => node.dataset.heavyOption)
  const solver = () => root.querySelector('[data-param="solveDroneShipSite"]')
  expect(heavy.getAttribute('aria-current')).toBe('true')
  option('side:ASDS').click()
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
  click(root, '.lobby-select')
  expect(row.dataset.layout).toBe('heavy-matrix')
  const groups = [...row.querySelectorAll('[data-heavy-group]')]
  expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['双侧', '芯级'])
  expect([...row.querySelectorAll('[data-heavy-option]')].map(node => node.textContent))
    .toEqual(['陆地 RTLS', '海上 ASDS', '海上 ASDS', '一次性弃用'])
  expect(picked()).toEqual(['side:RTLS', 'core:ASDS'])
  expect(row.querySelector('button:disabled')).toBeNull()
  expect(solver()).not.toBeNull()

  const choose = (id: string, mission: MissionId) => {
    option(id).focus()
    option(id).click()
    expect(callbacks.onMissionChange).toHaveBeenLastCalledWith(mission)
    expect(row.querySelector('button:disabled')).toBeNull()
    expect(document.activeElement).toBe(option(id))
    expect(heavy.getAttribute('aria-current')).toBe('true')
  }
  choose('core:EXPENDABLE', 'FH_EXPENDABLE_CORE')
  expect(picked()).toEqual(['side:RTLS', 'core:EXPENDABLE'])
  expect(solver()).toBeNull()
  choose('side:ASDS', 'FH_DUAL_ASDS_EXPENDABLE')
  expect(picked()).toEqual(['side:ASDS', 'core:EXPENDABLE'])
  expect(solver()).not.toBeNull()
  choose('core:ASDS', 'FH_TRIPLE_ASDS')
  expect(picked()).toEqual(['side:ASDS', 'core:ASDS'])
  expect(solver()).not.toBeNull()
  choose('core:EXPENDABLE', 'FH_DUAL_ASDS_EXPENDABLE')

  cleanups.push(resetLocaleForTests)
  setLocale('en')
  lobby.refreshLocale()
  expect(heavy.querySelector('.lobby-vehicle__mode > :not([hidden])')?.textContent).toBe('4 profiles')
  expect([...row.querySelectorAll('[data-heavy-group]')].map(group => group.getAttribute('aria-label')))
    .toEqual(['Sides', 'Core'])
  expect([...row.querySelectorAll('[data-heavy-option]')].map(node => node.textContent))
    .toEqual(['Land RTLS', 'Sea ASDS', 'Sea ASDS', 'Expendable'])
  expect(row.querySelector('button:disabled')).toBeNull()
  expect(heavy.outerHTML + row.outerHTML).not.toMatch(/\p{Script=Han}/u)
  choose('side:RTLS', 'FH_EXPENDABLE_CORE')
  choose('core:ASDS', 'FH_TRIPLE')
  expect(row.querySelector('[data-heavy-option][title]')).toBeNull()
  click(root, '.lobby-back')
  click(root, '[data-vehicle="FALCON9"]')
  expect(row.dataset.layout).toBeUndefined()
  expect(row.querySelector('[data-heavy-group]')).toBeNull()
  expect(row.querySelectorAll('[data-mission]')).toHaveLength(2)
  expect(heavy.getAttribute('aria-current')).not.toBe('true')
})

it('每个参数的说明从按钮打开，可用 ESC、再次点击或点击外部关闭', () => {
  const { root } = mount()
  click(root, '.lobby-select')
  const fields = [...root.querySelectorAll('[data-param]')]
  expect(fields.length).toBeGreaterThan(8)
  for (const field of fields) expect(field.querySelector('button[aria-expanded="false"] svg')).not.toBeNull()
  const help = root.querySelector<HTMLButtonElement>('[data-param="dryMass"] button[aria-expanded]')!
  const popup = root.querySelector<HTMLElement>('.lobby-help')!
  help.focus()
  help.click()
  expect(help.getAttribute('aria-expanded')).toBe('true')
  expect(popup.hidden).toBe(false)
  expect(root.dataset.stage).toBe('prepare')
  expect(popup.textContent).toContain('干质量')
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(document.activeElement).toBe(help)
  expect(help.getAttribute('aria-expanded')).toBe('false')
  expect(root.dataset.stage).toBe('prepare')
  help.click()
  help.click()
  expect(popup.hidden).toBe(true)
  help.click()
  document.body.click()
  expect(popup.hidden).toBe(true)
})

it('转发启动、打靶和解算，并显示解算进度', () => {
  const { root, callbacks, lobby } = mount('F9_ASDS')
  click(root, '.lobby-select')
  root.querySelector<HTMLButtonElement>('.lobby-launch')!.click()
  root.querySelector<HTMLButtonElement>('.lobby-monte-carlo')!.click()
  const solve = root.querySelector<HTMLButtonElement>('[data-param="solveDroneShipSite"] .lobby-solve')!
  solve.click()
  expect(callbacks.onLaunch).toHaveBeenCalledOnce()
  expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
  expect(callbacks.onSolve).toHaveBeenCalledWith('solveDroneShipSite')
  lobby.setSolveStatus({ busy: true, message: '第 2 次迭代 · 残差 80 m' })
  expect(solve.disabled).toBe(true)
  expect(root.querySelector('.lobby-solve-status')?.textContent).toContain('残差 80 m')
})

it('配置输入按显示量纲回传，风速与制导测风倍率受风场开关控制', () => {
  const { root, callbacks } = mount('SHIP_CATCH')
  click(root, '.lobby-select')
  const input = (key: string) => root.querySelector<HTMLInputElement>(`[data-param="${key}"] input`)!
  const change = (key: string, value: string) => {
    input(key).value = value
    input(key).dispatchEvent(new Event('change'))
  }
  expect(input('windSpeed').disabled).toBe(true)
  expect(input('windEstimateScale').disabled).toBe(true)
  expect(input('entryAltitude').inputMode).toBe('decimal')
  expect(input('dryMass').inputMode).toBe('numeric')
  input('windEnabled').click()
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ windEnabled: true })
  change('entryAltitude', '125')
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ entryInterface: expect.objectContaining({ altitude: 125_000 }) })
  change('initialPropellantMass', '18')
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ initialPropellantMass: 18_000 })
  callbacks.onConfigChange.mockClear()
  for (const value of ['', '-1', '21']) change('initialPropellantMass', value)
  expect(callbacks.onConfigChange).not.toHaveBeenCalled()
  expect(input('atmosphereDensityScale').value).toBe('1')
  change('atmosphereDensityScale', '1.1')
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ atmosphereDensityScale: 1.1 })
})

it('整备区将倒计时同步到配置草稿，超限时保留上一次有效设置', () => {
  const { root, callbacks, lobby } = mount()
  click(root, '.lobby-select')
  let draft = missionConfig('F9_RTLS')
  callbacks.onConfigChange.mockImplementation((patch: Partial<SimConfig>) => {
    draft = { ...draft, ...patch }
    lobby.update(missionLobbyModel(draft))
  })
  const row = root.querySelector('[data-param="countdownDurationS"]')!
  const input = row.querySelector('input')!
  const change = (value: string) => {
    input.value = value
    input.dispatchEvent(new Event('change'))
  }
  expect(row.querySelector('label')?.textContent).toBe('发射倒计时提前时间')
  expect(input.inputMode).toBe('numeric')
  expect(input.value).toBe('00:00:05')
  change('1:30:00')
  expect(draft.countdownDurationS).toBe(5400)
  expect(input.value).toBe('01:30:00')
  change('99:99:99')
  expect(draft.countdownDurationS).toBe(362_439)
  expect(input.value).toBe('99:99:99')
  change('100:00:00')
  expect(callbacks.onConfigChange).toHaveBeenCalledTimes(2)
  expect(input.value).toBe('99:99:99')

  row.querySelector('button')!.click()
  expect(root.querySelector('.lobby-help')?.textContent).toContain('最后 3 秒')
})

it('发射方位角显示方位并按弧度回传，载荷按千克回传', () => {
  const { root, callbacks } = mount()
  click(root, '.lobby-select')
  const row = root.querySelector('[data-param="launchAzimuth"]')!
  const azimuth = row.querySelector('input')!
  expect(row.querySelector('output')?.textContent).toBe('90° 东')
  azimuth.value = '135'
  azimuth.dispatchEvent(new Event('input'))
  expect(row.querySelector('output')?.textContent).toBe('135° 东南')
  azimuth.dispatchEvent(new Event('change'))
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ launchAzimuth: 3 * Math.PI / 4 })
  const payload = root.querySelector<HTMLInputElement>('[data-param="payloadMass"] input')!
  payload.value = '5500'
  payload.dispatchEvent(new Event('change'))
  expect(callbacks.onConfigChange).toHaveBeenCalledWith({ payloadMass: 5500 })
  expect(root.querySelector('[data-param="atmosphereDensityScale"]')).toBeNull()
})

it('剖面加载保护发射操作，Escape 退回机库，恢复默认沿用当前剖面', () => {
  const { root, callbacks, lobby } = mount()
  click(root, '.lobby-select')
  lobby.setLoading(true, 'F9_ASDS')
  for (const selector of ['.lobby-launch', '.lobby-monte-carlo']) {
    const action = root.querySelector<HTMLButtonElement>(selector)!
    expect(action.disabled).toBe(true)
    expect(action.getAttribute('aria-busy')).toBe('true')
    action.click()
  }
  expect(callbacks.onLaunch).not.toHaveBeenCalled()
  expect(callbacks.onMonteCarlo).not.toHaveBeenCalled()
  lobby.setLoading(false)
  click(root, '.lobby-setup__tools [aria-label="恢复默认"]')
  expect(callbacks.onRestoreDefaults).toHaveBeenCalledOnce()
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
  press('Escape')
  expect(root.dataset.stage).toBe('select')
  expect(document.activeElement).toBe(root.querySelector('.lobby-select'))
})

it('重型猎鹰整备页禁用蒙特卡洛打靶，切回单箭后恢复可用', () => {
  const { root, callbacks, lobby } = mount('FH_TRIPLE')
  click(root, '.lobby-select')
  const mc = root.querySelector<HTMLButtonElement>('.lobby-monte-carlo')!
  expect(mc.disabled).toBe(true)
  mc.click()
  expect(callbacks.onMonteCarlo).not.toHaveBeenCalled()
  lobby.setLoading(false)
  expect(mc.disabled).toBe(true)

  lobby.update(missionLobbyModel(missionConfig('F9_RTLS')))
  expect(mc.disabled).toBe(false)
  mc.click()
  expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
})


it('已上线天体支持漫游焦点、手动激活与双语文本，月球可用且未上线火星仍隐藏', () => {
  const { root, lobby, callbacks } = mount('F9_ASDS')
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('.lobby-domains [role="tab"]')]
  expect(tabs.map(tab => tab.textContent)).toEqual(['地球8', '小行星1', '月球1'])
  expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1])
  expect(root.querySelector('.lobby-domain[data-domain="LUNAR_LANDING"]')?.getAttribute('data-status')).toBe('ready')
  expect(root.querySelector('.lobby-domain[data-domain="MARS_EDL"]')).toBeNull()
  expect(root.querySelector('.lobby-upcoming-stage')).toBeNull()
  expect(root.querySelector('.lobby-title__sr')?.textContent).toBe('TouchdownLab')
  tabs[0]!.focus()
  for (const [key, index] of [['ArrowLeft', 2], ['Home', 0], ['End', 2], ['ArrowRight', 0], ['ArrowRight', 1]] as const) {
    press(key, document.activeElement!)
    expect(document.activeElement).toBe(tabs[index])
    expect(tabs.map(tab => tab.tabIndex)).toEqual(tabs.map((_, i) => i === index ? 0 : -1))
  }
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
  expect(callbacks.onDomainChange).not.toHaveBeenCalled()
  // 原生按钮用 Enter 或 Space 激活，jsdom 以 click 模拟这一步。
  tabs[1]!.click()
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  expect(callbacks.onDomainChange).toHaveBeenCalledExactlyOnceWith('ASTEROID_SAMPLING')
  expect(root.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe(tabs[1]!.getAttribute('aria-controls'))
  cleanups.push(resetLocaleForTests)
  setLocale('en')
  lobby.refreshLocale()
  expect(tabs.map(tab => tab.textContent)).toEqual(['Earth8', 'Asteroid1', 'Moon1'])
  expect(root.outerHTML).not.toMatch(/\p{Script=Han}/u)
  tabs[0]!.click()
  expect(root.querySelector('.lobby-profile-seg [aria-pressed="true"]')?.getAttribute('data-profile')).toBe('F9_ASDS')
  expect(root.outerHTML).not.toMatch(/\p{Script=Han}/u)
})

it('天问二号机库可切换 3 个剖面并直飞，整备态独立打开和返回', async () => {
  const { root, lobby, callbacks } = mount()
  await lobby.setAsteroidConfig(defaultAsteroidSimConfig())
  const panel = root.querySelector<HTMLElement>('.asteroid-lobby')!
  const rail = root.querySelector('.lobby-rail')!
  const seg = rail.querySelector('.lobby-profile-seg')!
  expect(lobby.stage).toBe('select')
  expect(panel.hidden).toBe(true)
  expect(root.querySelector<HTMLButtonElement>('.lobby-rail__filters')?.hidden).toBe(true)
  expect(visibleVehicles(root)).toEqual(['TIANWEN2'])
  expect(currentVehicle(root)?.querySelector('[data-country="CN"]')).not.toBeNull()
  expect(currentVehicle(root)?.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toContain('tianwen2.svg')
  expect(currentVehicle(root)?.textContent).toContain('国家航天局 / 航天科技')
  expect(rail.querySelector('.lobby-roadmap')?.textContent).toMatch(/2016 HO3.*6-DOF/)
  expect(root.querySelector('.lobby-horizon')?.textContent).toContain('49.7 min')
  expect([...seg.querySelectorAll('button')].map(button => button.textContent)).toEqual(['34 m 实采', '300 m 演练', '4h 实拍复盘'])
  for (const profile of ['TW2_REHEARSAL_300M', 'TW2_REHEARSAL_REPLAY', 'TW2_SAMPLING'] as const) {
    click(root, `.lobby-profile-seg [data-profile="${profile}"]`)
    expect(callbacks.onAsteroidProfileChange).toHaveBeenLastCalledWith(profile)
    await lobby.setAsteroidConfig(defaultAsteroidSimConfig(profile))
    expect(seg.querySelector('[aria-pressed="true"]')?.getAttribute('data-profile')).toBe(profile)
    if (profile === 'TW2_REHEARSAL_REPLAY') expect(rail.querySelector('.lobby-launch-direct')?.textContent).toBe('开始 4h 实拍复盘')
  }
  click(root, '.lobby-rail .lobby-launch-direct')
  lobby.confirm()
  expect(callbacks.onLaunch).toHaveBeenCalledTimes(2)
  click(root, '.lobby-rail .lobby-select')
  expect(lobby.stage).toBe('prepare')
  expect(panel.hidden).toBe(false)
  expect(document.activeElement).toBe(panel.querySelector('.lobby-back'))
  lobby.confirm()
  expect(callbacks.onLaunch).toHaveBeenCalledTimes(3)
  await lobby.setAsteroidConfig(defaultAsteroidSimConfig('TW2_REHEARSAL_REPLAY'))
  expect(lobby.stage).toBe('prepare')
  expect(panel.querySelector<HTMLDetailsElement>('details')?.hidden).toBe(true)
  expect(panel.querySelector<HTMLButtonElement>('.lobby-monte-carlo')?.disabled).toBe(true)
  press('Escape')
  expect(lobby.stage).toBe('select')
  expect(panel.hidden).toBe(true)
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
})

it('深空编辑器校验量纲和边界、转发复位与两种启动操作', async () => {
  const { root, lobby, callbacks } = mount()
  let config = defaultAsteroidSimConfig()
  await lobby.setAsteroidConfig(config)
  callbacks.onAsteroidConfigChange.mockImplementation(patch => {
    config = { ...config, ...patch }
    void lobby.setAsteroidConfig(config)
  })
  callbacks.onRestoreDefaults.mockImplementation(() => {
    config = defaultAsteroidSimConfig(config.profile)
    void lobby.setAsteroidConfig(config)
  })
  const panel = root.querySelector<HTMLElement>('.asteroid-lobby')!
  click(root, '.lobby-rail .lobby-select')
  const input = (key: string) => panel.querySelector<HTMLInputElement>(`[data-param="${key}"] input`)!
  function edit(key: string, value: string) {
    input(key).value = value
    input(key).dispatchEvent(new Event('change'))
  }
  expect(panel.querySelectorAll('input')).toHaveLength(11)
  for (const [key, value] of Object.entries({
    thrustScale: 1.2, srpScale: 2, tumbleEstimateErrorPct: -60, siteLateralOffsetM: 3,
    boomStiffnessNm: 1200, boomDampingNsM: 1300, surfaceFriction: 0.65, targetSampleMassG: 125,
  })) {
    edit(key, String(value))
    expect(callbacks.onAsteroidConfigChange).toHaveBeenLastCalledWith({ [key]: value })
  }
  expect(panel.textContent).toContain('≥125 g')
  callbacks.onAsteroidConfigChange.mockClear()
  edit('thrustScale', '1.21')
  edit('tumbleEstimateErrorPct', '-61')
  edit('siteLateralOffsetM', '')
  expect(callbacks.onAsteroidConfigChange).not.toHaveBeenCalled()
  expect(input('thrustScale').value).toBe('1.2')
  for (const key of ['srpEnabled', 'abortEnabled', 'pwpfEnabled']) {
    input(key).click()
    expect(callbacks.onAsteroidConfigChange).toHaveBeenLastCalledWith({ [key]: false })
  }
  expect(input('srpScale').disabled).toBe(true)
  click(panel, '[aria-label="恢复默认参数"]')
  expect(input('srpScale').disabled).toBe(false)
  expect(input('thrustScale').value).toBe('1')
  click(panel, '.lobby-launch')
  click(panel, '.lobby-monte-carlo')
  expect(callbacks.onLaunch).toHaveBeenCalledOnce()
  expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
})

it('移动端首次挂载默认收起机库抽屉，不遮挡底部直飞栏', () => {
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 844)
  cleanups.push(() => vi.unstubAllGlobals())
  const { root } = mount()
  expect(root.dataset.sheet).toBe('closed')
  expect(root.querySelector('.lobby-rail')?.hasAttribute('inert')).toBe(true)
  expect(root.querySelector('.lobby-mobile-dock')?.hasAttribute('inert')).toBe(false)
})

it('嫦娥四号可整备并配置算法，嫦娥五号保持规划中，退出后保留独立路由', async () => {
  const { root, lobby, callbacks } = mount()
  click(root, '.lobby-domain[data-domain="LUNAR_LANDING"]')
  expect(callbacks.onDomainChange).toHaveBeenCalledWith('LUNAR_LANDING')
  await lobby.setLunarConfig(defaultLunarSimConfig())
  expect(currentVehicle(root)?.dataset.vehicle).toBe('CHANGE4')
  expect(root.querySelector<HTMLButtonElement>('[data-vehicle="CHANGE5"]')?.disabled).toBe(true)
  expect(visibleVehicles(root)).toEqual(['CHANGE4', 'CHANGE5'])
  click(root, '.lobby-select')
  expect(lobby.stage).toBe('prepare')
  const panel = root.querySelector<HTMLElement>('.lunar-lobby')!
  expect(panel.hidden).toBe(false)
  const strategy = panel.querySelector<HTMLSelectElement>('select[name="strategy"]')!
  strategy.value = 'DUAL_SCAN_DIVERT'
  strategy.dispatchEvent(new Event('change'))
  expect(callbacks.onLunarConfigChange).toHaveBeenCalledWith({ strategy: 'DUAL_SCAN_DIVERT' })
  click(panel, '.lobby-launch')
  expect(callbacks.onLaunch).toHaveBeenCalledOnce()
  await lobby.setLunarConfig(null)
  expect(panel.hidden).toBe(true)
  expect(root.dataset.domain).toBe('EARTH_ROCKET')
})

it('嫦娥四号机库和整备面板可以切换剖面，并同步推进剂范围和简介', async () => {
  const { root, lobby, callbacks } = mount()
  await lobby.setLunarConfig(defaultLunarSimConfig())
  click(root, '.lobby-profile-seg [data-profile="CE4_FULL_DESCENT"]')
  expect(callbacks.onLunarProfileChange).toHaveBeenLastCalledWith('CE4_FULL_DESCENT')
  await lobby.setLunarConfig(defaultLunarSimConfig('CE4_FULL_DESCENT'))
  click(root, '.lobby-profile-seg [data-profile="CE4_HOVER_HDA"]')
  expect(callbacks.onLunarProfileChange).toHaveBeenLastCalledWith('CE4_HOVER_HDA')
  callbacks.onLunarProfileChange.mockClear()
  click(root, '.lobby-select')
  const panel = root.querySelector<HTMLElement>('.lunar-lobby')!
  expect([...panel.querySelectorAll('.lobby-dossier dl.lobby-specs dd')].map(n => n.textContent))
    .toEqual(['1,340 kg', '1,500–7,500 N', '30° / 20°', '25 cm'])
  expect(panel.querySelector('.lobby-dossier')!.textContent).toContain('45.444°S · 177.599°E')
  expect(panel.querySelectorAll('details.lobby-group .ui-field')).toHaveLength(5)
  expect(panel.querySelectorAll('.lobby-profile__choice')).toHaveLength(4)
  expect(panel.querySelector('.lunar-lobby__obstacles output')!.textContent).toContain('0 个')
  const propellant = panel.querySelector<HTMLInputElement>('input[name="initialPropellantKg"]')!
  expect(propellant).toMatchObject({ min: '1280', max: '1500', value: '1370' })
  expect(panel.querySelector('[data-profile="CE4_FULL_DESCENT"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(panel.querySelector('.lunar-lobby__profile')?.textContent).toContain('2 km')
  click(panel, '[data-profile="CE4_HOVER_HDA"]')
  expect(callbacks.onLunarProfileChange).toHaveBeenCalledOnce()
  expect(callbacks.onLunarProfileChange).toHaveBeenLastCalledWith('CE4_HOVER_HDA')
  for (const [profile, min, max, value] of [
    ['CE4_ORBITAL_DESCENT', '1300', '1520', '1390'], ['CE4_ELLIPTICAL_APPROACH', '1280', '1500', '1372'],
  ] as const) {
    click(panel, '[data-profile="' + profile + '"]')
    expect(callbacks.onLunarProfileChange).toHaveBeenLastCalledWith(profile)
    await lobby.setLunarConfig(defaultLunarSimConfig(profile))
    expect(propellant).toMatchObject({ min, max, value })
  }
  await lobby.setLunarConfig(defaultLunarSimConfig('CE4_HOVER_HDA'))
  expect(propellant).toMatchObject({ min: '35', max: '200', value: '120' })
  expect(panel.querySelector('[data-profile="CE4_HOVER_HDA"]')?.getAttribute('aria-pressed')).toBe('true')
})
