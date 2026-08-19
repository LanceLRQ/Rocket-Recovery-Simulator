/**
 * 飞行剖面采集器 —— 阶段 3 整定的基础设施。
 *
 * 把一次完整仿真压缩成一份结构化摘要：阶段切换点、Max-Q、MECO 状态、终局。
 * 整定工作要反复跑仿真、对照 docs/02 的标称时间线看偏差，靠临时脚本每次重写
 * 既慢又不可比。这里提供唯一的采集口径，`flightProfile.test.ts` 的验收断言
 * 与人工诊断都从它取数，保证"测试红了"和"我看到的数"说的是同一件事。
 *
 * 本模块只做采集与格式化，不含任何判据——判据属于测试与文档。
 */

import type { FlightOutcome, Phase, SimConfig } from '@/types'
import type { StopReason } from './simulation'
import { createSimulation } from './simulation'
import { TIMING } from '@/core/constants'

/** 单个采样点的完整快照。 */
export interface ProfilePoint {
  phase: Phase
  /** 任务时间 T+ (s) */
  t: number
  /** 海拔 (m) */
  altitude: number
  /** 对地速度大小 (m/s) */
  groundSpeed: number
  /** 垂直速度，向上为正 (m/s) */
  verticalSpeed: number
  /** 水平速度大小 (m/s) */
  horizontalSpeed: number
  /**
   * 飞行路径角 (deg)，速度矢量相对**当地水平面**的仰角。
   * 90° = 垂直上升，0° = 水平飞行，负值 = 下降。
   * 这是判断引力转弯是否转够了的核心指标。
   */
  flightPathAngle: number
  mach: number
  /** 动压 (Pa) */
  dynamicPressure: number
  /** 总质量 (kg) */
  mass: number
  /** 剩余主推进剂 (kg) */
  mProp: number
}

export interface FlightProfile {
  /** 每次阶段切换时刻的快照，按时间升序 */
  transitions: ProfilePoint[]
  /**
   * **上升段**动压峰值时刻的快照，即 Max-Q。
   *
   * 只统计到 MECO 为止：再入与着陆段在稠密大气里以数百 m/s 飞行，动压远超
   * 上升段峰值（实测撞地前可达 900+ kPa），取全程最大值会把 Max-Q 这个
   * 上升段专有的验收指标彻底淹没。
   */
  maxQ: ProfilePoint
  /** MECO 时刻的快照，未达到则为 null */
  meco: ProfilePoint | null
  /** 终局，未结束则为 null */
  outcome: FlightOutcome | null
  stopReason: StopReason
  /** 数值发散时的诊断信息 */
  failureNote: string | null
  /** 实际推进的物理步数 */
  steps: number
  /** 停机时所处阶段 */
  finalPhase: Phase
  /** 全程到达过的阶段集合——用于判断状态机是否走完 */
  reached: Set<Phase>
  /** 是否因为撞上步数上限而中止（而非自然停机） */
  hitStepLimit: boolean
}

/** 单次飞行的默认步数上限。5 ms 步长下 400,000 步 = 2,000 s 任务时间，足够跑完 ASDS 剖面。 */
const DEFAULT_MAX_STEPS = 400_000

/** 上升段阶段集合，Max-Q 只在这些阶段内统计。 */
const ASCENT_PHASES = new Set<Phase>(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN'])

function samplePoint(sim: ReturnType<typeof createSimulation>): ProfilePoint {
  const d = sim.derived
  // 水平分量由勾股求得：groundSpeed 与 verticalSpeed 同源（都已扣除自转牵连），
  // 直接取 enuVelocity 的 x/y 会混入"相对目标着陆点"的基准差异。
  const horizontalSpeed = Math.sqrt(Math.max(0, d.groundSpeed ** 2 - d.verticalSpeed ** 2))
  return {
    phase: sim.state.phase,
    t: sim.state.t,
    altitude: d.altitude,
    groundSpeed: d.groundSpeed,
    verticalSpeed: d.verticalSpeed,
    horizontalSpeed,
    flightPathAngle: (Math.atan2(d.verticalSpeed, horizontalSpeed) * 180) / Math.PI,
    mach: d.mach,
    dynamicPressure: d.dynamicPressure,
    mass: d.mass,
    mProp: sim.state.mProp,
  }
}

/**
 * 跑一次完整飞行并采集剖面。
 *
 * 直接循环 `step()` 而不走 `advance()`——整定需要确定的步数推进，
 * 不能掺入墙钟时间与倍速这两个与仿真结果无关的变量。
 */
export function runFlight(config: SimConfig, maxSteps = DEFAULT_MAX_STEPS): FlightProfile {
  const sim = createSimulation(config)

  const transitions: ProfilePoint[] = [samplePoint(sim)]
  const reached = new Set<Phase>([sim.state.phase])
  let maxQ = samplePoint(sim)
  let meco: ProfilePoint | null = null
  let lastPhase = sim.state.phase
  let steps = 0

  for (; steps < maxSteps && sim.stopReason === null; steps++) {
    sim.step()

    if (ASCENT_PHASES.has(sim.state.phase) && sim.derived.dynamicPressure > maxQ.dynamicPressure) {
      maxQ = samplePoint(sim)
    }

    if (sim.state.phase !== lastPhase) {
      const point = samplePoint(sim)
      transitions.push(point)
      reached.add(sim.state.phase)
      if (sim.state.phase === 'MECO') meco = point
      lastPhase = sim.state.phase
    }
  }

  return {
    transitions,
    maxQ,
    meco,
    outcome: sim.outcome,
    stopReason: sim.stopReason,
    failureNote: sim.failureNote,
    steps,
    finalPhase: sim.state.phase,
    reached,
    hitStepLimit: steps >= maxSteps && sim.stopReason === null,
  }
}

/** 把剖面格式化成可读的多行文本，供诊断时打印或写入文件。 */
export function formatProfile(profile: FlightProfile): string {
  const lines: string[] = []
  const fmt = (p: ProfilePoint) =>
    `T+${p.t.toFixed(1).padStart(7)}s  ${p.phase.padEnd(13)} ` +
    `h=${(p.altitude / 1000).toFixed(2).padStart(7)}km  ` +
    `v=${p.groundSpeed.toFixed(0).padStart(5)}  ` +
    `vv=${p.verticalSpeed.toFixed(0).padStart(6)}  vh=${p.horizontalSpeed.toFixed(0).padStart(5)}  ` +
    `γ=${p.flightPathAngle.toFixed(1).padStart(6)}°  ` +
    `M=${p.mach.toFixed(2).padStart(5)}  q=${(p.dynamicPressure / 1000).toFixed(1).padStart(6)}kPa  ` +
    `mProp=${(p.mProp / 1000).toFixed(1).padStart(6)}t`

  lines.push('=== 阶段切换 ===')
  for (const p of profile.transitions) lines.push(fmt(p))

  lines.push('')
  lines.push('=== Max-Q ===')
  lines.push(fmt(profile.maxQ))

  lines.push('')
  lines.push('=== 终局 ===')
  lines.push(`stopReason : ${profile.stopReason}`)
  lines.push(`finalPhase : ${profile.finalPhase}`)
  lines.push(`steps      : ${profile.steps}${profile.hitStepLimit ? ' (撞上步数上限，未自然停机)' : ''}`)
  if (profile.failureNote) lines.push(`failureNote: ${profile.failureNote}`)
  if (profile.outcome) {
    const o = profile.outcome
    lines.push(
      `outcome    : ${o.verdict}  vv=${o.verticalSpeed.toFixed(1)}m/s  ` +
      `vh=${o.horizontalSpeed.toFixed(1)}m/s  偏差=${o.targetMiss.toFixed(0)}m  ` +
      `倾角=${((o.tiltAngle * 180) / Math.PI).toFixed(1)}°  余料=${(o.propellantRemaining / 1000).toFixed(1)}t`,
    )
  }

  const missing = (['BOOSTBACK', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY'] as Phase[])
    .filter((p) => !profile.reached.has(p))
  if (missing.length > 0) lines.push(`未到达阶段 : ${missing.join(', ')}`)

  return lines.join('\n')
}

/** 单步物理时长，供测试换算步数与任务时间。 */
export const PHYSICS_DT = TIMING.physicsDt
