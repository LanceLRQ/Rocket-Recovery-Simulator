import type { CompanionFocusTarget, CompanionPhase, FlightVerdict } from '@/types'

export type Locale = 'zh' | 'en'
export type BilingualText = readonly [zh: string, en: string]

export const ZQ3_RECOVERY_LABELS = {
  ZQ3_DOWNRANGE: ['民勤陆地回收', 'Minqin Downrange Land'],
  ZQ3_RTLS: ['酒泉返场回收', 'Jiuquan RTLS'],
} as const satisfies Record<string, BilingualText>

export const NET_CATCH_LABEL = ['网系捕获', 'Net Catch'] as const satisfies BilingualText
export const NET_CATCH_MISSION_LABEL = ['海上网系回收', 'Net Catch'] as const satisfies BilingualText
export const NET_RECOVERY_BURN_LABEL = ['回收点火', 'Recovery Burn'] as const satisfies BilingualText
export const NG_ASDS_MISSION_LABEL = ['Jacklyn 悬停海收', 'Jacklyn Hover Landing'] as const satisfies BilingualText
export const NG_LANDING_BURN_LABEL = ['三机着陆点火', '3-Engine Landing Burn'] as const satisfies BilingualText
export const NS_SUBORBITAL_MISSION_LABEL = ['亚轨道双体回收', 'Suborbital Dual Recovery'] as const satisfies BilingualText
export const COMPANION_TARGET_LABELS: Readonly<Record<CompanionFocusTarget, BilingualText>> = {
  booster: ['推进模块', 'Booster'],
  capsule: ['载人舱', 'Capsule'],
}
export const COMPANION_PHASE_LABELS: Readonly<Record<CompanionPhase, BilingualText>> = {
  ATTACHED: ['整箭附着', 'Attached'],
  COASTING: ['弹道滑行', 'Coasting'],
  DROGUE_DESCENT: ['减速伞下降', 'Drogue Descent'],
  MAIN_CHUTE_DESCENT: ['主伞下降', 'Main Chutes'],
  RETRO_CUSHION: ['反推缓冲', 'Retro Cushion'],
  TOUCHDOWN: ['触地', 'Touchdown'],
}
export const SELECT_ROCKET_LABEL = ['选择此火箭', 'Select Rocket'] as const satisfies BilingualText
export const NET_CATCH_VERDICT_LABELS: Partial<Record<FlightVerdict, BilingualText>> = {
  CAUGHT: ['网系软捕获', 'Net Caught'],
  HARD_CATCH: ['网系硬捕获', 'Hard Net Catch'],
  MISSED_ARMS: ['未入网', 'Missed Net'],
  TOWER_STRIKE: ['撞击龙门架', 'Gantry Strike'],
}

const STORAGE_KEY = 'landing-sim-locale'
const listeners = new Set<(locale: Locale) => void>()

function storedLocale(): Locale {
  if (typeof window === 'undefined') return 'zh'
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

let currentLocale = storedLocale()

export function getLocale(): Locale {
  return currentLocale
}

export function bi(zh: string, en: string): string {
  return currentLocale === 'en' ? en : zh
}

function syncDocument(): void {
  if (typeof document === 'undefined') return
  document.documentElement.lang = bi('zh-CN', 'en')
  document.title = bi('TouchdownLab · 航天着陆实验室', 'TouchdownLab — Spacecraft Landing & Recovery Simulator')
}

syncDocument()

function persist(locale: Locale | null): void {
  if (typeof window === 'undefined') return
  try {
    if (locale === null) window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    // The current page still switches when storage is unavailable.
  }
}

function applyLocale(locale: Locale, preference: Locale | null): void {
  const changed = locale !== currentLocale
  currentLocale = locale
  persist(preference)
  syncDocument()
  if (changed) for (const listener of listeners) listener(locale)
}

export function setLocale(locale: Locale): void {
  applyLocale(locale, locale)
}

export function toggleLocale(): Locale {
  const next = currentLocale === 'zh' ? 'en' : 'zh'
  setLocale(next)
  return next
}

export function onLocaleChange(listener: (locale: Locale) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function resetLocaleForTests(): void {
  applyLocale('zh', null)
}
