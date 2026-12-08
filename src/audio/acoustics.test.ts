import { describe, expect, it } from 'vitest'
import { BoosterSonicBoomTracker, computeAcousticParams, mixBoosterAcoustics, type AcousticFrameInput } from './acoustics'
import { ENGINE_ACOUSTIC_PROFILES } from './engineProfiles'

function sample(patch: Partial<AcousticFrameInput> = {}) {
  const input: AcousticFrameInput = {
    listener: {
      cameraMode: 'PAD',
      cameraPosition: { x: 0, y: -30, z: 0 },
      cameraRight: { x: 1, y: 0, z: 0 },
      cameraVelocity: { x: 0, y: 0, z: 0 },
      nozzlePosition: { x: 0, y: 0, z: 0 },
      exhaustDirection: { x: 0, y: -1, z: 0 },
      rocketVelocity: { x: 0, y: 0, z: 0 },
      groundClearanceM: 0,
    },
    ambientPressurePa: 101_325,
    enginesFiring: 9,
    totalEngines: 9,
    throttle: 1,
    timeScale: 1,
    dynamicPressurePa: 0,
    mach: 0,
    rcsFiring: false,
  }
  return { ...input, ...patch }
}

describe('火箭声学', () => {
  it('八款火箭各有独立声纹，含 BE-4 甲烷射流和单机 BE-3PM', () => {
    const profiles = ENGINE_ACOUSTIC_PROFILES
    expect(Object.values(profiles)).toHaveLength(8)
    expect(new Set(Object.values(profiles).map(profile => profile.subHz)).size).toBe(8)
    expect(profiles.SUPER_HEAVY.subHz).toBeCloseTo(36)
    expect(profiles.SUPER_HEAVY.subGain).toBeGreaterThan(profiles.STARSHIP.subGain)
    expect(profiles.SUPER_HEAVY.crackleGain).toBeGreaterThan(profiles.STARSHIP.crackleGain)
    expect(profiles.FALCON9.crackleGain).toBeGreaterThan(profiles.zhuque3.crackleGain)
    expect(profiles.CZ10B.subGain).toBeGreaterThan(profiles.FALCON9.subGain)
    expect(profiles.STARSHIP.turbineHz).toBeGreaterThan(profiles.FALCON9.turbineHz)
    expect(profiles.NEW_GLENN.subHz).toBeLessThan(profiles.FALCON9.subHz)
    expect(profiles.NEW_GLENN.turbineHz).toBeGreaterThan(profiles.FALCON9.turbineHz)
    expect(profiles.NEW_SHEPARD.crackleGain).toBeLessThan(profiles.NEW_GLENN.crackleGain)
  })

  it('随气压降低衰减并压低高频，真空只保留低频结构传导', () => {
    const [sea, upper, vacuum] = [101_325, 100, 0].map(ambientPressurePa =>
      computeAcousticParams(sample({ ambientPressurePa })))
    expect(sea!.atmGain).toBe(1)
    expect(sea!.engineLpfHz).toBe(11_000)
    expect(upper!.engineGain).toBeLessThan(sea!.engineGain)
    expect(upper!.engineGain).toBeGreaterThan(vacuum!.engineGain)
    expect(upper!.crackleGain / sea!.crackleGain).toBeLessThan(upper!.engineGain / sea!.engineGain)
    expect(upper!.engineLpfHz).toBeLessThan(sea!.engineLpfHz)
    expect(upper!.engineLpfHz).toBeGreaterThan(vacuum!.engineLpfHz)
    expect(vacuum!.engineGain).toBe(0)
    expect(vacuum!.engineLpfHz).toBe(360)
    const input = sample({ ambientPressurePa: 0 })
    const onboard = computeAcousticParams({ ...input, listener: { ...input.listener, cameraMode: 'ONBOARD' } })
    expect(onboard.hullRumbleGain).toBeCloseTo(0.32)
    expect(onboard.hullRumbleGain).toBeGreaterThan(vacuum!.hullRumbleGain)
    expect(onboard.hullLpfHz).toBe(220)
    expect(vacuum!.hullLpfHz).toBe(150)
  })

  it('180 米内地面反射随净空平方衰减，关机时消失', () => {
    const input = sample()
    const reflection = (groundClearanceM: number, enginesFiring = 9) => computeAcousticParams({
      ...input, enginesFiring, listener: { ...input.listener, groundClearanceM },
    }).padReflectionGain
    expect(reflection(0)).toBeGreaterThan(0)
    expect(reflection(90)).toBeCloseTo(reflection(0) / 4)
    expect(reflection(180)).toBe(0)
    expect(reflection(0, 0)).toBe(0)
  })

  it('距离衰减与高频吸收同时生效', () => {
    const input = sample()
    const [near, mid, far] = [30, 350, 2500].map(distance =>
      computeAcousticParams({ ...input, listener: { ...input.listener, cameraPosition: { x: 0, y: -distance, z: 0 } } }))
    expect(near!.distanceLpfHz).toBe(12_000)
    expect(far!.distanceLpfHz).toBeCloseTo(420)
    expect(mid!.engineGain).toBeLessThan(near!.engineGain)
    expect(far!.engineGain).toBeLessThan(mid!.engineGain)
    expect(mid!.engineLpfHz).toBeLessThan(near!.engineLpfHz)
    expect(far!.engineLpfHz).toBeLessThan(mid!.engineLpfHz)
  })

  it('45° 马赫锥为增益和爆裂主瓣，正机头受到遮挡', () => {
    const input = sample()
    const look = (degrees: number) => {
      const angle = degrees * Math.PI / 180
      return computeAcousticParams({
        ...input,
        listener: { ...input.listener, cameraPosition: { x: 30 * Math.sin(angle), y: -30 * Math.cos(angle), z: 0 } },
      })
    }
    const cone = look(45)
    const nose = look(180)
    expect(cone.angleGain).toBeCloseTo(1.25, 2)
    expect(cone.angleGain).toBeGreaterThan(look(0).angleGain)
    expect(look(90).angleGain).toBeGreaterThan(nose.angleGain)
    expect(cone.angleCrackleBoost).toBeCloseTo(1.45)
    expect(nose.angleCrackleBoost).toBeCloseTo(0.35)
    expect(nose.engineLpfHz).toBeCloseTo(cone.engineLpfHz * 0.48)
  })

  it('声像遵循相机朝向，多普勒依据相对径向速度且箭载机位居中', () => {
    const input = sample()
    const right = { ...input.listener, cameraPosition: { x: -30, y: 0, z: 0 },
      rocketVelocity: { x: -80, y: 0, z: 0 } }
    const approaching = computeAcousticParams({ ...input, listener: right })
    const receding = computeAcousticParams({ ...input, listener: {
      ...right, cameraPosition: { x: 30, y: 0, z: 0 },
    } })
    expect(approaching.pan).toBe(0.85)
    expect(receding.pan).toBe(-0.85)
    expect(approaching.dopplerRate).toBeGreaterThan(1)
    expect(receding.dopplerRate).toBeLessThan(1)
    expect(computeAcousticParams({ ...input, listener: { ...right, cameraVelocity: right.rocketVelocity } }).dopplerRate).toBe(1)
    expect(computeAcousticParams({ ...input, listener: { ...right, cameraMode: 'ONBOARD' } })).toMatchObject({ pan: 0, dopplerRate: 1 })
  })

  it('点火台数和节流控制响度，慢放降调，高倍速柔和降噪', () => {
    const idleThrottle = computeAcousticParams(sample({ enginesFiring: 3, throttle: 0 }))
    const mid = computeAcousticParams(sample({ enginesFiring: 3 }))
    const full = computeAcousticParams(sample())
    const slow = computeAcousticParams(sample({ timeScale: 0.25 }))
    const fast = computeAcousticParams(sample({ timeScale: 8 }))
    expect(mid.thrustFactor).toBeCloseTo((3 / 9) ** 0.58)
    expect(idleThrottle.thrustFactor).toBeCloseTo(mid.thrustFactor * 0.35)
    expect(full.engineGain).toBeGreaterThan(mid.engineGain)
    expect(slow.playbackRate).toBeCloseTo(0.78)
    expect(fast.engineLpfHz).toBeLessThan(full.engineLpfHz)
    expect(fast.engineGain).toBeLessThan(full.engineGain)
  })

  it('动压和马赫数驱动气动声，RCS 只在喷气时响，静止关机无声', () => {
    const input = sample({ enginesFiring: 0 })
    expect(computeAcousticParams(input)).toMatchObject({
      engineGain: 0, crackleGain: 0, padReflectionGain: 0, hullRumbleGain: 0, aeroGain: 0, rcsGain: 0,
    })
    const glide = computeAcousticParams({ ...input, dynamicPressurePa: 5000, mach: 2, rcsFiring: true })
    const reentry = computeAcousticParams({ ...input, dynamicPressurePa: 20_000, mach: 15 })
    const far = computeAcousticParams({ ...input, rcsFiring: true, listener: {
      ...input.listener, cameraPosition: { x: 2500, y: 0, z: 0 },
    } })
    expect(glide.aeroGain).toBeGreaterThan(0)
    expect(reentry.aeroGain).toBeGreaterThan(glide.aeroGain)
    expect(glide.rcsGain).toBeGreaterThan(far.rcsGain)
    expect(reentry.rcsGain).toBe(0)
  })

  it('双坪点火声以听者为中心按功率叠加，转动主相机改变声像', () => {
    const input = sample()
    const source = (x: number, enginesFiring = 9, right = 1) => ({
      ...input, enginesFiring, listener: {
        ...input.listener, cameraMode: 'TWIN_PAD' as const, cameraPosition: { x: 900_000, y: 0, z: 0 },
        cameraRight: { x: right, y: 0, z: 0 }, nozzlePosition: { x: 900_000 + x, y: 0, z: 0 },
      },
    })
    const left = source(-150)
    const right = source(150)
    const pair = mixBoosterAcoustics([left, right])
    expect(pair.pan).toBeCloseTo(0)
    expect(pair.engineGain).toBeCloseTo(Math.SQRT2 * computeAcousticParams(left).engineGain)
    const near = mixBoosterAcoustics([source(-150, 0), right])
    expect(near.pan).toBeCloseTo(0.85)
    expect(near.engineGain).toBeCloseTo(computeAcousticParams(right).engineGain)
    const coasting = { ...source(-20, 0), dynamicPressurePa: 30_000, mach: 2 }
    expect(mixBoosterAcoustics([coasting, right]).pan).toBeCloseTo(0.85)
    expect(mixBoosterAcoustics([coasting]).pan).toBeCloseTo(-0.85)
    expect(mixBoosterAcoustics([source(150, 9, -1)]).pan).toBeCloseTo(-0.85)
    expect(mixBoosterAcoustics([source(-900_000), right]).pan).toBeCloseTo(near.pan, 5)
    expect(mixBoosterAcoustics([source(1), source(1), source(1)]).engineGain).toBe(1)
    expect(mixBoosterAcoustics([source(1, 0), source(-1, 0)])).toMatchObject({ pan: 0, engineGain: 0 })
  })

  it('各箭在自己的下降穿障时刻触发音爆，暂停、回退和重飞分别处理', () => {
    const booms = new BoosterSonicBoomTracker()
    const sampleMach = (id: 'core' | 'sideLeft' | 'sideRight', t: number, mach: number, verticalSpeed = -150) =>
      booms.sample(id, t, { mach, verticalSpeed })
    for (const id of ['core', 'sideLeft', 'sideRight'] as const) expect(sampleMach(id, 390, 1.06)).toBe(false)
    expect(sampleMach('sideLeft', 390.9, 1.001)).toBe(false)
    expect(sampleMach('sideLeft', 391, 0.998)).toBe(true)
    expect(sampleMach('sideLeft', 391, 0.998)).toBe(false)
    expect(sampleMach('sideRight', 391, 1.01)).toBe(false)
    expect(sampleMach('sideRight', 392.1, 0.999)).toBe(true)
    expect(sampleMach('core', 392.1, 0.9, 150)).toBe(false)
    expect(sampleMach('core', 410, 1.1)).toBe(false)
    expect(sampleMach('core', 411, 0.99)).toBe(true)
    expect(sampleMach('sideLeft', 395, 1.01)).toBe(false)
    expect(sampleMach('sideLeft', 391.5, 1.01)).toBe(false)
    expect(sampleMach('sideLeft', 392, 0.99)).toBe(false)
    expect(sampleMach('sideRight', 391.5, 1.01)).toBe(false)
    expect(sampleMach('sideRight', 392.1, 0.999)).toBe(true)
    booms.reset()
    expect(sampleMach('sideLeft', 390.9, 1.001)).toBe(false)
    expect(sampleMach('sideLeft', 391, 0.998)).toBe(true)
  })
})
