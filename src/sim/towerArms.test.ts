import { describe, expect, it } from 'vitest'
import { TOWER } from '@/core/constants'
import { armGapAtAxis, createTowerArmsState, updateTowerArms, type TowerArmsCommand } from './towerArms'

const HOLD: TowerArmsCommand = { closeArms: false, carriageTarget: 100, retractQuickDisconnect: false }

function run(command: TowerArmsCommand, seconds: number, dt = 0.01) {
  let state = createTowerArmsState(100)
  for (let t = 0; t < seconds; t += dt) state = updateTowerArms(state, command, dt)
  return state
}

describe('夹臂开合', () => {
  it('初始全开；合臂指令下 armCloseTime 秒内闭合到 0，之前不会提前到位', () => {
    expect(createTowerArmsState(100).armOpenAngle).toBe(TOWER.armMaxOpenAngle)
    const command = { ...HOLD, closeArms: true }
    expect(run(command, TOWER.armCloseTime * 0.5).armOpenAngle).toBeCloseTo(TOWER.armMaxOpenAngle / 2, 2)
    expect(run(command, TOWER.armCloseTime + 0.05).armOpenAngle).toBe(0)
  })

  it('全开时轴线处间隙约 26 m，闭合时等于闭合间隙 9.6 m', () => {
    expect(armGapAtAxis(0)).toBe(TOWER.armClosedGap)
    expect(armGapAtAxis(TOWER.armMaxOpenAngle)).toBeGreaterThan(25)
    expect(armGapAtAxis(TOWER.armMaxOpenAngle)).toBeLessThan(28)
  })
})

describe('滑车与加注臂', () => {
  it('滑车按 carriageSpeed 匀速移动，目标超出行程时停在端点', () => {
    expect(run({ ...HOLD, carriageTarget: 90 }, 5).carriageHeight).toBeCloseTo(100 - 5 * TOWER.carriageSpeed, 1)
    expect(run({ ...HOLD, carriageTarget: 0 }, 200).carriageHeight).toBe(TOWER.carriageMinHeight)
    expect(createTowerArmsState(999).carriageHeight).toBe(TOWER.carriageMaxHeight)
  })

  it('加注臂收回到 π/2 后停住', () => {
    expect(run({ ...HOLD, retractQuickDisconnect: true }, 30).quickDisconnectAngle).toBeCloseTo(Math.PI / 2, 9)
  })

  it('dt = 0（暂停）时状态不变', () => {
    const state = createTowerArmsState(100)
    expect(updateTowerArms(state, { closeArms: true, carriageTarget: 30, retractQuickDisconnect: true }, 0)).toEqual(state)
  })
})
