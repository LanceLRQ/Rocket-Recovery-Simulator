// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { MISSION_MODULES, missionLobbyModel } from '@/app/missionModules'
import { missionConfig } from '@/vehicle/missions'
import type { MissionId, SimConfig } from '@/types'
import { createHomeLobby } from './homeLobby'

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

function mount(mission: MissionId = 'F9_RTLS') {
  const callbacks = {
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

it('载具轨道单行滚动，每张卡片都显示 SVG 缩略图、国旗和任务胶囊', () => {
  const { root } = mount()
  const dock = root.querySelector('nav.lobby-dock')!
  const cards = [...dock.querySelectorAll('.lobby-card')]
  expect(cards.map(card => card.querySelector<HTMLButtonElement>('[data-vehicle]')?.dataset.vehicle))
    .toEqual(['CZ10B', 'zhuque3', 'FALCON9', 'SUPER_HEAVY', 'STARSHIP'])
  const thumbnails = cards.map(card => card.querySelector<HTMLImageElement>('img.lobby-vehicle__thumbnail')?.src)
  expect(thumbnails).toEqual(Object.values(MISSION_MODULES).map(module => module.thumbnail))
  expect(new Set(thumbnails).size).toBe(5)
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
    expect(card.querySelector('.lobby-vehicle__manufacturer')?.textContent).toBe('SpaceX')
  }
  const landSpace = cards[1]!
  const china = landSpace.querySelector('svg[data-country="CN"]')!
  expect(china.getAttribute('viewBox')).toBe('0 0 30 20')
  expect(china.querySelector('rect')?.getAttribute('fill')).toBe('#de2910')
  expect(china.querySelector('g')?.getAttribute('fill')).toBe('#ffde00')
  expect(china.querySelectorAll('polygon')).toHaveLength(5)
  expect(landSpace.querySelector('.lobby-vehicle__manufacturer')?.textContent).toBe('蓝箭航天')
  expect(cards.map(card => card.querySelectorAll('button[data-profile]').length)).toEqual([1, 2, 2, 1, 1])

  const css = readFileSync('src/ui/homeLobby.css', 'utf8')
  expect(css).toMatch(/\.lobby-dock\s*\{[^}]*display:\s*flex;[^}]*overflow-x:\s*auto;[^}]*scroll-snap-type:\s*x proximity;/s)
  expect(css).toMatch(/\.lobby-card\s*\{[^}]*flex:\s*0 0 256px;/s)
})

it('切换火箭和剖面，只呈现当前任务的参数与解算操作', () => {
  const { root, callbacks } = mount()
  expect(root.querySelector('[data-param="solveDroneShipSite"]')).toBeNull()
  root.querySelector<HTMLButtonElement>('[data-mission="F9_ASDS"]')!.click()
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('F9_ASDS')
  expect(root.querySelector('[data-param="solveDroneShipSite"]')).not.toBeNull()
  root.querySelector<HTMLButtonElement>('[data-vehicle="SUPER_HEAVY"]')!.click()
  expect(root.querySelector('[data-param="catchDivertOffset"]')).not.toBeNull()
  expect(root.querySelector('[data-param="landingEngineCount"]')).toBeNull()
  root.querySelector<HTMLButtonElement>('[data-vehicle="STARSHIP"]')!.click()
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('SHIP_CATCH')
  expect(root.querySelector('[data-param="entryAltitude"]')).not.toBeNull()
  expect(root.querySelector('[data-param="launchAzimuth"]')).toBeNull()
  expect(root.querySelector('details')!.open).toBe(false)
  root.querySelector<HTMLButtonElement>('[data-vehicle="FALCON9"]')!.click()
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith('F9_ASDS')
})

it.each([
  ['FALCON9', 'F9_ASDS', 'ASDS 海上', 'F9_RTLS', '卡纳维拉尔角 LZ-1'],
  ['zhuque3', 'ZQ3_DOWNRANGE', '民勤下航程', 'ZQ3_RTLS', '酒泉 60 m × 60 m'],
] as const)('%s 可从另一载具直接选择两种剖面，卡片与整备区双向同步', (vehicle, initial, label, alternate, target) => {
  const { root, callbacks } = mount('SH_CATCH')
  const pill = (mission: MissionId) => root.querySelector<HTMLButtonElement>(`.lobby-dock [data-profile="${mission}"]`)!
  const option = (mission: MissionId) => root.querySelector<HTMLButtonElement>(`.lobby-setup [data-mission="${mission}"]`)!
  expect(root.querySelectorAll('.lobby-dock [data-vehicle]')).toHaveLength(5)
  expect(pill(initial)?.textContent).toBe(label)
  expect(pill(initial).closest('button')).toBe(pill(initial))
  expect(pill(initial).parentElement?.closest('button')).toBeNull()
  pill(initial).click()
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith(initial)
  expect(root.querySelector(`[data-vehicle="${vehicle}"]`)?.getAttribute('aria-pressed')).toBe('true')
  expect(pill(initial).getAttribute('aria-pressed')).toBe('true')
  expect(option(initial).getAttribute('aria-pressed')).toBe('true')
  expect(Boolean(root.querySelector('[data-param="solveDroneShipSite"]'))).toBe(initial === 'F9_ASDS')

  pill(alternate).click()
  expect(callbacks.onMissionChange).toHaveBeenLastCalledWith(alternate)
  expect(option(alternate).getAttribute('aria-pressed')).toBe('true')
  expect(root.querySelector('.lobby-placement')?.textContent).toContain(target)
  expect(root.querySelector('[data-param="solveDroneShipSite"]')).toBeNull()
  option(initial).click()
  expect(pill(alternate).getAttribute('aria-pressed')).toBe('false')
  expect(pill(initial).getAttribute('aria-pressed')).toBe('true')
})

it('每个参数的说明从按钮打开，可用 ESC、再次点击或点击外部关闭', () => {
  const { root } = mount()
  const fields = [...root.querySelectorAll('[data-param]')]
  expect(fields.length).toBeGreaterThan(8)
  for (const field of fields) expect(field.querySelector('button[aria-expanded="false"] svg')).not.toBeNull()
  const help = root.querySelector<HTMLButtonElement>('[data-param="dryMass"] button[aria-expanded]')!
  const popup = root.querySelector<HTMLElement>('.lobby-help')!
  help.focus()
  help.click()
  expect(help.getAttribute('aria-expanded')).toBe('true')
  expect(popup.hidden).toBe(false)
  expect(popup.textContent).toContain('干质量')
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(document.activeElement).toBe(help)
  expect(help.getAttribute('aria-expanded')).toBe('false')
  help.click()
  help.click()
  expect(popup.hidden).toBe(true)
  help.click()
  document.body.click()
  expect(popup.hidden).toBe(true)
})

it('转发启动、打靶和解算，并显示解算进度', () => {
  const { root, callbacks, lobby } = mount('F9_ASDS')
  root.querySelector<HTMLButtonElement>('.lobby-launch')!.click()
  root.querySelector<HTMLButtonElement>('.lobby-monte-carlo')!.click()
  const solve = root.querySelector<HTMLButtonElement>('[data-param="solveDroneShipSite"] .lobby-solve')!
  solve.click()
  expect(callbacks.onLaunch).toHaveBeenCalledOnce()
  expect(callbacks.onMonteCarlo).toHaveBeenCalledOnce()
  expect(callbacks.onSolve).toHaveBeenCalledWith('solveDroneShipSite')
  lobby.setSolveStatus({ busy: true, message: '第 2 次迭代 · 残差 80 m' })
  expect(solve.disabled).toBe(true)
  expect(root.querySelector('[role="status"]')?.textContent).toContain('残差 80 m')
})

it('配置输入按显示量纲回传，风速与制导测风倍率受风场开关控制', () => {
  const { root, callbacks } = mount('SHIP_CATCH')
  const input = (key: string) => root.querySelector<HTMLInputElement>(`[data-param="${key}"] input`)!
  const change = (key: string, value: string) => {
    input(key).value = value
    input(key).dispatchEvent(new Event('change'))
  }
  expect(input('windSpeed').disabled).toBe(true)
  expect(input('windEstimateScale').disabled).toBe(true)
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

it('整备面板可折叠并恢复，恢复默认按钮沿用当前剖面', () => {
  const { root, callbacks } = mount('SH_CATCH')
  const panel = root.querySelector('.lobby-setup')!
  root.querySelector<HTMLButtonElement>('.lobby-collapse')!.click()
  expect(panel.hasAttribute('inert')).toBe(true)
  const expand = root.querySelector<HTMLButtonElement>('.lobby-expand')!
  expect(document.activeElement).toBe(expand)
  expand.click()
  expect(panel.hasAttribute('inert')).toBe(false)
  const reset = [...panel.querySelectorAll('button')].find(btn => btn.getAttribute('aria-label') === '恢复默认')!
  reset.click()
  expect(callbacks.onRestoreDefaults).toHaveBeenCalledOnce()
  expect(callbacks.onMissionChange).not.toHaveBeenCalled()
})
