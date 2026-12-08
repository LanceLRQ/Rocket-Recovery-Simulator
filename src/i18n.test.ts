// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const storageKey = 'landing-sim-locale'

beforeEach(() => {
  vi.resetModules()
  localStorage.removeItem(storageKey)
})

afterEach(async () => {
  vi.restoreAllMocks()
  const { resetLocaleForTests } = await import('./i18n')
  resetLocaleForTests()
})

it('默认使用简体中文并忽略无效的存储值', async () => {
  localStorage.setItem(storageKey, 'fr')
  const { getLocale, bi } = await import('./i18n')
  expect(getLocale()).toBe('zh')
  expect(bi('中文', 'English')).toBe('中文')
  expect(document.documentElement.lang).toBe('zh-CN')
  expect(document.title).toBe('TouchdownLab · 航天着陆实验室')
})

it('切换语言会立即更新翻译、页面元数据和持久化偏好', async () => {
  const { getLocale, setLocale, bi } = await import('./i18n')
  expect(getLocale()).toBe('zh')
  setLocale('en')
  expect(getLocale()).toBe('en')
  expect(bi('中文', 'English')).toBe('English')
  expect(document.documentElement.lang).toBe('en')
  expect(document.title).toBe('TouchdownLab — Spacecraft Landing & Recovery Simulator')
  expect(localStorage.getItem(storageKey)).toBe('en')

  vi.resetModules()
  const reloaded = await import('./i18n')
  expect(reloaded.getLocale()).toBe('en')
  expect(reloaded.toggleLocale()).toBe('zh')
  expect(localStorage.getItem(storageKey)).toBe('zh')
  expect(document.documentElement.lang).toBe('zh-CN')
})

it('只在语言变化时同步通知订阅者，退订后停止通知', async () => {
  const { setLocale, onLocaleChange } = await import('./i18n')
  const listener = vi.fn(() => document.documentElement.lang)
  const unsubscribe = onLocaleChange(listener)
  setLocale('en')
  setLocale('en')
  expect(listener).toHaveBeenCalledExactlyOnceWith('en')
  expect(listener).toHaveReturnedWith('en')
  unsubscribe()
  setLocale('zh')
  expect(listener).toHaveBeenCalledTimes(1)
})

it('已创建的任务资料随语言同步更新载具站点与朱雀参数帮助', async () => {
  const { setLocale } = await import('./i18n')
  const { MISSION_MODULES, missionLobbyModel } = await import('@/app/missionModules')
  const { missionConfig } = await import('@/vehicle/missions')
  const modules = Object.values(MISSION_MODULES)
  const siteNames = () => modules.map(module => module.site.name)
  const model = missionLobbyModel(missionConfig('ZQ3_DOWNRANGE'))
  const landingHelp = () => model.groups[0]!.fields.find(field => field.id === 'landingEngineCount')!.help

  const netModel = missionLobbyModel(missionConfig('CZ10B_NET_CATCH'))
  const solveLabel = () => netModel.groups[0]!.fields.find(field => field.id === 'solveDroneShipSite')!.label
  expect(siteNames()).toEqual(['海南商业航天发射场 LC-2', '酒泉 LC-96B', '卡纳维拉尔角 LC-39A', '卡纳维拉尔角 LC-39A', '博卡奇卡 Starbase', '博卡奇卡 Starbase', '卡纳维拉尔角 LC-36', '西德州 Corn Ranch'])
  expect(MISSION_MODULES.CZ10B.profiles[0]?.label).toBe('海上网系回收')
  expect(solveLabel()).toBe('“领航者”号位置解算')
  expect(model.recoveryHelp.effectUp).toContain('民勤')
  expect(landingHelp().summary).toContain('天鹊-12A')
  setLocale('en')
  expect(siteNames()).toEqual(['Hainan Commercial Space Launch Site LC-2', 'Jiuquan LC-96B', 'Cape Canaveral LC-39A', 'Cape Canaveral LC-39A', 'Boca Chica Starbase', 'Boca Chica Starbase', 'Cape Canaveral LC-36', 'Corn Ranch, West Texas'])
  expect(MISSION_MODULES.zhuque3.profiles[0]?.target).toContain('Minqin')
  expect(MISSION_MODULES.CZ10B.profiles[0]?.label).toBe('Net Catch')
  expect(solveLabel()).toBe('Linghangzhe Platform Placement')
  expect(model.recoveryHelp.effectUp).toContain('Minqin')
  expect(landingHelp().summary).toContain('TQ-12A')
  setLocale('zh')
  expect(model.recoveryHelp.effectDown).toContain('酒泉')
})

it('浏览器禁止读写存储时仍可切换语言', async () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('Storage unavailable', 'SecurityError')
  })
  const { getLocale, toggleLocale } = await import('./i18n')
  expect(getLocale()).toBe('zh')
  expect(toggleLocale()).toBe('en')
  expect(getLocale()).toBe('en')
})
