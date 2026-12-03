/**
 * 超重 / 飞船的演示轨迹（docs/13 §6.7 外观验收）。与 demo.ts 的猎鹰 9 号轨迹一样
 * 不依赖仿真层：脚本化地给出位姿、发动机、栅格翼 / 襟翼与发射塔机构状态，只为让
 * 渲染层的全部动作过一遍，数值不作为物理事实。
 *
 * 阶段名沿用现有 `Phase`（P2 才加入热分离、捕获等新阶段）：超重的热分离借
 * `SEPARATION`，被夹臂托住后借 `TOUCHDOWN`。
 */

import type { ActuatorState, CatchMechanismState, DerivedState, EngineCount, Phase, VehicleState } from '@/types'
import { SHIP_CATCH_PIN_HEIGHT, TOWER } from '@/core/constants'
import { catchSettleMotion } from '@/core/towerGeometry'
import { fakeAirDensity, sampleCurve, type Keyframe } from './demoCurves'

export interface DemoSample {
  state: VehicleState
  derived: DerivedState
  actuator: ActuatorState
  mechanism: CatchMechanismState
}

export interface DemoScenario {
  duration: number
  sample(t: number): DemoSample
}

const DEG = Math.PI / 180

function phaseFrom(starts: ReadonlyArray<readonly [Phase, number]>, t: number): Phase {
  let current = starts[0]![0]
  for (const [phase, start] of starts) if (start <= t) current = phase
  return current
}

function altitudeThroughCatch(approach: readonly Keyframe[], t: number, catchTime: number): number {
  return t < catchTime ? sampleCurve(approach, t) : TOWER.catchPlaneHeight - catchSettleMotion(t - catchTime).drop
}

function assemble(input: {
  t: number
  phase: Phase
  east: number
  altitude: number
  eastNext: number
  altitudeNext: number
  dt: number
  pitch: number
  yaw: number
  throttle: number
  engineCount: EngineCount
  gridfin?: [number, number, number, number]
  flaps?: [number, number, number, number]
  rcs: boolean
  heatFlux?: number
  mechanism: CatchMechanismState
}): DemoSample {
  const verticalSpeed = (input.altitudeNext - input.altitude) / input.dt
  const eastSpeed = (input.eastNext - input.east) / input.dt
  const speed = Math.hypot(verticalSpeed, eastSpeed)
  const airDensity = fakeAirDensity(input.altitude)
  const state: VehicleState = {
    t: input.t,
    r: { x: 0, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp: 0,
    mRcs: 0,
    phase: input.phase,
  }
  const derived: DerivedState = {
    ...(input.heatFlux === undefined ? {} : { heatFlux: input.heatFlux }),
    altitude: input.altitude,
    terminalHeight: input.altitude - TOWER.catchPlaneHeight,
    downrange: Math.abs(input.east),
    speed,
    groundSpeed: speed,
    verticalSpeed,
    mach: speed / 340.29,
    dynamicPressure: 0.5 * airDensity * speed * speed,
    axialAccel: input.throttle * 2,
    aoa: 0,
    mass: 1,
    airDensity,
    pitch: input.pitch,
    yaw: input.yaw,
    roll: 0,
    // 脚本按离地高度编写；ENU 原点在 35 m 高的捕获面上（core/constants.ts STARBASE_SITES）
    enuPosition: { x: input.east, y: 0, z: input.altitude - TOWER.catchPlaneHeight },
    enuVelocity: { x: eastSpeed, y: 0, z: verticalSpeed },
    comOffset: 30,
    inertia: { x: 1, y: 1, z: 1 },
  }
  const wiggle = input.throttle > 0 ? 1 : 0
  const actuator: ActuatorState = {
    throttleActual: input.throttle,
    enginesFiring: input.engineCount,
    gimbalPitch: wiggle * 3 * DEG * Math.sin(input.t * 1.3),
    gimbalYaw: wiggle * 2.5 * DEG * Math.cos(input.t * 0.9),
    gridfinActual: input.gridfin ?? [0, 0, 0, 0],
    rcsTorque: input.rcs ? { x: 0, y: 0, z: 500 } : { x: 0, y: 0, z: 0 },
    rcsFiring: input.rcs,
    legDeployRatio: 0,
    gridfinDeployRatio: 1,
    flapActual: input.flaps,
  }
  return { state, derived, actuator, mechanism: input.mechanism }
}

// ============================================================
// 超重：发射 → 热分离 → 返场 → 夹臂捕获 → 锁止停稳
// ============================================================

const SH_CATCH_T = 418
const SH_PHASES: ReadonlyArray<readonly [Phase, number]> = [
  ['PRELAUNCH', -3],
  ['LIFTOFF', 0],
  ['PITCH_KICK', 8],
  ['GRAVITY_TURN', 18],
  ['MECO', 156],
  ['SEPARATION', 160],
  ['FLIP', 163],
  ['BOOSTBACK', 172],
  ['COAST', 222],
  ['AERO_DESCENT', 340],
  ['LANDING_BURN', 396],
  ['CATCH', SH_CATCH_T],
]
const SH_DURATION = 440

const SH_ALTITUDE_M: Keyframe[] = [
  [0, TOWER.mountTopHeight],
  [8, TOWER.mountTopHeight + 120],
  [60, 11_000],
  [156, 68_000],
  [172, 76_000],
  [222, 95_000],
  [340, 22_000],
  [396, 1_100],
  [410, 160],
  [SH_CATCH_T, TOWER.catchPlaneHeight],
]
const SH_EAST_M: Keyframe[] = [
  [0, 0],
  [18, 300],
  [156, 72_000],
  [172, 80_000],
  [222, 70_000],
  [340, 6_000],
  [396, 120],
  [412, 18],
  [SH_CATCH_T, 0],
  [SH_DURATION, 0],
]
/**
 * 机头相对东向地平线的仰角 (deg)，超过 90° 即翻过竖直、机头朝西：上升朝东；翻转后
 * 朝西点火返场；滑行段经过竖直转回逆速度方向（速度朝西下方 → 机头朝东上方），
 * 发动机朝下倒退着落。
 */
const SH_PITCH_DEG: Keyframe[] = [
  [0, 90],
  [18, 86],
  [156, 34],
  [160, 34],
  [172, 160],
  [222, 165],
  [290, 70],
  [340, 80],
  [396, 88],
  [SH_CATCH_T, 90],
  [SH_DURATION, 90],
]

function boosterEngines(phase: Phase, t: number): { throttle: number; engineCount: EngineCount } {
  switch (phase) {
    case 'LIFTOFF':
    case 'PITCH_KICK':
    case 'GRAVITY_TURN':
      return { throttle: t > 60 && t < 85 ? 0.75 : 1, engineCount: 33 }
    case 'MECO':
    case 'SEPARATION':
    case 'FLIP':
      return { throttle: 0.5, engineCount: 3 }
    case 'BOOSTBACK':
      return { throttle: 0.85, engineCount: 13 }
    case 'LANDING_BURN':
      return t < SH_CATCH_T - 8 ? { throttle: 0.7, engineCount: 13 } : { throttle: 0.5, engineCount: 3 }
    default:
      return { throttle: 0, engineCount: 0 }
  }
}

function boosterMechanism(t: number): CatchMechanismState {
  const closeStart = SH_CATCH_T - 4
  const closing = Math.min(1, Math.max(0, (t - closeStart) / TOWER.armCloseTime))
  const { drop } = catchSettleMotion(t - SH_CATCH_T)
  return {
    armOpenAngle: TOWER.armMaxOpenAngle * (1 - closing),
    carriageHeight: TOWER.boosterCatchHeight - drop,
    // 起飞前 2 s 加注臂收回
    quickDisconnectAngle: (Math.PI / 2) * Math.min(1, Math.max(0, (t + 2) / 2)),
  }
}

export const superHeavyDemo: DemoScenario = {
  duration: SH_DURATION,
  sample(rawT: number): DemoSample {
    const t = Math.max(-3, Math.min(SH_DURATION, rawT))
    const phase = phaseFrom(SH_PHASES, t)
    const dt = 0.05
    const { throttle, engineCount } = boosterEngines(phase, t)
    const descending = t >= 160
    const finWiggle = (i: number): number => (descending && t < SH_CATCH_T ? 12 * DEG * Math.sin(t * 0.7 + i * 2.1) : 0)
    const elevation = sampleCurve(SH_PITCH_DEG, t)
    return assemble({
      t,
      phase,
      east: sampleCurve(SH_EAST_M, t),
      altitude: altitudeThroughCatch(SH_ALTITUDE_M, t, SH_CATCH_T),
      eastNext: sampleCurve(SH_EAST_M, t + dt),
      altitudeNext: altitudeThroughCatch(SH_ALTITUDE_M, t + dt, SH_CATCH_T),
      dt,
      pitch: (elevation > 90 ? 180 - elevation : elevation) * DEG,
      yaw: (elevation > 90 ? 270 : 90) * DEG,
      throttle,
      engineCount,
      gridfin: [finWiggle(0), finWiggle(1), finWiggle(2), 0],
      rcs: phase === 'FLIP' || (phase === 'COAST' && t % 5 < 0.4),
      mechanism: boosterMechanism(t),
    })
  },
}

// ============================================================
// 飞船：再入界面 → 大攻角再入 → 腹部朝下 → 翻转点火 → 夹臂捕获
// ============================================================

const SHIP_FLIP_T = 1010
const SHIP_CATCH_T = 1030
const SHIP_PHASES: ReadonlyArray<readonly [Phase, number]> = [
  ['COAST', 0],
  ['AERO_DESCENT', 760],
  ['FLIP', SHIP_FLIP_T],
  ['LANDING_BURN', 1016],
  ['CATCH', SHIP_CATCH_T],
]
const SHIP_DURATION = 1045

const SHIP_ALTITUDE_M: Keyframe[] = [
  [0, 120_000],
  [200, 80_000],
  [500, 68_000],
  [760, 32_000],
  [900, 9_000],
  [SHIP_FLIP_T, 900],
  [1016, 520],
  [1024, 120],
  [SHIP_CATCH_T, TOWER.catchPlaneHeight],
]
/** 自西向东进场：x 从 −4,800 km 一路收到塔前 */
const SHIP_EAST_M: Keyframe[] = [
  [0, -4_800_000],
  [200, -3_400_000],
  [500, -1_200_000],
  [760, -160_000],
  [900, -8_000],
  [SHIP_FLIP_T, -400],
  [1016, -120],
  [1026, -12],
  [SHIP_CATCH_T, 0],
  [SHIP_DURATION, 0],
]
/** 机头俯仰：大攻角再入时机头上仰 ~70°，下落段腹部朝下水平，翻转后竖直 */
const SHIP_PITCH_DEG: Keyframe[] = [
  [0, 68],
  [760, 62],
  [900, 4],
  [SHIP_FLIP_T, 0],
  [1015, 88],
  [SHIP_CATCH_T, 90],
  [SHIP_DURATION, 90],
]
const SHIP_FORWARD_FLAP_DEG: Keyframe[] = [
  [0, 30],
  [760, 40],
  [900, 55],
  [SHIP_FLIP_T, 55],
  [1014, 5],
  [SHIP_DURATION, 5],
]
const SHIP_AFT_FLAP_DEG: Keyframe[] = [
  [0, 60],
  [760, 65],
  [900, 75],
  [SHIP_FLIP_T, 75],
  [1014, 20],
  [SHIP_DURATION, 15],
]

function shipEngines(t: number): { throttle: number; engineCount: EngineCount } {
  if (t < SHIP_FLIP_T || t >= SHIP_CATCH_T) return { throttle: 0, engineCount: 0 }
  if (t < SHIP_CATCH_T - 8) return { throttle: 0.8, engineCount: 3 }
  return { throttle: 0.55, engineCount: 1 }
}

export const starshipDemo: DemoScenario = {
  duration: SHIP_DURATION,
  sample(rawT: number): DemoSample {
    const t = Math.max(0, Math.min(SHIP_DURATION, rawT))
    const dt = 0.05
    const { throttle, engineCount } = shipEngines(t)
    const flapWiggle = (i: number): number => (t < SHIP_FLIP_T ? 4 * DEG * Math.sin(t * 0.9 + i * 1.7) : 0)
    const forward = sampleCurve(SHIP_FORWARD_FLAP_DEG, t) * DEG
    const aft = sampleCurve(SHIP_AFT_FLAP_DEG, t) * DEG
    const closing = Math.min(1, Math.max(0, (t - (SHIP_CATCH_T - 4)) / TOWER.armCloseTime))
    const { drop } = catchSettleMotion(t - SHIP_CATCH_T)
    return assemble({
      t,
      phase: phaseFrom(SHIP_PHASES, t),
      // 演示脚本曲线，仅表达辉光动作，不充当物理计算。
      heatFlux: sampleCurve([[0, 0], [200, 150_000], [500, 400_000], [760, 50_000], [900, 0]], t),
      east: sampleCurve(SHIP_EAST_M, t),
      altitude: altitudeThroughCatch(SHIP_ALTITUDE_M, t, SHIP_CATCH_T),
      eastNext: sampleCurve(SHIP_EAST_M, t + dt),
      altitudeNext: altitudeThroughCatch(SHIP_ALTITUDE_M, t + dt, SHIP_CATCH_T),
      dt,
      pitch: sampleCurve(SHIP_PITCH_DEG, t) * DEG,
      yaw: 90 * DEG,
      throttle,
      engineCount,
      flaps: [forward + flapWiggle(0), forward - flapWiggle(0), aft + flapWiggle(2), aft - flapWiggle(2)],
      rcs: t > SHIP_FLIP_T - 2 && t < SHIP_FLIP_T + 5,
      mechanism: {
        armOpenAngle: TOWER.armMaxOpenAngle * (1 - closing),
        carriageHeight: TOWER.catchPlaneHeight + SHIP_CATCH_PIN_HEIGHT - drop,
        quickDisconnectAngle: Math.PI / 2,
      },
    })
  },
}
