import { describe, it, expect } from 'vitest'
import { EARTH, SITES, TIMING } from '@/core/constants'
import { DEG, Q, V } from '@/core/math'
import { surfaceElevationOf, targetSiteFor } from '@/core/sites'
import { enuVectorToEci, siteEciPosition, siteEciVelocity } from '@/physics'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { missionConfig } from '@/vehicle/missions'
import { starshipCatchConfig } from '@/vehicle/starship'
import { createSimulation } from './simulation'

describe('触地后的停稳', () => {
  it.each(['RTLS', 'ASDS'] as const)('猎鹰 %s 保留触地读数，连续停稳后才公布判决', (recoveryMode) => {
    const sim = createSimulation({ ...defaultSimConfig(), recoveryMode })
    while (sim.state.phase !== 'TOUCHDOWN' && sim.stopReason === null && sim.state.t < 900) sim.step()
    expect(sim.state.phase).toBe('TOUCHDOWN')
    expect(sim.stopReason).toBeNull()
    expect(sim.outcome).toBeNull()
    expect(sim.predictedPathEnu()).toHaveLength(0)
    const touchdown = sim.state.t
    const atContact = {
      verdict: 'SUCCESS',
      verticalSpeed: sim.derived.verticalSpeed,
      horizontalSpeed: Math.hypot(sim.derived.enuVelocity.x, sim.derived.enuVelocity.y),
      targetMiss: Math.hypot(sim.derived.enuPosition.x, sim.derived.enuPosition.y),
      tiltAngle: V.angleBetween(Q.rotate(sim.state.q, V.create(1)), V.normalize(sim.state.r)),
      propellantRemaining: sim.state.mProp,
    }
    let lastMotion = touchdown
    let lastThrottle = sim.actuator.throttleActual
    while (sim.stopReason === null && sim.state.t - touchdown < 6.01) {
      sim.step()
      expect(sim.command.engineCount).toBe(0)
      expect(sim.actuator.rcsFiring).toBe(false)
      expect(sim.actuator.throttleActual).toBeLessThanOrEqual(lastThrottle)
      lastThrottle = sim.actuator.throttleActual
      if (sim.actuator.enginesFiring !== 0 || lastThrottle > 1e-4 || Math.abs(sim.derived.verticalSpeed) >= 0.03
        || Math.hypot(sim.derived.enuVelocity.x, sim.derived.enuVelocity.y) >= 0.03
        || Math.PI / 2 - sim.derived.pitch >= 0.15 * DEG || V.length(sim.state.w) >= 0.25 * DEG) {
        lastMotion = sim.state.t
      }
    }
    expect(sim.state.t - touchdown).toBeGreaterThanOrEqual(1.8 - 1e-9)
    expect(sim.state.t - lastMotion).toBeGreaterThanOrEqual(1 - 1e-9)
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.outcome).toEqual(atContact)
    expect(sim.telemetry.events().filter(event => event.phase === 'TOUCHDOWN')).toHaveLength(1)
    expect(sim.derived.altitude).toBe(surfaceElevationOf(targetSiteFor(sim.config)))
    expect(sim.derived.groundSpeed).toBeLessThan(0.05)
    expect(Math.abs(sim.derived.verticalSpeed)).toBeLessThan(0.05)
    expect(Math.PI / 2 - sim.derived.pitch).toBeLessThan(0.2 * DEG)
    expect(V.length(sim.state.w)).toBeLessThan(0.3 * DEG)
    expect(sim.actuator.throttleActual).toBe(0)
    expect(sim.actuator.enginesFiring).toBe(0)
    expect(sim.rewindTo(touchdown - 0.75).rewound).toBe(true)
    expect(sim.stopReason).toBeNull()
    expect(sim.outcome).toBeNull()
    expect(sim.touchdownPosition).toBeNull()
    expect(sim.paused).toBe(true)
    sim.setPaused(false)
    expect(sim.advance(0.05)).toBe(10)
    sim.reset()
    expect(sim.stepBy(0.1)).toBe(20)
    expect(sim.state.phase).toBe('LIFTOFF')
  }, 20_000)

  it('越过支撑极限后沿初始倾斜方向倒下，平躺停稳一秒后结束', () => {
    const sim = createSimulation(defaultSimConfig())
    sim.stepBy(5) // 先释放发射台压紧装置。
    const t = sim.state.t
    const target = targetSiteFor(sim.config)
    const site = { ...target, elevation: surfaceElevationOf(target) + 0.002 }
    const axis = { x: Math.sin(25 * DEG), y: 0, z: Math.cos(25 * DEG) }
    sim.state.r = siteEciPosition(site, t)
    sim.state.v = V.add(siteEciVelocity(site, t), enuVectorToEci({ x: 0.2, y: 0, z: -1 }, site, t))
    sim.state.q = Q.fromVectors(V.create(1), enuVectorToEci(axis, site, t))
    sim.state.w = Q.rotateInverse(sim.state.q, V.create(0, 0, EARTH.rotationRate))
    sim.state.phase = 'LEG_DEPLOY'
    sim.step()
    expect(sim.state.phase).toBe('TOUCHDOWN')
    expect(sim.stopReason).toBeNull()

    const touchdown = sim.state.t
    let lastMotion = touchdown
    let sawFalling = false
    while (sim.stopReason === null && sim.state.t - touchdown < 8.01) {
      sim.step()
      const tilt = Math.PI / 2 - sim.derived.pitch
      sawFalling ||= tilt > 40 * DEG && tilt < 80 * DEG
      if (Math.abs(tilt - Math.PI / 2) >= 0.15 * DEG || V.length(sim.state.w) >= 0.25 * DEG) {
        lastMotion = sim.state.t
      }
    }
    expect(sawFalling).toBe(true)
    expect(sim.state.t - lastMotion).toBeGreaterThanOrEqual(1 - 1e-9)
    expect(sim.stopReason).toBe('TOUCHDOWN')
    expect(sim.outcome?.verdict).toBe('TIPPED_OVER')
    expect(sim.derived.pitch).toBeCloseTo(0, 4)
    expect(sim.derived.targetEnuFrame!.nose.x).toBeGreaterThan(0.99)
    expect(sim.derived.groundSpeed).toBeLessThan(1e-8)
    expect(sim.actuator.enginesFiring).toBe(0)
  })
})

describe('仿真回退', () => {
  it.each([
    ['F9_RTLS', 154.265, 160],
    ['SH_CATCH', 486.245, 504],
    ['SHIP_CATCH', 846.355, 853],
    ['SHIP_CATCH', 1054.145, 1061],
  ] as const)('%s 从 %ss 重新推演至 %ss，物理状态逐位一致', (mission, target, end) => {
    const config = missionConfig(mission)
    const sim = createSimulation(config)
    sim.stepBy(end)
    const expected = structuredClone(sim.state)
    const expectedEvents = structuredClone(sim.telemetry.events())
    const expectedDecisions = sim.telemetry.totalDecisionsRecorded()
    const expectedSamples = sim.telemetry.totalRecorded()
    if (mission === 'SH_CATCH') expect(sim.stopReason).toBe('CATCH')
    sim.updateConfig({ timeScale: 4 })

    const result = sim.rewindTo(target)
    expect(result.rewound).toBe(true)
    expect(result.t).toBeCloseTo(target, 8)
    expect(sim.paused).toBe(true)
    expect(sim.config.timeScale).toBe(4)
    expect(sim.stopReason).toBeNull()
    expect(sim.renderInterpolation).toBeNull()
    expect(sim.rewindTo(end)).toEqual({ rewound: false, t: result.t })
    expect(sim.advance(0.05)).toBe(0)
    expect(sim.telemetry.samples().every(sample => sample.t <= result.t + 1e-9)).toBe(true)
    expect(sim.telemetry.events()).toEqual(expectedEvents.filter(event => event.t <= result.t + 1e-9))
    expect(sim.telemetry.allDecisions().every(entry => entry.t <= result.t + 1e-9)).toBe(true)

    sim.stepBy(end - target)
    expect(sim.state).toEqual(expected)
    expect(sim.telemetry.events()).toEqual(expectedEvents)
    expect(sim.telemetry.totalDecisionsRecorded()).toBe(expectedDecisions)
    expect(sim.telemetry.totalRecorded()).toBe(expectedSamples)
    const decisionTimes = sim.telemetry.allDecisions().map(entry => entry.t)
    expect(new Set(decisionTimes).size).toBe(decisionTimes.length)
  }, 60_000)

  it.each(['FAILED', 'NUMERICAL'] as const)('%s 停机后可回到零秒，清除故障并恢复推进', reason => {
    const sim = createSimulation(defaultSimConfig())
    sim.stepBy(3)
    expect(sim.rewindTo(sim.state.t - TIMING.physicsDt / 4).rewound).toBe(false)
    if (reason === 'FAILED') sim.state.phase = 'FAILED'
    else sim.state.r.x = Infinity
    sim.step()
    expect(sim.stopReason).toBe(reason)
    expect(sim.rewindTo(-1)).toEqual({ rewound: true, t: 0 })
    expect(sim.failureNote).toBeNull()
    expect(sim.telemetry.samples()).toEqual([])
    expect(sim.telemetry.events()).toEqual([])
    expect(sim.telemetry.allDecisions()).toEqual([])
    sim.setPaused(false)
    expect(sim.advance(0.05)).toBe(10)
  })

  it('微段跨不过尚未发生的配置变更，落在变更后则恢复生效配置', () => {
    const config = defaultSimConfig()
    const sim = createSimulation(config)
    sim.stepBy(2.5)
    sim.updateConfig({ thrustScale: 0.95 })
    sim.stepBy(0.8)
    const changedState = structuredClone(sim.state)
    sim.stepBy(1)
    expect(sim.rewindTo(3.3).rewound).toBe(true)
    expect(sim.config.thrustScale).toBe(0.95)
    expect(sim.state).toEqual(changedState)

    expect(sim.rewindTo(2.25).rewound).toBe(true)
    expect(sim.config.thrustScale).toBe(config.thrustScale)
    sim.stepBy(1.05)
    const reference = createSimulation(config)
    reference.stepBy(3.3)
    expect(sim.state).toEqual(reference.state)
  })
})

describe('预测轨迹缓存', () => {
  it('暂停时复用轨迹，推进满 0.2 s 时刷新', () => {
    const sim = createSimulation(defaultSimConfig())
    sim.stepBy(25)
    sim.setPaused(true)
    const initial = sim.predictedPathEnu()
    expect(initial.length).toBeGreaterThan(1)
    sim.advance(1)
    expect(sim.predictedPathEnu()).toBe(initial)
    sim.stepBy(0.195)
    expect(sim.predictedPathEnu()).toBe(initial)
    sim.stepBy(0.005)
    expect(sim.predictedPathEnu()).not.toBe(initial)
  })

  it('阶段、配置或重置变化立即刷新', () => {
    const sim = createSimulation(defaultSimConfig())
    const beforeLaunch = sim.predictedPathEnu()
    expect(sim.predictedPathEnu()).toBe(beforeLaunch)
    sim.step()
    expect(sim.state.t).toBeLessThan(0.2)
    const launched = sim.predictedPathEnu()
    expect(launched).not.toBe(beforeLaunch)
    sim.updateConfig({ windSpeed: 10 })
    const configured = sim.predictedPathEnu()
    expect(configured).not.toBe(launched)
    sim.reset()
    expect(sim.predictedPathEnu()).not.toBe(configured)
    expect(sim.predictedPathEnu()).toHaveLength(0)
  })
})

describe('可视化弹道预测', () => {
  it.each(['F9_RTLS', 'F9_ASDS', 'SH_CATCH', 'SHIP_CATCH', 'ZQ3_DOWNRANGE', 'ZQ3_RTLS', 'CZ10B_NET_CATCH'] as const)(
    '%s 在起飞或再入后给出有限的多点轨迹', mission => {
      const sim = createSimulation(missionConfig(mission))
      sim.stepBy(5)
      expect(sim.state.phase).toBe(mission === 'SHIP_CATCH' ? 'HYPERSONIC_ENTRY' : 'LIFTOFF')
      const path = sim.predictedPathEnu()
      expect(path.length).toBeGreaterThanOrEqual(10)
      expect(path[0]).toEqual(sim.derived.enuPosition)
      expect(path.every(p => [p.x, p.y, p.z].every(Number.isFinite))).toBe(true)
    },
  )

  it('星舰在再入初始帧保留 30 秒预测，首步没有被海平面阻力急刹', () => {
    const sim = createSimulation(missionConfig('SHIP_CATCH'))
    expect(sim.state.phase).toBe('HYPERSONIC_ENTRY')
    const path = sim.predictedPathEnu()
    expect(path).toHaveLength(101)
    expect(V.distance(path[0]!, path[1]!) / 0.3).toBeCloseTo(sim.derived.groundSpeed, -1)
  })

  it.each(['F9_RTLS', 'SH_CATCH', 'CZ10B_NET_CATCH'] as const)('%s 的首个 LIFTOFF 状态已有预测线段', mission => {
    const sim = createSimulation(missionConfig(mission))
    sim.step()
    expect(sim.state.phase).toBe('LIFTOFF')
    const path = sim.predictedPathEnu()
    expect(path.length).toBeGreaterThan(1)
    expect(V.distance(path[0]!, path.at(-1)!)).toBeGreaterThan(1)
  })

  it('捕获后隐藏前一飞行阶段的预测', () => {
    const sim = createSimulation(missionConfig('SH_CATCH'))
    sim.stepBy(5)
    expect(sim.predictedPathEnu().length).toBeGreaterThan(1)
    sim.state.phase = 'CATCH'
    expect(sim.predictedPathEnu()).toHaveLength(0)
  })
})

describe('createSimulation：可复现性', () => {
  it('相同初始配置跑相同步数两次，末状态逐字段完全一致', () => {
    const run = () => {
      const sim = createSimulation(defaultSimConfig())
      for (let i = 0; i < 5000; i++) sim.step() // 25s，覆盖上升段前段
      return sim.state
    }

    const a = run()
    const b = run()
    expect(a).toEqual(b)
  })
})

describe('createSimulation：advance 截断与倍速', () => {
  it.each([0.25, 0.5, 0.75, 1, 2, 4, 8, 16])('支持 %s×，各帧余量累计到固定物理步', timeScale => {
    const config = { ...defaultSimConfig(), timeScale }
    const sim = createSimulation(config)
    const fixedSteps = createSimulation(config)
    const steps = sim.advance(0.05) + sim.advance(0.05)

    expect(sim.config.timeScale).toBe(timeScale)
    expect(steps).toBe(Math.round(0.1 * timeScale / TIMING.physicsDt))
    expect(fixedSteps.stepBy(0.1 * timeScale)).toBe(steps)
    expect(sim.state).toEqual(fixedSteps.state)
    expect(sim.actuator).toEqual(fixedSteps.actuator)
  })

  it('16× 长帧按墙钟上限截断，前一帧的亚步长余量仍保留', () => {
    const sim = createSimulation({ ...defaultSimConfig(), timeScale: 16 })
    expect(sim.advance(0.004 / 16)).toBe(0)
    expect(sim.advance(10)).toBe(Math.round(16 * TIMING.maxFrameTime / TIMING.physicsDt))
    expect(sim.advance(0.001 / 16)).toBe(1)
  })

  it('创建、更新和重置均将倍速限制在 0.25× 到 16×', () => {
    const sim = createSimulation({ ...defaultSimConfig(), timeScale: 40 })
    expect(sim.config.timeScale).toBe(16)
    expect(sim.advance(0.05)).toBe(160)
    sim.updateConfig({ timeScale: 0 })
    expect(sim.config.timeScale).toBe(0.25)
    sim.reset({ ...defaultSimConfig(), timeScale: -1 })
    expect(sim.config.timeScale).toBe(0.25)
  })

  it('忽略非法墙钟增量，后续有效帧照常推进', () => {
    const sim = createSimulation(defaultSimConfig())
    expect(sim.advance(-1)).toBe(0)
    expect(sim.advance(NaN)).toBe(0)
    expect(sim.advance(TIMING.physicsDt)).toBe(1)
  })

  it('wallDt 远超过 maxFrameTime 时，只按 maxFrameTime × timeScale 推进，不会暴走', () => {
    const sim = createSimulation(defaultSimConfig()) // timeScale = 1.0
    const steps = sim.advance(10) // 10s 墙钟，远超 maxFrameTime=0.1s

    const expectedSteps = Math.round((TIMING.maxFrameTime * 1.0) / TIMING.physicsDt)
    expect(steps).toBe(expectedSteps)
    expect(sim.state.t).toBeCloseTo(expectedSteps * TIMING.physicsDt, 9)

    // 换一个更大的 wallDt，结果必须完全相同——证明截断发生在乘 timeScale 之前
    const sim2 = createSimulation(defaultSimConfig())
    const steps2 = sim2.advance(999)
    expect(steps2).toBe(expectedSteps)
  })

  it('暂停时 advance 不消费累加器，不推进任何步数', () => {
    const sim = createSimulation(defaultSimConfig())
    sim.setPaused(true)
    const steps = sim.advance(1)
    expect(steps).toBe(0)
    expect(sim.state.t).toBe(0)
  })
})

describe('createSimulation：stepBy 单步', () => {
  it('按仿真时间推进，暂停时照样生效——单步就是给暂停态用的', () => {
    const sim = createSimulation(defaultSimConfig())
    sim.setPaused(true)

    const steps = sim.stepBy(0.5)

    expect(steps).toBe(Math.round(0.5 / TIMING.physicsDt))
    expect(sim.state.t).toBeCloseTo(0.5, 9)
  })

  it('不乘 timeScale——单步的语义是"往前走这么多仿真秒"，与播放速度无关', () => {
    const sim = createSimulation({ ...defaultSimConfig(), timeScale: 4 })
    sim.stepBy(0.5)
    expect(sim.state.t).toBeCloseTo(0.5, 9)
  })

  it('不污染 advance 的累加器：单步之后一次 advance 推进的步数与没单步过时相同', () => {
    const withStep = createSimulation(defaultSimConfig())
    withStep.stepBy(0.5)
    const stepsAfter = withStep.advance(0.05)

    const clean = createSimulation(defaultSimConfig())
    const stepsClean = clean.advance(0.05)

    expect(stepsAfter).toBe(stepsClean)
  })

  it('推进量不足一个物理步时不推进，也不把余量攒起来', () => {
    const sim = createSimulation(defaultSimConfig())
    const steps = sim.stepBy(TIMING.physicsDt / 2)
    expect(steps).toBe(0)
    expect(sim.state.t).toBe(0)
  })
})

describe('createSimulation：分频正确性', () => {
  it('跑 1 秒仿真（200 个物理步）时，制导恰好被调用 10 次', () => {
    const sim = createSimulation(defaultSimConfig())
    for (let i = 0; i < 200; i++) sim.step()
    // 决策日志与制导重算同频（10 Hz），用其条数间接验证制导调用次数
    expect(sim.telemetry.decisions().length).toBe(10)
    expect(sim.stopReason).toBeNull() // 1 秒内不可能已经停机
  })
})

describe('createSimulation：数值守护', () => {
  it('状态分量被置为 Infinity 后，下一步立即停机于 NUMERICAL 并记录失败阶段', () => {
    const sim = createSimulation(defaultSimConfig())
    for (let i = 0; i < 50; i++) sim.step() // 先跑几步，进入正常飞行状态

    sim.state.r.x = Infinity // 直接篡改内部状态（测试专用手段，模拟数值发散）
    sim.step()

    expect(sim.stopReason).toBe('NUMERICAL')
    expect(sim.failureNote).not.toBeNull()
    expect(sim.failureNote).toContain('T+')

    // 已停机后再 step 必须是空操作，不应抛异常也不应改变 stopReason
    const noteBefore = sim.failureNote
    sim.step()
    expect(sim.stopReason).toBe('NUMERICAL')
    expect(sim.failureNote).toBe(noteBefore)
  })
})

describe('createSimulation：完整飞行（阶段 2 核心判据）', () => {
  // ⚠️ 若本用例失败且卡在 PITCH_KICK 阶段：这是 vehicle/stateMachine.ts 的既有缺陷，
  // 不是 sim/ 装配层的问题，详见任务报告"契约问题"一节。根因：PITCH_KICK → GRAVITY_TURN
  // 的判据（stateMachine.ts 的 PITCH_DEVIATION_LIMIT）比较的是"姿态偏离竖直角"
  // （derived.pitch），但 guidance/ascent.ts 在 PITCH_KICK 阶段只命令一个固定
  // 1.5° 的姿态偏置（PITCH_KICK_ANGLE）且控制器会一直把姿态钉在这个小偏置上，
  // 姿态偏离永远到不了 2° 的阈值。ascent.ts 自己导出了 GRAVITY_TURN_TRIGGER
  // 常量并注明"供 stateMachine.ts 复用"，语义是"速度矢量偏离竖直"而非姿态角，
  // 但 stateMachine.ts 用了本地重复定义的 PITCH_DEVIATION_LIMIT 且比较对象是
  // derived.pitch（姿态），从未接上真正的速度矢量判据，导致该转换条件事实上
  // 永远不成立，箭体会在 PITCH_KICK 阶段一直烧到燃料耗尽。
  it(
    '完整 RTLS 仿真能跑到停机，全程无 NaN——不要求触地成功，只要求不崩、不发散、能走完状态机',
    () => {
      const sim = createSimulation(defaultSimConfig())
      const maxSteps = 500_000 // 2500s 仿真时间，远超 RTLS 标称任务时长（约 8~10 分钟）

      let steps = 0
      while (sim.stopReason === null && steps < maxSteps) {
        sim.step()
        steps++
      }

      expect(steps).toBeLessThan(maxSteps) // 必须在步数上限内自然停机，不能卡死
      expect(sim.stopReason).not.toBeNull()
      expect(sim.stopReason).not.toBe('NUMERICAL') // 全程无 NaN/Inf 发散
    },
    60_000,
  )
})

describe('createSimulation：预测轨迹', () => {
  it('PRELAUNCH 阶段（发射台上）预测轨迹为空', () => {
    const sim = createSimulation(defaultSimConfig())
    expect(sim.predictedPathEnu()).toEqual([])
  })

  it('起飞离开发射台后预测轨迹非空，且点数控制在百点量级', () => {
    const sim = createSimulation(defaultSimConfig())
    for (let i = 0; i < 2000; i++) sim.step() // 10s，足以脱离 PRELAUNCH
    const path = sim.predictedPathEnu()
    expect(path.length).toBeGreaterThan(0)
    expect(path.length).toBeLessThanOrEqual(101) // 初始点 + 最多 100 个积分步
  })
})

describe('createSimulation：配置与 reset', () => {
  it.each([{ timeScale: 4 }, { initialPropellantMass: 18000 }])('播放或重跑配置不改变正在飞行的再入轨迹：%j', patch => {
    const config = starshipCatchConfig()
    config.entryInterface = { ...config.entryInterface!, altitude: 60000 }
    const reference = createSimulation(config)
    const changed = createSimulation(config)
    reference.stepBy(2)
    changed.stepBy(2)
    expect(Math.abs(reference.command.debug.entryPrediction!.bank)).toBeGreaterThan(0)
    changed.updateConfig(patch)
    reference.stepBy(0.5)
    changed.stepBy(0.5)
    expect(changed.config).toMatchObject(patch)
    expect(changed.state).toEqual(reference.state)
  }, 60_000)

  it('updateConfig 切换 recoveryMode 会自动 reset，回到发射台初始状态并清空遥测', () => {
    const sim = createSimulation(defaultSimConfig()) // 默认 RTLS
    for (let i = 0; i < 200; i++) sim.step()
    expect(sim.state.t).toBeGreaterThan(0)
    expect(sim.telemetry.decisions().length).toBeGreaterThan(0)

    sim.updateConfig({ recoveryMode: 'ASDS' })

    expect(sim.config.recoveryMode).toBe('ASDS')
    expect(sim.state.t).toBe(0)
    expect(sim.state.phase).toBe('PRELAUNCH')
    expect(sim.telemetry.decisions().length).toBe(0)
  })

  it('updateConfig 修改非 recoveryMode 字段（如增益）不重置飞行状态', () => {
    const sim = createSimulation(defaultSimConfig())
    for (let i = 0; i < 200; i++) sim.step()
    const tBefore = sim.state.t

    const config = sim.config
    sim.updateConfig({ gains: { ...config.gains, aeroKp: config.gains.aeroKp * 2 } })

    expect(sim.state.t).toBe(tBefore) // 飞行未被打断
    expect(sim.config.gains.aeroKp).toBeCloseTo(defaultSimConfig().gains.aeroKp * 2, 9)
  })

  it('reset() 不传参数时用当前配置重新开始', () => {
    const sim = createSimulation(defaultSimConfig())
    for (let i = 0; i < 200; i++) sim.step()
    sim.reset()
    expect(sim.state.t).toBe(0)
    expect(sim.state.phase).toBe('PRELAUNCH')
    expect(sim.telemetry.samples()).toEqual([])
  })
})

describe('createSimulation：发射台单边接触约束（压紧装置）', () => {
  /** 判断当前步是否仍处于压紧装置保持状态：竖直速度非零即已释放。 */
  const isReleased = (sim: ReturnType<typeof createSimulation>): boolean =>
    Math.abs(sim.derived.verticalSpeed) > 1e-6

  it('保持期间每一步高度钉在台面、竖直速度为零', () => {
    const sim = createSimulation(defaultSimConfig())
    // 释放窗口预期在 [0.40, 0.50]（T/W 穿越 1 @ 0.435），0.35s 留出安全边际，
    // 确保这段区间内压紧装置一直没有释放。
    const stepsBeforeRelease = Math.round(0.35 / TIMING.physicsDt)
    for (let i = 0; i < stepsBeforeRelease; i++) {
      sim.step()
      expect(sim.derived.altitude).toBeCloseTo(SITES.launchPad.elevation, 6)
      expect(sim.derived.verticalSpeed).toBeCloseTo(0, 6)
    }
  })

  it('释放发生在 t ∈ [0.40, 0.50]（T/W 穿越 1 @ 0.435）', () => {
    const sim = createSimulation(defaultSimConfig())
    const maxSteps = Math.round(1.0 / TIMING.physicsDt)
    let releaseT: number | null = null
    for (let i = 0; i < maxSteps; i++) {
      sim.step()
      if (isReleased(sim)) {
        releaseT = sim.state.t
        break
      }
    }
    expect(releaseT).not.toBeNull()
    expect(releaseT!).toBeGreaterThanOrEqual(0.4)
    expect(releaseT!).toBeLessThanOrEqual(0.5)
  })

  it('释放后到 t=5s，没有任何一步 altitude 低于台面高度', () => {
    const sim = createSimulation(defaultSimConfig())
    const maxSteps = Math.round(5 / TIMING.physicsDt)
    let released = false
    for (let i = 0; i < maxSteps; i++) {
      sim.step()
      if (!released) {
        if (isReleased(sim)) released = true
        continue
      }
      expect(sim.derived.altitude).toBeGreaterThanOrEqual(SITES.launchPad.elevation - 1e-6)
    }
    expect(released).toBe(true)
  })

  it('闩锁不可复位：仍处于 LIFTOFF 阶段内丧失推力、跌回地面时不会被重新钉死', () => {
    // 关键场景：故意只爬升到 200 m（< 500 m 的 LIFTOFF→PITCH_KICK 门限）就切断推力
    // ——此时竖直速度约 42 m/s，切断推力后惯性滑升的峰值高度经验证仍留在 500 m
    // 门限以下（见下面对 peakAltitude 的断言），全程停留在 LIFTOFF 阶段。这正是
    // "按阶段门控"实现会出错的场景：阶段自始至终都是 LIFTOFF，若约束按阶段而非
    // 闩锁状态判断，就会把跌落的箭体重新接住。
    const sim = createSimulation(defaultSimConfig())
    const maxClimbSteps = Math.round(20 / TIMING.physicsDt)
    let reachedTarget = false
    for (let i = 0; i < maxClimbSteps; i++) {
      sim.step()
      if (sim.derived.altitude > 200) {
        reachedTarget = true
        break
      }
    }
    expect(reachedTarget).toBe(true)
    expect(sim.state.phase).toBe('LIFTOFF') // 仍在 LIFTOFF 阶段内（200 < 500m 门限）

    // 模拟起飞后丧失推力（不改变 recoveryMode，不触发 reset）
    sim.updateConfig({ thrustScale: 0 })

    const maxFallSteps = Math.round(60 / TIMING.physicsDt)
    let wentBelowPad = false
    let peakAltitude = sim.derived.altitude
    let leftLiftoffPhase = false
    for (let i = 0; i < maxFallSteps && sim.stopReason === null; i++) {
      sim.step()
      peakAltitude = Math.max(peakAltitude, sim.derived.altitude)
      if (sim.state.phase !== 'LIFTOFF' && sim.state.phase !== 'TOUCHDOWN' && sim.state.phase !== 'FAILED') {
        leftLiftoffPhase = true
      }
      if (!wentBelowPad && sim.derived.altitude < SITES.launchPad.elevation) {
        wentBelowPad = true
        // 闩锁已释放，不应被重新钉死——竖直速度必须非零
        expect(Math.abs(sim.derived.verticalSpeed)).toBeGreaterThan(1e-6)
      }
    }

    // 惯性滑升峰值必须留在 500 m 门限以下、全程没有转出 LIFTOFF 阶段（除了最终
    // 触地/失败），场景才是"阶段门控会误接住"的那种场景，而不是先转出 LIFTOFF
    // 再掉回来（那样阶段门控版本反而也会"恰好"正确）。
    expect(peakAltitude).toBeLessThan(500)
    expect(leftLiftoffPhase).toBe(false)
    expect(wentBelowPad).toBe(true)
    expect(sim.stopReason).not.toBeNull()
    expect(['TOUCHDOWN', 'FAILED']).toContain(sim.stopReason)
  })

  it('reset() 复位闩锁：释放之后 reset，再跑一步应重新回到台面保持', () => {
    const sim = createSimulation(defaultSimConfig())
    const stepsToRelease = Math.round(0.5 / TIMING.physicsDt)
    for (let i = 0; i < stepsToRelease; i++) sim.step()
    expect(isReleased(sim)).toBe(true) // 已释放

    sim.reset()
    sim.step()

    expect(sim.derived.altitude).toBeCloseTo(SITES.launchPad.elevation, 6)
    expect(sim.derived.verticalSpeed).toBeCloseTo(0, 6)
  })
})
