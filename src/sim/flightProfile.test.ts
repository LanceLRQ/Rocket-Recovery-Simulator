/**
 * 飞行剖面验收 —— 阶段 3 的整定目标，对应 docs/06 第 3.1 节的调试顺序表。
 *
 * 这些断言是**整定驱动器**：先红后绿，逐项解锁。判据全部来自 docs/02 的标称
 * 时间线与 docs/01 的参数表，不是拍脑袋定的区间——改动判据前先回去核对文档。
 *
 * 与单元测试的分工：单元测试保证每层算法自身正确，本文件保证**它们串起来
 * 之后弹道是对的**。上一阶段的教训是这两者查出来的问题完全不同——上升段
 * 死锁在所有单元测试全绿的情况下存在了整整一个阶段。
 */

import { describe, expect, it } from 'vitest'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { FALCON9 } from '@/vehicle/falcon9'
import { G0 } from '@/core/constants'
import { massProperties } from '@/physics/rigidbody'
import { runFlight } from './flightProfile'
import { solveDroneShipSite } from './droneShipPlacement'
import type { SimConfig } from '@/types'

function rtlsConfig(): SimConfig {
  return { ...defaultSimConfig(), recoveryMode: 'RTLS' }
}

describe('阶段 3 · 第 1 项：跑完不崩', () => {
  const profile = runFlight(rtlsConfig())

  it('能在步数上限内自然停机', () => {
    expect(profile.hitStepLimit).toBe(false)
    expect(profile.stopReason).not.toBeNull()
  })

  it('全程无数值发散', () => {
    expect(profile.failureNote).toBeNull()
    expect(profile.stopReason).not.toBe('NUMERICAL')
  })

  it('每个采样点的状态量都是有限值', () => {
    for (const p of profile.transitions) {
      expect(Number.isFinite(p.altitude), `${p.phase} 高度非有限`).toBe(true)
      expect(Number.isFinite(p.groundSpeed), `${p.phase} 速度非有限`).toBe(true)
      expect(Number.isFinite(p.mass), `${p.phase} 质量非有限`).toBe(true)
    }
  })
})

describe('阶段 3 · 第 2 项：起飞与引力转弯', () => {
  it('起飞推重比落在 1.3~1.5（docs/06 E8：参数表自洽值 1.377）', () => {
    const mass = massProperties(FALCON9.stage1.propellantMass, defaultSimConfig(), 'PRELAUNCH').mass
    const twr = (FALCON9.stage1.thrustSeaLevel * FALCON9.stage1.engineCount) / (mass * G0)
    expect(twr).toBeGreaterThan(1.3)
    expect(twr).toBeLessThan(1.5)
  })

  const profile = runFlight(rtlsConfig())

  it('弹道平滑推进：起飞 → pitch kick → 引力转弯依次发生', () => {
    const order = profile.transitions.map((p) => p.phase)
    expect(order.slice(0, 4)).toEqual(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN'])
  })

  it('★ MECO 时水平速度占主导——飞行路径角应已转过 45°', () => {
    expect(profile.meco, 'MECO 未发生').not.toBeNull()
    const meco = profile.meco!
    // γ 是速度矢量相对当地水平面的仰角。90° = 垂直上升。真实猎鹰 9 号
    // MECO 时约 25~35°，此处放宽到 45° 作为"水平分量已占主导"的底线。
    expect(
      meco.flightPathAngle,
      `MECO 时 γ=${meco.flightPathAngle.toFixed(1)}°，弹道过陡（vv=${meco.verticalSpeed.toFixed(0)} vh=${meco.horizontalSpeed.toFixed(0)}）`,
    ).toBeLessThan(45)
  })
})

describe('阶段 3 · 第 3 项：Max-Q', () => {
  const profile = runFlight(rtlsConfig())

  it('峰值动压落在 25~40 kPa（docs/01 第 7 节：30~35 kPa）', () => {
    const q = profile.maxQ.dynamicPressure / 1000
    expect(q, `实测峰值 ${q.toFixed(1)} kPa @ T+${profile.maxQ.t.toFixed(1)}s`).toBeGreaterThan(25)
    expect(q, `实测峰值 ${q.toFixed(1)} kPa @ T+${profile.maxQ.t.toFixed(1)}s`).toBeLessThan(40)
  })

  it('Max-Q 发生在 T+60~85 s（docs/02 第 2 节时间线）', () => {
    expect(profile.maxQ.t, `实测 T+${profile.maxQ.t.toFixed(1)}s`).toBeGreaterThan(60)
    expect(profile.maxQ.t, `实测 T+${profile.maxQ.t.toFixed(1)}s`).toBeLessThan(85)
  })
})

describe('阶段 3 · 第 4 项：MECO', () => {
  const profile = runFlight(rtlsConfig())

  it('MECO 速度 1,900~2,400 m/s', () => {
    expect(profile.meco).not.toBeNull()
    const v = profile.meco!.groundSpeed
    expect(v, `实测 ${v.toFixed(0)} m/s`).toBeGreaterThan(1_900)
    expect(v, `实测 ${v.toFixed(0)} m/s`).toBeLessThan(2_400)
  })

  it('MECO 高度 60~85 km', () => {
    expect(profile.meco).not.toBeNull()
    const h = profile.meco!.altitude / 1000
    expect(h, `实测 ${h.toFixed(1)} km`).toBeGreaterThan(60)
    expect(h, `实测 ${h.toFixed(1)} km`).toBeLessThan(85)
  })

  it('★ MECO 剩余推进剂的可用 Δv 足以覆盖 RTLS 三段燃烧', () => {
    expect(profile.meco).not.toBeNull()
    const meco = profile.meco!

    // 判据取"可用 Δv vs 需求 Δv"，而不是某个绝对吨位——绝对值随干质量、
    // 比冲、弹道形状而变，定死一个数只是把当前实现的现状固化成断言。
    const ve = FALCON9.stage1.ispVacuum * G0
    const dryMass = FALCON9.stage1.dryMass
    const availableDv = ve * Math.log((dryMass + meco.mProp) / dryMass)

    // 需求：boostback（按 ascent.ts 的 0.8×水平速度经验比例）+ entry 650 + landing 425
    const horizontalSpeed = meco.groundSpeed * Math.cos((meco.flightPathAngle * Math.PI) / 180)
    const requiredDv = 0.8 * horizontalSpeed + 650 + 425

    expect(
      availableDv,
      `可用 ${availableDv.toFixed(0)} m/s < 需求 ${requiredDv.toFixed(0)} m/s（余料 ${(meco.mProp / 1000).toFixed(1)} t）`,
    ).toBeGreaterThan(requiredDv)
  })
})

describe('阶段 3 · 第 6~10 项：完整回收链路', () => {
  const profile = runFlight(rtlsConfig())

  it('状态机走完全部回收阶段', () => {
    const required = ['BOOSTBACK', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY'] as const
    const missing = required.filter((p) => !profile.reached.has(p))
    expect(missing, `未到达：${missing.join(', ')}；停在 ${profile.finalPhase}`).toEqual([])
  })

  it('★ 触地垂直速度 < 2 m/s（docs/05 §4.1 功能验收）', () => {
    expect(profile.outcome, '未产生终局').not.toBeNull()
    const vv = Math.abs(profile.outcome!.verticalSpeed)
    expect(vv, `实测 ${vv.toFixed(1)} m/s，判定 ${profile.outcome!.verdict}`).toBeLessThan(2)
  })

  it('★ 触地水平偏差 < 5 m', () => {
    expect(profile.outcome).not.toBeNull()
    const miss = profile.outcome!.targetMiss
    expect(miss, `实测 ${miss.toFixed(0)} m`).toBeLessThan(5)
  })
})

// 这组要先解算驳船布放（本身就要跑数次全流程），再跑一次正式飞行，是本文件
// 最慢的一组。慢的是被测对象：ASDS 的目标点不是固定站点，"落点判据"必须建立
// 在解出来的驳船位置上，否则量的是布放误差而不是制导精度。
describe('阶段 4 · ASDS 回收链路（docs/06 E40/E44）', { timeout: 120_000 }, () => {
  const placement = solveDroneShipSite({ ...defaultSimConfig(), recoveryMode: 'ASDS' })
  const profile = runFlight({ ...defaultSimConfig(), recoveryMode: 'ASDS', droneShipSite: placement.site })

  it('状态机走完全部回收阶段（ASDS 不做返场燃烧，无 BOOSTBACK）', () => {
    const required = ['COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY'] as const
    const missing = required.filter((p) => !profile.reached.has(p))
    expect(missing, `未到达：${missing.join(', ')}；停在 ${profile.finalPhase}`).toEqual([])
  })

  it('★ 触地垂直速度 < 2 m/s', () => {
    expect(profile.outcome, '未产生终局').not.toBeNull()
    const vv = Math.abs(profile.outcome!.verticalSpeed)
    expect(vv, `实测 ${vv.toFixed(2)} m/s，判定 ${profile.outcome!.verdict}`).toBeLessThan(2)
  })

  it('★ 触地水平偏差 < 5 m', () => {
    expect(profile.outcome).not.toBeNull()
    const miss = profile.outcome!.targetMiss
    expect(miss, `实测 ${miss.toFixed(1)} m`).toBeLessThan(5)
  })

  it('★ 触地姿态角 < 5°——ASDS 长期卡在这一条，直到补上触地关机通路才通过', () => {
    expect(profile.outcome).not.toBeNull()
    const tilt = (profile.outcome!.tiltAngle * 180) / Math.PI
    expect(tilt, `实测 ${tilt.toFixed(1)}°，判定 ${profile.outcome!.verdict}`).toBeLessThan(5)
  })

  it('触地时仍有推进剂余量——不是靠烧干换来的软着陆', () => {
    expect(profile.outcome).not.toBeNull()
    const left = profile.outcome!.propellantRemaining
    expect(left, `实测 ${left.toFixed(0)} kg`).toBeGreaterThan(500)
  })
})
