import { clamp } from '@/core/math'

// ============================================================
// 几何常量（契约 §5，数值与推导过程照抄，不得重新推导）
// ============================================================

export const ARC = { CX: 780, R: 3000, TOP: 96, HALF: 0.235, WIDTH: 1560 } as const
const ARC_CY = ARC.TOP + ARC.R
/** 可视弧的弦长像素，约 1396 */
const ARC_PX = 2 * ARC.R * Math.sin(ARC.HALF)
/** 相邻标签要求的最小间距（像素） */
const MIN_LABEL_PX = 118
/**
 * 前瞻窗半宽 (s)。必须 ≤ 最小窗口半宽 35 s（clamp 下限 70/2）——取 60 时
 * 实测 t=108 就为一个画面外的 MECO(150) 提前放大，取 30 才对齐"事件进入
 * 前瞻窗才触发放大"的语义。
 */
const LOOKAHEAD = 30
const WINDOW_MIN = 70
const WINDOW_MAX = 460
/** 无相邻事件对可参考时的兜底间隔 (s)，与 demo 保持一致 */
const FALLBACK_GAP = 160
/** 低通滤波系数，避免窗口跳变 */
const LOWPASS_ALPHA = 0.06
/** 标签让位时两个标签中心之间的额外留白 (px) */
const LABEL_GAP = 9

// ============================================================
// 纯函数：自适应窗口
// ============================================================

/**
 * 前瞻窗内相邻事件的最小间隔 (s)。
 *
 * ⚠️ 判据必须用**固定前瞻窗** `[tNow-LOOKAHEAD, tNow+LOOKAHEAD]` 与相邻事件
 * 区间 `[times[i-1], times[i]]` 求交，绝不能用"与当前窗口的距离"——那会
 * 自激振荡：窗口大 → 把远处密集对算进来 → 缩小 → 密集对又出了窗口 → 放大
 * → 无限往复。固定前瞻窗只依赖 `tNow` 这一个自变量，天然无状态、无历史
 * 依赖，不存在振荡的输入条件。
 */
export function computeMinGap(
  times: readonly number[],
  tNow: number,
  lookahead: number = LOOKAHEAD,
): number {
  const lo = tNow - lookahead
  const hi = tNow + lookahead
  let minGap = Infinity
  const sorted = [...times].sort((a, b) => a - b)
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!
    const b = sorted[i]!
    if (b >= lo && a <= hi) minGap = Math.min(minGap, b - a)
  }
  return Number.isFinite(minGap) ? minGap : FALLBACK_GAP
}

/** 由最小间隔换算出目标窗口宽度 (s)，让该间隔在屏幕上不小于 MIN_LABEL_PX。 */
export function computeTargetWindow(
  minGap: number,
  arcPx: number = ARC_PX,
  minLabelPx: number = MIN_LABEL_PX,
): number {
  return clamp((minGap * arcPx) / minLabelPx, WINDOW_MIN, WINDOW_MAX)
}

/** 一阶低通：让窗口宽度平滑趋近目标值，避免逐帧跳变。 */
export function lowPassStep(current: number, target: number, alpha: number = LOWPASS_ALPHA): number {
  return current + (target - current) * alpha
}

/** 当前时刻恒在弧顶（θ=0），事件时刻按窗口线性映射到角度。 */
export function thetaOf(t: number, tNow: number, winSec: number, half: number = ARC.HALF): number {
  return ((t - tNow) / (winSec / 2)) * half
}

/** 极坐标（角度 θ，弧心在上方 ARC.CY 处）转 SVG 像素坐标。 */
export function arcPoint(theta: number, r: number = ARC.R, cx: number = ARC.CX, cy: number = ARC_CY): {
  x: number
  y: number
} {
  return { x: cx + r * Math.sin(theta), y: cy - r * Math.cos(theta) }
}

// ============================================================
// 纯函数：标签让位
// ============================================================

export interface LabelCandidate {
  id: string
  /** 距当前时刻的角度，用于按"近者优先"排序 */
  theta: number
  /** 标签在屏幕上的像素 x 坐标 */
  x: number
  /** 标签半宽（像素） */
  halfWidth: number
}

/**
 * 标签避让：点永远画在真实位置，标签碰撞时让位，离当前时刻越近的优先保留。
 * 不做分环堆叠——旋转弧上分两层会让读者误以为第二层的点不在同一条弧上。
 */
export function pickShownLabels(
  candidates: readonly LabelCandidate[],
  gap: number = LABEL_GAP,
): Set<string> {
  const ordered = [...candidates].sort((a, b) => Math.abs(a.theta) - Math.abs(b.theta))
  const shown: Array<{ x: number; halfWidth: number }> = []
  const result = new Set<string>()
  for (const cand of ordered) {
    const collides = shown.some((s) => Math.abs(s.x - cand.x) < s.halfWidth + cand.halfWidth + gap)
    if (collides) continue
    shown.push({ x: cand.x, halfWidth: cand.halfWidth })
    result.add(cand.id)
  }
  return result
}
