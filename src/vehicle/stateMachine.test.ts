import { describe, it, expect } from 'vitest'
import type { CatchVerdict, DerivedState, VehicleState, SimConfig } from '@/types'
import { DEG, Q, V } from '@/core/math'
import { FALCON9_SPEC, defaultSimConfig } from './falcon9'
import { staticTipOverAngle, tipsOver } from './spec'
import { createStateMachine, evaluateTouchdown } from './stateMachine'
import { superHeavyCatchConfig } from './superHeavy'

function makeState(overrides: Partial<VehicleState> = {}): VehicleState {
  return {
    t: 0,
    r: { x: 6_378_137, y: 0, z: 0 },
    v: { x: 0, y: 0, z: 0 },
    q: Q.identity(),
    w: { x: 0, y: 0, z: 0 },
    mProp: 400_000,
    mRcs: 200,
    phase: 'PRELAUNCH',
    ...overrides,
  }
}

function makeDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 0,
    downrange: 0,
    speed: 0,
    groundSpeed: 0,
    verticalSpeed: 0,
    mach: 0,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 436_000,
    airDensity: 1.225,
    pitch: Math.PI / 2,
    yaw: 0,
    roll: 0,
    enuPosition: { x: 0, y: 0, z: 0 },
    enuVelocity: { x: 0, y: 0, z: 0 },
    // 与 mass: 436_000 对应的满载质心/惯量量级（见 physics/rigidbody.ts massProperties）。
    comOffset: 20.5,
    inertia: { x: 774_000, y: 44_000_000, z: 44_000_000 },
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 0,
  }
}

describe('触地结局判定 evaluateTouchdown', () => {
  const nominal = { verticalSpeed: -1, horizontalSpeed: 0.5, miss: 1, mProp: 1000, tiltDeg: 0 }
  function scenario(o: Partial<typeof nominal>) {
    const s = { ...nominal, ...o }
    const state = makeState({
      mProp: s.mProp,
      q: s.tiltDeg === 0 ? Q.identity() : Q.fromAxisAngle({ x: 0, y: 1, z: 0 }, s.tiltDeg * DEG),
    })
    const derived = makeDerived({
      verticalSpeed: s.verticalSpeed,
      enuVelocity: { x: s.horizontalSpeed, y: 0, z: 0 },
      enuPosition: { x: s.miss, y: 0, z: 0 },
      // 触地时刻的质量特性——makeDerived 的默认值是满载量级，倾覆判据要读
      // mass/comOffset/inertia，用满载值会把临界横速算错。取余料 1 t 的实算值
      // （见 physics/rigidbody.ts massProperties）。
      mass: 26_600,
      comOffset: 20.63,
      inertia: { x: 45_500, y: 4_220_000, z: 4_220_000 },
    })
    return evaluateTouchdown(FALCON9_SPEC, state, derived)
  }

  it('全部条件满足 → SUCCESS', () => {
    expect(scenario({})).toBe('SUCCESS')
  })

  it('垂直速度 2~6 m/s → HARD_LANDING', () => {
    expect(scenario({ verticalSpeed: -4 })).toBe('HARD_LANDING')
  })

  it('垂直速度 > 6 m/s → CRASH', () => {
    expect(scenario({ verticalSpeed: -8 })).toBe('CRASH')
  })

  it('水平偏差超过着陆腿半径 → MISSED_TARGET', () => {
    expect(scenario({ miss: 20 })).toBe('MISSED_TARGET')
  })

  it('推进剂耗尽 → OUT_OF_FUEL（优先于其他判据）', () => {
    expect(scenario({ mProp: 0 })).toBe('OUT_OF_FUEL')
  })

  it('倾角越过静态倾覆角 → TIPPED_OVER（质心铅垂线出支撑多边形）', () => {
    expect(scenario({ tiltDeg: 20 })).toBe('TIPPED_OVER')
  })

  it('倾角 10° 但横速很小 → 不倾覆，落到 HARD_LANDING', () => {
    // 10° 时临界横速 2.20 m/s，0.5 m/s 远在其下。真实箭体不会因为斜 10° 就翻倒，
    // 但它也不算"落得端正"，所以既不是 TIPPED_OVER 也不是 SUCCESS。
    expect(scenario({ tiltDeg: 10, horizontalSpeed: 0.5 })).toBe('HARD_LANDING')
  })

  it('倾角 10° 且横速越过临界 → TIPPED_OVER', () => {
    expect(scenario({ tiltDeg: 10, horizontalSpeed: 3 })).toBe('TIPPED_OVER')
  })

  it('姿态端正但横速极大 → TIPPED_OVER（裸倾角判据抓不到这一类）', () => {
    // 倾角 0° 时临界横速 5.25 m/s。旧判据只看角度，6 m/s 横速会被判成 HARD_LANDING。
    expect(scenario({ horizontalSpeed: 6 })).toBe('TIPPED_OVER')
  })

  it('倾角超过 5° 质量线但未倾覆 → 不算 SUCCESS', () => {
    expect(scenario({ tiltDeg: 6 })).toBe('HARD_LANDING')
  })
})

describe('倾覆判据 tipsOver', () => {
  const touchdown = { mass: 26_600, comHeight: 20.63, transverseInertia: 4_220_000 }

  it('静态倾覆角按最不利倾覆轴（相邻两腿连线）算得 17.1°', () => {
    expect((staticTipOverAngle(FALCON9_SPEC, 20.63) * 180) / Math.PI).toBeCloseTo(17.14, 1)
    // 若误用"朝腿方向"的力臂 9 m，会得到 23.6°，偏危险侧 1.4 倍。
    expect((Math.atan2(9, 20.63) * 180) / Math.PI).toBeCloseTo(23.57, 1)
  })

  it('临界水平速度随倾角单调下降', () => {
    const criticalSpeed = (tiltDeg: number): number => {
      let lo = 0
      let hi = 20
      for (let i = 0; i < 60; i += 1) {
        const mid = (lo + hi) / 2
        if (tipsOver(FALCON9_SPEC, { ...touchdown, tiltAngle: tiltDeg * DEG, horizontalSpeed: mid })) hi = mid
        else lo = mid
      }
      return (lo + hi) / 2
    }
    expect(criticalSpeed(0)).toBeCloseTo(5.25, 1)
    expect(criticalSpeed(5)).toBeCloseTo(3.73, 1)
    expect(criticalSpeed(10)).toBeCloseTo(2.2, 1)
    expect(criticalSpeed(16)).toBeCloseTo(0.35, 1)
  })

  it('余料越多质心越低，越不容易倾覆', () => {
    // 余料 5 t：质心 18.43 m，静态倾覆角 19.05°，均优于 1 t 的 20.63 m / 17.14°。
    const heavy = { mass: 30_600, comHeight: 18.43, transverseInertia: 5_210_000 }
    expect(staticTipOverAngle(FALCON9_SPEC, heavy.comHeight)).toBeGreaterThan(staticTipOverAngle(FALCON9_SPEC, touchdown.comHeight))
    // 17.5° 落在两者的静态倾覆角之间（1 t 为 17.14°，5 t 为 19.05°）
    const arg = { tiltAngle: 17.5 * DEG, horizontalSpeed: 0 }
    expect(tipsOver(FALCON9_SPEC, { ...touchdown, ...arg })).toBe(true)
    expect(tipsOver(FALCON9_SPEC, { ...heavy, ...arg })).toBe(false)
  })
})

describe('状态机 RTLS 全流程', () => {
  it('依次经过全部阶段直到 TOUCHDOWN', () => {
    let ignite = false
    const config: SimConfig = { ...defaultSimConfig(), recoveryMode: 'RTLS' }
    const sm = createStateMachine(config, { shouldIgniteLanding: () => ignite })

    let phase = sm.update(makeState({ phase: 'PRELAUNCH' }), makeDerived()).phase
    expect(phase).toBe('LIFTOFF')

    phase = sm.update(makeState({ phase, t: 5 }), makeDerived({ altitude: 100 })).phase
    expect(phase).toBe('LIFTOFF')
    phase = sm.update(makeState({ phase, t: 10 }), makeDerived({ altitude: 600 })).phase
    expect(phase).toBe('PITCH_KICK')

    // 退出判据是对地速度矢量偏离竖直（PHASE_TRIGGERS.gravityTurnTrigger），
    // 与姿态角无关：这里速度矢量仍然竖直，应停留在 PITCH_KICK
    phase = sm.update(
      makeState({ phase, t: 12 }),
      makeDerived({ altitude: 700, verticalSpeed: 100, groundSpeed: 100 }),
    ).phase
    expect(phase).toBe('PITCH_KICK')

    // 速度矢量偏离超过配置阈值，转入引力转弯。取阈值的 1.5 倍而非某个固定
    // 角度——gravityTurnTrigger 是阶段 3 的整定对象，会随弹道调整而变。
    const vVertical = 100
    const vHorizontal = vVertical * Math.tan(config.gravityTurnTrigger * 1.5)
    phase = sm.update(
      makeState({ phase, t: 15 }),
      makeDerived({
        altitude: 900,
        verticalSpeed: vVertical,
        groundSpeed: Math.hypot(vVertical, vHorizontal),
      }),
    ).phase
    expect(phase).toBe('GRAVITY_TURN')

    phase = sm.update(makeState({ phase, t: 20, mProp: 300_000 }), makeDerived({ altitude: 30_000 })).phase
    expect(phase).toBe('GRAVITY_TURN')
    phase = sm.update(makeState({ phase, t: 140, mProp: 100_000 }), makeDerived({ altitude: 70_000 })).phase
    expect(phase).toBe('MECO')

    const mecoEvent = sm.update(makeState({ phase, t: 141, mProp: 100_000 }), makeDerived({ altitude: 71_000 }))
    expect(mecoEvent.phase).toBe('MECO')
    phase = sm.update(makeState({ phase, t: 143 }), makeDerived({ altitude: 72_000 })).phase
    expect(phase).toBe('MECO')
    const sepResult = sm.update(makeState({ phase, t: 145 }), makeDerived({ altitude: 73_000 }))
    expect(sepResult.phase).toBe('SEPARATION')
    expect(sepResult.events[0]?.snapshot.altitude).toBe(73_000)

    phase = sm.update(makeState({ phase: sepResult.phase, t: 145.1 }), makeDerived({ altitude: 73_100 })).phase
    expect(phase).toBe('FLIP')

    const retrogradeV = { x: 0, y: 0, z: -1_000 }
    const misalignedQ = Q.identity()
    phase = sm.update(makeState({ phase, t: 150, v: retrogradeV, q: misalignedQ }), makeDerived({ altitude: 80_000 })).phase
    expect(phase).toBe('FLIP')

    const alignedQ = Q.fromVectors({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
    phase = sm.update(makeState({ phase, t: 160, v: retrogradeV, q: alignedQ, w: { x: 0, y: 0, z: 0 } }), makeDerived({ altitude: 85_000 })).phase
    expect(phase).toBe('BOOSTBACK')

    phase = sm.update(makeState({ phase, t: 170 }), makeDerived({ altitude: 100_000, enuVelocity: { x: 500, y: 0, z: 0 } })).phase
    expect(phase).toBe('BOOSTBACK')
    phase = sm.update(makeState({ phase, t: 200 }), makeDerived({ altitude: 120_000, enuVelocity: { x: 10, y: 0, z: 0 } })).phase
    expect(phase).toBe('COAST')

    phase = sm.update(makeState({ phase, t: 250 }), makeDerived({ altitude: 90_000, speed: 1_500 })).phase
    expect(phase).toBe('COAST')
    phase = sm.update(makeState({ phase, t: 380 }), makeDerived({ altitude: 60_000, speed: 1_000 })).phase
    expect(phase).toBe('ENTRY_BURN')

    phase = sm.update(makeState({ phase, t: 390 }), makeDerived({ altitude: 55_000, speed: 1_500 })).phase
    expect(phase).toBe('ENTRY_BURN')
    phase = sm.update(makeState({ phase, t: 410 }), makeDerived({ altitude: 45_000, speed: 900 })).phase
    expect(phase).toBe('AERO_DESCENT')

    phase = sm.update(makeState({ phase, t: 430 }), makeDerived({ altitude: 20_000, speed: 400, verticalSpeed: -200 })).phase
    expect(phase).toBe('AERO_DESCENT')
    ignite = true
    phase = sm.update(makeState({ phase, t: 460 }), makeDerived({ altitude: 2_000, speed: 300, verticalSpeed: -180 })).phase
    expect(phase).toBe('LANDING_BURN')

    phase = sm.update(makeState({ phase, t: 470 }), makeDerived({ altitude: 1_500, verticalSpeed: -50 })).phase
    expect(phase).toBe('LANDING_BURN')
    phase = sm.update(makeState({ phase, t: 478 }), makeDerived({ altitude: 800, verticalSpeed: -20 })).phase
    expect(phase).toBe('LEG_DEPLOY')

    phase = sm.update(makeState({ phase, t: 480 }), makeDerived({ altitude: 10, verticalSpeed: -5 })).phase
    expect(phase).toBe('LEG_DEPLOY')

    const touchdown = sm.update(
      makeState({ phase, t: 482, mProp: 1_000 }),
      makeDerived({ altitude: 0, verticalSpeed: -1, enuVelocity: { x: 0.2, y: 0, z: 0 }, enuPosition: { x: 0.5, y: 0, z: 0 } }),
    )
    expect(touchdown.phase).toBe('TOUCHDOWN')
    expect(touchdown.events[0]?.label).toContain('SUCCESS')
  })
})

describe('PITCH_KICK 退出判据（防回归）', () => {
  // 这两条守住一个曾让整条上升弹道卡死的缺陷：docs/02 的转换条件表写的是
  // "俯仰角偏离竖直 > 2°"，而 docs/03 规定 pitch kick 姿态偏置固定 1.5°——
  // 制导把姿态一直钉在 1.5°，用姿态判据永远够不到 2°，PITCH_KICK 永不退出，
  // 一路空烧到燃料耗尽。判据必须看对地速度矢量，与姿态角无关。

  it('姿态偏离远超阈值但速度矢量仍竖直时，不得退出 PITCH_KICK', () => {
    const sm = createStateMachine(defaultSimConfig())
    const derived = makeDerived({
      altitude: 700,
      pitch: Math.PI / 2 - 10 * DEG, // 姿态偏离 10°，远超旧的 2° 姿态阈值
      verticalSpeed: 100,
      groundSpeed: 100, // 速度矢量严格竖直
    })
    expect(sm.update(makeState({ phase: 'PITCH_KICK', t: 12 }), derived).phase).toBe('PITCH_KICK')
  })

  it('姿态钉死在 pitch kick 偏置时，仍能凭速度矢量偏离退出 PITCH_KICK', () => {
    const cfg = defaultSimConfig()
    const sm = createStateMachine(cfg)
    const vVertical = 100
    const vHorizontal = vVertical * Math.tan(cfg.gravityTurnTrigger * 1.2)
    const derived = makeDerived({
      altitude: 900,
      // 真实工况：姿态恒等于 pitch kick 偏置——若判据看的是姿态角，
      // 这个值永远跨不过阈值（两者由同一套参数决定，姿态被制导钉死）
      pitch: Math.PI / 2 - cfg.pitchKickAngle,
      verticalSpeed: vVertical,
      groundSpeed: Math.hypot(vVertical, vHorizontal),
    })
    expect(sm.update(makeState({ phase: 'PITCH_KICK', t: 15 }), derived).phase).toBe('GRAVITY_TURN')
  })
})

describe('ENTRY_BURN 出门判据（防回归）', () => {
  // 进门与出门必须同口径：都比较"投影到 40 km 参考高度的速度"。曾经出门用瞬时
  // 速度，RTLS 因此在 59.8 km 就关机，之后在近真空里又把速度涨回去，整段燃烧白烧。
  const sm = () => createStateMachine(defaultSimConfig()) // RTLS，ENTRY_TARGET_SPEED.RTLS = 1000

  it('★ 高空瞬时速度已达标、但投影到 40km 仍超标时，不得退出 ENTRY_BURN', () => {
    // 60 km 处 984 m/s：瞬时 984 < 1000 看着达标，但投影是
    // √(984² + 2×9.80665×20000) ≈ 1166 m/s，远超门限——该高度几乎没有大气，
    // 关机后箭体只会继续加速。
    const { phase } = sm().update(
      makeState({ phase: 'ENTRY_BURN', t: 400 }),
      makeDerived({ altitude: 60_000, speed: 984 }),
    )
    expect(phase).toBe('ENTRY_BURN')
  })

  it('投影速度降到门限以下时正常退出，上一条不能把正常路径一起挡掉', () => {
    // 45 km 处 900 m/s：投影 √(900² + 2×9.80665×5000) ≈ 953 < 1000
    const { phase } = sm().update(
      makeState({ phase: 'ENTRY_BURN', t: 410 }),
      makeDerived({ altitude: 45_000, speed: 900 }),
    )
    expect(phase).toBe('AERO_DESCENT')
  })

  it('降到参考高度以下时无条件退出，不会因投影速度仍高而烧穿', () => {
    // 39 km、速度 1500：投影项为零（Δh<0 被 max 截断），靠高度这一支兜住
    const { phase } = sm().update(
      makeState({ phase: 'ENTRY_BURN', t: 420 }),
      makeDerived({ altitude: 39_000, speed: 1_500 }),
    )
    expect(phase).toBe('AERO_DESCENT')
  })
})

describe('ENTRY_BURN 出门判据 · 注入制导关机动作（防回归）', () => {
  // 这一组守的是 BOOSTBACK 那次同款缺陷的再入段版本：制导层已经用"把节流打到 0"
  // 表达了"烧完了"，状态机却仍在自己复述一遍判据（投影速度 / 高度），于是发动机
  // 关闭之后箭体还要多挂在 ENTRY_BURN 名下十几二十秒才转 AERO_DESCENT。
  // 实测滞后：RTLS 20.35 s、ASDS 14.90 s，气动段因此少掉同样长的横向修正窗口。
  const entryBurnDone = { value: false }
  const sm = () =>
    createStateMachine(defaultSimConfig(), { entryBurnComplete: () => entryBurnDone.value })

  it('★ 制导关机即退出，不再等高度掉到 40 km', () => {
    entryBurnDone.value = true
    // 58 km、1200 m/s：投影速度约 1350，两条兜底判据都远不成立，
    // 唯一的出口就是制导的关机动作本身。
    const { phase, events } = sm().update(
      makeState({ phase: 'ENTRY_BURN', t: 470 }),
      makeDerived({ altitude: 58_000, speed: 1_200 }),
    )
    expect(phase).toBe('AERO_DESCENT')
    expect(events[0]?.label).toBe('Aero Descent Start')
  })

  it('★ 注入后投影速度不再是出口——只有制导说完事才算完事', () => {
    entryBurnDone.value = false
    // 45 km、900 m/s：投影约 953 < RTLS 门限 1000，未注入时（上一组第二条）
    // 这一帧就会退出。注入后不退——否则又变回"同一个判据两层各写一遍"。
    const { phase } = sm().update(
      makeState({ phase: 'ENTRY_BURN', t: 475 }),
      makeDerived({ altitude: 45_000, speed: 900 }),
    )
    expect(phase).toBe('ENTRY_BURN')
  })

  it('制导迟迟不关机时，高度安全网仍然兜住，不会带着点火状态烧穿参考高度', () => {
    entryBurnDone.value = false
    // 求解器不收敛（burn_duration_max 饱和）时 tBurn 会一直卡在上限、节流永不归零。
    // 这道闸与 BOOSTBACK 的推进剂闸同性质：是安全网，不是判据，所以要标注出来。
    const { phase, events } = sm().update(
      makeState({ phase: 'ENTRY_BURN', t: 480 }),
      makeDerived({ altitude: 39_000, speed: 1_500 }),
    )
    expect(phase).toBe('AERO_DESCENT')
    expect(events[0]?.label).toContain('高度兜底')
  })
})

describe('状态机 ASDS 跳过 BOOSTBACK', () => {
  it('FLIP 完成后直接进入 COAST', () => {
    const config: SimConfig = { ...defaultSimConfig(), recoveryMode: 'ASDS' }
    const sm = createStateMachine(config)

    const alignedQ = Q.fromVectors({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 })
    const state = makeState({ phase: 'FLIP', t: 100, v: { x: 0, y: 0, z: 1_000 }, q: alignedQ, w: { x: 0, y: 0, z: 0 } })
    const result = sm.update(state, makeDerived({ altitude: 85_000 }))
    expect(result.phase).toBe('COAST')
  })
})

describe('MECO 回收预算注入', () => {
  it('注入自定义预算后按注入值判定', () => {
    const sm = createStateMachine(defaultSimConfig(), { mecoPropellantBudget: () => 200_000 })
    let result = sm.update(makeState({ phase: 'GRAVITY_TURN', t: 100, mProp: 250_000 }), makeDerived({ altitude: 60_000 }))
    expect(result.phase).toBe('GRAVITY_TURN')
    result = sm.update(makeState({ phase: 'GRAVITY_TURN', t: 110, mProp: 150_000 }), makeDerived({ altitude: 65_000 }))
    expect(result.phase).toBe('MECO')
  })
})

describe('数值异常安全网', () => {
  it('高度出现 NaN 时转入 FAILED', () => {
    const sm = createStateMachine(defaultSimConfig())
    const result = sm.update(makeState({ phase: 'GRAVITY_TURN', t: 50 }), makeDerived({ altitude: NaN }))
    expect(result.phase).toBe('FAILED')
  })
})

describe('事件快照', () => {
  it('阶段切换事件携带 altitude/speed/mach/dynamicPressure/mass', () => {
    const sm = createStateMachine(defaultSimConfig())
    const result = sm.update(
      makeState({ phase: 'LIFTOFF', t: 10 }),
      makeDerived({ altitude: 600, speed: 120, mach: 0.3, dynamicPressure: 5_000, mass: 400_000 }),
    )
    expect(result.events[0]).toMatchObject({
      phase: 'PITCH_KICK',
      snapshot: { altitude: 600, speed: 120, mach: 0.3, dynamicPressure: 5_000, mass: 400_000 },
    })
  })
})

describe('V.angleBetween 辅助校验（FLIP 判据依赖）', () => {
  it('对齐后的姿态误差应接近零', () => {
    const q = Q.fromVectors({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
    const axis = Q.rotate(q, { x: 1, y: 0, z: 0 })
    expect(V.angleBetween(axis, { x: 0, y: 0, z: 1 })).toBeCloseTo(0, 6)
  })
})

describe('超重转移表（docs/13 §4.3）', () => {
  const config = superHeavyCatchConfig()

  it('MECO 保持 7 s 后热分离，热分离 1 s 后翻转', () => {
    const sm = createStateMachine(config)
    expect(sm.update(makeState({ phase: 'MECO', t: 100 }), makeDerived({ altitude: 40_000 })).phase).toBe('MECO')
    expect(sm.update(makeState({ phase: 'MECO', t: 106.9 }), makeDerived({ altitude: 40_000 })).phase).toBe('MECO')
    expect(sm.update(makeState({ phase: 'MECO', t: 107 }), makeDerived({ altitude: 40_000 })).phase).toBe('HOT_STAGING')
    expect(sm.update(makeState({ phase: 'HOT_STAGING', t: 107 }), makeDerived({ altitude: 40_000 })).phase).toBe('HOT_STAGING')
    expect(sm.update(makeState({ phase: 'HOT_STAGING', t: 108 }), makeDerived({ altitude: 40_000 })).phase).toBe('FLIP')
  })

  it('滑行段不打再入点火：下降段动压过 2 kPa 直接进气动下降', () => {
    const sm = createStateMachine(config)
    const rising = makeDerived({ altitude: 60_000, verticalSpeed: 200, dynamicPressure: 3_000 })
    expect(sm.update(makeState({ phase: 'COAST', t: 300 }), rising).phase).toBe('COAST')
    const thin = makeDerived({ altitude: 60_000, verticalSpeed: -900, dynamicPressure: 1_000 })
    expect(sm.update(makeState({ phase: 'COAST', t: 310 }), thin).phase).toBe('COAST')
    const dense = makeDerived({ altitude: 45_000, verticalSpeed: -1_200, dynamicPressure: 2_500 })
    expect(sm.update(makeState({ phase: 'COAST', t: 320 }), dense).phase).toBe('AERO_DESCENT')
  })

  it('捕获判决：夹住进 CATCH，撞塔/撞臂按触地终局，没夹住只记事件不转移', () => {
    const run = (verdict: CatchVerdict) => {
      let pending: CatchVerdict | null = verdict
      const sm = createStateMachine(config, {
        catchResult: () => {
          const v = pending
          pending = null
          return v
        },
      })
      return sm.update(makeState({ phase: 'LANDING_BURN', t: 500 }), makeDerived({ altitude: 37, terminalHeight: 0 }))
    }
    expect(run('CAUGHT').phase).toBe('CATCH')
    expect(run('HARD_CATCH').phase).toBe('CATCH')
    expect(run('TOWER_STRIKE').phase).toBe('TOUCHDOWN')
    expect(run('ARM_STRIKE').phase).toBe('TOUCHDOWN')
    const missed = run('MISSED_ARMS')
    expect(missed.phase).toBe('LANDING_BURN')
    expect(missed.events.map((e) => e.label)).toEqual(['Missed Arms'])
  })

  it('接触面按台面 / 地面判，不按海拔 0 判', () => {
    const sm = createStateMachine(config)
    // 捕获面以下 10 m、仍在台面以上：还没接地
    const aboveMount = makeDerived({ altitude: 27, terminalHeight: -10, enuPosition: { x: 0, y: 0, z: -10 } })
    expect(sm.update(makeState({ phase: 'LANDING_BURN', t: 500 }), aboveMount).phase).toBe('LANDING_BURN')
    const onMount = makeDerived({ altitude: 22, terminalHeight: -15.1, enuPosition: { x: 0, y: 0, z: -15.1 } })
    expect(sm.update(makeState({ phase: 'LANDING_BURN', t: 501 }), onMount).phase).toBe('TOUCHDOWN')
  })
})
