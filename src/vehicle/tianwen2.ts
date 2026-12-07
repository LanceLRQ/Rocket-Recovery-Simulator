import type { AsteroidProfileId, AsteroidSimConfig } from '@/core/asteroid/types'
import { V } from '@/core/math'
import type { Vec3 } from '@/types'

/** 仿真用镜像布置。方向为喷口对航天器施加的力，位置相对质心，单位 m。 */
function jet(positionBodyM: Vec3, directionBody: Vec3) {
  const thrustN = 25
  const thrustBodyN = V.scale(directionBody, thrustN)
  return { positionBodyM, directionBody, thrustN, ispS: 260, minPulseS: 0.02,
    thrustBodyN, torqueBodyNm: V.cross(positionBodyM, thrustBodyN) }
}

// X 向喷口分前后两排。各轴两个力臂上的喷口同向点火产生平移、反向点火产生力偶。
const thrusters = [-1, 1].flatMap(arm => [-1, 1].flatMap(sign => [
  jet(V.create(-1, arm * 1.2, 0), V.create(sign, 0, 0)),
  jet(V.create(1, arm * 1.2, 0), V.create(sign, 0, 0)),
  jet(V.create(0, -sign, arm * 1.2), V.create(0, sign, 0)),
  jet(V.create(arm * 1.2, 0, -sign), V.create(0, 0, sign)),
]))

// 镜像两侧具有相同容量，只加正分量即为每个轴的单向满推力 / 满力矩。
const forceAuthorityN = V.zero(), torqueAuthorityNm = V.zero()
for (const nozzle of thrusters) {
  for (const axis of ['x', 'y', 'z'] as const) {
    forceAuthorityN[axis] += Math.max(0, nozzle.thrustBodyN[axis])
    torqueAuthorityNm[axis] += Math.max(0, nozzle.torqueBodyNm[axis])
  }
}

/** 天问二号采样探测器的工程近似，推力器布置、惯量及光压参数供仿真使用。 */
export const TIANWEN2_SPEC = {
  dryMassKg: 1630, initialPropellantKg: 120, inertia: V.create(8500, 2500, 9500),
  solarArraySpanM: 15, solarAreaM2: 80, cr: 1.5, boomLengthM: 2.4, boomStrokeM: 0.45,
  thrusters, forceAuthorityN, torqueAuthorityNm,
} as const

export function defaultAsteroidSimConfig(profile: AsteroidProfileId = 'TW2_SAMPLING'): AsteroidSimConfig {
  return {
    profile, dryMassKg: TIANWEN2_SPEC.dryMassKg, initialPropellantKg: TIANWEN2_SPEC.initialPropellantKg,
    thrustScale: 1, srpEnabled: true, srpScale: 1, tumbleEstimateErrorPct: 0, siteLateralOffsetM: 0,
    surfaceFriction: 0.5, boomStiffnessNm: 1000, boomDampingNsM: 1100, targetSampleMassG: 100,
    abortEnabled: true, pwpfEnabled: true, timeScale: profile === 'TW2_REHEARSAL_REPLAY' ? 64 : 1,
  }
}
