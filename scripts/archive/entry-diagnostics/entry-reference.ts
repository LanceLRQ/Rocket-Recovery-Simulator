/** 离线固定倾侧预报的六自由度参考；不接入实时制导。 */
import type { ActuatorCommand, ActuatorState, DerivedState, GuidanceCommand, VehicleState } from '../../../src/types'
import type { GuidanceContext } from '../../../src/guidance/predictor'
import { TIMING } from '../../../src/core/constants'
import { clamp, DEG } from '../../../src/core/math'
import { isStateFinite, rk4Step } from '../../../src/core/integrator'
import { createController } from '../../../src/control'
import { computeOpenEntry } from '../../../src/guidance/entryGuidance'
import { deriveState, makeDerivativeFn } from '../../../src/physics'
import { updateActuator } from '../../../src/vehicle/actuators'

export interface EntryReferenceSeed {
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  command: GuidanceCommand
  actuatorCmd: ActuatorCommand
  tick: number
}

export interface EntryReferenceClock {
  physicsDt?: .005 | .01 | .05
  guidanceHz?: 10 | 100
}

export function predictEntryReference(ctx: Pick<GuidanceContext, 'config' | 'targetSite'>, seed: EntryReferenceSeed,
  targetBank: number, initialBank: number, clock: EntryReferenceClock = {}) {
  if (ctx.config.vehicle !== 'STARSHIP' || seed.state.phase !== 'HYPERSONIC_ENTRY')
    throw new Error('参考预报仅用于飞船再入段')
  const dt = clock.physicsDt ?? TIMING.physicsDt
  const guidanceTicks = Math.round(1 / ((clock.guidanceHz ?? TIMING.guidanceHz) * dt))
  if (guidanceTicks < 1) throw new Error('制导频率不能高于参考物理频率')
  // 粗步长实验同时降低控制频率；生产控制器内的5ms作动余量口径保持不变。
  const controlTicks = Math.max(1, Math.round(1 / (TIMING.controlHz * dt)))
  let { state, derived, actuator, command, actuatorCmd } = structuredClone(seed)
  let tick = dt === TIMING.physicsDt ? seed.tick : Math.round(state.t / dt)
  let bank = initialBank, previous = state.t, steps = 0
  const controller = createController(ctx.config)
  while (derived.altitude > 30000 && derived.mach > 3 && state.t - seed.state.t < 1500) {
    tick++; steps++
    if (tick % guidanceTicks === 0) {
      bank += clamp(targetBank - bank, -.3 * DEG * (state.t - previous), .3 * DEG * (state.t - previous))
      previous = state.t
      command = computeOpenEntry(state, derived, bank)
    }
    if (tick % controlTicks === 0) actuatorCmd = controller.compute(state, derived, command, actuator)
    actuator = updateActuator(actuator, actuatorCmd, dt, ctx.config, state.mRcs)
    state = rk4Step(state, dt, makeDerivativeFn(actuator, ctx.config))
    if (!isStateFinite(state)) throw new Error('参考预报出现非有限状态')
    derived = deriveState(state, actuator, ctx.config, ctx.targetSite)
  }
  return { state, actuator, steps, reachedHandoff: derived.altitude <= 30000 || derived.mach <= 3 }
}
