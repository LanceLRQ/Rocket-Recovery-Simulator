import { describe, expect, it } from 'vitest'
import { V } from '@/core/math'
import { FALCON9 } from '@/vehicle/falcon9'
import { allocateControl, type AllocationInput } from './allocation'

function baseInput(overrides: Partial<AllocationInput> = {}): AllocationInput {
  return {
    angularAccelCmd: V.zero(),
    // 推进剂接近满载时的质心与惯量量级（见 physics/rigidbody.ts massProperties），
    // 不再用半箭长 / 细长杆估算。
    comOffset: 19.0,
    inertia: V.create(700_000, 34_000_000, 34_000_000),
    dynamicPressure: 0,
    engineCount: 9,
    throttle: 1.0,
    thrustScale: 1.0,
    gridfinDeployed: false,
    ...overrides,
  }
}

describe('allocateControl', () => {
  it('未饱和时，TVC 单独承担俯仰/偏航，实际达成力矩之和等于指令', () => {
    // 小角加速度指令：折算出的力矩远小于 TVC 满摆角能力，不会触发饱和
    const input = baseInput({ angularAccelCmd: V.create(0, 0.01, -0.008) })
    const result = allocateControl(input)

    expect(result.saturated).toEqual([])
    const torqueCmdY = input.inertia.y * 0.01
    const torqueCmdZ = input.inertia.z * -0.008
    expect(result.achievedTorque.y).toBeCloseTo(torqueCmdY, -1)
    expect(result.achievedTorque.z).toBeCloseTo(torqueCmdZ, -1)
    // 未饱和时栅格翼与 RCS 不应有贡献（栅格翼未展开、姿态误差已被 TVC 吃掉）
    expect(result.gridfin.every((d) => Math.abs(d) < 1e-6)).toBe(true)
    expect(V.length(result.rcsTorque)).toBeCloseTo(0, 6)
  })

  it('滚转分量 TVC 完全无法承担，恒定原样传给后级', () => {
    const input = baseInput({ angularAccelCmd: V.create(0.02, 0, 0), gridfinDeployed: false })
    const result = allocateControl(input)
    // 未展开栅格翼、动压为零：滚转力矩只能靠 RCS 兜底
    expect(result.gimbalPitch).toBeCloseTo(0, 9)
    expect(result.gimbalYaw).toBeCloseTo(0, 9)
    expect(Math.abs(result.rcsTorque.x)).toBeGreaterThan(0)
  })

  it('俯仰指令超出 TVC ±5° 能力时饱和，残差由后级（RCS）补偿', () => {
    // 极大角加速度指令，折算力矩远超 TVC 满摆角上限
    const input = baseInput({ angularAccelCmd: V.create(0, 5, 0), gridfinDeployed: false })
    const result = allocateControl(input)

    expect(result.saturated).toContain('gimbal_limit')
    expect(Math.abs(result.gimbalPitch)).toBeCloseTo(FALCON9.stage1.gimbalMax, 6)

    const torqueCmdY = input.inertia.y * 5
    const thrust = 9 * FALCON9.stage1.thrustSeaLevel
    const tvcAchievedY = thrust * input.comOffset * Math.sin(FALCON9.stage1.gimbalMax)
    expect(tvcAchievedY).toBeLessThan(torqueCmdY) // 确认这个场景确实会饱和
    // RCS 力矩应与残差同号（继续朝指令方向补偿），而不是零或反号
    expect(result.rcsTorque.y).toBeGreaterThan(0)
  })

  it('栅格翼权重随动压平滑上升，且仅在已展开时生效', () => {
    const lowQ = allocateControl(baseInput({ angularAccelCmd: V.create(0.02, 0, 0), gridfinDeployed: true, dynamicPressure: 500 }))
    const highQ = allocateControl(baseInput({ angularAccelCmd: V.create(0.02, 0, 0), gridfinDeployed: true, dynamicPressure: 8000 }))
    const notDeployed = allocateControl(baseInput({ angularAccelCmd: V.create(0.02, 0, 0), gridfinDeployed: false, dynamicPressure: 8000 }))

    const gridfinMag = (r: ReturnType<typeof allocateControl>) => Math.max(...r.gridfin.map(Math.abs))
    expect(gridfinMag(highQ)).toBeGreaterThan(gridfinMag(lowQ))
    expect(gridfinMag(notDeployed)).toBe(0)
  })

  it('未点火（engineCount=0）时 TVC 权重为零，全部改由 RCS/栅格翼承担', () => {
    const input = baseInput({ angularAccelCmd: V.create(0, 0.01, 0), engineCount: 0, throttle: 0 })
    const result = allocateControl(input)
    expect(result.gimbalPitch).toBe(0)
    expect(result.gimbalYaw).toBe(0)
  })

  it('RCS 死区内的小残差不触发点火', () => {
    const input = baseInput({ angularAccelCmd: V.create(1e-8, 0, 0) })
    const result = allocateControl(input)
    expect(result.rcsFiring).toBe(false)
    expect(V.length(result.rcsTorque)).toBe(0)
  })

  it('RCS 力矩超出单组推力器能力时钳位并标记饱和', () => {
    const input = baseInput({ angularAccelCmd: V.create(50, 0, 0) }) // 巨大滚转指令，远超 RCS 单组能力
    const result = allocateControl(input)
    const maxPerAxis = FALCON9.rcs.thrustPerCluster * FALCON9.rcs.armFromCoM
    expect(result.saturated).toContain('rcs_limit')
    expect(Math.abs(result.rcsTorque.x)).toBeCloseTo(maxPerAxis, 0)
  })

  it('小角度范围内，comOffset 减半时 TVC 摆角约翻倍——证明力臂用的是传入值而非固定常量', () => {
    // 角加速度指令刻意取得很小，保证两种 comOffset 下摆角都远离 ±5° 限幅，
    // 落在 asin ≈ 线性 的小角度区间内，这样"摆角正比于 1/armLength"才是
    // 严格可验证的断言，而不是被限幅掩盖的巧合。
    const angularAccelCmd = V.create(0, 0.005, 0)
    const fullArm = allocateControl(baseInput({ angularAccelCmd, comOffset: 19.0 }))
    const halfArm = allocateControl(baseInput({ angularAccelCmd, comOffset: 9.5 }))

    expect(fullArm.saturated).toEqual([])
    expect(halfArm.saturated).toEqual([])
    // 若实现仍在用固定的 TVC_ARM_LENGTH 常量，两者摆角会完全相等，本断言必失败
    expect(halfArm.gimbalPitch).toBeCloseTo(fullArm.gimbalPitch * 2, 6)
  })
})
