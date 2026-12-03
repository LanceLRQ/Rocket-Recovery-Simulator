import type { BilingualText } from '@/i18n'

const ENGLISH_WORKER_ERRORS = new Map([
  ['仿真 Worker 执行失败', 'Simulation worker failed'],
  ['EI 未达到 Mach3/30km 交接', 'Entry interface did not reach the Mach 3 / 30 km handoff'],
  ['EI 解算仅适用于飞船', 'The entry interface solver is available only for Starship'],
  ['样本数必须为正整数', 'Sample count must be a positive integer'],
  ['随机种子必须为无符号 32 位整数', 'Random seed must be an unsigned 32-bit integer'],
  ['σ 必须为非负有限数值', 'σ must be a finite, non-negative number'],
])

export function workerErrorText(error: unknown, fallback: BilingualText): BilingualText {
  if (!(error instanceof Error) || !error.message) return fallback
  const { message } = error
  return [message, ENGLISH_WORKER_ERRORS.get(message) ?? fallback[1]]
}
