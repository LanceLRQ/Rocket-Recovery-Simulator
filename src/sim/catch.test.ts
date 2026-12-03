import { describe, it, expect } from 'vitest'
import type { DerivedState, Phase, VehicleState } from '@/types'
import { TOWER } from '@/core/constants'
import { DEG } from '@/core/math'
import { armInnerHalfGap, contactSurfaceHeight, horizontalDistanceToTower } from '@/core/towerGeometry'
import { STARSHIP_SPEC } from '@/vehicle/starship'
import { SUPER_HEAVY_SPEC } from '@/vehicle/superHeavy'
import { CATCH_LIMITS, createCatchState, loweringComplete, pinnedBaseHeight, takePendingVerdict, updateCatch } from './catch'

const DT = 0.005

function makeState(phase: Phase = 'LANDING_BURN', mProp = 30_000): VehicleState {
  return {
    t: 0,
    r: { x: 0, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 0 },
    q: { w: 1, x: 0, y: 0, z: 0 },
    w: { x: 0, y: 0, z: 0 },
    mProp,
    mRcs: 1_000,
    phase,
  }
}

function makeDerived(o: { h: number; x?: number; y?: number; vz?: number; vx?: number; vy?: number; tilt?: number }): DerivedState {
  const tilt = o.tilt ?? 0
  return {
    altitude: o.h + 37,
    terminalHeight: o.h,
    downrange: 0,
    speed: 0,
    groundSpeed: 0,
    verticalSpeed: o.vz ?? -1,
    mach: 0,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 280_000,
    airDensity: 1.2,
    pitch: Math.PI / 2 - tilt,
    yaw: 0,
    roll: 0,
    enuPosition: { x: o.x ?? 0, y: o.y ?? 0, z: o.h },
    enuVelocity: { x: o.vx ?? 0, y: o.vy ?? 0, z: o.vz ?? -1 },
    comOffset: 30,
    inertia: { x: 1e7, y: 1e8, z: 1e8 },
  }
}

/**
 * 沿着陆制导低档段的剖面 `v(h) = √(v_end² + 2·a·h)` 从 `from` 米降到捕获面以下，逐物理步
 * 推进夹臂逻辑，到达捕获面时的下沉速度就是 `vEnd`。横向偏差与姿态保持不变——只考察
 * 夹臂与判决本身。
 */
function descend(o: { from?: number; vEnd: number; x?: number; y?: number; vx?: number; tilt?: number; mProp?: number }, spec = SUPER_HEAVY_SPEC) {
  const s = createCatchState(spec)
  const state = makeState('LANDING_BURN', o.mProp)
  let h = o.from ?? 40
  while (h > -1 && s.verdict === null) {
    const vz = -Math.sqrt(o.vEnd ** 2 + 2 * 3 * Math.max(h, 0))
    updateCatch(s, spec, state, makeDerived({ h, x: o.x, y: o.y, vz, vx: o.vx, tilt: o.tilt }), DT)
    h += vz * DT
  }
  return s
}

describe('发射塔几何（core/towerGeometry.ts）', () => {
  it('闭合时半间隙 4.8 m，比箭体半径大 0.3 m', () => {
    expect(armInnerHalfGap(0)).toBeCloseTo(TOWER.armClosedGap / 2, 9)
    expect(armInnerHalfGap(0) - SUPER_HEAVY_SPEC.diameter / 2).toBeCloseTo(0.3, 9)
  })

  it('塔身在正北 22 m 处：发射台轴线离塔 22 m，塔内为 0', () => {
    expect(horizontalDistanceToTower(0, 0)).toBeCloseTo(TOWER.faceToAxis, 9)
    expect(horizontalDistanceToTower(0, TOWER.faceToAxis + 1)).toBe(0)
  })

  it('接触面：台面范围内是台面，其外是地面（均相对捕获面）', () => {
    expect(contactSurfaceHeight(0, 0)).toBe(TOWER.mountTopHeight - TOWER.catchPlaneHeight)
    expect(contactSurfaceHeight(50, 0)).toBe(-TOWER.catchPlaneHeight)
  })
})

describe('捕获判决（docs/13 §7.8）', () => {
  it('居中、慢降、竖直：CAUGHT', () => {
    const s = descend({ vEnd: 1 })
    expect(s.verdict).toBe('CAUGHT')
    expect(s.armsOnBody).toBe(true)
  })

  it('竖速 2~4 m/s：HARD_CATCH；超过 4 m/s：托不住，MISSED_ARMS', () => {
    expect(descend({ vEnd: 3 }).verdict).toBe('HARD_CATCH')
    expect(descend({ vEnd: 5 }).verdict).toBe('MISSED_ARMS')
  })

  it('倾角 3°~6°：HARD_CATCH', () => {
    expect(descend({ vEnd: 1, tilt: 4 * DEG }).verdict).toBe('HARD_CATCH')
  })

  it('沿臂方向偏差超出 4 m：MISSED_ARMS', () => {
    expect(descend({ vEnd: 1, y: -(CATCH_LIMITS.alongArmOffset + 1) }).verdict).toBe('MISSED_ARMS')
  })

  it('偏离太远时夹臂不合：MISSED_ARMS', () => {
    const s = descend({ vEnd: 1, y: -9 })
    expect(s.closeCommanded).toBe(false)
    expect(s.verdict).toBe('MISSED_ARMS')
  })

  it('闭合轴方向偏 2.5 m 时合臂，夹臂扫到箭体：ARM_STRIKE', () => {
    expect(descend({ vEnd: 1, x: 2.5 }).verdict).toBe('ARM_STRIKE')
  })

  it('推进剂耗尽但其余都在范围内：OUT_OF_FUEL', () => {
    expect(descend({ vEnd: 1, mProp: 0 }).verdict).toBe('OUT_OF_FUEL')
  })

  it('下降得太快来不及合臂：MISSED_ARMS', () => {
    // 下沉速度在 15 m/s 以上不触发合臂（CLOSE_TRIGGER_MAX_DESCENT），夹臂一直张开
    const s = descend({ vEnd: 16, from: 60 })
    expect(s.closeCommanded).toBe(false)
    expect(s.verdict).toBe('MISSED_ARMS')
  })

  it('箭体擦到塔身：TOWER_STRIKE', () => {
    const s = createCatchState()
    updateCatch(s, SUPER_HEAVY_SPEC, makeState(), makeDerived({ h: 60, y: TOWER.faceToAxis - 2 }), DT)
    expect(s.verdict).toBe('TOWER_STRIKE')
  })

  it('判决只交给状态机一次', () => {
    const s = descend({ vEnd: 1 })
    expect(takePendingVerdict(s)).toBe('CAUGHT')
    expect(takePendingVerdict(s)).toBeNull()
  })
})

describe.each([SUPER_HEAVY_SPEC, STARSHIP_SPEC])('$id 捕获后锁止', (spec) => {
  it.each([[1, 'CAUGHT'], [3, 'HARD_CATCH']] as const)('%s m/s 到达：%s 后短行程减速并停住', (vEnd, verdict) => {
    const s = descend({ vEnd, x: 0.6 }, spec)
    expect(s.verdict).toBe(verdict)
    expect(s.arms.armOpenAngle).toBe(0)
    expect(pinnedBaseHeight(s, spec)).toBeCloseTo(0, 9)
    expect(loweringComplete(s, spec)).toBe(false)

    const settle = (dt: number) => updateCatch(s, spec, makeState('CATCH'), makeDerived({ h: 0 }), dt)
    const start = s.arms.carriageHeight
    settle(0.4)
    const first = s.arms.carriageHeight
    settle(0.4)
    const second = s.arms.carriageHeight
    expect(start - first).toBeGreaterThan(first - second)
    expect(first - second).toBeGreaterThan(0)

    settle(0.4)
    expect(loweringComplete(s, spec)).toBe(true)
    expect(pinnedBaseHeight(s, spec)).toBeCloseTo(-0.8, 9)
    expect(s.arms.armOpenAngle).toBe(0)
    const locked = s.arms.carriageHeight
    settle(5)
    expect(s.arms.carriageHeight).toBe(locked)
  })
})

it('按箭型捕获销高度设置滑车：飞船 77.8 m，超重 101.8 m', () => {
  const ship = createCatchState(STARSHIP_SPEC)
  expect(ship.arms.carriageHeight).toBe(77.8)
  updateCatch(ship, STARSHIP_SPEC, makeState(), makeDerived({ h: 500 }), DT)
  expect(ship.arms.carriageHeight).toBe(77.8)
  expect(createCatchState().arms.carriageHeight).toBe(101.8)
})
