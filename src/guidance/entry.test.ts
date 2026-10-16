import { describe, expect, it } from 'vitest'
import type { DerivedState, EnvironmentModel, GeodeticSite, SimConfig, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { ENTRY_TARGET_SPEED } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import {
  createEntryGuidance,
  shouldTriggerEntryBurn,
  solveEntryBurnDuration,
  speedAt40km,
  predictEntryInterfaceVelocity,
  predictImpactPointThroughEntryBurn,
  ENTRY_VELOCITY_LIMIT,
} from './entry'
import { approximateFrames, predictImpactPoint, type BallisticState, type GuidanceContext } from './predictor'

function reentryEnvironment(densityScale = 1): EnvironmentModel {
  return {
    gravityMagnitude: () => 9.7,
    dragAcceleration: (altitude, speed, mass) => {
      const density = densityScale * 1.225 * Math.exp(-altitude / 8000)
      const cd = 1.0
      const area = 10.52
      return (0.5 * density * speed * speed * cd * area) / mass
    },
    atmosphere: (altitude) => ({
      density: densityScale * 1.225 * Math.exp(-altitude / 8000),
      pressure: 0,
      temperature: 220,
      speedOfSound: 300,
    }),
    // 单元测试一律零风：本文件验的是各段算法自身，风扰另有整机用例。
    wind: () => ({ x: 0, y: 0, z: 0 }),
  }
}

const SITE: GeodeticSite = { name: 'lz1', latitude: 28.5, longitude: -80.5, elevation: 0 }

function config(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), ...overrides }
}

function makeCtx(overrides: Partial<GuidanceContext> = {}): GuidanceContext {
  return { env: reentryEnvironment(), config: config(), targetSite: SITE, frames: approximateFrames, ...overrides }
}

function buildDerived(overrides: Partial<DerivedState> = {}): DerivedState {
  return {
    altitude: 65_000,
    downrange: 0,
    speed: 2022,
    groundSpeed: 2022,
    verticalSpeed: -1990,
    mach: 6,
    dynamicPressure: 0,
    axialAccel: 0,
    aoa: 0,
    mass: 50_000,
    airDensity: 0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    enuPosition: V.create(-50_000, 0, 65_000),
    enuVelocity: V.create(300, 0, -1990),
    // 再入烧蚀段推进剂余量更低（mass=50_000），越过质心极小值点后开始回升。
    comOffset: 13.1,
    inertia: V.create(130_000, 7_500_000, 7_500_000),
    ...overrides,
    terminalHeight: overrides.terminalHeight ?? overrides.altitude ?? 65_000,
  }
}

function speedResidualAtSolution(derived: DerivedState, ctx: GuidanceContext): number {
  const solved = solveEntryBurnDuration(derived.enuPosition, derived.enuVelocity, derived.mass, ctx)
  const achieved = speedAt40km(derived.enuPosition, derived.enuVelocity, derived.mass, solved.tBurn, ctx)
  return achieved - ENTRY_TARGET_SPEED[ctx.config.recoveryMode]
}

function dummyState(): VehicleState {
  return {
    t: 400,
    r: V.zero(),
    v: V.zero(),
    q: Q.identity(),
    w: V.zero(),
    mProp: 15_000,
    mRcs: 100,
    phase: 'ENTRY_BURN',
  }
}

describe('solveEntryBurnDuration', () => {
  it('反解出的燃烧时长能把 40km 处速度收敛到目标附近', () => {
    const ctx = makeCtx({ config: config({ recoveryMode: 'RTLS' }) })
    const derived = buildDerived()
    const result = solveEntryBurnDuration(derived.enuPosition, derived.enuVelocity, derived.mass, ctx)

    expect(result.converged).toBe(true)
    expect(result.tBurn).toBeGreaterThan(0)
    expect(result.tBurn).toBeLessThan(40)
  })

  it('当前速度已低于目标值时不点火（tBurn=0）', () => {
    const ctx = makeCtx()
    const derived = buildDerived({ enuVelocity: V.create(100, 0, -500) })
    const result = solveEntryBurnDuration(derived.enuPosition, derived.enuVelocity, derived.mass, ctx)
    expect(result.tBurn).toBe(0)
    expect(result.converged).toBe(true)
  })

  it('大气异常稠密、峰值动压超限时通过延长燃烧把峰值动压压低', () => {
    const derived = buildDerived()
    // 密度拉到极端值，制造"仅按速度目标反解不足以压住动压"的场景
    const extreme = solveEntryBurnDuration(
      derived.enuPosition,
      derived.enuVelocity,
      derived.mass,
      makeCtx({ env: reentryEnvironment(30) }),
    )
    // 延长机制生效：要么把峰值动压压到限值附近，要么已经烧到延长次数上限
    expect(extreme.tBurn).toBeGreaterThan(0)
    expect(extreme.peakDynamicPressure).toBeLessThan(200_000)
  })

  it('峰值动压扫描不越过 40km 交接高度：40km 以下大气再稠密也不会误触发延长燃烧', () => {
    // 40km 以上是正常稀薄大气（再入点火自己的职责范围），40km 以下拉到
    // 液态量级的密度，模拟"气动下降段职责范围内必然会遇到的低空高动压"。
    // 若峰值动压扫描越界到 40km 以下，这里必定测出远超 70kPa 的峰值，
    // 从而在速度已达标（tBurn 本该为 0）时仍被误判为"需要延长燃烧"，
    // 一路烧到几乎耗光推进剂去压一个根本不归它管的低空动压峰值。
    const denseFloorEnv: EnvironmentModel = {
      gravityMagnitude: () => 9.7,
      dragAcceleration: (altitude, speed, mass) => {
        const density = altitude < 40_000 ? 5.0 : 1.225 * Math.exp(-altitude / 8000)
        return (0.5 * density * speed * speed * 1.0 * 10.52) / mass
      },
      atmosphere: (altitude) => ({
        density: altitude < 40_000 ? 5.0 : 1.225 * Math.exp(-altitude / 8000),
        pressure: 0,
        temperature: 220,
        speedOfSound: 300,
      }),
      wind: () => ({ x: 0, y: 0, z: 0 }),
    }
    const ctx = makeCtx({ env: denseFloorEnv })
    // 当前速度已低于目标值：不点火本就是正确解，本测试只验证这个正确解
    // 不会被 40km 以下的稠密大气污染。
    const derived = buildDerived({ enuVelocity: V.create(100, 0, -500) })
    const result = solveEntryBurnDuration(derived.enuPosition, derived.enuVelocity, derived.mass, ctx)
    expect(result.tBurn).toBe(0)
    expect(result.converged).toBe(true)
  })

  it('纯速度目标反解（大气稀薄、峰值动压保护不生效时）收敛到二分分辨率之内', () => {
    // 用稀薄大气隔离出"只按速度目标反解"这一步骤本身的精度，不被峰值动压
    // 保护的燃烧延长机制（它会刻意让残差偏离速度目标）掺进来干扰验证。
    const derived = buildDerived()
    const thinAir = reentryEnvironment(0.05)
    const rtlsResidual = speedResidualAtSolution(derived, makeCtx({ env: thinAir, config: config({ recoveryMode: 'RTLS' }) }))
    const asdsResidual = speedResidualAtSolution(derived, makeCtx({ env: thinAir, config: config({ recoveryMode: 'ASDS' }) }))
    // 阈值取的是**解算器自身的分辨率**，不是一个拍出来的数：`bisect` 的
    // `tol: 0.5` 作用在自变量（燃烧时长，秒）上，折算到速度残差要乘以
    // `d(speedAt40km)/d(tBurn)`。该导数在此工况约 −94 m/s 每秒，半区间 0.5 s
    // 即约 47 m/s。
    //
    // ⚠️ 曾按 20 m/s 断言，两个模式都过——那是**巧合**：RTLS 的根恰好落在
    // 二分末次区间的中点附近（实测残差 −0.9），并不代表分辨率更高。ASDS 把
    // 目标压到 370（docs/06 E40）后根移到了斜率更陡的一段，同样的分辨率给出
    // 实测 −26.4，20 这个阈值就穿了。放宽到 50 不是让步，是把断言对齐到解算器
    // 真正能保证的量级；要更准应该去收紧 `tol`，而不是继续赌根的落点。
    expect(Math.abs(rtlsResidual)).toBeLessThan(50)
    expect(Math.abs(asdsResidual)).toBeLessThan(50)
  })
})

describe('shouldTriggerEntryBurn', () => {
  it('高度未到 70km 时不触发', () => {
    const ctx = makeCtx()
    const derived = buildDerived({ altitude: 75_000, enuPosition: V.create(-50_000, 0, 75_000) })
    expect(shouldTriggerEntryBurn(derived, ctx)).toBe(false)
  })

  it('高度已进入 70km 以内且预测速度超限时触发', () => {
    const ctx = makeCtx()
    const derived = buildDerived({ altitude: 65_000 })
    expect(shouldTriggerEntryBurn(derived, ctx)).toBe(true)
  })

  it('高度已进入 70km 以内但预测速度已低于限值时不触发', () => {
    const ctx = makeCtx()
    const derived = buildDerived({ altitude: 45_000, enuPosition: V.create(-5_000, 0, 45_000), enuVelocity: V.create(50, 0, -400) })
    expect(shouldTriggerEntryBurn(derived, ctx)).toBe(false)
  })

  it('速度限值常量与 docs 一致（约 1,100 m/s）', () => {
    expect(ENTRY_VELOCITY_LIMIT).toBe(1_100)
  })
})

describe('createEntryGuidance.compute', () => {
  it('姿态指令为箭底朝向速度矢量（retrograde）', () => {
    const guidance = createEntryGuidance(makeCtx())
    const derived = buildDerived()
    const cmd = guidance.compute(dummyState(), derived)
    expect(cmd.engineCount).toBe(3)
    expect(cmd.throttle).toBeGreaterThan(0)
    expect(cmd.debug.reason).toContain('再入减速燃烧')
  })

  it('不需要点火时输出零推力', () => {
    const guidance = createEntryGuidance(makeCtx())
    const derived = buildDerived({ enuVelocity: V.create(100, 0, -500) })
    const cmd = guidance.compute(dummyState(), derived)
    expect(cmd.engineCount).toBe(0)
    expect(cmd.throttle).toBe(0)
  })
})

describe('predictEntryInterfaceVelocity', () => {
  // 滑行段要靠它提前把箭体摆到再入姿态。断言的核心是"取的是**下降段**穿越"
  // ——返场燃烧结束时箭体常常在 70km 以下正在爬升，若直接问预报器"什么时候到
  // 70km"会因为短路逻辑返回当下这一刻，把再入姿态指到反方向（docs/06 E22）。
  it('从 70km 以下正在爬升的状态出发，取到的是越过远地点之后的下降段穿越', () => {
    const ctx = makeCtx()
    const climbing: BallisticState = {
      t: 0,
      position: V.create(60_000, 0, 50_000), // 低于 70km
      velocity: V.create(-200, 0, 900), // 仍在爬升
      mass: 40_000,
    }
    const v = predictEntryInterfaceVelocity(climbing, ctx)
    expect(v).not.toBeNull()
    // 下降段穿越：竖直分量必须为负。旧的短路会返回起点速度（vz=+900）。
    expect(v!.z).toBeLessThan(0)
  })

  it('已经在 70km 以下且正在下降时，交接点已经过去，返回当前速度', () => {
    // 这不是退化处理而是正确语义：此刻的逆速度方向就是该摆的再入姿态。
    // 注意与上一条的区别——同样在 70km 以下，爬升与下降的答案完全不同，
    // 判据是"越过远地点没有"，不是"高度够不够"。
    const ctx = makeCtx()
    const descending: BallisticState = {
      t: 0,
      position: V.create(20_000, 0, 50_000),
      velocity: V.create(-150, 0, -600),
      mass: 40_000,
    }
    const v = predictEntryInterfaceVelocity(descending, ctx)
    expect(v).not.toBeNull()
    expect(v!.x).toBeCloseTo(-150, 6)
    expect(v!.z).toBeCloseTo(-600, 6)
  })
})

describe('predictImpactPointThroughEntryBurn', () => {
  const ctx = makeCtx()
  // 返场燃烧刚结束的典型状态：远地点之前、朝目标（ENU 原点）飞、还在爬升。
  const afterBoostback: BallisticState = {
    t: 0,
    position: V.create(-150_000, 0, 90_000),
    velocity: V.create(900, 0, 400),
    mass: 45_000,
  }

  it('燃烧时长为 0 时还原成纯弹道预报，拼接代价在亚米级', () => {
    // 这条守着"拆成滑行+燃烧+弹道三段"的实现没有在拼接处丢精度。不能要求
    // 逐位一致：在 70km 处线性插值断开再重启 RK2，离散化必然与一次连续积分
    // 略有出入。实测这条 18.4km 的弹道上差 0.23 m（相对 1.2e-5），量级远小于
    // 预报器本身 0.5s 粗步长的误差，判据按"亚米级"立而不是按浮点相等立。
    const withoutBurn = predictImpactPointThroughEntryBurn(afterBoostback, 0, ctx).point
    const ballistic = predictImpactPoint(afterBoostback, ctx.env, ctx.targetSite).point
    expect(Math.hypot(withoutBurn.x - ballistic.x, withoutBurn.y - ballistic.y)).toBeLessThan(1)
  })

  it('★ 算进再入减速后落点前移——正是纯弹道目标函数系统性高估射程的那一段', () => {
    // 逆速度减速让弹道变短，落点比纯弹道预报更靠近出发点（x 更小）。
    // 返场若瞄着纯弹道落点烧，等于把这段前移量整个留给下游去补：
    // 逐阶段误差预算实测它在 RTLS 上独占 +1475 m（docs/06 E32）。
    const ballistic = predictImpactPoint(afterBoostback, ctx.env, ctx.targetSite).point
    const withBurn = predictImpactPointThroughEntryBurn(afterBoostback, 25, ctx).point
    expect(withBurn.x).toBeLessThan(ballistic.x)
  })

  it('燃烧越久落点越靠前——目标函数对这个参数单调，不会给牛顿迭代喂反向梯度', () => {
    const short = predictImpactPointThroughEntryBurn(afterBoostback, 10, ctx).point
    const long = predictImpactPointThroughEntryBurn(afterBoostback, 30, ctx).point
    expect(long.x).toBeLessThan(short.x)
  })

  it('已经在交接高度以下且正在下降时，减速从当前状态起算而不是被跳过', () => {
    // 交接点已经过去，此刻就是它——与 predictEntryInterfaceState 的既有语义
    // 一致（见上面那条"返回当前速度"的用例）。这里要挡住的是另一种写法：
    // 把"高度已低于 70km"当成"这条弹道不经历再入点火"从而退回纯弹道，那会让
    // 目标函数在穿越交接高度的瞬间跳变，正是返场牛顿迭代最怕的那种不连续。
    const belowInterface: BallisticState = {
      t: 0,
      position: V.create(-30_000, 0, 20_000),
      velocity: V.create(400, 0, -100),
      mass: 45_000,
    }
    const viaEntry = predictImpactPointThroughEntryBurn(belowInterface, 25, ctx).point
    const ballistic = predictImpactPoint(belowInterface, ctx.env, ctx.targetSite).point
    expect(viaEntry.x).toBeLessThan(ballistic.x)
  })
})
