import { G0 } from '@/core/constants'
import {
  LUNAR_FOOT_ANGLES, LUNAR_GRAVITY, LUNAR_LANDER, LUNAR_LIDAR, LUNAR_LIMITS, LUNAR_MAIN_ENGINE,
} from '@/core/lunar/lunarConstants'
import type { HazardMapGrid, LunarCandidate, LunarHdaStrategy, LunarNavigation, LunarTargetSelection } from '@/core/lunar/types'
import { clamp, DEG } from '@/core/math'

const MAX_TRANSLATION_ACCELERATION = 0.82 * LUNAR_GRAVITY * Math.tan(LUNAR_LIMITS.tiltRad)
const DESCENT_RESERVE_KG = 12
const DIVERT_SETTLE_S = 4
export const TRANSLATION_DESCENT_MPS = 6
export const ALTITUDE_BRAKING_MPS2 = 1.15
const PAD_YAWS = [0, 15, 30, 45, 60, 75].map(angle => angle * DEG)

export function translationDurationS(distanceM: number): number {
  // The peak acceleration of a cubic rest-to-rest translation is 6d/T².
  return Math.sqrt(6 * distanceM / MAX_TRANSLATION_ACCELERATION)
}

export function hazardCellAt(map: HazardMapGrid, x: number, y: number): number {
  const col = Math.round((x - map.originX) / map.spacingM), row = Math.round((y - map.originY) / map.spacingM)
  return col >= 0 && col < map.width && row >= 0 && row < map.height ? row * map.width + col : -1
}

function elevationAt(map: HazardMapGrid, x: number, y: number): number {
  const u = (x - map.originX) / map.spacingM, v = (y - map.originY) / map.spacingM
  const col = Math.floor(u), row = Math.floor(v)
  if (col < 0 || col + 1 >= map.width || row < 0 || row + 1 >= map.height) return NaN
  const i = row * map.width + col
  const sx = u - col, sy = v - row
  return (1 - sy) * ((1 - sx) * map.elevation[i] + sx * map.elevation[i + 1])
    + sy * ((1 - sx) * map.elevation[i + map.width] + sx * map.elevation[i + map.width + 1])
}

export function evaluateFootpadLanding(map: HazardMapGrid, x: number, y: number, yawRad: number) {
  const radius = LUNAR_LANDER.footpadRadiusM
  const pads = LUNAR_FOOT_ANGLES.map(angle => {
    const dx = radius * Math.cos(angle + yawRad), dy = radius * Math.sin(angle + yawRad)
    return { dx, dy, z: elevationAt(map, x + dx, y + dy) }
  })
  if (pads.some(pad => !Number.isFinite(pad.z))) return undefined
  // Square symmetry makes the three plane-fit columns orthogonal.
  const centerZ = pads.reduce((sum, pad) => sum + pad.z / 4, 0)
  const a = pads.reduce((sum, pad) => sum + pad.dx * pad.z, 0) / (2 * radius * radius)
  const b = pads.reduce((sum, pad) => sum + pad.dy * pad.z, 0) / (2 * radius * radius)
  const residuals = pads.map(pad => pad.z - (centerZ + a * pad.dx + b * pad.dy))
  const residualM = Math.max(...residuals) - Math.min(...residuals)
  const slopeRad = Math.atan(Math.hypot(a, b))
  let nozzleObstacleM = 0
  const reach = 0.85
  const col0 = Math.ceil((x - reach - map.originX) / map.spacingM)
  const col1 = Math.floor((x + reach - map.originX) / map.spacingM)
  const row0 = Math.ceil((y - reach - map.originY) / map.spacingM)
  const row1 = Math.floor((y + reach - map.originY) / map.spacingM)
  if (col0 < 0 || col1 >= map.width || row0 < 0 || row1 >= map.height) return undefined
  for (let row = row0; row <= row1; row++) {
    for (let col = col0; col <= col1; col++) {
      const dx = map.originX + col * map.spacingM - x, dy = map.originY + row * map.spacingM - y
      if (dx * dx + dy * dy > reach * reach) continue
      const z = map.elevation[row * map.width + col]
      if (!Number.isFinite(z)) return undefined
      nozzleObstacleM = Math.max(nozzleObstacleM, z - (centerZ + a * dx + b * dy))
    }
  }
  return {
    centerZ, slopeRad, residualM, nozzleObstacleM,
    feasible: slopeRad <= LUNAR_LIMITS.staticTiltRad && residualM <= 0.17 && nozzleObstacleM < 0.30,
  }
}

function bestThree(ranked: readonly LunarCandidate[]): readonly LunarCandidate[] {
  const distinct: LunarCandidate[] = []
  for (const candidate of ranked) {
    if (distinct.some(site => Math.hypot(site.x - candidate.x, site.y - candidate.y) < 1.5)) continue
    distinct.push(candidate)
    if (distinct.length === 3) return distinct
  }
  for (const candidate of ranked) {
    if (!distinct.includes(candidate)) distinct.push(candidate)
    if (distinct.length === 3) break
  }
  return distinct
}

export function selectLunarSite(map: HazardMapGrid, strategy: LunarHdaStrategy, nav: LunarNavigation): LunarTargetSelection {
  const baseline = strategy === 'BASELINE_COST'
  const footpadAware = strategy === 'FOOTPAD_AWARE'
  const mass = LUNAR_LANDER.dryMassKg + nav.propellantKg
  const hoverFlow = mass * LUNAR_GRAVITY / (G0 * LUNAR_MAIN_ENGINE.ispS)
  const maximumTiltFlow = hoverFlow / Math.cos(LUNAR_LIMITS.tiltRad)
  // The profile accelerates at minimum main thrust, optionally cruises, then brakes
  // into the 30 m handover. Convert distance to a triangular or trapezoidal transit.
  const verticalDistance = Math.max(0, nav.altitudeM - 30)
  const downAcceleration = LUNAR_GRAVITY - LUNAR_MAIN_ENGINE.minN / mass
  const ramps = 1 / downAcceleration + 1 / ALTITUDE_BRAKING_MPS2
  const descentPeak = Math.min(TRANSLATION_DESCENT_MPS, Math.sqrt(2 * verticalDistance / ramps))
  const cruiseDistance = Math.max(0, verticalDistance - descentPeak ** 2 * ramps / 2)
  const verticalTime = descentPeak * ramps + cruiseDistance / TRANSLATION_DESCENT_MPS + 2
  const fuelMargin = nav.propellantKg - DESCENT_RESERVE_KG - verticalTime * hoverFlow
  // While descending, only the extra thrust for tilt counts against the divert budget.
  // After the nominal vertical transit, an extended divert also pays the hover flow.
  const tiltFlow = maximumTiltFlow - hoverFlow
  const overlapCost = tiltFlow * verticalTime
  const translationBudgetS = fuelMargin <= overlapCost
    ? Math.max(0, fuelMargin) / tiltFlow
    : verticalTime + (fuelMargin - overlapCost) / maximumTiltFlow
  const reachableRadiusM = baseline ? undefined
    : MAX_TRANSLATION_ACCELERATION * Math.max(0, translationBudgetS - DIVERT_SETTLE_S) ** 2 / 6
  const fuelWeight = 0.15 + 0.55 * clamp(1 - fuelMargin / 40, 0, 1)
  const radiusFov = Math.max(map.spacingM, nav.altitudeM * Math.tan(LUNAR_LIDAR.fovRad / 2))
  const candidates: LunarCandidate[] = []
  const costGrid = new Float64Array(map.width * map.height).fill(NaN)
  const reachableCenter = reachableRadiusM === undefined ? undefined : { x: nav.position.x, y: nav.position.y }

  for (let row = 0; row < map.height; row++) {
    for (let col = 0; col < map.width; col++) {
      const i = row * map.width + col
      const z = map.elevation[i], slopeRad = map.slopeRad[i], roughnessM = map.roughnessM[i]
      if (!Number.isFinite(z + slopeRad + roughnessM) || map.occlusion[i] > 0.15) continue
      const x = map.originX + col * map.spacingM, y = map.originY + row * map.spacingM
      const distance = Math.hypot(x - nav.position.x, y - nav.position.y)
      if (reachableRadiusM !== undefined && distance > reachableRadiusM) continue
      const lateralTime = distance > 0 ? translationDurationS(distance) + DIVERT_SETTLE_S : 0
      const fuelKg = hoverFlow * Math.max(0, lateralTime - verticalTime) + tiltFlow * lateralTime
      const marginM = map.marginM[i]
      const safe = Boolean(map.safe[i] && marginM >= 1)
      const geometryCost = 0.35 * (slopeRad / LUNAR_LIMITS.slopeRad) + 0.35 * (roughnessM / LUNAR_LIMITS.roughnessM)
      const fuelCost = fuelWeight * fuelKg / Math.max(1, fuelMargin)
      const cost = safe
        ? geometryCost + 0.20 * Math.exp(-marginM / 3) + 0.10 * distance / radiusFov + (baseline ? 0 : fuelCost)
        : geometryCost + (baseline ? 0 : fuelCost) + (map.safe[i] ? 0 : 0.08 * map.occlusion[i])
      costGrid[i] = safe ? cost : 1 + cost
      candidates.push({ x, y, z, slopeRad, roughnessM, marginM, cost, fuelKg, safe, yawRad: 0 })
    }
  }
  candidates.sort((a, b) => Number(b.safe) - Number(a.safe) || a.cost - b.cost)
  if (!candidates.length) {
    return {
      candidates, reachableRadiusM, reachableCenter, costGrid,
      reason: ['观测范围内没有可达且可评估的点，保留当前位置。', 'No assessable site within reach. Holding the current position.'],
    }
  }

  let ranked = candidates
  if (footpadAware) {
    const shortlist: LunarCandidate[] = []
    for (const candidate of candidates) {
      if (shortlist.some(site => Math.hypot(site.x - candidate.x, site.y - candidate.y) < 0.85)) continue
      shortlist.push(candidate)
      if (shortlist.length === 120) break
    }
    const padRanked: LunarCandidate[] = []
    for (const candidate of shortlist) {
      let best: LunarCandidate | undefined
      for (const yawRad of PAD_YAWS) {
        const pads = evaluateFootpadLanding(map, candidate.x, candidate.y, yawRad)
        if (!pads) continue
        const cost = 0.25 * candidate.cost + 0.36 * (pads.slopeRad / LUNAR_LIMITS.staticTiltRad)
          + 0.34 * (pads.residualM / 0.17) + 0.30 * (pads.nozzleObstacleM / 0.30) + (candidate.safe ? 0 : 0.10)
        if (!best || (pads.feasible !== best.safe ? pads.feasible : cost < best.cost)) {
          best = {
            ...candidate, z: pads.centerZ, yawRad, cost, safe: pads.feasible, slopeRad: pads.slopeRad,
            padResidualM: pads.residualM, nozzleObstacleM: pads.nozzleObstacleM,
          }
        }
      }
      if (best) {
        costGrid[hazardCellAt(map, candidate.x, candidate.y)] = best.safe ? best.cost : 1 + best.cost
        padRanked.push(best)
      }
    }
    if (padRanked.length) ranked = padRanked.sort((a, b) => Number(b.safe) - Number(a.safe) || a.cost - b.cost)
  }
  const top = bestThree(ranked)
  const target = top[0]
  let reason: LunarTargetSelection['reason']
  if (footpadAware && target.padResidualM !== undefined && target.safe) {
    reason = [
      `四足平面 ${(target.slopeRad / DEG).toFixed(1)}°，共面差 ${target.padResidualM.toFixed(2)} m，航向 ${Math.round(target.yawRad / DEG)}°。`,
      `Footpad plane ${(target.slopeRad / DEG).toFixed(1)}°, pad spread ${target.padResidualM.toFixed(2)} m, heading ${Math.round(target.yawRad / DEG)}°.`,
    ]
  } else if (!target.safe) {
    reason = [
      '安全域不足，选择可评估点中坡度和起伏风险最低的位置。',
      'The safe region is insufficient. Selected the assessable site with the lowest slope and relief risk.',
    ]
  } else if (reachableRadiusM !== undefined) {
    reason = [
      `在 ${reachableRadiusM.toFixed(1)} m 燃料可达圆内选点，预计侧移增耗 ${target.fuelKg.toFixed(2)} kg。`,
      `Selected inside the ${reachableRadiusM.toFixed(1)} m fuel-reachable disk. Estimated additional divert fuel ${target.fuelKg.toFixed(2)} kg.`,
    ]
  } else {
    reason = [
      `综合坡度、粗糙度、安全裕度和位移，最近危险边缘 ${target.marginM.toFixed(1)} m。`,
      `Scored slope, roughness, clearance margin and displacement. Nearest hazard edge ${target.marginM.toFixed(1)} m away.`,
    ]
  }
  return { target, candidates: top, reachableRadiusM, reachableCenter, costGrid, reason }
}
