import {
  HO3_INITIAL_STATES, HO3_SAMPLING_SITE,
  type AsteroidBodyState, type AsteroidGuidanceCommand, type AsteroidPhase,
  type AsteroidSimConfig, type ProbeDerivedState, type ProbeState,
} from '@/core/asteroid'
import { Q, V, clamp } from '@/core/math'
import type { Vec3 } from '@/types'
import { estimatedSiteBody, predictSiteKinematics, predictTumble } from './tumblingPredictor'

type Reason = readonly [string, string]

const reasons: Record<AsteroidPhase, Reason> = {
  HOVER_300M: ['保持 300 m 初始悬停，测量目标星姿态', 'Hold at the 300 m landmark and observe the asteroid'],
  DESCENT_100M: ['沿初始径向接近 100 m 悬停点', 'Descend along the initial radius to the 100 m hold'],
  HOVER_100M: ['在 100 m 处消除剩余相对速度', 'Null the remaining approach velocity at 100 m'],
  APPROACH_34M: ['向角动量北极上方 34 m 航路点进近', 'Approach the 34 m waypoint above the angular momentum pole'],
  HOVER_ALIGN: ['转入共转参考系，对准采样面法线上方 27 m 悬停点', 'Align with the co-rotating hold 27 m above the sampling site'],
  CO_ROTATING_DESCENT: ['补偿目标翻滚，沿采样面法向下降', 'Track the tumbling site and descend along its normal'],
  SAMPLING_CONTACT: ['施加 10 N 法向压紧力，保持采样头接触', 'Maintain sampler contact with 10 N of normal preload'],
  ASCENT_RECOVERY: ['沿面法向撤离至回收高度', 'Climb along the site normal to the recovery altitude'],
  ABORT_ASCENT: ['退出近表面作业，沿外向径向撤离', 'Abort proximity operations and retreat radially outward'],
  COMPLETE: ['任务结束', 'Mission complete'],
  FAILED: ['任务终止', 'Mission failed'],
}

export interface AsteroidGuidanceLeg {
  t: number
  r: Vec3
  v: Vec3
  abortReason: Reason | null
  navigation: { t: number; body: AsteroidBodyState; atEntry: AsteroidBodyState; errorPct: number } | null
  finalApproachAt: number | null
}

/** 本段入口和导航积分器均可连同仿真关键帧一起快照。 */
export function createGuidanceLeg(
  state: ProbeState, _derived: ProbeDerivedState, abortReason: Reason | null = null,
): AsteroidGuidanceLeg {
  return {
    t: state.t, r: { ...state.r }, v: { ...state.v }, navigation: null, finalApproachAt: null,
    abortReason,
  }
}

export function computeSamplingGuidance(
  state: ProbeState, d: ProbeDerivedState, config: AsteroidSimConfig, leg: AsteroidGuidanceLeg,
): AsteroidGuidanceCommand {
  if (!leg.navigation || leg.navigation.errorPct !== config.tumbleEstimateErrorPct) {
    const initial = config.profile === 'TW2_SAMPLING' ? HO3_INITIAL_STATES.sampling34m : HO3_INITIAL_STATES.rehearsal300m
    const atEntry = predictTumble({
      q: Q.normalize(initial.asteroidQ),
      omegaBody: V.scale(initial.asteroidOmegaBody, 1 + config.tumbleEstimateErrorPct / 100),
    }, leg.t)
    leg.navigation = { t: leg.t, body: atEntry, atEntry, errorPct: config.tumbleEstimateErrorPct }
  }
  const nav = leg.navigation
  nav.body = predictTumble(nav.body, state.t - nav.t)
  nav.t = state.t
  const frame = predictSiteKinematics(nav.body)
  const { omega, alpha } = frame
  let { qCmd, omegaCmdInertial, alphaCmdInertial } = frame
  const phase = state.phase
  const age = Math.max(0, state.t - leg.t)
  const site = estimatedSiteBody(config.siteLateralOffsetM)
  const normal = HO3_SAMPLING_SITE.normalBody
  let rRef = leg.r, vRef = V.zero(), aRef = V.zero()
  let centripetal = V.zero(), coriolis = V.zero(), euler = V.zero()
  let tGo = 0, holdDownForceN = 0

  if (phase === 'CO_ROTATING_DESCENT' || phase === 'SAMPLING_CONTACT' ||
    phase === 'ASCENT_RECOVERY' || phase === 'ABORT_ASCENT') {
    // HO3 网格上逐 2° 测绘的翼缘安全方位。采样段需跨过采样点旁的凸起；
    // 演练较早折返，允许保留较高受照。悬停仍保持完整追日，下降前 100 s 渐转。
    const roll = (config.profile === 'TW2_SAMPLING' ? 84 : -60) * Math.PI / 180
    const u = phase === 'CO_ROTATING_DESCENT' ? clamp(age / 100, 0, 1) : 1
    const angle = roll * u ** 3 * (10 - 15 * u + 6 * u ** 2)
    const rate = roll * 30 * u ** 2 * (1 - u) ** 2 / 100
    const accel = roll * 60 * u * (1 - u) * (1 - 2 * u) / 10000
    const axis = Q.rotate(nav.body.q, normal)
    qCmd = Q.multiply(qCmd, Q.fromAxisAngle(V.create(0, 0, 1), angle))
    alphaCmdInertial = V.add(alphaCmdInertial,
      V.add(V.scale(axis, accel), V.scale(V.cross(omegaCmdInertial, axis), rate)))
    omegaCmdInertial = V.add(omegaCmdInertial, V.scale(axis, rate))
  }

  if (phase === 'HOVER_300M' || phase === 'HOVER_100M') {
    tGo = Math.max(0, 40 - age)
  } else if (phase === 'DESCENT_100M' || phase === 'APPROACH_34M') {
    const end = phase === 'DESCENT_100M' ? V.scale(V.normalize(leg.r), 100) : V.create(0, 0, 34)
    const delta = V.sub(end, leg.r)
    const rate = phase === 'DESCENT_100M' ? 0.10 : 0.05
    const distance = V.length(delta)
    tGo = Math.max(0, distance / rate - age)
    const direction = V.normalize(delta)
    rRef = V.add(leg.r, V.scale(direction, Math.min(distance, age * rate)))
    vRef = tGo > 0 ? V.scale(direction, rate) : V.zero()
  } else if (phase === 'ABORT_ASCENT') {
    vRef = V.scale(V.normalize(leg.r), 0.29)
    rRef = V.add(leg.r, V.scale(vRef, age))
    tGo = Math.max(0, 45 - d.surfaceAltitudeM) / 0.29
  } else if (phase === 'HOVER_ALIGN' || phase === 'CO_ROTATING_DESCENT'
    || phase === 'SAMPLING_CONTACT' || phase === 'ASCENT_RECOVERY') {
    const start = Q.rotateInverse(nav.atEntry.q, leg.r)
    const height = V.dot(V.sub(start, site), normal)
    let p = start, v = V.zero(), a = V.zero()
    if (phase === 'HOVER_ALIGN' && config.profile === 'TW2_REHEARSAL_300M') {
      // 从角动量极区绕到采样面上方，插值半径和大圆转角，保留绕行时的地形间隙。
      const duration = 180
      const end = V.add(site, V.scale(normal, 27))
      const startRadius = V.length(start), radiusChange = V.length(end) - startRadius
      const arc = V.angleBetween(start, end)
      const axis = V.normalize(V.cross(start, end))
      const u = clamp(age / duration, 0, 1)
      const blend = u * u * (3 - 2 * u)
      const speed = 6 * u * (1 - u) / duration
      const accel = u < 1 ? (6 - 12 * u) / duration ** 2 : 0
      const direction = Q.rotate(Q.fromAxisAngle(axis, arc * blend), V.normalize(start))
      const tangent = V.cross(axis, direction)
      const radius = startRadius + blend * radiusChange
      p = V.scale(direction, radius)
      v = V.add(V.scale(direction, speed * radiusChange), V.scale(tangent, speed * arc * radius))
      a = V.add(V.scale(direction, accel * radiusChange - radius * (speed * arc) ** 2),
        V.scale(tangent, radius * arc * accel + 2 * radiusChange * arc * speed ** 2))
      tGo = Math.max(0, duration - age)
    } else if (phase === 'HOVER_ALIGN') {
      // 三次 Hermite 使实际入口位置和速度连续进入共转悬停。
      const u = clamp(age / 50, 0, 1)
      const delta = V.sub(V.add(site, V.scale(normal, 27)), start)
      const v0 = V.sub(Q.rotateInverse(nav.atEntry.q, leg.v), V.cross(nav.atEntry.omegaBody, start))
      p = V.add(start, V.add(V.scale(delta, u * u * (3 - 2 * u)), V.scale(v0, 50 * u * (1 - u) ** 2)))
      v = V.add(V.scale(delta, 6 * u * (1 - u) / 50), V.scale(v0, (1 - u) * (1 - 3 * u)))
      if (u < 1) a = V.add(V.scale(delta, (6 - 12 * u) / 2500), V.scale(v0, (6 * u - 4) / 50))
      tGo = Math.max(0, 50 - age)
    } else if (phase === 'CO_ROTATING_DESCENT') {
      if (config.profile === 'TW2_SAMPLING' && d.samplerClearanceM <= 0.9 && leg.finalApproachAt === null) {
        leg.finalApproachAt = age
      }
      const slowTime = leg.finalApproachAt === null ? 0 : age - leg.finalApproachAt
      const rate = leg.finalApproachAt === null ? 0.09 : 0.04
      p = V.add(site, V.scale(normal, height - 0.09 * (age - slowTime) - 0.04 * slowTime))
      v = V.scale(normal, -rate)
      tGo = Math.max(0, config.profile === 'TW2_SAMPLING'
        ? d.samplerClearanceM : d.surfaceAltitudeM - HO3_SAMPLING_SITE.rehearsalMinAltitudeM) / rate
    } else if (phase === 'SAMPLING_CONTACT') {
      holdDownForceN = 10
    } else {
      v = V.scale(normal, 0.29)
      p = V.add(start, V.scale(v, age))
      tGo = Math.max(0, (config.profile === 'TW2_SAMPLING' ? 45 : 120) - d.surfaceAltitudeM) / 0.29
    }
    rRef = Q.rotate(nav.body.q, p)
    const vRelative = Q.rotate(nav.body.q, v)
    vRef = V.add(vRelative, V.cross(omega, rRef))
    centripetal = V.cross(omega, V.cross(omega, rRef))
    coriolis = V.scale(V.cross(omega, vRelative), 2)
    euler = V.cross(alpha, rRef)
    aRef = V.add(Q.rotate(nav.body.q, a), V.add(centripetal, V.add(coriolis, euler)))
    aRef = V.sub(aRef, V.scale(Q.rotate(nav.body.q, normal), holdDownForceN / d.massKg))
  }

  const positionError = V.sub(rRef, state.r)
  const velocityError = V.sub(vRef, state.v)
  const environment = V.add(d.gravityAccelInertial, d.srpAccelInertial)
  const pd = V.add(V.scale(positionError, 0.035), V.scale(velocityError, 0.36))
  const reason = leg.abortReason ?? reasons[phase]
  return {
    aCmdInertial: V.sub(V.add(aRef, pd), environment),
    qCmd, omegaCmdInertial, alphaCmdInertial, holdDownForceN, abortTriggered: phase === 'ABORT_ASCENT',
    debug: {
      tGo, posErrorM: V.length(positionError), velErrorMs: V.length(velocityError),
      attitudeErrorDeg: Q.angle(Q.error(state.q, qCmd)) * 180 / Math.PI,
      ffCentripetalMs2: V.length(centripetal), ffCoriolisMs2: V.length(coriolis), ffEulerMs2: V.length(euler),
      ffGravitySrpMs2: V.length(environment), solarClearanceM: d.solarArrayMinClearanceM, saturated: [],
      reason: reason[0], reasonEn: reason[1],
    },
  }
}
