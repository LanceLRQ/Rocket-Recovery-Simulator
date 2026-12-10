import { describe, expect, it, onTestFinished } from 'vitest'
import { resetLocaleForTests, setLocale } from '@/i18n'
import {
  arcPhasesFor,
  ASDS_ARC_PHASES,
  CATCH_ARC_PHASES,
  mergeTimeline,
  RTLS_ARC_PHASES,
  NOMINAL_TOLERANCE_S,
} from './nominalTimeline'
import { runFlight } from '@/sim/flightProfile'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { superHeavyCatchConfig } from '@/vehicle/superHeavy'
import { missionConfig } from '@/vehicle/missions'
import type { FlightEvent, Phase } from '@/types'

function snapshot() {
  return { altitude: 0, speed: 0, mach: 0, dynamicPressure: 0, mass: 0 }
}

describe('mergeTimeline', () => {
  it('新格伦海收弧显示展腿，且不会混入返场或捕获节点', () => {
    expect(arcPhasesFor('ASDS', 'NEW_GLENN')).toEqual([
      'LIFTOFF', 'MECO', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN',
    ])
  })

  it('双船弃芯事件轴使用本剖面的标称着陆时间', () => {
    const nodes = mergeTimeline([], 'ASDS', 'FALCON_HEAVY', 'FH_DUAL_ASDS_EXPENDABLE')
    expect(nodes.find(node => node.phase === 'TOUCHDOWN')).toMatchObject({ actual: false, t: 656.34 })
  })

  it.each([
    ['F9_RTLS', '起飞 主机关机 返场点火 自由滑行 再入点火 气动下降 着陆点火 触地', 'LIFTOFF|MECO|BOOSTBACK|COAST|ENTRY|AERO|LANDING|TOUCHDOWN'],
    ['F9_ASDS', '起飞 主机关机 自由滑行 再入点火 气动下降 着陆点火 触地', 'LIFTOFF|MECO|COAST|ENTRY|AERO|LANDING|TOUCHDOWN'],
    ['ZQ3_DOWNRANGE', '起飞 主机关机 自由滑行 再入点火 气动下降 着陆点火 触地', 'LIFTOFF|MECO|COAST|ENTRY|AERO|LANDING|TOUCHDOWN'],
    ['NG_ASDS', '起飞 主机关机 自由滑行 再入点火 气动下降 三机着陆点火 展腿 触地', 'LIFTOFF|MECO|COAST|ENTRY|AERO|3-Engine Landing Burn|LEG DEPLOY|TOUCHDOWN'],
    ['NS_SUBORBITAL', '起飞 主机关机 舱箭分离 气动下降 着陆点火 减速伞 推进触地 主伞展开 载人舱触地', 'LIFTOFF|MECO|SEP|AERO|LANDING|DROGUE|PM LAND|MAIN CHUTE|CAPSULE TD'],
    ['CZ10B_NET_CATCH', '起飞 主机关机 自由滑行 再入点火 气动下降 回收点火 网系捕获', 'LIFTOFF|MECO|COAST|ENTRY|AERO|Recovery Burn|Net Catch'],
    ['SH_CATCH', '起飞 主机关机 热分离 返场点火 自由滑行 气动下降 着陆点火 塔臂捕获', 'LIFTOFF|MECO|STAGING|BOOSTBACK|COAST|AERO|LANDING|CATCH'],
    ['SHIP_CATCH', '高超再入 腹部下落 翻转点火 着陆点火 塔臂捕获', 'ENTRY|BELLY|FLIP|LANDING|CATCH'],
  ] as const)('%s 所有弧形节点均有中英文标签', (mission, zh, en) => {
    onTestFinished(resetLocaleForTests)
    const { vehicle, recoveryMode } = missionConfig(mission)
    setLocale('zh')
    expect(mergeTimeline([], recoveryMode, vehicle).map(node => node.label)).toEqual(zh.split(' '))
    setLocale('en')
    expect(mergeTimeline([], recoveryMode, vehicle).map(node => node.label)).toEqual(en.split('|'))
  })

  it('朱雀双场坪使用各自的标称时序，只有酒泉返场包含返场点火', () => {
    onTestFinished(resetLocaleForTests)
    const downrange = mergeTimeline([], 'ASDS', 'zhuque3')
    expect(downrange.map(node => node.t)).toEqual([0, 130.41, 153.76, 352.79, 389.8, 502.62, 539.85])
    expect(downrange.some(node => node.phase === 'BOOSTBACK')).toBe(false)
    expect(downrange.at(-1)).toMatchObject({ phase: 'TOUCHDOWN', label: '触地', actual: false })
    const events: FlightEvent[] = [{ t: 160, phase: 'BOOSTBACK', label: 'Boostback', snapshot: snapshot() }]
    expect(mergeTimeline([], 'RTLS', 'zhuque3').map(node => node.t)).toEqual([0, 126.6, 149.9, 193.2, 410.16, 422.8, 476.26, 509.51])
    setLocale('en')
    const rtls = mergeTimeline(events, 'RTLS', 'zhuque3')
    expect(rtls.find(node => node.phase === 'BOOSTBACK')).toMatchObject({ t: 160, label: 'BOOSTBACK', actual: true })
    expect(rtls.at(-1)).toMatchObject({ t: 509.51, label: 'TOUCHDOWN', actual: false })
  })

  it('飞船使用真实默认 EI 标称阶段与捕获时间，真实事件可覆盖', () => {
    const nodes = mergeTimeline([], 'TOWER_CATCH', 'STARSHIP')
    expect(nodes.map(n => n.phase)).toEqual(['HYPERSONIC_ENTRY', 'BELLY_FLOP', 'LANDING_FLIP', 'LANDING_BURN', 'CATCH'])
    expect(nodes.map(n => n.t)).toEqual([0, 847.59, 1051.61, 1056.7, 1086.82])
    const actual = mergeTimeline([{ t: 1100, phase: 'CATCH', label: 'caught', snapshot: snapshot() }], 'TOWER_CATCH', 'STARSHIP')
    expect(actual.at(-1)).toMatchObject({ t: 1100, actual: true })
  })

  it('新谢泼德按标称时序展示九个节点，各自以独立的实测事件覆盖', () => {
    const nominal = mergeTimeline([], 'RTLS', 'NEW_SHEPARD')
    expect(nominal.map(node => [node.id, node.track, node.t])).toEqual([
      ['LIFTOFF', 'primary', 0],
      ['MECO', 'primary', 136.605],
      ['SEPARATION', 'primary', 160.615],
      ['AERO_DESCENT', 'primary', 364.520],
      ['LANDING_BURN', 'primary', 476.585],
      ['CAPSULE_DROGUE', 'companion', 483.170],
      ['TOUCHDOWN', 'primary', 498.865],
      ['CAPSULE_MAIN_CHUTE', 'companion', 515.050],
      ['CAPSULE_TOUCHDOWN', 'companion', 660.070],
    ])
    expect(nominal.every(node => !node.actual)).toBe(true)
    const events: FlightEvent[] = [
      { t: 484, phase: 'LANDING_BURN', companionPhase: 'DROGUE_DESCENT', label: 'Drogue', snapshot: snapshot() },
      { t: 499, phase: 'TOUCHDOWN', label: 'Booster Touchdown', snapshot: snapshot() },
      { t: 517, phase: 'TOUCHDOWN', companionPhase: 'MAIN_CHUTE_DESCENT', label: 'Main', snapshot: snapshot() },
      { t: 661, phase: 'TOUCHDOWN', companionPhase: 'RETRO_CUSHION', label: 'Retro', snapshot: snapshot() },
      { t: 661.25, phase: 'TOUCHDOWN', companionPhase: 'TOUCHDOWN', label: 'Capsule Touchdown', snapshot: snapshot() },
    ]
    const measured = mergeTimeline(events, 'RTLS', 'NEW_SHEPARD')
    expect(measured.find(node => node.id === 'LANDING_BURN')).toMatchObject({ actual: false, t: 476.585 })
    expect(measured.filter(node => node.actual).map(node => [node.id, node.t])).toEqual([
      ['CAPSULE_DROGUE', 484], ['TOUCHDOWN', 499], ['CAPSULE_MAIN_CHUTE', 517], ['CAPSULE_TOUCHDOWN', 661.25],
    ])
    expect(mergeTimeline(events.slice(2), 'RTLS', 'NEW_SHEPARD').find(node => node.id === 'TOUCHDOWN'))
      .toMatchObject({ actual: false, t: 498.865 })
  })

  it('RTLS 剖面给出固定节点集合，全部未发生时都标为标称值', () => {
    const nodes = mergeTimeline([], 'RTLS')
    expect(nodes.map((n) => n.phase)).toEqual(RTLS_ARC_PHASES)
    for (const node of nodes) {
      expect(node.actual).toBe(false)
      expect(Number.isFinite(node.t)).toBe(true)
    }
  })

  it('ASDS 剖面不含 BOOSTBACK：该剖面顺弹道飞向驳船，不做返场反推，画一个不会发生的节点会误导读数', () => {
    const nodes = mergeTimeline([], 'ASDS')
    expect(nodes.map((n) => n.phase)).toEqual(ASDS_ARC_PHASES)
    expect(nodes.some((n) => n.phase === 'BOOSTBACK')).toBe(false)
  })

  it('两种剖面都不含 SEPARATION：实测该阶段只持续一个物理步长（5ms），与 FLIP 同一时刻，不构成独立可读节点', () => {
    // 类型层面已经不允许 SEPARATION 出现在这两个数组里（tsc 会在下面这行报
    // "no overlap" 错误），这里用 readonly Phase[] 打宽类型只是为了让这条
    // 运行时断言本身能编译通过；真正的保证来自类型系统本身。
    const rtls: readonly Phase[] = RTLS_ARC_PHASES
    const asds: readonly Phase[] = ASDS_ARC_PHASES
    expect(rtls.includes('SEPARATION')).toBe(false)
    expect(asds.includes('SEPARATION')).toBe(false)
  })

  it('真实事件覆盖同阶段的标称值，且标记为 actual', () => {
    const events: FlightEvent[] = [
      { t: 12.3, phase: 'LIFTOFF', label: 'Liftoff', snapshot: snapshot() },
      { t: 128.4, phase: 'MECO', label: 'MECO', snapshot: snapshot() },
    ]
    const nodes = mergeTimeline(events, 'RTLS')
    const liftoff = nodes.find((n) => n.phase === 'LIFTOFF')!
    const meco = nodes.find((n) => n.phase === 'MECO')!
    const boostback = nodes.find((n) => n.phase === 'BOOSTBACK')!

    expect(liftoff.actual).toBe(true)
    expect(liftoff.t).toBe(12.3)
    expect(meco.actual).toBe(true)
    expect(meco.t).toBe(128.4)
    // 未出现在 events 里的阶段绝不能被真实事件"带偏"，仍是标称值
    expect(boostback.actual).toBe(false)
  })

  it('同一阶段出现多条事件时，取第一次出现的时刻（进入该阶段的时刻）', () => {
    const events: FlightEvent[] = [
      { t: 150, phase: 'MECO', label: 'MECO', snapshot: snapshot() },
      { t: 151, phase: 'MECO', label: 'MECO 复核', snapshot: snapshot() },
    ]
    const meco = mergeTimeline(events, 'RTLS').find((n) => n.phase === 'MECO')!
    expect(meco.t).toBe(150)
  })

  it('arcPhasesFor 按 recoveryMode 分派节点集合', () => {
    expect(arcPhasesFor('RTLS')).toEqual(RTLS_ARC_PHASES)
    expect(arcPhasesFor('ASDS')).toEqual(ASDS_ARC_PHASES)
    expect(arcPhasesFor('TOWER_CATCH')).toEqual(CATCH_ARC_PHASES)
  })

  it('全程更长：ASDS 触地标称时刻应晚于 RTLS', () => {
    const rtlsTouchdown = mergeTimeline([], 'RTLS').find((n) => n.phase === 'TOUCHDOWN')!.t
    const asdsTouchdown = mergeTimeline([], 'ASDS').find((n) => n.phase === 'TOUCHDOWN')!.t
    expect(asdsTouchdown).toBeGreaterThan(rtlsTouchdown)
  })

  /**
   * 标称表是硬编码的实测快照——整定一变它就过期，且没有任何东西会自动报错。
   * 这条测试每次都真跑一遍仿真（数十秒，是本文件里唯一慢的用例），把当前
   * 实测相变时刻与表里的标称值逐条比对，超出容差就必须有人去更新表。
   *
   * 容差取 ±15s：默认配置下仿真是确定性的（无随机源），逐次运行结果逐位
   * 相同，所以这条测试要防的不是"跑几次数不一样"的噪声，而是"有人调了
   * 增益、相变时刻漂移了几十秒、但表没人去更新"——这正是本次要修的问题
   * （原表与实测偏差最大到 68s）。15s 明显小于那次真实漂移，足够灵敏；
   * 同时留出一点空间，容忍不影响判读的小数点级四舍五入与未来的小幅整定
   * 微调，不会为无关紧要的 1-2s 漂移就逼着每次整定都来改表。
   */
  it('标称表未过期：默认配置下实测相变时刻应落在标称值 ±15s 内（慢，跑真实仿真）', () => {
    const rtlsProfile = runFlight(defaultSimConfig())
    const asdsConfig = defaultSimConfig()
    asdsConfig.recoveryMode = 'ASDS'
    const asdsProfile = runFlight(asdsConfig)

    function actualTOf(profile: ReturnType<typeof runFlight>, phase: Phase): number {
      const point = profile.transitions.find((p) => p.phase === phase)
      if (!point) throw new Error(`仿真未到达阶段 ${phase}，标称表与实现已经脱节`)
      return point.t
    }

    for (const phase of RTLS_ARC_PHASES) {
      const nominal = mergeTimeline([], 'RTLS').find((n) => n.phase === phase)!.t
      const actual = actualTOf(rtlsProfile, phase)
      expect(
        Math.abs(actual - nominal),
        `RTLS ${phase}: 标称=${nominal.toFixed(1)}s 实测=${actual.toFixed(1)}s`,
      ).toBeLessThanOrEqual(NOMINAL_TOLERANCE_S)
    }

    for (const phase of ASDS_ARC_PHASES) {
      const nominal = mergeTimeline([], 'ASDS').find((n) => n.phase === phase)!.t
      const actual = actualTOf(asdsProfile, phase)
      expect(
        Math.abs(actual - nominal),
        `ASDS ${phase}: 标称=${nominal.toFixed(1)}s 实测=${actual.toFixed(1)}s`,
      ).toBeLessThanOrEqual(NOMINAL_TOLERANCE_S)
    }

    const catchProfile = runFlight(superHeavyCatchConfig())
    for (const phase of CATCH_ARC_PHASES) {
      const nominal = mergeTimeline([], 'TOWER_CATCH').find((n) => n.phase === phase)!.t
      const actual = actualTOf(catchProfile, phase)
      expect(
        Math.abs(actual - nominal),
        `TOWER_CATCH ${phase}: 标称=${nominal.toFixed(1)}s 实测=${actual.toFixed(1)}s`,
      ).toBeLessThanOrEqual(NOMINAL_TOLERANCE_S)
    }
  }, 30_000)
})
