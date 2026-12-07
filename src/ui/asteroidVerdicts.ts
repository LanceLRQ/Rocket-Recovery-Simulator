import type { AsteroidVerdict } from '@/core/asteroid/types'
import type { BilingualText } from '@/i18n'

export const ASTEROID_VERDICT_LABELS = {
  SAMPLING_SUCCESS: ['采样成功', 'Sampling successful'],
  REHEARSAL_COMPLETE: ['演练完成', 'Rehearsal complete'],
  ABORTED_SAFE: ['自主避撞成功', 'Safe abort'],
  PARTIAL_SAMPLE: ['部分采样', 'Partial sample'],
  HARD_CONTACT: ['硬接触', 'Hard contact'],
  SOLAR_ARRAY_STRIKE: ['太阳翼碰擦', 'Solar array strike'],
  OUT_OF_PROPELLANT: ['推进剂耗尽', 'Propellant depleted'],
  NUMERICAL: ['数值异常', 'Numerical failure'],
} as const satisfies Record<AsteroidVerdict, BilingualText>
