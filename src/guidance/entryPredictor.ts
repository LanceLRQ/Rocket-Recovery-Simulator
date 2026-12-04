/** ECI 三自由度再入与剩余下落航程预测；系数由同源规范对称配平按需采样缓存。 */
import type { VehicleState, Vec3 } from '@/types'
import type { GuidanceContext } from './predictor'
import { V, DEG, clamp } from '@/core/math'
import { EARTH } from '@/core/constants'
import { starshipAeroForceBody, starshipSymmetricTrimInto } from '@/vehicle/aeroModel'
import { vehicleSpec } from '@/vehicle/spec'
import { catchDivertPoint } from './catchLanding'
import { entryAngleOfAttack } from './entryGuidance'

/** 仿真时间反复累加 5 ms 会略小于整秒，避免到期预测被推迟一个外环周期。 */
export const PREDICTION_TIME_EPSILON = 1e-8

/** 再入倾侧指令上限与变化速率：预测与闭环执行严格共享。 */
export const ENTRY_BANK_MAX = 135 * DEG
export const ENTRY_BANK_RATE = .8 * DEG
export const ENTRY_AOA_OFFSET_MIN = -10 * DEG
export const ENTRY_AOA_RATE = .3 * DEG

export const entryCorridor = (speed: number) => 500 + 12000 * clamp((speed - 900) / 6500, 0, 1)
export const reverseEntryBank = (sign: number, cross: number, speed: number, sinceReversal = Infinity) =>
  sinceReversal >= 30 && cross * sign > entryCorridor(speed) ? -sign : sign

const ALPHA_MIN = 45 * DEG
const ALPHA_STEP = 2.5 * DEG
const ALPHA_COUNT = 25 // 45°..105°
const MACH_MIN = 2
const MACH_STEP = .75
const MACH_COUNT = 5 // 2, 2.75, 3.5, 4.25, 5；starshipAero 在 Mach<=2 与 Mach>=5 均恒定。
const ATM_STEP = 1000
const ATM_COUNT = 131 // 0..130 km；单次飞行内按需采样 ctx.env.atmosphere 并做对数密度插值。

/** 一个制导实例内按质心和载具复用气动/配平/大气懒表（构造时预分配首份，质心变更时分配新表以免污染已有预测器）。 */
export function createEntryAeroCache() {
  let offset = NaN, vehicle: GuidanceContext['config']['vehicle'] | undefined
  let grids = {
    aero: new Float64Array(ALPHA_COUNT * MACH_COUNT * 2).fill(NaN),
    trim: new Float64Array(ALPHA_COUNT * MACH_COUNT * 2).fill(NaN),
    atm: new Float64Array(ATM_COUNT * 3).fill(NaN),
  }
  return (id: GuidanceContext['config']['vehicle'], comOffset: number) => {
    if (offset !== comOffset || vehicle !== id) {
      if (!Number.isNaN(offset)) {
        grids = {
          aero: new Float64Array(ALPHA_COUNT * MACH_COUNT * 2).fill(NaN),
          trim: new Float64Array(ALPHA_COUNT * MACH_COUNT * 2).fill(NaN),
          atm: new Float64Array(ATM_COUNT * 3).fill(NaN),
        }
      }
      offset = comOffset; vehicle = id
    }
    return grids
  }
}
export type EntryAeroCache = ReturnType<typeof createEntryAeroCache>

export function createEntryPredictor(ctx: GuidanceContext, comOffset: number, sharedCache = createEntryAeroCache()) {
  const frames = ctx.frames
  if (!frames.altitudeOf || !frames.siteEciPosition || !frames.airRelativeVelocity || !frames.gravityAcceleration || !frames.localUp)
    throw new Error('再入预测需要精确 ECI 环境能力')
  const altitudeOf = frames.altitudeOf, sitePosition = frames.siteEciPosition
  const airVelocity = frames.airRelativeVelocity, gravity = frames.gravityAcceleration, localUp = frames.localUp
  const spec = vehicleSpec(ctx.config.vehicle)
  // 无动力再入与腹降期间主推进剂与质心恒定，按 (alpha, mach) 节点懒算并复用规范对称配平气动力。
  const { aero: aeroGrid, trim: trimGrid, atm: atmGrid } = sharedCache(ctx.config.vehicle, comOffset)
  const force = V.zero(), angles: [number, number, number, number] = [0, 0, 0, 0]
  let entryAlphaOffset = 0
  let targetBellyAlpha = Math.PI / 2
  const aero = { alpha: NaN, mach: NaN, drag: 0, lift: 0 }
  const atm = { density: 0, speedOfSound: 0 }

  function atmNode(k: number) {
    const slot = k * 3
    if (Number.isNaN(atmGrid[slot])) {
      const a = ctx.env.atmosphere(k * ATM_STEP)
      atmGrid[slot] = a.density
      atmGrid[slot + 1] = a.density > 0 ? Math.log(a.density) : NaN
      atmGrid[slot + 2] = a.speedOfSound
    }
    return slot
  }

  function sampleAtmosphere(altitude: number) {
    if (altitude < 0 || altitude >= (ATM_COUNT - 1) * ATM_STEP) {
      const a = ctx.env.atmosphere(altitude)
      atm.density = a.density; atm.speedOfSound = a.speedOfSound
      return
    }
    const idx = altitude / ATM_STEP, k = idx | 0, f = idx - k
    const s0 = atmNode(k)
    const rho0 = atmGrid[s0]!, sos0 = atmGrid[s0 + 2]!
    if (f < 1e-9) { atm.density = rho0; atm.speedOfSound = sos0; return }
    const s1 = atmNode(k + 1)
    const rho1 = atmGrid[s1]!, ln0 = atmGrid[s0 + 1]!, ln1 = atmGrid[s1 + 1]!
    if (!Number.isNaN(ln0) && !Number.isNaN(ln1)) {
      const x = f * (ln1 - ln0)
      // 标准大气 1 km 步长下 |x| <= 0.17，五阶泰勒逼近 exp(x) 相对误差 < 1e-6；异常陡峭的注入大气退回精确 Math.exp。
      atm.density = Math.abs(x) <= .5
        ? rho0 * (1 + x * (1 + x * (.5 + x * (1 / 6 + x * (1 / 24 + x / 120)))))
        : rho0 * Math.exp(x)
    } else {
      atm.density = rho0 + (rho1 - rho0) * f
    }
    atm.speedOfSound = sos0 + (atmGrid[s1 + 2]! - sos0) * f
  }

  function neighborTrimSlot(ai: number, mi: number) {
    if (ai > 0) { const s = ((ai - 1) * MACH_COUNT + mi) * 2; if (!Number.isNaN(trimGrid[s])) return s }
    if (ai + 1 < ALPHA_COUNT) { const s = ((ai + 1) * MACH_COUNT + mi) * 2; if (!Number.isNaN(trimGrid[s])) return s }
    if (mi > 0) { const s = (ai * MACH_COUNT + (mi - 1)) * 2; if (!Number.isNaN(trimGrid[s])) return s }
    if (mi + 1 < MACH_COUNT) { const s = (ai * MACH_COUNT + (mi + 1)) * 2; if (!Number.isNaN(trimGrid[s])) return s }
    return -1
  }

  function gridNode(ai: number, mi: number) {
    const slot = (ai * MACH_COUNT + mi) * 2
    if (Number.isNaN(aeroGrid[slot])) {
      const alpha = ALPHA_MIN + ai * ALPHA_STEP, mach = MACH_MIN + mi * MACH_STEP
      const seed = neighborTrimSlot(ai, mi)
      if (seed >= 0) starshipSymmetricTrimInto(spec, alpha, mach, comOffset, angles, trimGrid[seed], trimGrid[seed + 1])
      else starshipSymmetricTrimInto(spec, alpha, mach, comOffset, angles)
      trimGrid[slot] = angles[0]; trimGrid[slot + 1] = angles[2]
      const x = alpha === Math.PI / 2 ? 0 : Math.cos(alpha), z = Math.sin(alpha)
      starshipAeroForceBody(spec, x, 0, z, mach, 1, comOffset, angles, force)
      aeroGrid[slot] = -(force.x * x + force.z * z)
      aeroGrid[slot + 1] = force.x * z - force.z * x
    }
    return slot
  }

  function interpAlpha(ai: number, af: number, mi: number) {
    const n = gridNode(ai, mi)
    aero.drag = aeroGrid[n]!; aero.lift = aeroGrid[n + 1]!
    if (af >= 1e-9) {
      const m = gridNode(ai + 1, mi)
      aero.drag += (aeroGrid[m]! - aero.drag) * af
      aero.lift += (aeroGrid[m + 1]! - aero.lift) * af
    }
  }

  function sampleAero(alpha: number, mach: number) {
    mach = clamp(mach, MACH_MIN, 5)
    if (alpha === aero.alpha && mach === aero.mach) return
    aero.alpha = alpha; aero.mach = mach
    const ax = clamp((alpha - ALPHA_MIN) / ALPHA_STEP, 0, ALPHA_COUNT - 1.000001)
    const ai = Math.floor(ax), af = ax - ai
    if (mach <= MACH_MIN || mach >= 5) return interpAlpha(ai, af, mach <= MACH_MIN ? 0 : MACH_COUNT - 1)
    const mx = clamp((mach - MACH_MIN) / MACH_STEP, 0, MACH_COUNT - 1.000001)
    const mi = Math.floor(mx), mf = mx - mi
    interpAlpha(ai, af, mi)
    if (mf >= 1e-9) {
      const d0 = aero.drag, l0 = aero.lift
      interpAlpha(ai, af, mi + 1)
      aero.drag = d0 + (aero.drag - d0) * mf; aero.lift = l0 + (aero.lift - l0) * mf
    }
  }

  function refresh(_machNow: number, _actual: [number, number, number, number], alphaOffset = 0, bellyAlpha = Math.PI / 2) {
    entryAlphaOffset = alphaOffset
    targetBellyAlpha = bellyAlpha
  }

  // 坐标系回调同步消费输入；此临时存储不出现在返回给调用方的轨迹中。
  const r = V.zero(), v = V.zero(), acceleration = V.zero(), liftUp = V.zero()
  const sample = { altitude: 0, mach: 0, radius: 0 }
  function evaluate(rx: number, ry: number, rz: number, vx: number, vy: number, vz: number,
    t: number, mass: number, bank: number, belly: boolean, nose: Vec3 | undefined, alphaOrOffset: number, rSurfMid = NaN) {
    r.x = rx; r.y = ry; r.z = rz; v.x = vx; v.y = vy; v.z = vz
    const radius = Math.sqrt(rx * rx + ry * ry + rz * rz)
    sample.radius = radius
    const altitude = Number.isNaN(rSurfMid) ? altitudeOf(r) : radius - rSurfMid
    sample.altitude = altitude
    sampleAtmosphere(altitude)
    const windEnu = ctx.env.wind(altitude)
    const wind = windEnu.x === 0 && windEnu.y === 0 && windEnu.z === 0 ? windEnu :
      frames.enuVectorToEci(windEnu, { name: '预测当地', latitude: Math.asin(localUp(r).z) / DEG,
        longitude: (Math.atan2(ry, rx) - EARTH.rotationRate * t) / DEG, elevation: altitude }, t)
    const air = airVelocity(r, v, wind), g = gravity(r, ctx.config.j2Enabled)
    const speed = Math.sqrt(air.x * air.x + air.y * air.y + air.z * air.z)
    if (speed < 1e-9) {
      sample.mach = 0
      acceleration.x = g.x; acceleration.y = g.y; acceleration.z = g.z
      if (nose) { liftUp.x = nose.x; liftUp.y = nose.y; liftUp.z = nose.z }
      else { liftUp.x = 0; liftUp.y = 0; liftUp.z = 0 }
      return
    }
    const inverseSpeed = 1 / speed, dx = air.x * inverseSpeed, dy = air.y * inverseSpeed, dz = air.z * inverseSpeed
    const mach = speed / atm.speedOfSound
    sample.mach = mach
    sampleAero(belly ? alphaOrOffset : clamp(entryAngleOfAttack(mach) + alphaOrOffset, ALPHA_MIN, 80 * DEG), mach)
    const nx = nose ? nose.x : radius < 1e-12 ? 0 : rx / radius
    const ny = nose ? nose.y : radius < 1e-12 ? 0 : ry / radius
    const nz = nose ? nose.z : radius < 1e-12 ? 0 : rz / radius
    const projection = (nx * dx + ny * dy + nz * dz) / (dx * dx + dy * dy + dz * dz)
    const lx = nx - dx * projection, ly = ny - dy * projection, lz = nz - dz * projection
    const length = Math.sqrt(lx * lx + ly * ly + lz * lz)
    const ux = length < 1e-12 ? 0 : lx / length, uy = length < 1e-12 ? 0 : ly / length, uz = length < 1e-12 ? 0 : lz / length
    if (nose) { liftUp.x = ux; liftUp.y = uy; liftUp.z = uz }
    const qMass = .5 * atm.density * speed * speed / mass
    const dragAccel = -aero.drag * qMass, liftAccel = aero.lift * qMass
    let bx = ux, by = uy, bz = uz
    if (bank !== 0) {
      const c = Math.cos(bank), s = Math.sin(bank)
      bx = ux * c + (dy * uz - dz * uy) * s
      by = uy * c + (dz * ux - dx * uz) * s
      bz = uz * c + (dx * uy - dy * ux) * s
    }
    acceleration.x = g.x + (dx * dragAccel + bx * liftAccel)
    acceleration.y = g.y + (dy * dragAccel + by * liftAccel)
    acceleration.z = g.z + (dz * dragAccel + bz * liftAccel)
  }

  function predict(
    state: VehicleState, mass: number, bank: number, initialBank = bank, toFlip = true,
    belly?: { nose: Vec3; bank: number; initialBank?: number; initialAlpha?: number; slew?: number },
    flipAltitude = 1000, aoaOffset = entryAlphaOffset, initialAoaOffset = aoaOffset,
  ) {
    let { x: rx, y: ry, z: rz } = state.r, { x: vx, y: vy, z: vz } = state.v
    let t = state.t, steps = 0, appliedBank = initialBank, appliedAoa = initialAoaOffset
    let handoff = { r: state.r, v: state.v, t }, handoffMach = 3
    const dt = 2
    // 两段都用同一个中点积分器。交接保留姿态控制量，事件位置和速度在相邻整步间插值。
    for (let phase = belly ? 1 : 0; phase < (toFlip ? 2 : 1); phase++) {
      const inBelly = phase === 1
      if (inBelly && altitudeOf(handoff.r) <= flipAltitude) break
      const targetBank = inBelly ? belly?.bank ?? appliedBank : bank
      const targetAlpha = inBelly ? targetBellyAlpha : aoaOffset
      const bankRate = inBelly ? belly?.slew ?? DEG : ENTRY_BANK_RATE
      const alphaRate = inBelly ? bankRate : ENTRY_AOA_RATE
      let appliedAlpha = inBelly ? belly?.initialAlpha ?? (belly ? targetBellyAlpha :
        clamp(entryAngleOfAttack(handoffMach) + appliedAoa, ALPHA_MIN, 80 * DEG)) : appliedAoa
      if (inBelly) appliedBank = belly?.initialBank ?? targetBank
      let nose = inBelly ? belly?.nose : undefined
      let prx = rx, pry = ry, prz = rz, pvx = vx, pvy = vy, pvz = vz, pt = t
      let previousAltitude = 0, previousMach = Infinity, prevRSurf = NaN
      const limit = inBelly ? 1800 : 1200
      for (; steps < limit; steps++) {
        evaluate(rx, ry, rz, vx, vy, vz, t, mass, appliedBank, inBelly, nose, appliedAlpha)
        const { altitude, mach, radius } = sample
        if (inBelly ? altitude <= flipAltitude : mach <= 3 || altitude <= 30000) {
          handoffMach = mach
          if (t > pt) {
            const f = inBelly ? clamp((previousAltitude - flipAltitude) / (previousAltitude - altitude), 0, 1)
              : Math.min(mach <= 3 ? (previousMach - 3) / (previousMach - mach) : 1,
                altitude <= 30000 ? (previousAltitude - 30000) / (previousAltitude - altitude) : 1)
            rx = prx + (rx - prx) * f; ry = pry + (ry - pry) * f; rz = prz + (rz - prz) * f
            vx = pvx + (vx - pvx) * f; vy = pvy + (vy - pvy) * f; vz = pvz + (vz - pvz) * f
            t = pt + (t - pt) * f
            if (!inBelly) handoffMach = previousMach + (mach - previousMach) * f
          }
          break
        }
        const rSurf = radius - altitude
        // 亚轨道再入/腹降（速度 ≤ 8 km/s，Δlat ≤ 0.07°）下 1 s 中点按表面半径线性外推误差 < 2 cm，免去步内第二次 Bowring 反三角。
        const rSurfMid = Number.isNaN(prevRSurf) ? NaN : rSurf + .5 * (rSurf - prevRSurf)
        prevRSurf = rSurf
        prx = rx; pry = ry; prz = rz; pvx = vx; pvy = vy; pvz = vz; pt = t
        previousAltitude = altitude; previousMach = mach
        const half = dt * .5
        const mx = vx + acceleration.x * half, my = vy + acceleration.y * half, mz = vz + acceleration.z * half
        const midBank = appliedBank + clamp(targetBank - appliedBank, -bankRate * half, bankRate * half)
        const midAlpha = appliedAlpha + clamp(targetAlpha - appliedAlpha, -alphaRate * half, alphaRate * half)
        evaluate(rx + vx * half, ry + vy * half, rz + vz * half, mx, my, mz,
          t + half, mass, midBank, inBelly, nose ? liftUp : undefined, midAlpha, rSurfMid)
        if (nose) nose = liftUp
        appliedBank += clamp(targetBank - appliedBank, -bankRate * dt, bankRate * dt)
        appliedAlpha += clamp(targetAlpha - appliedAlpha, -alphaRate * dt, alphaRate * dt)
        rx += mx * dt; ry += my * dt; rz += mz * dt
        vx += acceleration.x * dt; vy += acceleration.y * dt; vz += acceleration.z * dt; t += dt
      }
      if (!inBelly) {
        handoff = { r: { x: rx, y: ry, z: rz }, v: { x: vx, y: vy, z: vz }, t }
        appliedAoa = appliedAlpha
      }
    }
    const r = { x: rx, y: ry, z: rz }, v = { x: vx, y: vy, z: vz }
    const target = V.add(sitePosition(ctx.targetSite, t), frames.enuVectorToEci(catchDivertPoint(ctx.config.catchDivertOffset), ctx.targetSite, t))
    const up = V.normalize(r), tangent = V.normalize(V.rejectFrom(V.sub(handoff.v, V.cross({ x: 0, y: 0, z: EARTH.rotationRate }, handoff.r)), up))
    const error = V.rejectFrom(V.sub(target, r), up)
    return { r, v, t, handoff, steps, errorVector: error, along: V.dot(error, tangent), cross: V.dot(error, V.cross(tangent, up)), error: V.length(error) }
  }
  const exportSnapshot = () => ({ comOffset, entryAlphaOffset, targetBellyAlpha })
  return {
    predict, refresh,
    exportSnapshot,
    restoreSnapshot(snap: ReturnType<typeof exportSnapshot>) {
      entryAlphaOffset = snap.entryAlphaOffset
      targetBellyAlpha = snap.targetBellyAlpha
    },
  }
}
