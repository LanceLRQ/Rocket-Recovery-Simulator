import { LUNAR_FOOT_ANGLES, LUNAR_LANDER } from '@/core/lunar/lunarConstants'
import type { LunarLegState, LunarState } from '@/core/lunar/types'
import { Q, V } from '@/core/math'
import type { TerrainField } from '@/core/terrain'
import type { Vec3 } from '@/types'

const FEET = LUNAR_FOOT_ANGLES.map(angle => V.create(
  LUNAR_LANDER.footpadRadiusM * Math.cos(angle), LUNAR_LANDER.footpadRadiusM * Math.sin(angle), LUNAR_LANDER.footpadZ,
))
const NOZZLE_BOTTOM_Z = LUNAR_LANDER.footpadZ + LUNAR_LANDER.nozzleClearanceM
const NOZZLE_CENTER = V.create(0, 0, NOZZLE_BOTTOM_Z + LUNAR_LANDER.nozzleRadiusM)
const NOZZLE_SAMPLE_RINGS = [0.12, 0.20, LUNAR_LANDER.nozzleRadiusM]
const ELASTIC_RATE = 145_000
const UNLOAD_RATE = 32_000
const YIELD_FORCE = 16_500
const FRICTION = 0.70

export function createLunarLegs(): LunarLegState[] {
  return FEET.map(() => ({ engaged: false, compressionM: 0, plasticM: 0, maxCompressionM: 0 }))
}

export function lunarNozzleClearance(state: Pick<LunarState, 'position' | 'attitude'>, terrain: TerrainField): number {
  const center = V.add(state.position, Q.rotate(state.attitude, NOZZLE_CENTER))
  let clearance = center.z - LUNAR_LANDER.nozzleRadiusM - terrain.heightAt(center.x, center.y)
  for (const radius of NOZZLE_SAMPLE_RINGS) {
    const z = center.z - Math.sqrt(LUNAR_LANDER.nozzleRadiusM ** 2 - radius ** 2)
    for (let k = 0; k < 8; k++) {
      const angle = k * Math.PI / 4
      clearance = Math.min(clearance, z - terrain.heightAt(center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle)))
    }
  }
  return clearance
}

export function lunarContactForces(state: LunarState, terrain: TerrainField): {
  legs: readonly LunarLegState[]; force: Vec3; torqueBody: Vec3
} {
  const up = Q.rotate(state.attitude, V.create(0, 0, 1))
  const omega = Q.rotate(state.attitude, state.angularVelocity)
  let force = V.zero(), worldTorque = V.zero()
  const legs = FEET.map((foot, i) => {
    const previous = state.legs[i]
    const rest = V.add(foot, V.create(0, 0, previous.plasticM))
    const restArm = Q.rotate(state.attitude, rest)
    const restPoint = V.add(state.position, restArm)
    const penetration = terrain.heightAt(restPoint.x, restPoint.y) - restPoint.z
    if (penetration < 0) return { ...previous, engaged: false, compressionM: previous.plasticM }

    const normal = terrain.normalAt(restPoint.x, restPoint.y)
    const projection = Math.max(0.25, V.dot(up, normal) / Math.max(0.25, normal.z))
    const totalCompression = previous.plasticM + penetration / projection
    const compressionM = Math.min(totalCompression, LUNAR_LANDER.legStrokeM)
    const arm = V.add(restArm, V.scale(up, compressionM - previous.plasticM))
    const velocity = V.add(state.velocity, V.cross(omega, arm))
    const normalSpeed = V.dot(velocity, normal)
    const loading = normalSpeed <= 0
    const plasticM = loading ? Math.max(previous.plasticM, compressionM - YIELD_FORCE / ELASTIC_RATE) : previous.plasticM
    const bottomed = Math.max(0, totalCompression - LUNAR_LANDER.legStrokeM)
    const elasticM = compressionM - plasticM
    const spring = loading ? Math.min(ELASTIC_RATE * elasticM, YIELD_FORCE) : UNLOAD_RATE * elasticM
    const damper = (loading ? 5600 : 1700) * -normalSpeed
    const load = Math.max(0, Math.min(YIELD_FORCE, spring + damper) + 520_000 * bottomed)
    const slip = V.sub(velocity, V.scale(normal, normalSpeed))
    const friction = V.clampMagnitude(V.scale(slip, -18_000), FRICTION * load)
    const reaction = V.add(V.scale(normal, load), friction)
    force = V.add(force, reaction)
    worldTorque = V.add(worldTorque, V.cross(arm, reaction))
    return {
      engaged: true, compressionM, plasticM,
      maxCompressionM: Math.max(previous.maxCompressionM, totalCompression),
    }
  })
  return { legs, force, torqueBody: Q.rotateInverse(state.attitude, worldTorque) }
}
