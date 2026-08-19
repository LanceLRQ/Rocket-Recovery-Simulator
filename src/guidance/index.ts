/**
 * 制导调度器。按 VehicleState.phase 把每个制导周期的计算派发给对应子模块。
 *
 * 五段闭环制导（ascent / boostback / entry / aeroDescent / landing）各自处理
 * 文档 03 定义的核心算法；本文件只负责路由，以及补上文档状态机里没有专属
 * 算法、但仍需要给出合理执行机构指令的"过渡阶段"（PRELAUNCH / MECO /
 * SEPARATION / FLIP / COAST / TOUCHDOWN / FAILED）。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, Phase, VehicleState } from '@/types'
import { Q, V } from '@/core/math'
import { createAeroDescentGuidance } from './aeroDescent'
import { createAscentGuidance } from './ascent'
import { createBoostbackGuidance } from './boostback'
import { createEntryGuidance } from './entry'
import { createLandingGuidance } from './landing'
import type { GuidanceContext } from './predictor'

export type { GuidanceContext } from './predictor'

export interface Guidance {
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
}

function idleDebug(reason: string): GuidanceDebug {
  return {
    tGo: NaN,
    zem: NaN,
    zev: NaN,
    ignitionMargin: NaN,
    impactPointError: NaN,
    saturated: [],
    iterations: 0,
    reason,
  }
}

/** 无发动机指令、只维持姿态的过渡阶段共用输出：箭底朝向速度矢量（有速度时）或当地竖直（静止时）。 */
function idleCommand(phase: Phase, state: VehicleState, reason: string): GuidanceCommand {
  const speed = V.length(state.v)
  const thrustDirEci = speed > 1e-3 ? V.negate(V.normalize(state.v)) : V.normalize(state.r)
  return {
    phase,
    aCmd: V.zero(),
    qCmd: Q.fromVectors(V.create(1, 0, 0), thrustDirEci),
    engineCount: 0,
    throttle: 0,
    debug: idleDebug(reason),
  }
}

export function createGuidance(ctx: GuidanceContext): Guidance {
  const ascent = createAscentGuidance(ctx)
  const boostback = createBoostbackGuidance(ctx)
  const entry = createEntryGuidance(ctx)
  const aeroDescent = createAeroDescentGuidance(ctx)
  const landing = createLandingGuidance(ctx)

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    switch (state.phase) {
      case 'LIFTOFF':
      case 'PITCH_KICK':
      case 'GRAVITY_TURN':
        return ascent.compute(state, derived)

      case 'BOOSTBACK':
        return ctx.config.recoveryMode === 'RTLS' ? boostback.compute(state, derived) : idleCommand(state.phase, state, 'ASDS 剖面跳过返场燃烧')

      case 'ENTRY_BURN':
        return entry.compute(state, derived)

      case 'AERO_DESCENT':
        return aeroDescent.compute(state, derived)

      case 'LANDING_BURN':
      case 'LEG_DEPLOY':
        return landing.compute(state, derived)

      case 'PRELAUNCH':
        return idleCommand(state.phase, state, '待发射，箭体锁定竖直')

      case 'MECO':
        return idleCommand(state.phase, state, '一级关机，等待级间分离')

      case 'SEPARATION':
        return idleCommand(state.phase, state, '级间分离，栅格翼展开')

      case 'FLIP':
        return idleCommand(state.phase, state, 'RCS 翻转机动，箭底转向速度矢量')

      case 'COAST':
        return idleCommand(state.phase, state, '惯性滑行，RCS 维持姿态')

      case 'TOUCHDOWN':
        return idleCommand(state.phase, state, '已触地')

      case 'FAILED':
        return idleCommand(state.phase, state, '飞行失败')

      default: {
        const exhaustive: never = state.phase
        return idleCommand(exhaustive, state, '未知阶段')
      }
    }
  }

  return { compute }
}
