// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { resetLocaleForTests, setLocale } from '@/i18n'
import { defaultAsteroidSimConfig } from '@/vehicle/tianwen2'
import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import { missionConfig } from '@/vehicle/missions'
import type { MissionId, SimConfig } from '@/types'
import { createHomeLobby } from './homeLobby'
import { refreshLocalized } from './localizedDom'

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function mount(mission: MissionId = 'F9_RTLS') {
  const callbacks = {
    onDomainChange: vi.fn<(domain: 'EARTH_ROCKET' | 'ASTEROID_SAMPLING') => void>(),
    onAsteroidProfileChange: vi.fn<(profile: AsteroidProfileId) => void>(),
    onAsteroidConfigChange: vi.fn<(patch: Partial<AsteroidSimConfig>) => void>(),
    onMissionChange: vi.fn<(mission: MissionId) => void>(), onConfigChange: vi.fn(),
    onRestoreDefaults: vi.fn(), onLaunch: vi.fn(), onMonteCarlo: vi.fn(), onSolve: vi.fn(),
    onNightModeChange: vi.fn(), onRenderQualityChange: vi.fn(), onCameraShakeChange: vi.fn(),
  }
  const lobby = createHomeLobby({ vehicles: Object.values(MISSION_MODULES), model: missionLobbyModel(missionConfig(mission)), callbacks })
  document.body.append(lobby.element)
  lobby.setActive(true)
  callbacks.onMissionChange.mockImplementation(next => lobby.update(missionLobbyModel(missionConfig(next))))
  cleanups.push(() => { lobby.dispose(); lobby.element.remove() })
  return { lobby, callbacks, root: lobby.element }
}

it('灯箱按任务模块排序，每张卡片都显示 SVG 缩略图、国旗和只读任务胶囊', () => {
  const { root, callbacks } = mount()
  const dock = root.querySelector('nav.lobby-dock')!
  const cards = [...dock.querySelectorAll('.lobby-card')]
  expect(cards.map(card => card.querySelector<HTMLButtonElement>('[data-vehicle]')?.dataset.vehicle))
    .toEqual(['CZ10B', 'zhuque3', 'FALCON9', 'FALCON_HEAVY', 'SUPER_HEAVY', 'STARSHIP', 'NEW_GLENN', 'NEW_SHEPARD'])
  const thumbnails = cards.map(card => card.querySelector<HTMLImageElement>('img.lobby-vehicle__thumbnail')?.src)
  expect(thumbnails).toEqual(Object.values(MISSION_MODULES).map(module => module.thumbnail))
  expect(new Set(thumbnails).size).toBe(8)
  const cz10b = cards[0]!
  expect(cz10b.querySelector('svg[data-country="CN"]')).not.toBeNull()
  expect(cz10b.querySelector('.lobby-vehicle__manufacturer')?.textContent).toBe('中国航天科技集团一院')
  expect(cz10b.querySelector('[data-profile="CZ10B_NET_CATCH"]')?.textContent).toBe('海上网系回收')
  expect(thumbnails.every(url => /^(data:image\/svg\+xml[,;])|\.svg$/.test(url ?? ''))).toBe(true)
  for (const card of cards.slice(2)) {
    const flag = card.querySelector('svg[data-country="US"]')!
    expect(flag.getAttribute('viewBox')).toBe('0 0 1900 1000')
    expect(flag.querySelectorAll('rect')).toHaveLength(14)
    expect(flag.querySelectorAll('polygon')).toHaveLength(50)
    const manufacturer = card === cards.at(-1) ? '美国 · 蓝色起源' : card === cards.at(-2) ? '美国 · Blue Origin' : 'SpaceX'
    expect(card.querySelector('.lobby-vehicle__manufacturer')?.textContent).toBe(manufacturer)
  }
  const landSpace = cards[1]!
  const china = landSpace.querySelector('svg[data-country="CN"]')!
  expect(china.getAttribute('viewBox')).toBe('0 0 30 20')
  expect(china.querySelector('rect')?.getAttribute('fill')).toBe('#de2910')
  expect(china.querySelector('g')?.getAttribute('fill')).toBe('#ffde00')
  expect(china.querySelectorAll('polygon')).toHaveLength(5)
  expect(landSpace.querySelector('.lobby-vehicle__manufacturer')?.textContent).toBe('蓝箭航天')
  expect(cards.map(card => card.querySelectorAll('span.lobby-card__profile').length)).toEqual([1, 2, 2, 1, 1, 1, 1, 1])
  const summary = cards[3]!.querySelector('[data-summary-pill="true"]')!
  expect(summary.textContent).toBe('多任务剖面')
  expect(summary.hasAttribute('data-current')).toBe(false)
  expect(dock.querySelector('button[data-profile]')).toBeNull()
  dock.querySelector<HTMLElement>('[data-profile="F9_ASDS"]')!.click()
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
})

const click = (root: HTMLElement, selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click()
const press = (key: string, target: EventTarget = window) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))

it('新格伦独立卡片进入 Jacklyn 海上任务，可解算船位和打靶', () => {
  const { root, callbacks, lobby } = mount('CZ10B_NET_CATCH')
  cleanups.push(resetLocaleForTests)
  click(root, '[data-vehicle="NEW_GLENN"]')
  const card = root.querySelector('.lobby-card[data-offset="0"]')!
  expect(card.querySelector('[data-vehicle]')?.getAttribute('aria-label')).toBe('新格伦')
  expect(card.querySelector('[data-profile="NG_ASDS"]')?.textContent).toBe('液氧甲烷 · 悬停海收')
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
  refreshLocalized(root)
  lobby.refreshLocale()
  expect(card.querySelector('[data-vehicle]')?.getAttribute('aria-label')).toBe('New Glenn')
  expect(card.querySelector('[data-profile="NG_ASDS"]')?.textContent).toBe('Methalox · Hover Landing')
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

it('载具圆点随选择和加载状态同步，在英文模式下刷新可访问名称', () => {
  const { root, callbacks, lobby } = mount('CZ10B_NET_CATCH')
  cleanups.push(resetLocaleForTests)
  const dots = [...root.querySelectorAll<HTMLButtonElement>('.lobby-dots button')]
  const selected = () => dots.filter(dot => dot.getAttribute('aria-current') === 'true')
  expect(dots).toHaveLength(8)
  expect(dots[0].getAttribute('aria-label')).toBe('长征十号乙')
  expect(selected()).toEqual([dots[0]])
  dots[2].click()
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('F9_RTLS')
  expect(selected()).toEqual([dots[2]])
  press('ArrowRight')
  expect(selected()).toEqual([dots[3]])
  lobby.setLoading(true, 'SHIP_CATCH')
  expect(selected()).toEqual([dots[5]])
  setLocale('en')
  refreshLocalized(root)
  lobby.refreshLocale()
  expect(dots[0].getAttribute('aria-label')).toBe('Long March 10B')
  expect(root.querySelector('.lobby-masthead__more-toggle')?.getAttribute('aria-label')).toBe('More Settings')
  expect(dots.map(dot => dot.getAttribute('aria-label')).join(' ')).not.toMatch(/\p{Script=Han}/u)
})

it('默认是灯箱，按钮、键盘和侧卡按最短偏移循环切箭', () => {
  const { root, callbacks } = mount('CZ10B_NET_CATCH')
  const active = () => root.querySelector<HTMLElement>('.lobby-card[data-offset="0"] [data-vehicle]')?.dataset.vehicle
  expect(root.dataset.stage).toBe('select')
  expect(root.querySelector<HTMLElement>('.lobby-setup')?.hidden).toBe(true)
  expect(root.querySelector('.lobby-setup')?.hasAttribute('inert')).toBe(true)
  expect(active()).toBe('CZ10B')
  expect([...root.querySelectorAll<HTMLElement>('.lobby-card')].map(card => card.dataset.offset)).toEqual(['0', '1', '2', '3', '-4', '-3', '-2', '-1'])
  click(root, '.lobby-prev')
  expect(active()).toBe('NEW_SHEPARD')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('NS_SUBORBITAL')
  click(root, '.lobby-next')
  expect(active()).toBe('CZ10B')
  press('ArrowLeft')
  expect(active()).toBe('NEW_SHEPARD')
  press('ArrowRight')
  expect(active()).toBe('CZ10B')
  click(root, '[data-vehicle="FALCON9"]')
  expect(active()).toBe('FALCON9')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('F9_RTLS')
  press('ArrowRight', root.querySelector('.lobby-preview__select')!)
  expect(active()).toBe('FALCON9')
  const modal = document.createElement('dialog')
  modal.open = true
  root.append(modal)
  press('ArrowRight')
  expect(active()).toBe('FALCON9')
})

it('八张卡片左右循环时，隐藏距中心超过两格的卡片并恢复移回可见区的卡片', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync('src/ui/homeLobby.css', 'utf8')
  document.head.append(style)
  cleanups.push(() => style.remove())
  const { root } = mount('CZ10B_NET_CATCH')
  const cards = [...root.querySelectorAll<HTMLElement>('.lobby-card')]
  expect(cards).toHaveLength(8)
  const opposite = () => {
    const hidden = cards.filter(card => Math.abs(Number(card.dataset.offset)) > 2)
    expect(hidden).toHaveLength(3)
    for (const card of hidden) {
      expect(card.dataset.hidden).toBe('true')
      expect(card.getAttribute('aria-hidden')).toBe('true')
      expect(card.hasAttribute('inert')).toBe(true)
      const computed = getComputedStyle(card)
      expect(computed.getPropertyValue('--card-scale')).toBe('0.6')
      expect(computed.zIndex).toBe('-1')
      expect(computed.opacity).toBe('0')
      expect(computed.pointerEvents).toBe('none')
      expect(computed.visibility).toBe('hidden')
    }
    for (const visible of cards.filter(item => !hidden.includes(item))) {
      expect(visible.dataset.hidden).toBeUndefined()
      expect(visible.hasAttribute('aria-hidden')).toBe(false)
      expect(visible.hasAttribute('inert')).toBe(false)
      expect(getComputedStyle(visible).visibility).toBe('visible')
    }
    return hidden
  }
  const initial = opposite()
  const right = initial.find(card => card.dataset.offset === '3')!
  const left = initial.find(card => card.dataset.offset === '-3')!
  click(root, '.lobby-prev')
  expect(opposite()).not.toContain(left)
  expect(left.dataset.offset).toBe('-2')
  click(root, '.lobby-next')
  expect(opposite()).toEqual(initial)
  click(root, '.lobby-next')
  expect(opposite()).not.toContain(right)
  expect(right.dataset.offset).toBe('2')
})

it('横向触屏滑动和触控板滚动可切换，纵向滚动不切换', () => {
  const { root, callbacks } = mount('CZ10B_NET_CATCH')
  const track = root.querySelector('.lobby-dock__track')!
  function touch(type: string, property: string, clientX: number, clientY: number): void {
    const event = new Event(type, { cancelable: true })
    Object.defineProperty(event, property, { value: [{ identifier: 1, clientX, clientY }] })
    track.dispatchEvent(event)
  }
  touch('touchstart', 'touches', 250, 80)
  touch('touchend', 'changedTouches', 192, 84)
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('ZQ3_DOWNRANGE')
  track.dispatchEvent(new WheelEvent('wheel', { deltaX: -40, deltaY: 1, cancelable: true }))
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('CZ10B_NET_CATCH')
  track.dispatchEvent(new WheelEvent('wheel', { deltaX: -40, deltaY: 1, cancelable: true }))
  track.dispatchEvent(new WheelEvent('wheel', { deltaX: 2, deltaY: 40 }))
  expect(callbacks.onMissionChange).toHaveBeenCalledTimes(2)
})

it('加载期间焦点先切换，选择按钮不可用，灯箱仍接受其他切换', () => {
  const { root, callbacks, lobby } = mount('CZ10B_NET_CATCH')
  const select = root.querySelector<HTMLButtonElement>('.lobby-select')!
  lobby.setLoading(true, 'F9_RTLS')
  expect(root.querySelector('.lobby-card[data-offset="0"] [data-vehicle]')?.getAttribute('data-vehicle')).toBe('FALCON9')
  expect(root.querySelector('.lobby-site')?.textContent).toContain('LC-39A')
  expect(select.disabled).toBe(true)
  expect(select.getAttribute('aria-busy')).toBe('true')
  select.click()
  expect(root.dataset.stage).toBe('select')
  click(root, '.lobby-next')
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('FH_TRIPLE')
  lobby.setLoading(false)
  select.click()
  expect(root.dataset.stage).toBe('prepare')
})

it('整备栏切换剖面并按任务显示参数，重选时记住已选剖面', () => {
  const { root, callbacks } = mount()
  click(root, '.lobby-select')
  expect(root.querySelector<HTMLElement>('.lobby-setup')?.hidden).toBe(false)
  expect(root.querySelector<HTMLElement>('nav.lobby-dock')?.closest<HTMLElement>('.lobby-selection')?.hidden).toBe(true)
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
  const card = root.querySelector('[data-vehicle="FALCON_HEAVY"]')!.closest('.lobby-card')!
  const option = (id: string) => row.querySelector<HTMLButtonElement>(`[data-heavy-option="${id}"]`)!
  const picked = () => [...row.querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map(node => node.dataset.heavyOption)
  const solver = () => root.querySelector('[data-param="solveDroneShipSite"]')
  const summary = card.querySelector('[data-summary-pill="true"]')!
  expect(summary.hasAttribute('data-current')).toBe(true)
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
    expect(summary.hasAttribute('data-current')).toBe(true)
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
  expect(summary.textContent).toBe('Multi-Profile')
  expect([...row.querySelectorAll('[data-heavy-group]')].map(group => group.getAttribute('aria-label')))
    .toEqual(['Sides', 'Core'])
  expect([...row.querySelectorAll('[data-heavy-option]')].map(node => node.textContent))
    .toEqual(['Land RTLS', 'Sea ASDS', 'Sea ASDS', 'Expendable'])
  expect(row.querySelector('button:disabled')).toBeNull()
  expect(card.outerHTML + row.outerHTML).not.toMatch(/\p{Script=Han}/u)
  choose('side:RTLS', 'FH_EXPENDABLE_CORE')
  choose('core:ASDS', 'FH_TRIPLE')
  expect(row.querySelector('[data-heavy-option][title]')).toBeNull()
  click(root, '.lobby-back')
  click(root, '[data-vehicle="FALCON9"]')
  expect(row.dataset.layout).toBeUndefined()
  expect(row.querySelector('[data-heavy-group]')).toBeNull()
  expect(row.querySelectorAll('[data-mission]')).toHaveLength(2)
  expect(summary.hasAttribute('data-current')).toBe(false)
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

it('剖面加载保护发射操作，Escape 退回灯箱，恢复默认沿用当前剖面', () => {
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


it('任务域 Tab 保留地球选择，双语切换刷新品牌、档案、剖面与无障碍状态', async () => {
  const { root, lobby, callbacks } = mount('F9_ASDS')
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  const selected = () => tabs.find(tab => tab.getAttribute('aria-selected') === 'true')!
  expect(root.querySelector('.lobby-title')?.textContent).toBe('TouchdownLab')
  expect(root.querySelector('.lobby-subtitle')?.textContent).toBe('航天着陆实验室 · 航天器着陆与回收三维仿真系统')
  expect(selected().textContent).toBe('地球 · 火箭回收')
  expect(root.querySelector('.asteroid-lobby')).toBeNull()
  tabs[0]!.focus()
  press('ArrowRight', tabs[0]!)
  expect(document.activeElement).toBe(tabs[1])
  expect(tabs[1]!.tabIndex).toBe(0)
  expect(callbacks.onDomainChange).not.toHaveBeenCalled()
  // 原生按钮由 Enter / Space 或指针激活。
  tabs[1]!.click()
  expect(callbacks.onDomainChange).toHaveBeenCalledWith('ASTEROID_SAMPLING')
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
  await lobby.setAsteroidConfig(defaultAsteroidSimConfig())
  const panel = root.querySelector('.asteroid-lobby')!
  expect(selected().textContent).toBe('小行星 · 天问二号')
  expect(root.querySelector('.lobby-dock')?.closest<HTMLElement>('[role="tabpanel"]')?.hidden).toBe(true)
  expect(panel.querySelector('[data-country="CN"]')).not.toBeNull()
  expect(panel.querySelector('img')?.getAttribute('alt')).toBe('天问二号探测器')
  expect(panel.textContent).toContain('中国国家航天局 / 中国航天科技集团')
  expect(panel.textContent).toContain('2016 HO3 (469219 Kamoʻoalewa)')
  expect(panel.textContent).toContain('29.8 × 19.6 × 13.5 m')
  expect(panel.textContent).toContain('≥100 g')
  expect(panel.querySelector('[aria-pressed="true"]')?.textContent).toBe('末段接触采样 · 34 m')
  press('ArrowLeft')
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
  panel.querySelector<HTMLButtonElement>('[data-profile="TW2_REHEARSAL_300M"]')!.click()
  expect(callbacks.onAsteroidProfileChange).toHaveBeenCalledWith('TW2_REHEARSAL_300M')
  await lobby.setAsteroidConfig(defaultAsteroidSimConfig('TW2_REHEARSAL_300M'))
  expect(panel.textContent).toContain('3.6 m 折返复飞')
  cleanups.push(resetLocaleForTests)
  setLocale('en')
  lobby.refreshLocale()
  expect(root.querySelector('.lobby-subtitle')?.textContent).toBe('Spacecraft Landing & Recovery Simulator')
  expect(selected().textContent).toBe('Asteroid · Tianwen-2')
  expect(panel.textContent).toContain('CNSA / CASC')
  expect(panel.outerHTML).not.toMatch(/\p{Script=Han}/u)
  tabs[0]!.click()
  expect(callbacks.onDomainChange).toHaveBeenLastCalledWith('EARTH_ROCKET')
  await lobby.setAsteroidConfig(null)
  expect(root.querySelector('[data-vehicle="FALCON9"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(root.querySelector('.lobby-dock')?.closest<HTMLElement>('[role="tabpanel"]')?.hidden).toBe(false)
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
