import { clamp } from '@/core/math'
import type { VehicleSpec } from './spec'

/** 四片独立作动器：0 收向背风面，90° 展开；没有虚构的瞬时达成量。 */
export function updateFlaps(
  actual: [number, number, number, number], target: [number, number, number, number],
  dt: number, spec: VehicleSpec,
): [number, number, number, number] {
  const step = (spec.flaps?.rate ?? 0) * Math.max(0, dt)
  return actual.map((angle, i) => clamp(angle + clamp(clamp(target[i]!, 0, Math.PI / 2) - angle, -step, step), 0, Math.PI / 2)) as [number, number, number, number]
}
