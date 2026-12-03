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
  expect(document.title).toContain('火箭回收三维仿真系统')
})

it('切换语言会立即更新翻译、页面元数据和持久化偏好', async () => {
  const { getLocale, setLocale, bi } = await import('./i18n')
  expect(getLocale()).toBe('zh')
  setLocale('en')
  expect(getLocale()).toBe('en')
  expect(bi('中文', 'English')).toBe('English')
  expect(document.documentElement.lang).toBe('en')
  expect(document.title).toContain('Rocket Recovery Simulator')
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

it('浏览器禁止读写存储时仍可切换语言', async () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('Storage unavailable', 'SecurityError')
  })
  const { getLocale, toggleLocale } = await import('./i18n')
  expect(getLocale()).toBe('zh')
  expect(toggleLocale()).toBe('en')
  expect(getLocale()).toBe('en')
})
