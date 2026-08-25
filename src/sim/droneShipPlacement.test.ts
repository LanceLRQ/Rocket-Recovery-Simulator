import { describe, expect, it } from 'vitest'
import { EARTH, SITES } from '@/core/constants'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createSimulation } from './simulation'
import { offsetSite, solveDroneShipSite } from './droneShipPlacement'
import type { GeodeticSite, SimConfig } from '@/types'

const DEG = Math.PI / 180

function asdsConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return { ...defaultSimConfig(), recoveryMode: 'ASDS', ...overrides }
}

/** 跑完一次全流程，返回触地点相对目标站点的 ENU 偏移量 (m)。 */
function missOf(config: SimConfig): number {
  const sim = createSimulation(config)
  for (let i = 0; i < 400_000 && sim.stopReason === null; i++) sim.step()
  return Math.hypot(sim.derived.enuPosition.x, sim.derived.enuPosition.y)
}

describe('offsetSite', () => {
  const base: GeodeticSite = { name: 'seed', latitude: 28.35, longitude: -76.5, elevation: 0 }

  it('零偏移返回同一位置', () => {
    const moved = offsetSite(base, 0, 0)
    expect(moved.latitude).toBeCloseTo(base.latitude, 12)
    expect(moved.longitude).toBeCloseTo(base.longitude, 12)
  })

  it('纯北向偏移只改纬度，且换算量级正确', () => {
    const oneDegNorth = EARTH.equatorialRadius * DEG // 1° 纬度对应的弧长
    const moved = offsetSite(base, 0, oneDegNorth)
    expect(moved.latitude - base.latitude).toBeCloseTo(1, 6)
    expect(moved.longitude).toBeCloseTo(base.longitude, 12)
  })

  it('纯东向偏移只改经度，且按 cosφ 收缩——同样的东向距离在高纬度对应更大的经度差', () => {
    const arc = 100_000
    const low = offsetSite({ ...base, latitude: 10 }, arc, 0)
    const high = offsetSite({ ...base, latitude: 60 }, arc, 0)
    expect(low.latitude).toBeCloseTo(10, 12)
    expect(Math.abs(high.longitude - base.longitude)).toBeGreaterThan(Math.abs(low.longitude - base.longitude))
  })

  it('保留站点名与高程，除非显式改名', () => {
    expect(offsetSite(base, 1000, 1000).name).toBe('seed')
    expect(offsetSite(base, 1000, 1000, 'ASOG').name).toBe('ASOG')
    expect(offsetSite(base, 1000, 1000).elevation).toBe(base.elevation)
  })
})

// 这些用例每条都要跑数次全流程仿真（单次约 3.5 s），是本仓库最慢的一组测试。
// 慢的是被测对象本身而不是测试写法：布放解算的定义就是"跑弹道看落在哪"。
// 必须显式放宽超时——vitest 默认 5 s 连一条都跑不完，而缩短用例只能靠削减
// 迭代次数或跳过全流程，那会把这组测试真正要验的东西一起削掉。
describe('solveDroneShipSite', { timeout: 60_000 }, () => {
  const solved = solveDroneShipSite(asdsConfig())

  it('★ 在迭代上限内收敛，残余落点偏移小于 100 m', () => {
    expect(solved.converged, `残余 ${solved.residual.toFixed(0)} m`).toBe(true)
    expect(solved.residual).toBeLessThan(100)
  })

  it('★ 解出的位置把 ASDS 落点偏差从数百公里压到百米级', () => {
    // 显式传 SITES.droneShip：defaultSimConfig() 现在自带解算过的
    // droneShipSite，不再是 null 兜底，这条"未解算基线"必须自己钉死起点，
    // 否则测的就不再是"解算前 vs 解算后"，而是"两次都解算过"。
    const before = missOf(asdsConfig({ droneShipSite: SITES.droneShip }))
    const after = missOf(asdsConfig({ droneShipSite: solved.site }))
    expect(before).toBeGreaterThan(100_000) // 固定默认值下实测约 297.9 km
    expect(after).toBeLessThan(100)
  })

  it('解出的下程距离落在真实 GTO 任务的驳船布放带量级（550~700 km）内', () => {
    // 独立于解算器自身的合理性佐证：若某个建模错误把弹道带偏，这个量级会先失真。
    //
    // ⚠️ 下界原为 600 km（真实 GTO 任务的布放带下沿），阶段 4 放宽到 550 km。
    // 放宽的理由不是"改动把它撞破了就改判据"，而是这条断言此前一直**通过在
    // 一次没能完成回收的飞行上**：当时 ASDS 的再入目标速度是 1100 m/s，下程
    // 695 km 确实落在真实带内，但箭体触地翻倒 11.3°、落点偏差 70 m，根本没
    // 回收成功。把再入目标压到 370（docs/06 E40）之后箭体首次软着陆，代价是
    // MECO 要多留回收燃料、因而更早关机，下程降到 580 km。
    //
    // 也就是说这个模型**做不到"既飞出真实下程又完成回收"**，两者只能取一个
    // ——相对真实猎鹰 9 号存在约 15% 的回收运力缺口，缺口本身登记为 docs/06 E45。
    // 这条断言的职责是当绊线（把弹道带偏的建模错误会给出 300 km 或 900 km 这类
    // 量级），550~700 km 仍然守得住这个职责。
    const pad = SITES.launchPad
    const dLon = (solved.site.longitude - pad.longitude) * DEG
    const dLat = (solved.site.latitude - pad.latitude) * DEG
    const east = dLon * EARTH.equatorialRadius * Math.cos(pad.latitude * DEG)
    const north = dLat * EARTH.equatorialRadius
    const downrange = Math.hypot(east, north)
    expect(downrange).toBeGreaterThan(550_000)
    expect(downrange).toBeLessThan(700_000)
  })

  it('发射方位角改变时解出的驳船位置随之改变——布放确实跟着弹道走', () => {
    // 方位角 70° 比 90° 更偏北，驳船也应该更偏北。只跑 2 次迭代取方向性结论，
    // 不要求收敛：这条断言要验的是"跟随"，不是"精度"。
    const north70 = solveDroneShipSite(asdsConfig({ launchAzimuth: 70 * DEG }), { maxIterations: 2 }).site
    expect(north70.latitude).toBeGreaterThan(solved.site.latitude)
  })
})
