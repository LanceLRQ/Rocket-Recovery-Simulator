import { V, clamp } from '@/core/math'
import type { Vec3 } from '@/types'

export type ParachuteStageStatus = 'STOWED' | 'DEPLOYING' | 'INFLATED' | 'CUT'

export interface ParachuteStageSpec {
  readonly id: string
  readonly canopyCount: number
  /** 单伞有效参考面积 (m²)。 */
  readonly referenceArea: number
  readonly dragCoefficient: number
  readonly inflationDuration: number
  readonly deployAltitudeAgl: number
  readonly maxDeployMach: number
  readonly maxDeployDynamicPressure: number
  readonly cutOnNextStage?: boolean
  readonly openingLoadFactor?: number
}

export interface RetroCushionSpec {
  readonly triggerAltitudeAgl: number
  readonly thrust: number
  readonly duration: number
  readonly targetTouchdownSpeed: number
}

export interface ParachuteSystemSpec {
  readonly stages: readonly ParachuteStageSpec[]
  readonly retroCushion?: RetroCushionSpec
}

export interface ParachuteStageState {
  readonly status: ParachuteStageStatus
  readonly elapsed: number
  readonly inflation: number
}

export interface ParachuteSystemState {
  readonly stages: readonly ParachuteStageState[]
  readonly retroStatus: 'ARMED' | 'FIRING' | 'SPENT'
  readonly retroElapsed: number
}

export interface ParachuteInput {
  readonly altitudeAgl: number
  readonly verticalSpeed: number
  /** 地面相对速度与风速需在同一坐标系。 */
  readonly velocity: Vec3
  readonly wind: Vec3
  readonly density: number
  readonly soundSpeed: number
}

export function createParachuteSystemState(spec: ParachuteSystemSpec): ParachuteSystemState {
  return { stages: spec.stages.map(() => ({ status: 'STOWED', elapsed: 0, inflation: 0 })),
    retroStatus: 'ARMED', retroElapsed: 0 }
}

/** 推进伞系一个时间步，返回当前阻力及沿当地竖直方向的步内平均反推。 */
export function stepParachuteSystem(spec: ParachuteSystemSpec, current: ParachuteSystemState, input: ParachuteInput, dt: number) {
  const air = V.sub(input.velocity, input.wind)
  const speed = V.length(air)
  const mach = input.soundSpeed > 0 ? speed / input.soundSpeed : 0
  const dynamicPressure = 0.5 * input.density * speed ** 2
  const stages = [...current.stages]
  for (let i = 0; i < stages.length; i++) {
    const stage = spec.stages[i]!
    const progress = current.stages[i]!
    const deploy = progress.status === 'STOWED'
      && (i === 0 || current.stages[i - 1]!.status === 'INFLATED')
      && input.verticalSpeed < -1 && input.altitudeAgl <= stage.deployAltitudeAgl
      && mach <= stage.maxDeployMach && dynamicPressure <= stage.maxDeployDynamicPressure
    if (deploy && spec.stages[i - 1]?.cutOnNextStage) {
      stages[i - 1] = { ...stages[i - 1]!, status: 'CUT', inflation: 0 }
    }
    if (deploy || progress.status === 'DEPLOYING') {
      const elapsed = stage.inflationDuration - progress.elapsed <= dt + 1e-9
        ? stage.inflationDuration : progress.elapsed + dt
      const p = stage.inflationDuration > 0 ? clamp(elapsed / stage.inflationDuration, 0, 1) : 1
      stages[i] = { status: p === 1 ? 'INFLATED' : 'DEPLOYING', elapsed, inflation: p * p * (3 - 2 * p) }
    }
  }

  let cdArea = 0
  for (const [i, stage] of spec.stages.entries()) {
    const { status, elapsed, inflation } = stages[i]!
    const openingLoad = status === 'DEPLOYING'
      ? 1 + ((stage.openingLoadFactor ?? 1) - 1) * Math.sin(Math.PI * elapsed / stage.inflationDuration) ** 2
      : 1
    cdArea += stage.canopyCount * stage.referenceArea * stage.dragCoefficient * inflation * openingLoad
  }

  let { retroStatus, retroElapsed } = current
  let retroThrust = 0
  const retro = spec.retroCushion
  if (retro) {
    const needsBraking = input.verticalSpeed < -retro.targetTouchdownSpeed
    if (retroStatus === 'ARMED' && stages.at(-1)?.status === 'INFLATED'
      && input.altitudeAgl <= retro.triggerAltitudeAgl && needsBraking) retroStatus = 'FIRING'
    if (retroStatus === 'FIRING') {
      const remaining = Math.max(0, retro.duration - retroElapsed)
      const burnTime = needsBraking ? Math.min(dt, remaining) : 0
      retroThrust = burnTime > 0 ? retro.thrust * (burnTime / dt) : 0
      retroElapsed += burnTime
      if (!needsBraking || burnTime >= remaining) retroStatus = 'SPENT'
    }
  }

  return { state: { stages, retroStatus, retroElapsed } satisfies ParachuteSystemState, cdArea,
    dragForce: V.scale(air, -0.5 * input.density * speed * cdArea), retroThrust, retroActive: retroThrust > 0 }
}

/** docs/17 §3.3，等效伞面积以 4.5 t 舱体的稳态下降率标定。 */
export const NEW_SHEPARD_CAPSULE_CHUTES = {
  stages: [
    {
      id: 'drogue', canopyCount: 2, referenceArea: 33, dragCoefficient: 0.72, inflationDuration: 1.8,
      deployAltitudeAgl: 2600, maxDeployMach: 0.85, maxDeployDynamicPressure: 18_000,
      cutOnNextStage: true, openingLoadFactor: 1.1,
    },
    {
      id: 'main', canopyCount: 3, referenceArea: 530, dragCoefficient: 0.85, inflationDuration: 4.5,
      deployAltitudeAgl: 1200, maxDeployMach: 0.35, maxDeployDynamicPressure: 3500, openingLoadFactor: 1.1,
    },
  ],
  // 以主伞终速和实际反推减速度反算剩余停车距离。
  retroCushion: { triggerAltitudeAgl: 1.16, thrust: 135_000, duration: 0.35, targetTouchdownSpeed: 1 },
} as const satisfies ParachuteSystemSpec
