import type { LunarHdaStrategy, LunarTerrainPreset } from '@/core/lunar/types'
import type { BilingualText } from '@/i18n'

export const LUNAR_PRESET_LABELS: Record<LunarTerrainPreset, BilingualText> = {
  VON_KARMAN_NOMINAL: ['冯·卡门坑标称地形', 'Von Kármán nominal'],
  MARE_IMBRIUM_BOULDERS: ['雨海巨石滩', 'Mare Imbrium boulder field'],
  CRATER_LABYRINTH: ['撞击坑迷阵', 'Crater labyrinth'],
  STEEP_SLOPE_TRAP: ['斜坡与隐藏矮石', 'Steep slope trap'],
  EXTREME_SURVIVAL: ['极限求生', 'Extreme survival'],
}
export const LUNAR_STRATEGY_LABELS: Record<LunarHdaStrategy, BilingualText> = {
  BASELINE_COST: ['单扫加权选点', 'Baseline cost'],
  FUEL_REACHABLE: ['燃料可达选点', 'Fuel-reachable'],
  DUAL_SCAN_DIVERT: ['双扫在线改道', 'Dual-scan divert'],
  FOOTPAD_AWARE: ['四足与偏航联合选点', 'Footpad-aware'],
}
