import { expect, it } from 'vitest'
import { DEG, Q, V } from '@/core/math'
import { quinticFlip, canSwitchToSingle, createFlipAltitudeSolver, createLandingFlip, solveFlipDuration } from './landingFlip'
import { bellyAttitude } from './bellyFlop'
import { computeAttitudeTorque } from '@/control/attitude'
import { createSimulation } from '@/sim/simulation'
import { createEnvironmentModel, createGuidanceFrames } from '@/physics'
import { EARTH, G0, STARBASE_SITES, TIMING } from '@/core/constants'
import { starshipCatchConfig, STARSHIP_SPEC } from '@/vehicle/starship'
import { createEngineState, updateEngine } from '@/vehicle/engine'
import type { GuidanceContext } from './predictor'

it('五次翻转以最短弧到当地竖直，起止角速度与角加速度为零、无额外滚转', () => {
  const q0 = Q.fromAxisAngle({ x: 1, y: 0, z: 0 }, .8), up = { x: 0, y: 0, z: 1 }
  const end = Q.multiply(Q.fromVectors(Q.rotate(q0, { x: 1, y: 0, z: 0 }), up), q0)
  for (const t of [0, 5]) {
    const p = quinticFlip(q0, up, t, 5)
    expect(Q.angle(Q.error(p.q, t ? end : q0))).toBeLessThan(1e-7)
    expect(V.length(p.omegaEci)).toBeCloseTo(0, 12)
    expect(V.length(p.alphaEci)).toBeCloseTo(0, 12)
  }
  const middle = quinticFlip(q0, up, 2.5, 5)
  expect(Q.angle(Q.error(middle.q, q0))).toBeCloseTo(Math.PI / 4)
  const dt = 1e-4, a = quinticFlip(q0, up, 2, 5), b = quinticFlip(q0, up, 2 + dt, 5)
  const delta = Q.multiply(b.q, Q.inverse(a.q))
  expect(Q.angle(delta) / dt).toBeCloseTo(V.length(a.omegaEci), 3)
  expect(V.length(V.sub(V.scale(V.sub(b.omegaEci, a.omegaEci), 1 / dt), a.alphaEci))).toBeLessThan(1e-4)
})
it('ECI角速度与角加速度前馈旋转到实际BODY，方向与跟踪误差一致', () => {
  const q = Q.fromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI / 2)
  const alpha = { x: .2, y: 0, z: 0 }, omega = { x: .3, y: 0, z: 0 }
  const out = computeAttitudeTorque({ qCurrent: q, qCmd: q, omega: Q.rotateInverse(q, omega),
    omegaCmdEci: omega, alphaCmdEci: alpha, phase: 'LANDING_FLIP', dynamicPressure: 0,
    gains: starshipCatchConfig().gains, maxAngularAccel: 1 })
  expect(out.angularAccelCmd.x).toBeCloseTo(0)
  expect(out.angularAccelCmd.y).toBeCloseTo(-.2)
})
it('只有翻转完成、姿态误差小于5°且下降速度低于切换值才能3→1', () => {
  expect(canSwitchToSingle(5, 5, 4 * DEG, -59, 60)).toBe(true)
  expect(canSwitchToSingle(5, 5, 0, 0, 60)).toBe(true)
  expect(canSwitchToSingle(4.99, 5, 0, -59, 60)).toBe(false)
  expect(canSwitchToSingle(5, 5, 5 * DEG, -59, 60)).toBe(false)
  expect(canSwitchToSingle(5, 5, 0, -60, 60)).toBe(false)
  expect(canSwitchToSingle(5, 5, 0, 1, 60)).toBe(false)
  expect(canSwitchToSingle(5, 5, 0, 54, 60)).toBe(false)
})
it('三自由度翻转+单台刹车预报：更快下降与更重载具要求更高点火高度', () => {
  const config = starshipCatchConfig(), sim = createSimulation(config)
  const frames = createGuidanceFrames(), ctx = { config, frames, targetSite: STARBASE_SITES.catch, env: createEnvironmentModel(config) }
  const r = frames.siteEciPosition!({ ...ctx.targetSite, elevation: 1500 }, 0)
  const up = frames.localUp!(r), horizontal = frames.enuVectorToEci({ x: 1, y: 0, z: 0 }, ctx.targetSite, 0)
  const q = Q.fromVectors({ x: 1, y: 0, z: 0 }, horizontal)
  const state = { ...sim.state, r, q, t: 0 }
  const solve = createFlipAltitudeSolver(ctx)
  const run = (speed: number, mass: number) => solve({ ...state, v: V.add(V.cross({ x: 0, y: 0, z: 7.292115e-5 }, r), V.scale(up, -speed)) }, { ...sim.derived, mass, comOffset: 28 })
  const slow = run(65, 140000), fast = run(90, 140000), heavy = run(90, 170000)
  expect(slow.altitude).toBeGreaterThan(35)
  expect(fast.altitude).toBeGreaterThan(slow.altitude)
  expect(heavy.altitude).toBeGreaterThan(fast.altitude)
  expect(Math.abs(fast.residual)).toBeLessThan(.5)
  const raised = createFlipAltitudeSolver({ ...ctx, targetSite: { ...ctx.targetSite, elevation: ctx.targetSite.elevation + 100 } })
  const raisedPlan = raised({ ...state, v: V.add(V.cross({ x: 0, y: 0, z: 7.292115e-5 }, r), V.scale(up, -90)) }, { ...sim.derived, mass: 140000, comOffset: 28 })
  expect(raisedPlan.altitude - fast.altitude).toBeGreaterThan(90)
  expect(raisedPlan.altitude - fast.altitude).toBeLessThan(110)
})

it('R4时长依据真实三台TVC权能求解，峰值加速度不超过85%权能', () => {
  const sim = createSimulation(starshipCatchConfig()), q = Q.identity(), up = { x: 0, y: 0, z: 1 }
  const duration = solveFlipDuration(q, up, sim.derived, STARSHIP_SPEC, .4, 1)
  const authority = 3 * STARSHIP_SPEC.engine.thrustSeaLevel * .4 * Math.sin(STARSHIP_SPEC.engine.gimbalMax) *
    sim.derived.comOffset / sim.derived.inertia.y
  expect(duration).toBeLessThan(5)
  expect(duration).toBeGreaterThan(3)
  expect((10 / Math.sqrt(3)) * (Math.PI / 2) / duration ** 2).toBeCloseTo(.85 * authority)
})

it.each([[4.9, 140_000, 100], [5, 140_000, 100], [5.1, 140_000, 100],
  [4.9, 140_000, 60], [5, 140_000, 60], [5.1, 140_000, 60], [5, 170_000, 60]])(
  '独立200Hz积分：翻转 %s s，总质量 %s kg，切台门限 %s m/s', (duration, initialMass, catchSwitchSpeed) => {
  const config = { ...starshipCatchConfig(), catchSwitchSpeed }, sim = createSimulation(config), g = 9.81
  const ctx: GuidanceContext = { config, targetSite: { ...STARBASE_SITES.catch, elevation: 37 },
    frames: { enuVectorToEci: v => v, eciVectorToEnu: v => v,
      altitudeOf: r => r.z - EARTH.equatorialRadius, localUp: () => V.create(0, 0, 1),
      airRelativeVelocity: (_r, v) => v, gravityAcceleration: () => V.create(0, 0, -g) },
    env: { gravityMagnitude: () => g, dragAcceleration: () => 0, wind: V.zero,
      atmosphere: () => ({ density: 0, pressure: 101325, temperature: 288, speedOfSound: 340 }) } }
  const state = { ...sim.state, r: V.create(0, 0, EARTH.equatorialRadius + 1500),
    v: V.create(0, 0, -80), q: Q.identity() }
  const plan = createFlipAltitudeSolver(ctx)(state, { ...sim.derived, mass: initialMass }, duration)
  let verticalTravel = 0, vz = -80, mass = initialMass, engine = createEngineState()
  let switchTime = Infinity
  // 独立200Hz平面积分：使用真实作动器，跨越切台时刻必须只消耗对应档位的冲量。
  for (let i = 0; i < 24000 && (i * TIMING.physicsDt < duration || vz < -1); i++) {
    const t = i * TIMING.physicsDt, dt = TIMING.physicsDt
    if (t >= duration && vz <= 0 && -vz < config.catchSwitchSpeed) switchTime = Math.min(switchTime, t)
    const count = t < switchTime ? 3 : 1
    const throttle = count === 3 ? config.throttleMin : mass * (g + 2) / STARSHIP_SPEC.engine.thrustSeaLevel
    engine = updateEngine(engine, { engineCount: count, throttle, gimbalPitch: 0, gimbalYaw: 0 }, dt, STARSHIP_SPEC, config.throttleMin)
    const thrust = engine.enginesFiring * STARSHIP_SPEC.engine.thrustSeaLevel * engine.throttleActual
    const flow = thrust / (STARSHIP_SPEC.engine.ispSeaLevel * G0)
    const u = Math.min(1, (t + dt / 2) / duration), angle = Math.PI / 2 * u ** 3 * (10 - 15 * u + 6 * u * u)
    const acceleration = thrust * Math.sin(angle) / (mass - flow * dt / 2) - g
    verticalTravel += vz * dt + acceleration * dt * dt / 2
    vz += acceleration * dt; mass -= flow * dt
  }
  expect(Number.isFinite(switchTime)).toBe(true)
  if (catchSwitchSpeed === 100) expect(switchTime).toBeCloseTo(duration, 10)
  else expect(switchTime).toBeGreaterThan(duration)
  if (initialMass === 170_000) {
    // 在无气动刹车的平面工况中，独立积分也需要超过 20 t 主料。
    expect(initialMass - mass).toBeGreaterThan(state.mProp)
    expect(plan.altitude).toBeNaN()
  } else {
    expect(initialMass - mass).toBeLessThan(state.mProp)
    expect(Math.abs(plan.altitude + verticalTravel - ctx.targetSite.elevation)).toBeLessThan(3)
  }
})

it('下落瞄准点补偿翻转侧移，竖直点火不会把地球自转当成横向漂移', () => {
  const config = starshipCatchConfig(), sim = createSimulation(config), frames = createGuidanceFrames()
  const ctx = { config, frames, targetSite: STARBASE_SITES.catch, env: createEnvironmentModel(config) }
  const r = frames.siteEciPosition({ ...ctx.targetSite, elevation: 1500 }, 0), up = frames.localUp(r)
  const east = frames.enuVectorToEci(V.create(1, 0, 0), ctx.targetSite, 0)
  const state = { ...sim.state, t: 0, r, v: V.add(V.cross(V.create(0, 0, EARTH.rotationRate), r), V.scale(up, -80)) }
  const solve = createFlipAltitudeSolver(ctx)
  // 鼻向朝东且腹面朝下来流，避免任意滚转把板面升力投到北向。
  const horizontal = solve({ ...state, q: bellyAttitude(V.scale(up, -1), east, Math.PI / 2) }, sim.derived)
  expect(horizontal.aimOffset).toBeDefined()
  expect(horizontal.aimOffset.x).toBeLessThan(-100)
  expect(Math.abs(horizontal.aimOffset.y)).toBeLessThan(5)
  expect(horizontal.aimOffset.z).toBe(0)
  const vertical = solve({ ...state, q: Q.fromVectors(V.create(1, 0, 0), up) }, sim.derived)
  expect(V.length(vertical.aimOffset)).toBeLessThan(5)
  for (const mProp of [0, 100, 1000]) {
    const depleted = solve({ ...state, mProp, q: Q.fromVectors(V.create(1, 0, 0), east) }, sim.derived)
    expect(Number.isNaN(depleted.residual)).toBe(true)
    expect(Number.isNaN(depleted.altitude)).toBe(true)
    expect(depleted.aimOffset).toEqual(V.zero())
  }
  // 首次即无解（如推进剂为零）时 createLandingFlip 必须保持 altitude=NaN，不得伪造初始高度触发翻转。
  const flipGuidance = createLandingFlip(ctx)
  const failed = flipGuidance.updateAltitude({ ...state, mProp: 0, q: Q.fromVectors(V.create(1, 0, 0), east) }, sim.derived)
  expect(Number.isNaN(failed.altitude)).toBe(true)
  expect(Number.isNaN(flipGuidance.altitude())).toBe(true)
})
