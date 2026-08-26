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
import { createSimulation } from './simulation'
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

  it('★ 触地姿态角 < 5°', () => {
    expect(profile.outcome).not.toBeNull()
    const tilt = (profile.outcome!.tiltAngle * 180) / Math.PI
    expect(tilt, `实测 ${tilt.toFixed(2)}°，判定 ${profile.outcome!.verdict}`).toBeLessThan(5)
  })

  /**
   * RTLS 标称长期卡在 `vh < 1` 这一条上（横速 1.18 m/s），直到修正 D8 才通过。
   *
   * 根因不是整定不到位：旧实现里 TVC 的侧向推力与箭体倾倒方向同号，抹掉了
   * 真实火箭的非最小相位特性，横向环因此被整定到了一个在正确动力学下过快的
   * 带宽（kp=1.5，τ=0.67 s，比姿态环还快 3.8 倍）。符号修正后按串级原则把它
   * 放慢到 kp=0.6（τ=1.67 s），横速一次性从 1.18 掉到 0.05。
   */
  it('★ 判决为 SUCCESS——四项判据同时满足，不是"差一条"', () => {
    expect(profile.outcome).not.toBeNull()
    const o = profile.outcome!
    expect(
      o.verdict,
      `实测 ${o.verdict}：落点 ${o.targetMiss.toFixed(2)} m、` +
        `倾角 ${((o.tiltAngle * 180) / Math.PI).toFixed(2)}°、` +
        `竖速 ${o.verticalSpeed.toFixed(2)}、横速 ${o.horizontalSpeed.toFixed(2)} m/s`,
    ).toBe('SUCCESS')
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

  /**
   * ⚠️ **这条断言守着一个余量很薄的量，红了先看横速。**
   *
   * ASDS 触地横速 0.58 m/s，判据是 < 1——余量只有 0.42。实测把驳船站点平移
   * ±10 m 就足以让判决在 SUCCESS 与 HARD_LANDING 之间翻转（横速 0.54 ↔ 1.08），
   * 见 docs/06 E53。四项判据里其余三项余量都很足（落点 3.83/5、倾角 3.68/5、
   * 竖速 0.96/2），软着陆**质量本身**是稳健的，脆的只有横速这一条。
   *
   * 所以这条红了不等于回归：先看是不是横速刚过 1。真正的回归信号是竖速、倾角
   * 或落点跟着一起变差。
   */
  it('★ 判决为 SUCCESS', () => {
    expect(profile.outcome).not.toBeNull()
    const o = profile.outcome!
    expect(
      o.verdict,
      `实测 ${o.verdict}：落点 ${o.targetMiss.toFixed(2)} m、` +
        `倾角 ${((o.tiltAngle * 180) / Math.PI).toFixed(2)}°、` +
        `竖速 ${o.verticalSpeed.toFixed(2)}、横速 ${o.horizontalSpeed.toFixed(2)} m/s` +
        `（横速判据 < 1，余量最薄的一项）`,
    ).toBe('SUCCESS')
  })

  it('触地时仍有推进剂余量——不是靠烧干换来的软着陆', () => {
    expect(profile.outcome).not.toBeNull()
    const left = profile.outcome!.propellantRemaining
    expect(left, `实测 ${left.toFixed(0)} kg`).toBeGreaterThan(500)
  })
})

/**
 * 上面那组测试显式调用了 `solveDroneShipSite` 再把解出的站点塞进配置——它验证
 * 的是"解算器本身有效"，不会因为有人把 `defaultSimConfig()` 的默认站点改回
 * `null` 或改坏而变红。这里单独锁住：不做任何解算，原样调用
 * `defaultSimConfig()` 切到 ASDS 就必须是 SUCCESS。用户一进界面切 ASDS 直接跑
 * 就是这条路径；`droneShipSite` 一旦被改回 `null`（回退到 `SITES.droneShip`
 * 固定典型值，下程失配 178 km）或者 `SITES.droneShipSolved` 被改坏，这条测试
 * 会立刻报错，而不必等到有人手动切面板去发现。
 */
describe('阶段 4 · 默认配置开箱即成功（ASDS）', { timeout: 60_000 }, () => {
  it('★ defaultSimConfig() 不经解算直接切 ASDS 就是 SUCCESS', () => {
    const config = defaultSimConfig()
    config.recoveryMode = 'ASDS'
    const profile = runFlight(config)
    expect(profile.outcome, '未产生终局').not.toBeNull()
    const o = profile.outcome!
    expect(
      o.verdict,
      `实测 ${o.verdict}：落点 ${o.targetMiss.toFixed(2)} m、` +
        `竖速 ${o.verticalSpeed.toFixed(2)} m/s——` +
        `droneShipSite 默认值是否被改回 null 或改坏？`,
    ).toBe('SUCCESS')
  })
})

// ============================================================
// 阶段 4 · 风扰鲁棒性（docs/05 §4.2；docs/06 E46 / E47）
// ============================================================

describe('阶段 4 · 风扰下的返场与落点', { timeout: 120_000 }, () => {
  function windy(speed: number, estimateScale = 1): SimConfig {
    return { ...rtlsConfig(), windEnabled: true, windSpeed: speed, windEstimateScale: estimateScale }
  }

  it('★ 地面风 5 m/s 不再把 boostback 烧到燃料闸（E46 回归）', () => {
    // ⚠️ 这条守的是一个**单点**失效，不是渐变。关机判据曾是
    // `tBurn 触底 && residual < 500` 的合取；两个量在末段都在动，于是关不关得成
    // 变成一场竞赛。4.5 m/s 时 tBurn 先触底、正常关机（余料 16.7 t）；仅仅提到
    // 5 m/s，residual 抢先越过阈值，合取从此永不成立、节流恒为 1.0，多烧 6 t
    // 一路撞上装配层的燃料闸（余料 10.8 t），下游 entry/landing 被饿死，
    // 落点 125,749 m、坠毁 −195 m/s。
    //
    // 断言选"离开 BOOSTBACK 时的余料"而不是最终落点：余料才是这个缺陷的**直接
    // 指纹**（撞闸 vs 正常收敛差了 6 t），落点只是它传导下来的后果，用后果做断言
    // 会把别的原因也一起吞进来。
    const sim = createSimulation(windy(5))
    let propAtBoostbackEnd = Number.NaN
    let prev = sim.state.phase
    for (let i = 0; i < 400_000 && sim.stopReason === null; i++) {
      sim.step()
      if (sim.state.phase !== prev) {
        if (prev === 'BOOSTBACK') propAtBoostbackEnd = sim.state.mProp
        prev = sim.state.phase
      }
    }
    expect(propAtBoostbackEnd, 'BOOSTBACK 未发生').not.toBeNaN()
    expect(
      propAtBoostbackEnd / 1000,
      `离开 BOOSTBACK 时余料 ${(propAtBoostbackEnd / 1000).toFixed(2)} t——低于 14 t 说明又烧到燃料闸了`,
    ).toBeGreaterThan(14)

    const o = sim.outcome
    expect(o).not.toBeNull()
    expect(o!.verdict, `实测 ${o!.verdict}`).not.toBe('CRASH')
    expect(o!.verdict, `实测 ${o!.verdict}`).not.toBe('OUT_OF_FUEL')
  })

  it('★ 制导装订风廓线后，地面风 15 m/s 的落点回到几十米以内（E47 回归）', () => {
    // 补上 EnvironmentModel.wind 之前，制导预报器完全不建模风，闭环消不掉这个
    // 偏置：15 m/s 实测落点 115 m。补上后（装订准确）实测 7.1 m。
    // 阈值取 50 m 留足余量——本用例要守的是"偏置已被消掉"这个数量级事实，
    // 不是把当前实现的具体数字固化成断言。
    const sim = createSimulation(windy(15))
    for (let i = 0; i < 400_000 && sim.stopReason === null; i++) sim.step()
    const o = sim.outcome
    expect(o).not.toBeNull()
    expect(o!.targetMiss, `实测 ${o!.targetMiss.toFixed(1)} m`).toBeLessThan(50)
    expect(Math.abs(o!.verticalSpeed), `实测 ${o!.verticalSpeed.toFixed(2)} m/s`).toBeLessThan(2)
  })

  it('装订误差会实打实地变差——鲁棒性数字必须用非 1.0 的装订倍率去读', () => {
    // ⚠️ 这条不是性能断言，是**方法论断言**：如果制导拿到的风与真值完全一致，
    // "风扰 15 m/s 达标"只证明了实现自洽。这里验证 windEstimateScale 确实在
    // 起作用（装订偏低 30% 时落点明显变差），从而保证上一条用例里的 ×1
    // 不是唯一被测过的工况。实测 ×1 → 7.1 m，×0.7 → 31.0 m。
    const run = (scale: number): number => {
      const sim = createSimulation(windy(15, scale))
      for (let i = 0; i < 400_000 && sim.stopReason === null; i++) sim.step()
      return sim.outcome!.targetMiss
    }
    const accurate = run(1)
    const underestimated = run(0.7)
    expect(
      underestimated,
      `装订准确 ${accurate.toFixed(1)} m vs 装订偏低 ${underestimated.toFixed(1)} m——若两者相当，说明装订值根本没被消费`,
    ).toBeGreaterThan(accurate * 1.5)
  })

  it('倾角 5~17° 的软着陆不判倾覆，也不因此变成 SUCCESS（E48 回归）', () => {
    // 这条守住 tipsOver 改动的**两个方向**，缺一不可：
    //
    // 往回看：裸 5° 阈值会把这类触地判成「倾覆」——在严重度阶梯上排到脱靶和
    // 硬着陆之上。而按几何+能量实算，静态倾覆角是 17.1°，此姿态下临界横速
    // 数倍于实际横速，箭体根本翻不过去。
    //
    // 往前看：它同样**不是**成功着陆。docs/02 的成功判据要求倾角 < 5°，那是
    // 质量指标，倾覆判据改动一个字都没动它。若这条断言哪天变成 SUCCESS，
    // 说明有人为了让风扰达标去松成功判据——那正是当时刻意避开的做法。
    //
    // ⚠️ 载体工况会随整定漂移，本条已经因此换过两次载体：原本绑 RTLS 风 10
    // （倾角 6.45°），修正 D8 后该工况倾角降到 1.37°，落出被测区间；换成 ASDS
    // 风 5 后又因发射台单边接触约束（压紧装置）修正而降到 4.48°，再次落出。
    // 现改用 ASDS 风 9（倾角 6.25°）。判据本身的数值边界由 stateMachine.test.ts
    // 的 tipsOver 用例覆盖，这里只负责证明**真实弹道里确实存在这样的触地状态
    // 且没被误判**——若将来它再次漂出区间，换一个仍落在 5~17° 的工况即可，
    // 不要放宽区间。
    const placement = solveDroneShipSite({ ...defaultSimConfig(), recoveryMode: 'ASDS' })
    const sim = createSimulation({
      ...defaultSimConfig(),
      recoveryMode: 'ASDS',
      droneShipSite: placement.site,
      windEnabled: true,
      windSpeed: 9,
    })
    for (let i = 0; i < 400_000 && sim.stopReason === null; i++) sim.step()
    const o = sim.outcome!
    const tiltDeg = (o.tiltAngle * 180) / Math.PI

    expect(tiltDeg, `实测倾角 ${tiltDeg.toFixed(2)}°——已落出 5~17°，该换载体工况了`).toBeGreaterThan(5)
    expect(tiltDeg, `实测倾角 ${tiltDeg.toFixed(2)}°——已越过静态倾覆角，判倾覆才是对的`).toBeLessThan(17)
    // 不绑定具体是 HARD_LANDING 还是 MISSED_TARGET：那取决于落点，与倾覆判据无关
    expect(o.verdict, `实测 ${o.verdict}，倾角 ${tiltDeg.toFixed(2)}°`).not.toBe('TIPPED_OVER')
    expect(o.verdict, `实测 ${o.verdict}，倾角 ${tiltDeg.toFixed(2)}°`).not.toBe('SUCCESS')
  })
})
