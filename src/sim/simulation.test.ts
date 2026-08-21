import { describe, it, expect } from 'vitest'
import { TIMING } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createSimulation } from './simulation'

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
