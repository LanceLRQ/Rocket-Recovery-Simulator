import type { BoosterId, BoosterWorldPose, VehicleState } from '@/types'
import { FH_WORLD_ORIGIN } from '@/core/constants'
import { Q, V } from '@/core/math'
import { airRelativeVelocity, eciToEnu, eciVectorToEnu, localUp } from '@/physics/frames'
import { FALCON_HEAVY_LAYOUT } from '@/vehicle/falconHeavy'

/** 捆绑时传入总成状态，独立飞行时传入该箭状态。BODY +Z 指向右侧助推器。 */
export function boosterWorldPose(state: VehicleState, id: BoosterId, coupled: boolean): BoosterWorldPose {
  let { r, v } = state
  const { q, t } = state
  if (coupled && id !== 'core') {
    const spacing = FALCON_HEAVY_LAYOUT.centerSpacing
    const offset = V.create(0, 0, id === 'sideRight' ? spacing : -spacing)
    r = V.add(r, Q.rotate(q, offset))
    v = V.add(v, Q.rotate(q, V.cross(state.w, offset)))
  }
  return {
    worldEnuPosition: eciToEnu(r, FH_WORLD_ORIGIN, t),
    worldEnuVelocity: eciVectorToEnu(airRelativeVelocity(r, v, V.zero()), FH_WORLD_ORIGIN, t),
    worldEnuFrame: {
      nose: eciVectorToEnu(Q.rotate(q, V.create(1, 0, 0)), FH_WORLD_ORIGIN, t),
      belly: eciVectorToEnu(Q.rotate(q, V.create(0, 0, 1)), FH_WORLD_ORIGIN, t),
      up: eciVectorToEnu(localUp(r), FH_WORLD_ORIGIN, t),
    },
  }
}
