/**
 * ASDS 驳船布放解算。
 *
 * 真实任务是先定弹道、再把驳船开到弹道落点上；此前实现把驳船钉在
 * `SITES.droneShip`（下程 402 km）不动，让制导去够一个固定坐标——那是建模方向
 * 反了。实测代价：箭落在驳船以东 297.8 km、南 5.9 km，偏差 99% 是下程失配，
 * 横向只有 6 km；这不是制导缺陷，调任何增益都修不掉。
 *
 * 解法是不动点迭代：拿当前候选站点跑一次全流程，读触地点相对该站点的 ENU 偏移，
 * 把站点按这个偏移平移，重复到偏移收敛。大尺度上收敛很快——几百公里的下程失配
 * 一两步就吃掉了：
 *
 *   迭代 0（固定默认值）  偏移 297.867 km
 *   迭代 1               偏移   4.181 km
 *   迭代 2               偏移   0.331 km
 *
 * 收敛点在下程约 699 km，正好落在真实 GTO 任务 600~700 km 的布放带内——这是
 * 一条独立的合理性佐证：解算器没有被某个建模错误带到物理上荒谬的地方。
 *
 * ---
 *
 * ⚠️ **小尺度上这个迭代不收敛，而且原理上收不了（docs/06 E70）。**
 *
 * 迭代找的是"落点 = 驳船"这个不动点。气动段接管时刻修正之后（ENTRY_BURN 改为
 * 消费制导层的关机动作），ASDS 的落点**跟随目标点的增益逼近 1**——实测沿东向平移
 * 驳船 −50/−20/0/+20/+50 m，落点绝对位置跟着走 −54.00/−22.34/−3.18/+16.22/+45.01，
 * 斜率 0.99。落点恒在驳船西南数米处，驳船挪到哪儿箭体都差这么多。
 *
 * 也就是说那几米是**制导的稳态偏差**，不是布放误差，方程 `L(x) = x` 无解。继续
 * 迭代不会收敛，只会带着驳船顺着偏移方向漂：
 *
 *   步 0  (  +0.0,  +0.0)  3.87 m
 *   步 4  ( −11.6,  −8.0)  2.80 m  ← 全程最优
 *   步 5  ( −13.9,  −9.6)  5.63 m  ← 跳回去了
 *   步 9  ( −30.8, −21.3)  4.31 m
 *
 * 跑满 20 步会漂到几百米外，那里稳态偏差更大（残差反升到 14.26 m）。
 *
 * 所以停止判据不能只有绝对容差：容差设松了白留误差，设紧了就一路漂。这里同时
 * 用"残差不再改善即停"（`stallLimit`）兜住地板，并且**交出全程最优的站点**——
 * 残差沿轨迹不单调，最后一次未必最好。
 */

import type { GeodeticSite, SimConfig } from '@/types'
import { EARTH, SITES } from '@/core/constants'
import { LINGHANGZHE_SEED } from '@/core/sites'
import { createMultiVehicleSimulation } from './multiSimulation'
import { createSimulation } from './simulation'

const DEG = Math.PI / 180

/** 单次仿真的物理步上限，足够覆盖最长的 ASDS 剖面（实测约 12 万步）。 */
const MAX_STEPS = 400_000

export interface DroneShipPlacementResult {
  site: GeodeticSite
  /**
   * `site` 的残余落点偏移 (m)。
   *
   * ⚠️ 与 `site` **配对**：拿 `site` 再跑一趟全流程，落点偏差就是这个数。这一点
   * 曾经不成立——不收敛时返回的是"挪动前测得的残差"配"挪动后的站点"，两者不是
   * 一对，调用方据此判断解的好坏会被误导。
   */
  residual: number
  iterations: number
  /** 是否在迭代上限内收敛到 tolerance 以内 */
  converged: boolean
  /**
   * 是否因**残差不再改善**而提前停止（已触到地板，见 `solveDroneShipSite` 的说明）。
   *
   * 与 `converged: false` 的另一种情形（迭代次数用尽）区分开：停滞意味着再迭代也
   * 没用，交出的已经是这条轨迹上最好的站点；次数用尽则可能只是给少了。
   */
  stalled: boolean
}

export interface DroneShipPlacementOptions {
  onProgress?: (iteration: number, residualM: number) => void
  /** 收敛判据 (m)，驳船着陆默认 100，网捕默认 1 且须成功锁扣。 */
  tolerance?: number
  /** 迭代次数上限，默认 6 */
  maxIterations?: number
  /** 迭代起点，默认 `SITES.droneShip` */
  seed?: GeodeticSite
  /**
   * 连续多少步没有刷新最优残差就判定停滞并停止，默认 2。
   *
   * 取 2 而不是 1，是因为残差沿轨迹不是单调的（实测第 5 步跳高、第 6~9 步又
   * 缓降），允许一步的回升可以越过这种局部抖动；连着两步都没起色，就是真的
   * 到地板了。
   */
  stallLimit?: number
}

/**
 * 把站点按 ENU 偏移平移，返回新站点。
 *
 * 球面小角度近似：纬度按 `north/R`、经度按 `east/(R·cosφ)`。数百公里量级下与
 * 椭球精确解的差异远小于本项目其它环节的误差量级（弹道预报本身是千米量级），
 * 不值得为此引入完整的大地主题解算。⚠️ 极点附近 `cosφ→0` 会发散，驳船只在
 * 中低纬度布放，这里不额外兜底。
 */
export function offsetSite(base: GeodeticSite, eastM: number, northM: number, name = base.name): GeodeticSite {
  const R = EARTH.equatorialRadius
  return {
    name,
    latitude: base.latitude + northM / R / DEG,
    longitude: base.longitude + eastM / (R * Math.cos(base.latitude * DEG)) / DEG,
    elevation: base.elevation,
  }
}

/** 用给定驳船站点跑至接触面，返回相对站点的 ENU 偏移 (m)。 */
function impactOffset(config: SimConfig, site: GeodeticSite) {
  if (config.vehicle === 'FALCON_HEAVY') {
    const sim = createMultiVehicleSimulation({ ...config, recoveryMode: 'ASDS', droneShipSite: site })
    for (let i = 0; i < MAX_STEPS && sim.stopReason === null; i++) {
      sim.step()
      if (!sim.coupled && (sim.boosters.core.state.phase === 'TOUCHDOWN' || sim.boosters.core.stopReason !== null)) break
    }
    const core = sim.boosters.core
    return {
      east: core.derived.enuPosition.x,
      north: core.derived.enuPosition.y,
      reachedTargetSurface: core.state.phase === 'TOUCHDOWN',
    }
  }
  const recoveryMode = config.vehicle === 'CZ10B' ? 'NET_CATCH' : 'ASDS'
  const sim = createSimulation({ ...config, recoveryMode, droneShipSite: site })
  for (let i = 0; i < MAX_STEPS && sim.stopReason === null; i++) {
    sim.step()
    // 站点布放量到捕获面，悬吊后的钟摆位移不应混入残差。
    if (sim.state.phase === 'TOUCHDOWN' || (recoveryMode === 'NET_CATCH' && (sim.state.phase === 'CATCH'
      || sim.netCatchMechanism?.stage === 'FAILED'))) break
  }
  return {
    east: sim.derived.enuPosition.x,
    north: sim.derived.enuPosition.y,
    reachedTargetSurface: recoveryMode === 'ASDS' || sim.state.phase === 'CATCH',
  }
}

/**
 * 解出与当前配置弹道相匹配的驳船位置。
 *
 * ⚠️ **每次迭代跑一整趟仿真**（实测约 1.5 s），三次迭代约 4.5 s。不要放进
 * `createSimulation` 或 `defaultSimConfig`——由调用方显式解一次、把结果填进
 * `SimConfig.droneShipSite` 再复用。
 *
 * 三种结局都如实返回，不把任何一种静默当成成功：
 *
 * - `converged` —— 残差达到调用方给的 `tolerance`。
 * - `stalled` —— 残差不再改善，触到地板（见文件头）。返回的是**全程最优**站点，
 *   再迭代不会更好。
 * - 两者皆 false —— 迭代次数用尽，可能只是给少了，解未必可用。
 *
 * ---
 *
 * ⚠️ **`residual` 在结构上等于最终的"落点偏差"，两者不是独立的两个量。**
 *
 * 本函数把驳船挪到"箭体会落到的地方"，`residual` 是挪完之后箭体离它还有多远；
 * 而 ASDS 的落点判据量的正是同一件事。所以**"ASDS 落点 3.87 m"读出来的是这个
 * 不动点迭代停在哪一步，不是制导精度**（docs/06 E38/E53/E70）。要量真正的 ASDS
 * 制导精度，得用一个不随弹道调整的固定驳船位置——`flightProfile.test.ts` 的
 * "ASDS 触地质量"那一组就是这么做的。
 *
 * ⚠️ 这里曾经记过一张"容差 100/3/1 m 各解出多少"的表，并据此断言"E38 记的
 * 100 m 量级地板在当前弹道下并不存在，不必为此调参数"。**那个结论已被推翻**：
 * 地板确实存在，只是当时的弹道下它低于当时的容差、没有显形。当前地板约 2.8 m
 * （文件头有完整迭代轨迹），成因是制导稳态偏差而不是解算器精度。旧表的数值
 * 一并作废——它是在气动段接管时刻修正之前测的。
 */
export function solveDroneShipSite(
  config: SimConfig,
  options: DroneShipPlacementOptions = {},
): DroneShipPlacementResult {
  if (config.vehicle === 'zhuque3') throw new Error('朱雀三号的回收目标是固定场坪')
  const netMission = config.vehicle === 'CZ10B'
  const tolerance = options.tolerance ?? (netMission ? 1 : 100)
  const maxIterations = options.maxIterations ?? 6
  const stallLimit = options.stallLimit ?? 2
  let site: GeodeticSite = options.seed ?? (netMission ? LINGHANGZHE_SEED : config.vehicle === 'FALCON_HEAVY' ? SITES.fhDroneShipSolved : SITES.droneShip)

  // 重型猎鹰芯级高速再入段气动滑翔能力可达数公里，若起点偏离自然零升力弹道数公里，
  // 闭环仍可能靠大攻角滑翔够到驳船但末段横速超限。先跑一趟零升力开环对齐自然走廊，
  // 再进闭环验证，能同时消除大尺度失配与着陆点火横速偏高问题。
  if (config.vehicle === 'FALCON_HEAVY') {
    const openCfg: SimConfig = { ...config, gains: { ...config.gains, aeroKp: 0, aeroKd: 0 } }
    const openOffset = impactOffset(openCfg, site)
    if (Math.hypot(openOffset.east, openOffset.north) > 500) {
      site = offsetSite(site, openOffset.east, openOffset.north)
    }
  }

  // 全程最优而非最后一次：残差沿轨迹**不单调**，迭代越多不代表站点越好。
  let bestSite = site
  let bestResidual = Number.POSITIVE_INFINITY
  let sinceImprovement = 0
  let iterations = 0

  for (; iterations < maxIterations; iterations++) {
    const offset = impactOffset(config, site)
    const residual = Math.hypot(offset.east, offset.north)
    options.onProgress?.(iterations + 1, residual)

    if (residual < bestResidual) {
      bestSite = site
      bestResidual = residual
      sinceImprovement = 0
    } else {
      sinceImprovement++
    }

    // 达标即停。这一支返回的是**当前**站点而非历史最优：当前站点已经满足调用方
    // 提出的容差，交一个更早的、残差更小但仍在同一量级的站点没有意义。
    if (offset.reachedTargetSurface && residual < tolerance) {
      return { site, residual, iterations, converged: true, stalled: false }
    }

    if (sinceImprovement >= stallLimit) {
      return { site: bestSite, residual: bestResidual, iterations, converged: false, stalled: true }
    }

    site = offsetSite(site, offset.east, offset.north)
  }

  return { site: bestSite, residual: bestResidual, iterations, converged: false, stalled: false }
}
