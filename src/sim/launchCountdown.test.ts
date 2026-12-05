import { describe, expect, it } from 'vitest'
import { createActuatorState } from '@/vehicle/actuators'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createSimulation } from './simulation'
import { formatCountdownClock, LaunchCountdown, MAX_COUNTDOWN_SECONDS, parseCountdownInput } from './launchCountdown'

describe('LaunchCountdown', () => {
  it.each(['FALCON9', 'SUPER_HEAVY'] as const)('%s 先静置 2 秒，T-3 开始点火', vehicle => {
    const countdown = new LaunchCountdown(vehicle)
    const base = createActuatorState()
    expect(countdown.remainingS).toBe(5)
    countdown.update(1)
    expect(countdown.remainingS).toBe(5)
    countdown.start()
    countdown.update(1.999)
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: 0, throttleActual: 0 })
    countdown.update(0.001)
    expect(countdown.remainingS).toBeCloseTo(3, 10)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(vehicle === 'FALCON9' ? 9 : 3)
  })

  it('猎鹰 9 号 9 台发动机在 0.8 秒内建压到满节流', () => {
    const countdown = new LaunchCountdown('FALCON9')
    const base = createActuatorState()
    countdown.start()
    countdown.update(2.4)
    const building = countdown.applyToActuator(base)
    expect(building.enginesFiring).toBe(9)
    expect(building.throttleActual).toBeCloseTo(0.5, 9)
    countdown.update(0.4)
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: 9, throttleActual: 1 })
    expect(base).toMatchObject({ enginesFiring: 0, throttleActual: 0 })
  })

  it('超重依次点亮中心、中环和外环，建压连续上升', () => {
    const countdown = new LaunchCountdown('SUPER_HEAVY')
    const base = createActuatorState()
    countdown.start()
    countdown.update(2.3)
    const center = countdown.applyToActuator(base)
    countdown.update(0.3)
    const middle = countdown.applyToActuator(base)
    countdown.update(0.6)
    const outer = countdown.applyToActuator(base)

    expect([center.enginesFiring, middle.enginesFiring, outer.enginesFiring]).toEqual([3, 13, 33])
    expect(center.throttleActual).toBeGreaterThan(0)
    expect(middle.throttleActual).toBeGreaterThan(center.throttleActual)
    expect(outer.throttleActual).toBeGreaterThan(middle.throttleActual)
    countdown.update(1.2)
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: 33, throttleActual: 1 })
  })

  it.each([
    { vehicle: 'CZ10B', fullCount: 7, rampS: 1.8 },
    { vehicle: 'zhuque3', fullCount: 9, rampS: 1.5 },
  ] as const)('$vehicle 在 T-3 后分批点火，$rampS 秒建压到满节流', ({ vehicle, fullCount, rampS }) => {
    const countdown = new LaunchCountdown(vehicle)
    const base = createActuatorState()
    countdown.start()

    countdown.update(2)
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: 1, throttleActual: 0 })
    countdown.update(0.249)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(1)
    countdown.update(0.001)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(3)
    countdown.update(0.299)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(3)
    countdown.update(0.001)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(fullCount)

    countdown.update(rampS / 2 - 0.55)
    expect(countdown.applyToActuator(base).throttleActual).toBeCloseTo(0.5, 9)
    countdown.update(rampS / 2 - 0.001)
    expect(countdown.applyToActuator(base).throttleActual).toBeLessThan(1)
    countdown.update(0.001)
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: fullCount, throttleActual: 1 })
  })

  it('星舰任务在 3 秒后接入高空再入，倒计时期间保持发动机关机', () => {
    const countdown = new LaunchCountdown('STARSHIP')
    const base = createActuatorState()
    countdown.start()
    expect(countdown.remainingS).toBe(3)
    countdown.update(2.999)
    expect(countdown.status).toBe('running')
    expect(countdown.applyToActuator(base)).toBe(base)
    countdown.update(0.001)
    expect(countdown.remainingS).toBe(0)
    expect(countdown.status).toBe('complete')
    expect(countdown.applyToActuator(base)).toBe(base)
  })

  it.each(['FALCON9', 'SUPER_HEAVY', 'CZ10B', 'zhuque3'] as const)('%s 长倒计时只延长点火前的等待', vehicle => {
    const countdown = new LaunchCountdown(vehicle, 5400)
    const reference = new LaunchCountdown(vehicle)
    const base = createActuatorState()
    countdown.start()
    reference.start()
    expect(countdown.remainingS).toBe(5400)
    countdown.update(5396)
    expect(countdown.remainingS).toBe(4)
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: 0, throttleActual: 0 })

    countdown.update(1)
    reference.update(2)
    for (const dt of [0, 0.4, 0.2, 0.2, 0.4, 1.2, 0.6]) {
      countdown.update(dt)
      reference.update(dt)
      expect(countdown.applyToActuator(base)).toEqual(reference.applyToActuator(base))
    }
    expect(countdown.status).toBe('complete')
  })

  it('超限时长钳位至 99:99:99', () => {
    expect(MAX_COUNTDOWN_SECONDS).toBe(362_439)
    const countdown = new LaunchCountdown('SUPER_HEAVY', MAX_COUNTDOWN_SECONDS + 1)
    countdown.start()
    expect(countdown.remainingS).toBe(MAX_COUNTDOWN_SECONDS)
    countdown.update(1)
    expect(countdown.remainingS).toBe(MAX_COUNTDOWN_SECONDS - 1)
  })

  it('零时长一启动就跳过，直接使用仿真作动器', () => {
    const countdown = new LaunchCountdown('FALCON9', 0)
    const base = createActuatorState()
    countdown.start()
    expect(countdown.status).toBe('skipped')
    expect(countdown.remainingS).toBe(0)
    expect(countdown.applyToActuator(base)).toBe(base)
  })

  it('暂停冻结剩余时间与建压，继续后从原进度推进', () => {
    const countdown = new LaunchCountdown('SUPER_HEAVY')
    const base = createActuatorState()
    countdown.pause()
    countdown.resume()
    expect(countdown.status).toBe('idle')
    countdown.start()
    countdown.update(2.7)
    const remaining = countdown.remainingS
    const building = countdown.applyToActuator(base)
    expect(building).toMatchObject({ enginesFiring: 13 })
    expect(building.throttleActual).toBeGreaterThan(0)

    countdown.pause()
    countdown.start()
    countdown.update(20)
    expect(countdown.status).toBe('paused')
    expect(countdown.remainingS).toBe(remaining)
    expect(countdown.applyToActuator(base)).toEqual(building)

    countdown.resume()
    expect(countdown.status).toBe('running')
    countdown.update(0.6)
    expect(countdown.remainingS).toBeCloseTo(remaining - 0.6)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(33)
  })

  it('支持按倍速快进或慢放，暂停与无效倍速不推进倒计时', () => {
    const countdown = new LaunchCountdown('FALCON9', 60)
    const base = createActuatorState()
    countdown.start()

    countdown.update(1, 16)
    expect(countdown.remainingS).toBe(44)
    countdown.update(2, 0.25)
    expect(countdown.remainingS).toBe(43.5)

    for (const invalid of [0, -4, Number.NaN]) {
      countdown.update(1, invalid)
      expect(countdown.remainingS).toBe(43.5)
    }

    countdown.pause()
    countdown.update(5, 16)
    expect(countdown.remainingS).toBe(43.5)
    countdown.resume()

    countdown.update(2.55, 16)
    expect(countdown.remainingS).toBeCloseTo(2.7, 9)
    expect(countdown.applyToActuator(base).enginesFiring).toBe(9)

    countdown.update(1, 4)
    expect(countdown.remainingS).toBe(0)
    expect(countdown.status).toBe('complete')
    expect(countdown.applyToActuator(base)).toMatchObject({ enginesFiring: 9, throttleActual: 1 })
  })

  it('支持取消、跳过和重置，重复开始不会把倒计时拨回去', () => {
    const countdown = new LaunchCountdown('FALCON9')
    const base = createActuatorState()
    countdown.start()
    countdown.update(3)
    countdown.start()
    expect(countdown.remainingS).toBe(2)
    countdown.cancel()
    expect(countdown.status).toBe('idle')
    expect(countdown.remainingS).toBe(5)
    expect(countdown.applyToActuator(base)).toBe(base)
    countdown.start()
    countdown.skip()
    expect(countdown.remainingS).toBe(0)
    expect(countdown.applyToActuator(base)).toBe(base)
    countdown.reset()
    expect(countdown.status).toBe('idle')
    expect(countdown.remainingS).toBe(5)
  })

  it('倒计时归零时衔接满建压画面，物理首步与直接起飞完全一致', () => {
    const sim = createSimulation(defaultSimConfig())
    const reference = createSimulation(defaultSimConfig())
    const countdown = new LaunchCountdown('FALCON9')
    countdown.start()
    for (let frame = 0; frame < 300; frame++) countdown.update(1 / 60)
    expect(countdown.remainingS).toBe(0)
    expect(countdown.status).toBe('complete')
    expect(countdown.applyToActuator(sim.actuator)).toMatchObject({ enginesFiring: 9, throttleActual: 1 })
    expect(sim.state).toEqual(reference.state)
    expect(sim.actuator).toEqual(reference.actuator)

    sim.step()
    reference.step()
    expect(countdown.applyToActuator(sim.actuator, sim.state.t).throttleActual).toBeGreaterThan(0.99)
    expect(sim.state).toEqual(reference.state)
    expect(sim.actuator).toEqual(reference.actuator)
    expect(countdown.applyToActuator(sim.actuator, 1)).toBe(sim.actuator)
  })
})

describe('倒计时输入和时钟', () => {
  it('接受小时、分钟和纯秒数，冒号分段允许至 99', () => {
    expect(['01:30:00', '99:99:99', '  02:30  ', '99:99', '362439', '0'].map(parseCountdownInput))
      .toEqual([5400, 362_439, 150, 6039, 362_439, 0])
  })

  it('拒绝无效分段和超限秒数', () => {
    expect(['', '-1', '1.5', '3e2', '1::2', '01:100:00', '00:00:100', '100:00:00', '1:2:3:4', '362440'].map(parseCountdownInput))
      .toEqual(Array(10).fill(null))
  })

  it('按整秒向上取整，短时沿用两段格式，最长时间仍用两位分段', () => {
    expect([0, 4.01, 150, 3599, 3599.5, 3900, 360_000, 362_439, 362_440].map(formatCountdownClock))
      .toEqual(['T-00:00', 'T-00:05', 'T-02:30', 'T-59:59', 'T-01:00:00', 'T-01:05:00', 'T-99:60:00', 'T-99:99:99', 'T-99:99:99'])
  })
})
