/**
 * 制导调度器。按 VehicleState.phase 把每个制导周期的计算派发给对应子模块。
 *
 * 五段闭环制导（ascent / boostback / entry / aeroDescent / landing）各自处理
 * 文档 03 定义的核心算法；本文件只负责路由，以及补上文档状态机里没有专属
 * 算法、但仍需要给出合理执行机构指令的"过渡阶段"（PRELAUNCH / MECO /
 * SEPARATION / FLIP / COAST / TOUCHDOWN / FAILED）。
 */

import type { DerivedState, GuidanceCommand, GuidanceDebug, Phase, Quat, VehicleState } from '@/types'
import type { BilingualText } from '@/i18n'
import { EARTH } from '@/core/constants'
import { Q, V } from '@/core/math'
import { vehicleSpec } from '@/vehicle/spec'
import { computeOpenEntry } from './entryGuidance'
import { createEntryAeroCache } from './entryPredictor'
import { createClosedEntry } from './entryClosedLoop'
import { createBellyFlop } from './bellyFlop'
import { createLandingFlip } from './landingFlip'
import { createAeroDescentGuidance } from './aeroDescent'
import { createAscentGuidance } from './ascent'
import { createBoostbackGuidance } from './boostback'
import { createEntryGuidance, predictEntryInterfaceVelocity } from './entry'
import { createLandingGuidance } from './landing'
import { attitudeFromEnuThrustDirection, type GuidanceContext } from './predictor'

export type { GuidanceContext } from './predictor'
export { shouldEndSuborbitalAscent } from './ascent'

interface GuidanceSnapshot {
  boostback: ReturnType<ReturnType<typeof createBoostbackGuidance>['exportSnapshot']>
  landing: ReturnType<ReturnType<typeof createLandingGuidance>['exportSnapshot']>
  closedEntry?: ReturnType<ReturnType<typeof createClosedEntry>['exportSnapshot']>
  bellyFlop?: ReturnType<ReturnType<typeof createBellyFlop>['exportSnapshot']>
  landingFlip?: ReturnType<ReturnType<typeof createLandingFlip>['exportSnapshot']>
}

export interface Guidance {
  exportSnapshot(): GuidanceSnapshot
  restoreSnapshot(snap: GuidanceSnapshot): void
  compute(state: VehicleState, derived: DerivedState): GuidanceCommand
  flipAltitude?: () => number
}

function idleDebug([reason, reasonEn]: BilingualText): GuidanceDebug {
  return {
    tGo: NaN,
    zem: NaN,
    zev: NaN,
    ignitionMargin: NaN,
    ignitionAltitude: NaN,
    impactPointError: NaN,
    saturated: [],
    iterations: 0,
    reason, reasonEn,
  }
}

/** 期望姿态：箭底朝向速度矢量（有速度时）或当地竖直（静止时）。 */
function retrogradeAttitude(state: VehicleState): Quat {
  const speed = V.length(state.v)
  const thrustDirEci = speed > 1e-3 ? V.negate(V.normalize(state.v)) : V.normalize(state.r)
  return Q.fromVectors(V.create(1, 0, 0), thrustDirEci)
}

/**
 * 滑行段姿态：瞄准**再入交接点（70km）的预报速度**的逆方向，而不是当前速度。
 *
 * 这两者差别极大，而且是这一段唯一重要的设计决策。滑行段要飞越远地点，
 * 速度矢量本身从"朝上"扫到"朝下"，实测转过 **154°**，且在远地点附近角速率
 * 高达 1.9 °/s。而级间分离后只剩冷气 RCS，横向角加速度只有约 **0.12 °/s²**
 * （16 kN·m 力矩配 8e6 kg·m² 惯量），根本追不上这个扫描：实测滑行段平均姿态
 * 误差 90.9°、结束时仍差 93°，箭体是以近乎侧向的姿态进入再入点火的。
 *
 * 后果不是"姿态不好看"，而是直接毁掉落点：3 台机满推 60 m/s² 烧 11 秒，
 * 全程平均指偏 52°，注入了几百 m/s 的非预期横向速度，实测把落点搬走 15km
 * ——这是当前落点误差的最大单项来源。
 *
 * 瞄准交接点速度则完全不同：那是个**缓变**目标（滑行全程只慢慢漂移几度），
 * RCS 有两百多秒可以从容转到位，再入点火一开始就在正确姿态上。真实的猎鹰
 * 9 号也是这个逻辑——滑行段转成发动机朝前并保持，而不是跟着速度矢量转。
 *
 * 预报不可用时（弹道到不了交接高度，例如 ASDS 剖面的某些工况）退回当前
 * 速度的逆方向，与旧行为一致。
 */
function coastCommand(state: VehicleState, derived: DerivedState, ctx: GuidanceContext): GuidanceCommand {
  const vEntry = predictEntryInterfaceVelocity(
    { t: 0, position: derived.enuPosition, velocity: derived.enuVelocity, mass: derived.mass },
    ctx,
  )

  if (vEntry === null || V.length(vEntry) < 1e-3) {
    return idleCommand(state.phase, state, ['惯性滑行，再入交接点不可预报，暂按当前速度反向保持',
      'Coasting retrograde based on current velocity because the entry handoff cannot be predicted'])
  }

  const thrustDirEnu = V.negate(V.normalize(vEntry))
  const entrySpeed = V.length(vEntry).toFixed(0)
  const pointingError = ((V.angleBetween(Q.rotate(state.q, V.create(1, 0, 0)),
    ctx.frames.enuVectorToEci(thrustDirEnu, ctx.targetSite, state.t)) * 180) / Math.PI).toFixed(0)
  return {
    phase: state.phase,
    aCmd: V.zero(),
    qCmd: attitudeFromEnuThrustDirection(thrustDirEnu, ctx.targetSite, state.t, ctx.frames),
    engineCount: 0,
    throttle: 0,
    debug: idleDebug([
      `惯性滑行，提前摆到再入姿态（交接点速度 ${entrySpeed}m/s，当前姿态误差 ${pointingError}°）`,
      `Coasting and pointing for entry (handoff speed ${entrySpeed} m/s, current attitude error ${pointingError}°)`,
    ]),
  }
}

/** 无发动机指令、只维持姿态的过渡阶段共用输出。 */
function idleCommand(phase: Phase, state: VehicleState, reason: BilingualText): GuidanceCommand {
  return {
    phase,
    aCmd: V.zero(),
    qCmd: retrogradeAttitude(state),
    engineCount: 0,
    throttle: 0,
    debug: idleDebug(reason),
  }
}

/**
 * 翻转机动：**单台机低节流点火，借 TVC 出力矩**，而不是纯靠 RCS 转。
 *
 * 冷气 RCS 在分离后的惯量下只有约 0.12 °/s² 的角加速度，把 180° 转到位要
 * 一百多秒、耗掉几乎全部氮气（docs/02 §5 的 FLIP 阈值说明有完整核算）。
 * 单台机 40% 节流的 TVC 力臂力矩能给出约 2.5 °/s²，快一个量级以上，
 * 翻转窗口从五十多秒压到十几秒——而返场所需的 Δv 直接取决于这个窗口有多长，
 * 箭体在翻转期间仍以一千七百多 m/s 的水平速度离场。
 *
 * 推力的副作用可控：机体在翻转过程中掠过各个指向，前半程略微加速、后半程
 * 转为减速，净速度增量远小于单向持续推进；代价是约 1.9 t 推进剂。
 *
 * aCmd 留零是有意的——本阶段不由加速度主控，节流走 `computeThrottle` 的
 * fallback 通道（见该函数对开关式点火的处理）。
 */
function flipCommand(state: VehicleState, engineCount: number, throttleMin: number): GuidanceCommand {
  return {
    phase: 'FLIP',
    aCmd: V.zero(),
    qCmd: retrogradeAttitude(state),
    engineCount,
    throttle: throttleMin,
    debug: idleDebug([
      `翻转机动：${engineCount} 台机低节流点火，TVC 提供翻转力矩，箭底转向速度矢量`,
      `Flip maneuver: ${engineCount} engines at low throttle. TVC rotates the base toward the velocity vector`,
    ]),
  }
}

/**
 * 超重主关机与热分离（docs/13 §7.3）：外环 20 台与中环 10 台关机，中心 3 台保持
 * 节流下限，姿态仍沿相对气流速度方向。
 *
 * 与猎鹰 9 号"关机后立刻开始翻转"不同：飞船这时还压在箭顶、热分离时要从级间格栅环
 * 里点火推离，助推器必须保持顺向直到上面级离开。留着中心 3 台是为了 TVC 有力矩
 * 守住姿态，也是真实超重的做法。
 */
function hotStagingCommand(state: VehicleState, engineCount: number, throttleMin: number, reason: BilingualText): GuidanceCommand {
  const transportVelocity = V.cross(V.create(0, 0, EARTH.rotationRate), state.r)
  const vAir = V.sub(state.v, transportVelocity)
  const prograde = V.length(vAir) > 1e-3 ? V.normalize(vAir) : V.normalize(state.r)
  return {
    phase: state.phase,
    aCmd: V.zero(),
    qCmd: Q.fromVectors(V.create(1, 0, 0), prograde),
    engineCount,
    throttle: throttleMin,
    debug: idleDebug(reason),
  }
}

export function createGuidance(ctx: GuidanceContext, openEntry = false): Guidance {
  const aeroCache = ctx.config.vehicle === 'STARSHIP' ? createEntryAeroCache() : undefined
  const closedEntry = ctx.config.vehicle === 'STARSHIP' && !openEntry ? createClosedEntry(ctx, aeroCache) : null
  const landingFlip = ctx.config.vehicle === 'STARSHIP' ? createLandingFlip(ctx) : null
  const bellyFlop = ctx.config.vehicle === 'STARSHIP' ? createBellyFlop(ctx, landingFlip!.altitude, landingFlip!.aimOffset, aeroCache) : null
  const spec = vehicleSpec(ctx.config.vehicle)
  const hotStaging = ctx.config.vehicle === 'SUPER_HEAVY'
  const ascent = createAscentGuidance(ctx)
  const boostback = createBoostbackGuidance(ctx)
  const entry = createEntryGuidance(ctx)
  const aeroDescent = createAeroDescentGuidance(ctx)
  const landing = createLandingGuidance(ctx)

  function compute(state: VehicleState, derived: DerivedState): GuidanceCommand {
    if (spec.id === 'NEW_SHEPARD' && (state.phase === 'PRELAUNCH' || state.phase === 'MECO'
      || state.phase === 'SEPARATION' || state.phase === 'COAST')) {
      return {
        ...idleCommand(state.phase, state, ['亚轨道滑行，保持尾朝下', 'Suborbital coast, engines down']),
        qCmd: Q.fromVectors(V.create(1), ctx.frames.localUp?.(state.r) ?? V.normalize(state.r)),
      }
    }
    if (ctx.config.vehicle === 'STARSHIP') {
      if (state.phase === 'BELLY_FLOP') {
        const prediction = landingFlip!.updateAltitude(state, derived, !bellyFlop!.isFlipPredictionTick(state.t))
        const cmd = bellyFlop!.compute(state, derived)
        return { ...cmd, debug: { ...cmd.debug, flipPrediction: prediction } }
      }
      return state.phase === 'HYPERSONIC_ENTRY' ? (closedEntry?.compute(state, derived) ?? computeOpenEntry(state, derived))
        : state.phase === 'LANDING_FLIP' || state.phase === 'LANDING_BURN' ? landingFlip!.compute(state, derived)
        : { phase: state.phase, qCmd: state.q, aCmd: V.zero(), engineCount: 0, throttle: 0,
          debug: idleDebug(['飞船已结束动力下降', 'Starship has finished powered descent']) }
    }
    switch (state.phase) {
      case 'LIFTOFF':
      case 'PITCH_KICK':
      case 'GRAVITY_TURN':
        return ascent.compute(state, derived)

      case 'BOOSTBACK':
        if (ctx.config.recoveryMode === 'NET_CATCH') return idleCommand(state.phase, state, ['网捕任务沿下程滑行', 'Net catch coasts downrange'])
        return ctx.config.recoveryMode === 'ASDS'
          ? idleCommand(state.phase, state, ['ASDS 剖面跳过返场燃烧', 'ASDS profile skips the boostback burn'])
          : boostback.compute(state, derived)

      case 'ENTRY_BURN':
        return entry.compute(state, derived)

      case 'AERO_DESCENT':
        return aeroDescent.compute(state, derived)

      case 'LANDING_BURN':
      case 'LEG_DEPLOY':
        return landing.compute(state, derived)

      case 'HYPERSONIC_ENTRY':
      case 'BELLY_FLOP':
      case 'LANDING_FLIP':
      case 'PRELAUNCH':
        return idleCommand(state.phase, state, ['待发射，箭体锁定竖直', 'Launch standby, vehicle held upright'])

      case 'BECO':
        throw new Error('BECO 属于捆绑阶段，单箭制导无法处理')

      case 'MECO':
        return hotStaging
          ? hotStagingCommand(state, spec.engineUsage.flip, ctx.config.throttleMin, [
            '主关机：外环与中环关机，中心台保持节流下限守住顺向姿态',
            'Main engine cutoff: outer and middle rings shut down. Center engines hold prograde at minimum throttle',
          ])
          : idleCommand(state.phase, state, ['一级关机，等待级间分离', 'Booster engines off, awaiting stage separation'])

      case 'HOT_STAGING':
        return hotStagingCommand(state, spec.engineUsage.flip, ctx.config.throttleMin, [
          '热分离：飞船在箭体相连时点火推离，助推器保持顺向',
          'Hot staging: Starship ignites before separation while the booster holds prograde',
        ])

      case 'SEPARATION':
        if (spec.id === 'NEW_GLENN') return idleCommand(state.phase, state, ['级间分离，前气动舵接管可用', 'Stages separated, forward aero fins available'])
        return idleCommand(state.phase, state, ['级间分离，栅格翼展开', 'Stages separated, grid fins deploying'])

      case 'FLIP':
        return flipCommand(state, spec.engineUsage.flip, ctx.config.throttleMin)

      case 'COAST':
        return coastCommand(state, derived, ctx)

      case 'TOUCHDOWN':
        return idleCommand(state.phase, state, ['已触地', 'Touchdown'])

      case 'CATCH':
        if (ctx.config.recoveryMode === 'NET_CATCH') {
          return {
            ...idleCommand(state.phase, state, ['挂钩已锁扣，钢索缓冲', 'Hooks engaged, net damping']),
            qCmd: state.q,
            omegaCmdEci: Q.rotate(state.q, state.w),
          }
        }
        // 箭体姿态由夹臂约束，在惯性系中随塔架一起自转。
        return {
          ...idleCommand(state.phase, state, ['夹臂已锁止，关机并完成液压缓冲', 'Catch arms locked, engines off, hydraulic damping complete']),
          qCmd: state.q,
          omegaCmdEci: V.create(0, 0, EARTH.rotationRate),
        }

      case 'FAILED':
        return idleCommand(state.phase, state, ['飞行失败', 'Flight failed'])

      default: {
        const exhaustive: never = state.phase
        return idleCommand(exhaustive, state, ['未知阶段', 'Unknown phase'])
      }
    }
  }

  return {
    compute, flipAltitude: landingFlip?.altitude,
    exportSnapshot() {
      return {
        boostback: boostback.exportSnapshot(),
        landing: landing.exportSnapshot(),
        closedEntry: closedEntry?.exportSnapshot(),
        bellyFlop: bellyFlop?.exportSnapshot(),
        landingFlip: landingFlip?.exportSnapshot(),
      }
    },
    restoreSnapshot(snap) {
      boostback.restoreSnapshot(snap.boostback)
      landing.restoreSnapshot(snap.landing)
      if (snap.closedEntry) closedEntry?.restoreSnapshot(snap.closedEntry)
      if (snap.bellyFlop) bellyFlop?.restoreSnapshot(snap.bellyFlop)
      if (snap.landingFlip) landingFlip?.restoreSnapshot(snap.landingFlip)
    },
  }
}
