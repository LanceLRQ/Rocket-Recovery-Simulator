/** 飞船开环再入：固定零倾侧，仅按 Mach 排程攻角，无落点反馈。 */
import type { DerivedState, GuidanceCommand, VehicleState } from '@/types'
import { DEG, Q, V, clamp } from '@/core/math'

export function entryAngleOfAttack(mach: number): number {
  return (60 + 10 * clamp((mach - 3) / 17, 0, 1)) * DEG
}

export function entryAttitude(state: VehicleState, derived: DerivedState, bank = 0, aoaOffset = 0) {
  const airflow = V.normalize(Q.rotate(state.q, derived.bodyAirflow!))
  const zeroLift = V.normalize(V.rejectFrom(V.normalize(state.r), airflow))
  const liftUp = bank === 0 ? zeroLift : Q.rotate(Q.fromAxisAngle(airflow, bank), zeroLift)
  const alpha = clamp(entryAngleOfAttack(derived.mach) + aoaOffset, 45 * DEG, 80 * DEG)
  const axis = V.add(V.scale(airflow, Math.cos(alpha)), V.scale(liftUp, Math.sin(alpha)))
  const windward = V.normalize(V.rejectFrom(airflow, axis))
  const aligned = Q.fromVectors({ x: 1, y: 0, z: 0 }, axis)
  const z = Q.rotate(aligned, { x: 0, y: 0, z: 1 })
  const roll = Math.atan2(V.dot(axis, V.cross(z, windward)), V.dot(z, windward))
  return Q.multiply(Q.fromAxisAngle(axis, roll), aligned)
}

export function computeOpenEntry(state: VehicleState, derived: DerivedState, bank = 0, aoaOffset = 0): GuidanceCommand {
  return {
    phase: state.phase, aCmd: V.zero(), qCmd: entryAttitude(state, derived, bank, aoaOffset), engineCount: 0, throttle: 0,
    debug: { tGo: NaN, zem: NaN, zev: NaN, ignitionMargin: NaN, ignitionAltitude: NaN,
      impactPointError: NaN, saturated: [], iterations: 0, reason: '开环再入：零倾侧，Mach 攻角 70°→60°；后段未实现',
      reasonEn: 'Open-loop entry: zero bank, Mach-scheduled angle of attack from 70° to 60°. Later stages are unavailable' },
  }
}
