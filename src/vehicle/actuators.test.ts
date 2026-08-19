import { describe, it, expect } from 'vitest'
import type { ActuatorCommand, ActuatorState } from '@/types'
import { defaultSimConfig } from './falcon9'
import { createActuatorState, updateActuator } from './actuators'

function cmd(overrides: Partial<ActuatorCommand> = {}): ActuatorCommand {
  return {
    throttle: 1,
    engineCount: 1,
    gimbalPitch: 0,
    gimbalYaw: 0,
    gridfin: [0, 0, 0, 0],
    rcsTorque: { x: 0, y: 0, z: 0 },
    deployGridfins: false,
    deployLegs: false,
    ...overrides,
  }
}

describe('createActuatorState', () => {
  it('返回全零的初始状态', () => {
    const s = createActuatorState()
    expect(s.throttleActual).toBe(0)
    expect(s.enginesFiring).toBe(0)
    expect(s.gridfinActual).toEqual([0, 0, 0, 0])
    expect(s.legDeployRatio).toBe(0)
    expect(s.gridfinDeployRatio).toBe(0)
  })
})

describe('updateActuator 纯函数性质', () => {
  it('不修改 current 入参对象', () => {
    const current = createActuatorState()
    const snapshot: ActuatorState = JSON.parse(JSON.stringify(current))
    updateActuator(current, cmd({ engineCount: 1, deployLegs: true }), 0.1, defaultSimConfig(), 200)
    expect(current).toEqual(snapshot)
  })

  it('不修改 cmd 入参对象', () => {
    const command = cmd({ gimbalPitch: 0.05, rcsTorque: { x: 100, y: 0, z: 0 } })
    const snapshot: ActuatorCommand = JSON.parse(JSON.stringify(command))
    updateActuator(createActuatorState(), command, 0.1, defaultSimConfig(), 200)
    expect(command).toEqual(snapshot)
  })

  it('相同输入产生相同输出（可复现）', () => {
    const current = createActuatorState()
    const command = cmd({ engineCount: 1, throttle: 0.8 })
    const a = updateActuator(current, command, 0.1, defaultSimConfig(), 200)
    const b = updateActuator(current, command, 0.1, defaultSimConfig(), 200)
    expect(a).toEqual(b)
  })
})

describe('updateActuator 组装行为', () => {
  it('点火后节流从零开始爬升', () => {
    const next = updateActuator(createActuatorState(), cmd({ engineCount: 1, throttle: 1 }), 0.1, defaultSimConfig(), 200)
    expect(next.throttleActual).toBeGreaterThan(0)
    expect(next.enginesFiring).toBe(1)
  })

  it('config.throttleMin 覆盖默认节流下限', () => {
    const config = { ...defaultSimConfig(), throttleMin: 0.57 }
    let s = createActuatorState()
    for (let i = 0; i < 500; i++) s = updateActuator(s, cmd({ engineCount: 1, throttle: 0.5 }), 0.01, config, 200)
    expect(s.throttleActual).toBeCloseTo(0.57, 6)
  })

  it('着陆腿指令下达后展开比例单调上升到 1，且不修改入参', () => {
    let s = createActuatorState()
    for (let i = 0; i < 100; i++) {
      const before = s.legDeployRatio
      s = updateActuator(s, cmd({ deployLegs: true }), 1, defaultSimConfig(), 200)
      expect(s.legDeployRatio).toBeGreaterThanOrEqual(before)
    }
    expect(s.legDeployRatio).toBe(1)
  })

  it('未收到展开指令时着陆腿保持收起', () => {
    const next = updateActuator(createActuatorState(), cmd({ deployLegs: false }), 1, defaultSimConfig(), 200)
    expect(next.legDeployRatio).toBe(0)
  })

  it('RCS 力矩指令经死区与上限处理后写入 rcsTorque/rcsFiring', () => {
    const next = updateActuator(
      createActuatorState(),
      cmd({ rcsTorque: { x: 5_000, y: 0, z: 0 } }),
      0.01,
      defaultSimConfig(),
      200,
    )
    expect(next.rcsTorque.x).toBeGreaterThan(0)
    expect(next.rcsFiring).toBe(true)
  })

  it('栅格翼指令驱动 gridfinActual 变化（需先下达展开指令）', () => {
    let s = createActuatorState()
    for (let i = 0; i < 300; i++) {
      s = updateActuator(s, cmd({ gridfin: [0.1, 0.1, 0.1, 0.1], deployGridfins: true }), 0.05, defaultSimConfig(), 200)
    }
    expect(s.gridfinActual[0]).toBeCloseTo(0.1, 3)
    expect(s.gridfinDeployRatio).toBe(1)
  })

  it('未下达展开指令时，即便有偏角指令栅格翼也纹丝不动', () => {
    let s = createActuatorState()
    for (let i = 0; i < 300; i++) {
      s = updateActuator(s, cmd({ gridfin: [0.1, 0.1, 0.1, 0.1], deployGridfins: false }), 0.05, defaultSimConfig(), 200)
    }
    expect(s.gridfinActual[0]).toBe(0)
    expect(s.gridfinDeployRatio).toBe(0)
  })
})
