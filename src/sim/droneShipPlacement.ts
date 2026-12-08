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

import type { BoosterId, GeodeticSite, SimConfig } from '@/types'
import { EARTH, SITES } from '@/core/constants'
import { heavySideShipSites, JACKLYN_SEED, LINGHANGZHE_SEED } from '@/core/sites'
import { OFF_BARGE_AIMPOINT } from '@/guidance/hoverLanding'
import { createMultiVehicleSimulation } from './multiSimulation'
import { createSimulation } from './simulation'

const DEG = Math.PI / 180

/** 单次仿真的物理步上限，足够覆盖最长的 ASDS 剖面（实测约 12 万步）。 */
const MAX_STEPS = 400_000

export interface DroneShipPlacementResult {
  site: GeodeticSite
  sideLeftSite?: GeodeticSite
  sideRightSite?: GeodeticSite
  /**
   * 芯级或单船的残余落点偏移 (m)。双船任务返回两艘侧船中较大的偏移。
   *
   * ⚠️ 与返回的站点**配对**：用这些站点再跑一趟全流程，落点偏差就是这个数。这一点
   * 曾经不成立——不收敛时返回的是"挪动前测得的残差"配"挪动后的站点"，两者不是
   * 一对，调用方据此判断解的好坏会被误导。
   */
  residual: number
  iterations: number
  /** 所有参与布放的船都在闭环仿真中到达接触面，且落点偏差小于 tolerance。Jacklyn 须软着陆。 */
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
  /** 多船任务报告本轮最大的落点偏差。 */
  onProgress?: (iteration: number, residualM: number) => void
  /** 收敛判据 (m)。Jacklyn 与网捕默认 1，其余驳船着陆默认 100。 */
  tolerance?: number
  /** 迭代次数上限。Jacklyn 默认 12，其余默认 6。 */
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

type ShipSites = Pick<DroneShipPlacementResult, 'site' | 'sideLeftSite' | 'sideRightSite'>
type HorizontalOffset = { east: number; north: number }
type ImpactOffset = HorizontalOffset & { reachedTargetSurface: boolean; hoverCaptureOffset?: HorizontalOffset }
type ShipOffsets = Partial<Record<BoosterId, ImpactOffset>>

/** 同一趟飞行中按各船的 ENU 原点量取首次接触偏移，不计触地后的滑移。 */
function impactOffsets(config: SimConfig, sites: ShipSites): ShipOffsets {
  const { site, sideLeftSite, sideRightSite } = sites
  if (config.vehicle === 'FALCON_HEAVY') {
    const expendable = config.heavyCoreMode === 'EXPENDABLE'
    const sim = createMultiVehicleSimulation({
      ...config, recoveryMode: 'ASDS', targetSite: undefined, droneShipSite: expendable ? null : site,
      sideDroneShipLeftSite: sideLeftSite, sideDroneShipRightSite: sideRightSite,
    })
    const ids: BoosterId[] = expendable ? ['sideLeft', 'sideRight'] : sideLeftSite ? ['core', 'sideLeft', 'sideRight'] : ['core']
    for (let i = 0; i < MAX_STEPS && sim.stopReason === null; i++) {
      sim.step()
      if (!sim.coupled && ids.every(id => sim.boosters[id].state.phase === 'TOUCHDOWN' || sim.boosters[id].stopReason !== null)) break
    }
    const offset = (id: BoosterId): ImpactOffset => {
      const booster = sim.boosters[id]
      const contact = booster.touchdownPosition
      const position = contact ?? booster.derived.enuPosition
      return { east: position.x, north: position.y, reachedTargetSurface: contact !== null }
    }
    return {
      ...(!expendable && { core: offset('core') }),
      ...(sideLeftSite && { sideLeft: offset('sideLeft'), sideRight: offset('sideRight') }),
    }
  }
  const recoveryMode = config.vehicle === 'CZ10B' ? 'NET_CATCH' : 'ASDS'
  const newGlenn = config.vehicle === 'NEW_GLENN'
  const sim = createSimulation({ ...config, ...(newGlenn && { targetSite: undefined }), recoveryMode, droneShipSite: site })
  let hoverCaptureOffset: HorizontalOffset | undefined
  for (let i = 0; i < MAX_STEPS && sim.stopReason === null; i++) {
    sim.step()
    if (newGlenn && !hoverCaptureOffset && sim.command.debug.hoverLandingStage === 'HOVER_TRANSLATE'
      && sim.derived.terminalHeight <= 46) {
      const { enuPosition, enuVelocity } = sim.derived
      // 以悬停推力锥可用的水平减速度估算制动点，给远离船位的试飞提供粗调方向。
      const brakeTime = Math.hypot(enuVelocity.x, enuVelocity.y) / 1.7
      hoverCaptureOffset = {
        east: enuPosition.x + 0.5 * enuVelocity.x * brakeTime - OFF_BARGE_AIMPOINT.x,
        north: enuPosition.y + 0.5 * enuVelocity.y * brakeTime - OFF_BARGE_AIMPOINT.y,
      }
    }
    // 站点布放量到捕获面，悬吊后的钟摆位移不应混入残差。
    if ((!newGlenn && sim.state.phase === 'TOUCHDOWN') || (recoveryMode === 'NET_CATCH' && (sim.state.phase === 'CATCH'
      || sim.netCatchMechanism?.stage === 'FAILED'))) break
  }
  const position = (newGlenn ? sim.touchdownPosition : null) ?? sim.derived.enuPosition
  return {
    core: {
      east: position.x,
      north: position.y,
      reachedTargetSurface: newGlenn ? sim.outcome?.verdict === 'SUCCESS' : recoveryMode === 'ASDS' || sim.state.phase === 'CATCH',
      ...(hoverCaptureOffset && { hoverCaptureOffset }),
    },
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
  const heavy = config.vehicle === 'FALCON_HEAVY'
  const offshoreSides = heavy && config.heavySideMode === 'ASDS'
  const dualAsdsExpendable = offshoreSides && config.heavyCoreMode === 'EXPENDABLE'
  if (heavy && config.heavyCoreMode === 'EXPENDABLE' && !offshoreSides) throw new Error('芯级按计划弃用，此任务没有海上回收驳船')
  const netMission = config.vehicle === 'CZ10B'
  const newGlenn = config.vehicle === 'NEW_GLENN'
  const tolerance = options.tolerance ?? (netMission || newGlenn ? 1 : 100)
  const maxIterations = options.maxIterations ?? (newGlenn ? 12 : 6)
  const stallLimit = options.stallLimit ?? 2
  const coreSeed = offshoreSides ? config.droneShipSite ?? SITES.fhTripleAsdsCoreShipSolved : SITES.fhDroneShipSolved
  const sideShips = offshoreSides ? heavySideShipSites(config) : undefined
  const seed = options.seed ?? (newGlenn ? JACKLYN_SEED : netMission ? LINGHANGZHE_SEED : heavy ? coreSeed : SITES.droneShip)
  let sites: ShipSites = { site: seed, ...sideShips }
  if (dualAsdsExpendable && sideShips) {
    const sideLeftSite = options.seed ?? sideShips.sideLeftSite
    sites = { ...sideShips, site: sideLeftSite, sideLeftSite }
  }

  function align(offsets: ShipOffsets, threshold: number): ShipSites {
    const move = (site: GeodeticSite, offset: ImpactOffset) => {
      if (Math.hypot(offset.east, offset.north) > threshold) {
        const shifted = offsetSite(site, offset.east, offset.north)
        return newGlenn ? { ...site, ...shifted } : shifted
      }
      return site
    }
    const sideLeftSite = sites.sideLeftSite && offsets.sideLeft && move(sites.sideLeftSite, offsets.sideLeft)
    return {
      site: offsets.core ? move(sites.site, offsets.core) : sideLeftSite!,
      ...(sideLeftSite && { sideLeftSite }),
      ...(sites.sideRightSite && offsets.sideRight && { sideRightSite: move(sites.sideRightSite, offsets.sideRight) }),
    }
  }

  if (heavy) {
    const openCfg = { ...config, gains: { ...config.gains, aeroKp: 0, aeroKd: 0 } }
    for (let hop = 0; hop < 2; hop++) {
      const openOffsets = impactOffsets(openCfg, sites)
      const worstOpen = Math.max(...Object.values(openOffsets).map(o => Math.hypot(o.east, o.north)))
      if (worstOpen <= 500) break
      sites = align(openOffsets, 500)
    }
  }

  let bestSites = sites
  let bestWorstResidual = Infinity
  let bestResidual = Infinity
  let bestDeckLanding = false
  let sinceImprovement = 0
  let iterations = 0
  for (; iterations < maxIterations; iterations++) {
    const offsets = impactOffsets(config, sites)
    const measured: ImpactOffset[] = Object.values(offsets)
    const worst = Math.max(...measured.map(offset => Math.hypot(offset.east, offset.north)))
    const residual = offsets.core ? Math.hypot(offsets.core.east, offsets.core.north) : worst
    const reachedTarget = measured.every(offset => offset.reachedTargetSurface)
    const deckLanding = newGlenn && reachedTarget
    options.onProgress?.(iterations + 1, worst)
    if ((deckLanding && !bestDeckLanding) || (deckLanding === bestDeckLanding && worst < bestWorstResidual)) {
      bestSites = sites
      bestWorstResidual = worst
      bestResidual = residual
      bestDeckLanding = deckLanding
      sinceImprovement = 0
    } else {
      sinceImprovement++
    }

    if (worst < tolerance && reachedTarget) {
      return { ...sites, residual, iterations, converged: true, stalled: false }
    }
    if (sinceImprovement >= stallLimit) {
      return { ...bestSites, residual: bestResidual, iterations, converged: false, stalled: true }
    }
    const capture = offsets.core?.hoverCaptureOffset
    if (capture && Math.hypot(capture.east, capture.north) > 260) {
      // 偏置过大时先把船布到单机可捕获范围，再用首次触地点收敛。
      sites = { site: { ...sites.site, ...offsetSite(sites.site, 1.65 * capture.east, 1.65 * capture.north) } }
    } else {
      sites = align(offsets, 0)
    }
  }
  return { ...bestSites, residual: bestResidual, iterations, converged: false, stalled: false }
}
