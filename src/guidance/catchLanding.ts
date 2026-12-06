/**
 * 塔臂捕获的着陆点火制导（docs/13 §7.5、§7.6）。
 *
 * 猎鹰 9 号的着陆律（landing.ts）是"在地面刹停"：ZEM/ZEV 中段 + 油门二分终端段，落点
 * 5 m 以内都算成功。捕获的要求严得多——捕获销要落进闭合轴 ±1.5 m、沿臂 ±4 m 的盒子，
 * 到达时竖速 < 2 m/s、横速 < 1 m/s、倾角 < 3°——而超重的两个物理特点又让猎鹰那套
 * 律直接套用会失效（实测）：
 *
 * 1. **低档 3 台节流下限推重比约 1.1~1.4，悬停不了**。油门二分把箭体刹停在捕获面上方
 *    后，只会被顶着往上爬到烧干。
 * 2. **箭体又长又重，姿态转得慢**。3 台机时转 20° 至少 2 s；要求超出能力时标准 PD 顶满
 *    摆角、来不及反向刹车，实测超调到指令的两倍。
 *
 * 所以这里按两段剖面设计，每段都有显式的运动学目标，不做数值求解：
 *
 * - **高档段（13 台）**：按恒定减速度把竖速在切换高度处降到切换速度。推重比高、姿态
 *   灵活，横向偏差主要在这段收掉。
 * - **低档段（3 台）**：跟踪参考下降率 `v_ref(h) = √(v_end² + 2·a_ref·h)`，竖速误差
 *   反馈到节流。`a_ref` 始终大于节流下限能给的减速度，箭体就不会被最低推力刹停在空中；
 *   横向只做小修正，倾角限得更紧，箭体基本竖直地落进夹臂。
 *
 * 横向走速度剖面律（见 `lateralCommand`），目标点先取塔外侧的偏置点、临近时移回捕获点。
 * 竖直始终优先：推力不够时先砍横向。
 */

import type { DerivedState, GuidanceCommand, Quat, Vec3, VehicleState } from '@/types'
import { TOWER } from '@/core/constants'
import { DEG, Q, V, clamp, smoothstep } from '@/core/math'
import { engineThrust, vehicleSpec } from '@/vehicle/spec'
import { attitudeFromEnuThrustDirection, type GuidanceContext } from './predictor'

/** 低档段的参考减速度下限 (m/s²) [近似]：要大于 3 台节流下限能给的约 1~2 m/s² */
export const CATCH_FINAL_DECEL = 3
/** 到达捕获面时的目标下沉速度 (m/s)：软捕获上限 2 m/s 的一半 */
export const CATCH_ARRIVAL_SPEED = 1
/** 低档段参考减速度比节流下限减速度至少高出的量 (m/s²)：留给竖速反馈的调节余量 */
const FLOOR_DECEL_MARGIN = 0.5
/** 低档段竖速误差到减速度的反馈增益 (1/s) [近似] */
const VERTICAL_RATE_GAIN = 1
/** 节流下限的停住点高于捕获面这么多 (m) 时熄火滑行 [近似] */
const COAST_ENTER_CLEARANCE = 100

/**
 * 提前切低档的条件 [近似]：横向已基本收敛（低档段侧向能力只有约 2 m/s²，偏差几百米时
 * 交出高档的侧向权能，箭体就来不及绕开塔，实测撞塔、撞臂从 3 组增加到 8 组），且低档满推
 * 只按这个比例算可用（留给竖速反馈与横向分走的推力）。
 */
const TAKEOVER_MAX_LATERAL_ERROR = 50
const TAKEOVER_MAX_LATERAL_SPEED = 10
const LOW_STAGE_TAKEOVER_FRACTION = 0.7

/** 两段各自的最大推力倾角 [近似] */
const HIGH_STAGE_MAX_TILT = 20 * DEG
const LOW_STAGE_MAX_TILT = 10 * DEG

/** 横移速度上限 (m/s) [近似] */
const LATERAL_SPEED_MAX = 30
/** 刹车按低档侧向能力打的折扣：姿态要转过去才有侧向力，留一半余量 */
const LATERAL_BRAKE_MARGIN = 0.5
/** 贴近目标时的线性段增益 (1/s)：1 m 偏差对应 0.2 m/s 期望横速 */
const LATERAL_POSITION_GAIN = 0.2
/**
 * 横速跟踪增益 (1/s)：要比姿态环慢（低档段姿态时间常数约 1.4 s，见 control/index.ts），
 * 高档段 13 台摆动推力大、姿态跟得快，可以给高一些。
 */
const LATERAL_VELOCITY_GAIN_LOW = 0.4
const LATERAL_VELOCITY_GAIN_HIGH = 0.8
/** 到达前这么多秒只求竖直：横向指令归零，箭体扶正落进夹臂（不然末段残余倾角会推出 1 m/s 以上的横速） */
const UPRIGHT_TIME = 1.5

/**
 * 末段偏置横移（docs/13 §7.6.4）：剩余时间大于 `DIVERT_TIME` 时瞄准偏置点，此后在
 * `DIVERT_BLEND_TIME` 内把目标线性移回捕获点。渐变而不是跳变：目标一跳，位置项指令就
 * 阶跃，倾角锥瞬间打满。方案草图取 8 s，实测低档段 10° 倾角下 8 s 横移不完 25 m。
 */
const DIVERT_TIME = 14
const DIVERT_BLEND_TIME = 2

/**
 * 塔臂捕获的偏置点 (ENU，相对捕获点)：背离塔面方向（−y，见 core/towerGeometry.ts）
 * 偏 `offset` 米。返场、气动下降段与着陆段前段都瞄准这里，箭体从塔外侧下来，万一失效
 * 也落在塔外而不是砸塔。
 */
export function catchDivertPoint(offset: number): Vec3 {
  return V.create(0, -offset, 0)
}

/** 低档段起点高度 (m)：以 `CATCH_FINAL_DECEL` 从切换速度减到到达速度恰好走完。 */
export function catchSwitchHeight(switchSpeed: number): number {
  return (switchSpeed ** 2 - CATCH_ARRIVAL_SPEED ** 2) / (2 * CATCH_FINAL_DECEL)
}

/**
 * 横向速度剖面律：期望横速指向目标，大小取三者最小——
 *
 * - `LATERAL_SPEED_MAX`：横移速度上限；
 * - `√(2·η·a_low·d)`：按低档段的侧向能力 `a_low`（打 η 折）刹车，恰好在目标处停住；
 * - `k_r·d`：贴近目标时的线性段，避免 √ 在零点斜率无穷大来回抽打。
 *
 * 再用速度环 `a = k_v·(v_des − v)` 跟踪。与姿态律的"限速 + 减速曲线"同一个思路
 * （control/attitude.ts）：能刹得住这个前提由剖面显式保证，不会冲过头。
 *
 * 刹车能力两段都按低档段算：若高档段按自己的大权能规划，箭体会带着二十多 m/s 的横速
 * 进入低档段，那时只剩约 2 m/s² 刹不住（实测冲过偏置点 100 m）。高档段的大权能只用来
 * 更快地把横速压到这条剖面上。
 *
 * 曾经用 ZEM/ZEV 的横向分解 `−6r/t² − 4v/t`：那是固定末端时间的能量最优解，把修正压到
 * 最后几秒——入口 538 m、横速 76 m/s 时它开头只要 −1.9 m/s²、末尾要 17 m/s²，远超
 * 低档段的能力，实测冲过目标一百多米。
 */
function lateralCommand(error: Vec3, velocity: Vec3, brakeAccel: number, lowStage: boolean, positionGain = LATERAL_POSITION_GAIN, velocityGain?: number): Vec3 {
  const distance = V.length(error)
  const speed = Math.min(
    LATERAL_SPEED_MAX,
    Math.sqrt(2 * LATERAL_BRAKE_MARGIN * brakeAccel * distance),
    positionGain * distance,
  )
  const desired = distance > 1e-6 ? V.scale(error, -speed / distance) : V.zero()
  const gain = velocityGain ?? (lowStage ? LATERAL_VELOCITY_GAIN_LOW : LATERAL_VELOCITY_GAIN_HIGH)
  return V.scale(V.sub(desired, velocity), gain)
}

const ROLL_ALIGNMENT_TIME_S = 8
const NOSE = V.create(1)
const BELLY = V.create(0, 0, 1)
const NORTH = V.create(0, 1)

interface CatchBurnSnapshot {
  lowStage: boolean
  coasting: boolean
  avoidSide: number
  rollAlignment?: { start: number; sign: number; offset: number }
}

export interface CatchBurnGuidance {
  exportSnapshot(): CatchBurnSnapshot
  restoreSnapshot(snap: CatchBurnSnapshot): void
  compute(state: VehicleState, derived: DerivedState, flip?: { up: Vec3; qEnd: Quat }): GuidanceCommand
}

export interface CatchBurnOptions {
  allowLowStage?: (state: VehicleState, derived: DerivedState) => boolean
  finalDecel?: number
  lowMaxTilt?: number
  lateralPositionGain?: number
  lateralVelocityGain?: number
  /** 单台可悬停的飞船：横向未收敛时保留捕获面上方的下降余量。 */
  lateralCapture?: boolean
}

export function createCatchBurnGuidance(ctx: GuidanceContext, options: CatchBurnOptions = {}): CatchBurnGuidance {
  const spec = vehicleSpec(ctx.config.vehicle)
  const lowCount = spec.engineUsage.landingLow
  const highCount = spec.engineUsage.landingHigh
  const switchSpeed = ctx.config.catchSwitchSpeed
  const finalDecel = options.finalDecel ?? CATCH_FINAL_DECEL
  const lowMaxTilt = options.lowMaxTilt ?? LOW_STAGE_MAX_TILT
  const switchHeight = (switchSpeed ** 2 - CATCH_ARRIVAL_SPEED ** 2) / (2 * finalDecel)
  const divertAim = catchDivertPoint(ctx.config.catchDivertOffset)
  /** 切到低档后不再回高档：两档来回翻转会让推力阶跃 4 倍 */
  let lowStage = false
  /** 低档段熄火滑行中（见 COAST_ENTER_CLEARANCE） */
  let coasting = false
  /** 单台捕获避塔选侧锁存（±1），单次避让期间保持同侧避免跨越中线跳变 */
  let avoidSide = 0
  let rollAlignment: CatchBurnSnapshot['rollAlignment']
  const towerCenterY = TOWER.faceToAxis + TOWER.width / 2

  /**
   * 不等降到切换速度就提前切低档的判据：高档节流下限的减速度已经比剖面要的大（再用
   * 高档只会提前刹到切换速度、把低档段推到过高的地方），且低档满推打折后足以把剩下的
   * 速度刹到捕获面。与猎鹰 9 号"默认低档、不够才升档"同一个思路。
   */
  function lowStageCanTakeOver(h: number, descent: number, mass: number, perEngineThrust: number, g: number): boolean {
    if (h <= switchHeight) return false
    const highFloorDecel = (highCount * perEngineThrust * ctx.config.throttleMin) / mass - g
    const profileDecel = (descent ** 2 - switchSpeed ** 2) / (2 * (h - switchHeight))
    if (highFloorDecel <= profileDecel) return false
    const lowMaxDecel = (lowCount * perEngineThrust) / mass - g
    const required = (descent ** 2 - CATCH_ARRIVAL_SPEED ** 2) / (2 * h)
    return required <= LOW_STAGE_TAKEOVER_FRACTION * lowMaxDecel
  }

  function computeBurn(state: VehicleState, derived: DerivedState): GuidanceCommand {
    const h = derived.terminalHeight
    const r = derived.enuPosition
    const v = derived.enuVelocity
    const descent = -derived.verticalSpeed
    const mass = derived.mass
    const g = ctx.env.gravityMagnitude(Math.max(derived.altitude, 0))
    const saturated: string[] = []

    const pressure = ctx.env.atmosphere(Math.max(derived.altitude, 0)).pressure
    const perEngineThrust = engineThrust(spec, pressure, ctx.config.thrustScale)
    const lateralSettled =
      Math.hypot(r.x - divertAim.x, r.y - divertAim.y) <= TAKEOVER_MAX_LATERAL_ERROR &&
      Math.hypot(v.x, v.y) <= TAKEOVER_MAX_LATERAL_SPEED
    if (
      !lowStage &&
      (options.allowLowStage?.(state, derived) ?? true) &&
      (descent <= switchSpeed || (lateralSettled && lowStageCanTakeOver(h, descent, mass, perEngineThrust, g)))
    ) {
      lowStage = true
    }
    const engineCount = lowStage ? lowCount : highCount
    const maxAccel = (engineCount * perEngineThrust) / mass

    // ---- 竖直：要的向上加速度 ----
    let accelUp: number
    let profileNote: readonly [zh: string, en: string]
    if (lowStage) {
      // 参考减速度不能低于节流下限本身给出的减速度：轻箭体烧到末段时 3 台节流下限推重比
      // 升到 1.3 以上，按固定 3 m/s² 的剖面会被最低推力刹停在捕获面上方
      const floorDecel = maxAccel * ctx.config.throttleMin - g
      const decelRef = Math.max(finalDecel, floorDecel + FLOOR_DECEL_MARGIN)
      let vRef = Math.sqrt(CATCH_ARRIVAL_SPEED ** 2 + 2 * decelRef * Math.max(h, 0))
      if (options.lateralCapture) {
        // 用实测趋近速率预报到达时的横向余差，允许收敛与下降同时完成。
        const distance = Math.hypot(r.x, r.y), speed = Math.hypot(v.x, v.y)
        const rate = Math.min(options.lateralPositionGain ?? LATERAL_POSITION_GAIN,
          Math.max(0, -(r.x * v.x + r.y * v.y) / Math.max(distance ** 2, 1e-6)))
        const arrivalTime = (vRef - CATCH_ARRIVAL_SPEED) / decelRef
        const remaining = Math.exp(-rate * arrivalTime)
        if (distance * remaining > 1 || speed * remaining > .3) {
          // 贴近捕获中心且横速极小时不再把参考下降率压到 0，避免轻干重单台下限推力被顶起反弹；
          // 尚在塔外（distance > 10m）且高度已低于夹臂净空时允许爬升回净空以上（同时提供充足竖直推力与侧向倾角权能），避免低空扫臂/撞塔。
          const holdFloor = distance < 2.5 && speed < 1 ? CATCH_ARRIVAL_SPEED : distance > 10 ? -4 : 0
          vRef = Math.min(vRef, Math.max(holdFloor, (h - ((spec.catchPinHeight ?? 0) + spec.diameter / 2)) * .3))
        }
      }
      // 节流下限也会把箭体刹停在捕获面上方远处时熄火滑行，下降率追上参考剖面再点火。
      // 推重比大于 1 时"一直开着最低推力"不是安全动作：箭体停住后只会被顶着往上爬到
      // 烧干（实测干重 220 t 时 13 台在 1.2 km 就把竖速刹到切换速度，3 台从那里起步）
      const floorStop = floorDecel > 0 ? descent ** 2 / (2 * floorDecel) : Number.POSITIVE_INFINITY
      if (!coasting && floorStop < h - COAST_ENTER_CLEARANCE) coasting = true
      else if (coasting && descent >= vRef) coasting = false
      if (coasting) {
        const altitude = (h - floorStop).toFixed(0)
        const reference = vRef.toFixed(1)
        return coastCommand(
          state,
          derived,
          [
            `低档熄火滑行：节流下限会在捕获面上方 ${altitude} m 停住，等下降率追上参考 ${reference} m/s`,
            `Low-thrust coast: minimum throttle would stop descent ${altitude} m above the catch plane. Waiting for descent rate to reach ${reference} m/s`,
          ],
        )
      }
      accelUp = g + decelRef + VERTICAL_RATE_GAIN * (descent - vRef)
      const rate = descent.toFixed(1)
      const reference = vRef.toFixed(1)
      profileNote = [`低档 ${lowCount} 台缓降，下降率 ${rate} / 参考 ${reference} m/s`,
        `Low-thrust descent on ${lowCount} engines, descent rate ${rate} / reference ${reference} m/s`]
    } else {
      const room = h - switchHeight
      const decel = room > 1 ? (descent ** 2 - switchSpeed ** 2) / (2 * room) : Number.POSITIVE_INFINITY
      accelUp = g + Math.max(decel, 0)
      profileNote = [`高档 ${highCount} 台减速，${room.toFixed(0)} m 内降到 ${switchSpeed} m/s`,
        `High-thrust braking on ${highCount} engines, slowing to ${switchSpeed} m/s over ${room.toFixed(0)} m`]
    }

    // 剩余时间按两段剖面算：高档段匀减速到切换速度，低档段以参考减速度降到到达速度。
    // 不能用"匀减速到零"的 2h/v：低档段又慢又长，那样会把剩余时间低估好几倍
    const lowStageTime = (Math.min(descent, switchSpeed) - CATCH_ARRIVAL_SPEED) / finalDecel
    const highStageTime =
      !lowStage && descent > switchSpeed ? (2 * Math.max(h - switchHeight, 0)) / (descent + switchSpeed) : 0
    const timeToPlane = Math.max(lowStageTime, 0) + highStageTime
    const divertWeight = clamp((timeToPlane - DIVERT_TIME) / DIVERT_BLEND_TIME, 0, 1)
    let target = V.scale(divertAim, divertWeight)
    // 单台捕获飞船在塔高及大倾角俯冲扫掠区（h < 220m）若 2.5s 弹道外推或直飞连线逼近塔身中心：
    // 若箭体在塔北侧横穿且到达 x=0 前来不及压到塔南侧，则优先向北外推至 y=towerCenterY+32（箭顶背离塔墙）越过塔顶再绕回；
    // 否则远距斜向来流压向塔南外侧 (0, -35)，近距正北来流按预测侧向 bx 锁存外缘 (avoidSide*44, -25) 避让。
    let avoidingTower = false
    if (options.lateralCapture && lowStage && h < 220) {
      const bx = r.x + v.x * 2.5, by = r.y + v.y * 2.5
      const ballisticThreat = by > 6 && Math.hypot(bx, by - towerCenterY) < 34
      const dx = target.x - r.x, dy = target.y - r.y, len2 = dx * dx + dy * dy
      const s = len2 > 1e-6 ? clamp((-r.x * dx + (towerCenterY - r.y) * dy) / len2, 0, 1) : 0
      const pathThreat = r.y > 10 && Math.hypot(r.x + s * dx, r.y + s * dy - towerCenterY) < 30
      if (ballisticThreat || pathThreat) {
        avoidingTower = true
        const threatY = Math.max(r.y, by)
        const avoidWeight = clamp((threatY - 6) / 14, 0, 1)
        const tPassX = r.x * v.x < 0 && Math.abs(v.x) > 5 ? -r.x / v.x : Infinity
        const northClearanceBypass = r.y > towerCenterY && tPassX < 3.5 && r.y - 2.5 * tPassX * tPassX > 8
        const waypoint = northClearanceBypass
          ? V.create(Math.sign(v.x) * 48, towerCenterY + 32, 0)
          : Math.abs(r.x) > 45
            ? V.create(0, -35, 0)
            : (() => {
                if (avoidSide === 0) avoidSide = Math.abs(bx) > 1 ? Math.sign(bx) : (Math.abs(r.x) > 1 ? Math.sign(r.x) : 1)
                return V.create(avoidSide * 44, -25, 0)
              })()
        target = V.add(V.scale(target, 1 - avoidWeight), V.scale(waypoint, avoidWeight))
      } else {
        avoidSide = 0
      }
    } else {
      avoidSide = 0
    }

    // 竖直优先：先把竖直分量钳进 [节流下限, 满推]，横向只拿倾角锥与剩余推力里的那一份。
    // 单台捕获飞船在高空或避塔且竖直刹车余量充足时，保留 15° 最小侧向推力锥，避免满推吃光横向权能。
    const minAccel = maxAccel * ctx.config.throttleMin
    const canReserveLateral = descent <= 0 || (h > 1 && (descent ** 2) / (2 * h) < maxAccel * Math.cos(15 * DEG) - g)
    const lateralReserveCap = options.lateralCapture && lowStage && canReserveLateral &&
      ((h > 100 && Math.hypot(r.x + v.x * 2, r.y + v.y * 2) > 15) || (avoidingTower && descent < 4))
      ? maxAccel * Math.cos(15 * DEG)
      : maxAccel
    const vertical = clamp(accelUp, minAccel, lateralReserveCap)
    if (accelUp > maxAccel) saturated.push('throttle_max')
    const maxTilt = lowStage ? lowMaxTilt : HIGH_STAGE_MAX_TILT
    const lateralCap = Math.min(vertical * Math.tan(maxTilt), Math.sqrt(Math.max(0, maxAccel ** 2 - vertical ** 2)))
    const lowStageBrake = Math.tan(lowMaxTilt) * (g + finalDecel)
    // 补偿真实姿态翻转与TVC作动的侧向制动延迟；旧助推器保持原位置误差。
    const lookahead = options.lateralCapture ? 2 : 0
    let lateral = lateralCommand(V.create(r.x - target.x + v.x * lookahead, r.y - target.y + v.y * lookahead, 0), V.create(v.x, v.y, 0), lowStageBrake, lowStage, options.lateralPositionGain, options.lateralVelocityGain)
    if (lowStage && timeToPlane < UPRIGHT_TIME &&
      (!options.lateralCapture || (h < 5 && Math.hypot(r.x, r.y) < 1 && Math.hypot(v.x, v.y) < .3))) lateral = V.zero()
    if (V.length(lateral) > lateralCap) saturated.push('lateral_authority')
    lateral = V.clampMagnitude(lateral, lateralCap)

    const aCmd = V.create(lateral.x, lateral.y, vertical)
    const throttle = clamp(V.length(aCmd) / maxAccel, ctx.config.throttleMin, 1)
    const qCmd = attitudeFromEnuThrustDirection(V.normalize(aCmd), ctx.targetSite, state.t, ctx.frames)

    const miss = Math.hypot(r.x, r.y)
    return {
      phase: state.phase,
      aCmd,
      qCmd,
      engineCount,
      throttle,
      debug: {
        projection: { kind: 'capture', offset: { x: r.x + v.x * timeToPlane, y: r.y + v.y * timeToPlane } },
        tGo: timeToPlane,
        zem: miss,
        zev: Math.hypot(v.x, v.y),
        ignitionMargin: Number.NaN,
        ignitionAltitude: Number.NaN,
        impactPointError: miss,
        saturated,
        iterations: 0,
        reason: `${profileNote[0]}，距捕获面 ${h.toFixed(0)} m，横向偏差 ${miss.toFixed(1)} m，节流 ${(throttle * 100).toFixed(0)}%${
          saturated.length > 0 ? `（${saturated.join('/')}）` : ''
        }`,
        reasonEn: `${profileNote[1]}, ${h.toFixed(0)} m to catch plane, lateral error ${miss.toFixed(1)} m, throttle ${(throttle * 100).toFixed(0)}%${
          saturated.length > 0 ? ` (${saturated.join('/')})` : ''
        }`,
      },
    }
  }

  /** 熄火滑行：发动机关、箭体扶正竖直 */
  function coastCommand(state: VehicleState, derived: DerivedState, [reason, reasonEn]: readonly [string, string]): GuidanceCommand {
    const miss = Math.hypot(derived.enuPosition.x, derived.enuPosition.y)
    return {
      phase: state.phase,
      aCmd: V.zero(),
      qCmd: attitudeFromEnuThrustDirection(V.create(0, 0, 1), ctx.targetSite, state.t, ctx.frames),
      engineCount: 0,
      throttle: 0,
      debug: {
        tGo: Number.NaN,
        zem: miss,
        zev: Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y),
        ignitionMargin: Number.NaN,
        ignitionAltitude: Number.NaN,
        impactPointError: miss,
        saturated: ['engine_cutoff'],
        iterations: 0,
        reason, reasonEn,
      },
    }
  }

  function compute(state: VehicleState, derived: DerivedState, flip?: { up: Vec3; qEnd: Quat }): GuidanceCommand {
    const cmd = computeBurn(state, derived)
    const nose = Q.rotate(cmd.qCmd, NOSE)
    if (flip && (state.phase === 'LANDING_FLIP' || (!rollAlignment &&
      (Math.hypot(derived.enuPosition.x, derived.enuPosition.y) > 25 ||
        Math.hypot(derived.enuVelocity.x, derived.enuVelocity.y) > 8)))) {
      // 飞船绕塔期间沿用翻转终姿态，优先把横向位置与速度收进末段走廊。
      return { ...cmd, qCmd: Q.multiply(Q.fromVectors(flip.up, nose), flip.qEnd) }
    }
    if (state.phase !== 'LANDING_BURN') return cmd

    const north = ctx.frames.enuVectorToEci(NORTH, ctx.targetSite, state.t)
    const targetBelly = V.normalize(V.rejectFrom(north, nose))
    const rollFromNorth = (belly: Vec3) => Math.atan2(V.dot(nose, V.cross(targetBelly, belly)), V.dot(targetBelly, belly))
    if (!rollAlignment) {
      // 将当前腹向平行运输到指令箭轴，只选择一次最近的导轨朝向。
      const turn = Q.fromVectors(Q.rotate(state.q, NOSE), nose)
      const angle = rollFromNorth(Q.rotate(turn, Q.rotate(state.q, BELLY)))
      const sign = Math.abs(angle) <= Math.PI / 2 ? 1 : -1
      rollAlignment = { start: state.t, sign, offset: sign === 1 ? angle : angle - Math.sign(angle) * Math.PI }
    }
    const { start, sign, offset } = rollAlignment
    const remaining = 1 - smoothstep(0, ROLL_ALIGNMENT_TIME_S, state.t - start)
    const roll = (sign === 1 ? 0 : Math.PI) + offset * remaining - rollFromNorth(Q.rotate(cmd.qCmd, BELLY))
    return { ...cmd, qCmd: Q.multiply(Q.fromAxisAngle(nose, roll), cmd.qCmd) }
  }

  const exportSnapshot = () => ({ lowStage, coasting, avoidSide, rollAlignment })
  return {
    compute,
    exportSnapshot,
    restoreSnapshot(snap: CatchBurnSnapshot) {
      ;({ lowStage, coasting, avoidSide, rollAlignment } = snap)
    },
  }
}
