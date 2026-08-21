/**
 * ASDS 驳船布放解算。
 *
 * 真实任务是先定弹道、再把驳船开到弹道落点上；此前实现把驳船钉在
 * `SITES.droneShip`（下程 402 km）不动，让制导去够一个固定坐标——那是建模方向
 * 反了。实测代价：箭落在驳船以东 297.8 km、南 5.9 km，偏差 99% 是下程失配，
 * 横向只有 6 km；这不是制导缺陷，调任何增益都修不掉。
 *
 * 解法是不动点迭代：拿当前候选站点跑一次全流程，读触地点相对该站点的 ENU 偏移，
 * 把站点按这个偏移平移，重复到偏移收敛。收敛很快，因为 ASDS 剖面对目标点几乎
 * 不敏感——不做返场燃烧，气动下降段的纠偏权能是千米量级（见 docs/06 对
 * `aLatMax` 的核算），弹道基本是弹道式的。实测：
 *
 *   迭代 0（固定默认值）  偏移 297.867 km
 *   迭代 1               偏移   4.181 km
 *   迭代 2               偏移   0.331 km
 *   迭代 3               偏移   0.033 km  ← 收敛
 *
 * 收敛点在下程约 699 km，正好落在真实 GTO 任务 600~700 km 的布放带内——这是
 * 一条独立的合理性佐证：解算器没有被某个建模错误带到物理上荒谬的地方。
 */

import type { GeodeticSite, SimConfig } from '@/types'
import { EARTH, SITES } from '@/core/constants'
import { createSimulation } from './simulation'

const DEG = Math.PI / 180

/** 单次仿真的物理步上限，足够覆盖最长的 ASDS 剖面（实测约 12 万步）。 */
const MAX_STEPS = 400_000

export interface DroneShipPlacementResult {
  site: GeodeticSite
  /** 最后一次迭代的残余落点偏移 (m) */
  residual: number
  iterations: number
  /** 是否在迭代上限内收敛到 tolerance 以内 */
  converged: boolean
}

export interface DroneShipPlacementOptions {
  /** 收敛判据：落点偏移小于此值即停 (m)，默认 100 */
  tolerance?: number
  /** 迭代次数上限，默认 6 */
  maxIterations?: number
  /** 迭代起点，默认 `SITES.droneShip` */
  seed?: GeodeticSite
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

/** 用给定驳船站点跑一次全流程，返回触地点相对该站点的 ENU 偏移 (m)。 */
function impactOffset(config: SimConfig, site: GeodeticSite): { east: number; north: number } {
  const sim = createSimulation({ ...config, recoveryMode: 'ASDS', droneShipSite: site })
  for (let i = 0; i < MAX_STEPS && sim.stopReason === null; i++) sim.step()
  return { east: sim.derived.enuPosition.x, north: sim.derived.enuPosition.y }
}

/**
 * 解出与当前配置弹道相匹配的驳船位置。
 *
 * ⚠️ **每次迭代跑一整趟仿真**（实测约 1.5 s），三次迭代约 4.5 s。不要放进
 * `createSimulation` 或 `defaultSimConfig`——由调用方显式解一次、把结果填进
 * `SimConfig.droneShipSite` 再复用。
 *
 * 迭代不收敛时如实返回 `converged: false` 与当前最好的站点，不静默当成成功：
 * 不收敛意味着弹道对目标点存在强反馈（例如未来给 ASDS 也加上返场/大范围
 * divert），那时这个不动点迭代的前提就不成立了，需要换方法而不是多迭代几次。
 *
 * ---
 *
 * ⚠️ **`residual` 在结构上等于最终的"落点偏差"，两者不是独立的两个量。**
 *
 * 本函数把驳船挪到"箭体会落到的地方"，`residual` 是挪完之后箭体离它还有多远；
 * 而 ASDS 的落点判据量的正是同一件事。实测逐位吻合：
 *
 * | 容差 | 迭代 | 布放残差 | 最终落点 |
 * |---|---|---|---|
 * | 100 / 30 / 10 m | 1 | 3.83 m | 3.83 m |
 * | 3 m | 4 | 2.92 m | 2.92 m |
 * | 1 m | 20（未收敛） | 1.33 m | 1.29 m |
 *
 * 所以**"ASDS 落点 3.83 m"读出来的是这个不动点迭代的收敛程度，不是制导精度**
 * （docs/06 E38/E53）。要量真正的 ASDS 制导精度，得用一个不随弹道调整的固定
 * 驳船位置，那要求制导具备相应的 divert 权能——是另一件事。
 *
 * 默认容差 100 m 看着很松，但实测**默认种子站点第一次迭代就落到 3.83 m**，
 * 收紧到 10 m 逐位无差别（同样 1 次迭代）。E38 当初记的"100 m 量级地板"在
 * 当前弹道下并不存在，不必为此调参数。
 */
export function solveDroneShipSite(
  config: SimConfig,
  options: DroneShipPlacementOptions = {},
): DroneShipPlacementResult {
  const tolerance = options.tolerance ?? 100
  const maxIterations = options.maxIterations ?? 6
  let site = options.seed ?? (SITES.droneShip as GeodeticSite)

  let residual = Number.POSITIVE_INFINITY
  let iterations = 0

  for (; iterations < maxIterations; iterations++) {
    const offset = impactOffset(config, site)
    residual = Math.hypot(offset.east, offset.north)
    if (residual < tolerance) return { site, residual, iterations, converged: true }
    site = offsetSite(site, offset.east, offset.north)
  }

  return { site, residual, iterations, converged: false }
}
