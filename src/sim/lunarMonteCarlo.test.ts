import { describe, expect, it, vi } from 'vitest'
import { LUNAR_HDA_STRATEGIES, LUNAR_TERRAIN_PRESETS } from '@/core/lunar/types'
import { defaultLunarSimConfig } from '@/vehicle/change4'
import { lunarBatchTrials, runLunarMonteCarlo, runLunarTrial, startLunarMonteCarlo } from './lunarMonteCarlo'
import { createLunarSimulation } from './lunarSimulation'

describe('月球成对打靶', () => {
  const baseConfig = defaultLunarSimConfig('CE4_HOVER_HDA')
  const seeds = [42, 43, 44, 45, 46]

  it('完整下降打靶覆盖 15 km 到触地的实际飞行时长', () => {
    const run = runLunarTrial({ index: 0, config: defaultLunarSimConfig('CE4_FULL_DESCENT') })
    expect(run.outcome).toBe('SAFE_TOUCHDOWN')
    expect(run.durationS).toBeGreaterThanOrEqual(620)
    expect(run.durationS).toBeLessThanOrEqual(780)
  }, 15_000)

  it('同一地形的策略共享种子，五套地形均可着陆，批次可精确复现单发', () => {
    const { runs, groups } = runLunarMonteCarlo({
      baseConfig, seeds: [42], presets: LUNAR_TERRAIN_PRESETS, strategies: LUNAR_HDA_STRATEGIES,
    })
    expect(runs).toHaveLength(20)
    expect(groups).toHaveLength(20)
    expect(runs.every(run => run.config.seed === 42 && run.outcome !== 'TIMEOUT')).toBe(true)
    for (const preset of LUNAR_TERRAIN_PRESETS) {
      expect(runs.some(run => run.config.terrainPreset === preset && run.outcome === 'SAFE_TOUCHDOWN')).toBe(true)
    }
    const run = runs.find(sample => sample.config.strategy === 'DUAL_SCAN_DIVERT')!
    expect(runLunarTrial({ index: run.index, config: run.config })).toEqual(run)
  }, 30_000)

  it('48 kg 推进剂时，燃料可达约束降低撞击坑迷阵的耗尽率', () => {
    const { groups } = runLunarMonteCarlo({
      baseConfig: { ...baseConfig, initialPropellantKg: 48 },
      seeds, presets: ['CRATER_LABYRINTH'], strategies: ['BASELINE_COST', 'FUEL_REACHABLE'],
    })
    expect(groups[0].counts.PROPELLANT_EXHAUSTED).toBeGreaterThanOrEqual(3)
    expect(groups[1].counts.SAFE_TOUCHDOWN).toBe(5)
    expect(groups[1].counts.PROPELLANT_EXHAUSTED).toBe(0)
    expect(groups[1].fuelMeanKg).toBeLessThan(groups[0].fuelMeanKg)
  }, 25_000)

  it('45 m 复扫从隐藏矮石所在的同一初选点改道并消除触底', () => {
    const config = { ...baseConfig, terrainPreset: 'STEEP_SLOPE_TRAP' } as const
    const baseline = createLunarSimulation(config)
    const dual = createLunarSimulation({ ...config, strategy: 'DUAL_SCAN_DIVERT' })
    baseline.stepBy(150)
    dual.stepBy(150)
    const firstTarget = (flight: typeof baseline) => {
      const { x, y } = flight.events.find(event => event.code === 'TARGET_SELECTED')!.position!
      return { x, y }
    }
    expect(firstTarget(dual)).toEqual(firstTarget(baseline))
    expect(baseline.outcome).toBe('HARD_LANDING')
    expect(dual.outcome).toBe('SAFE_TOUCHDOWN')
    expect(dual.events.some(event => event.code === 'RETARGET_DIVERT')).toBe(true)
    expect(dual.frame.scan?.spacingM).toBe(0.25)
    expect(Math.abs(dual.frame.scan!.altitudeM - 45)).toBeLessThanOrEqual(0.55)
    expect(dual.frame.plannedPathBreaks).toEqual([17])
  }, 15_000)

  it('极限场景用非零偏航在传统选点撞喷管的同一地形上安全着陆', () => {
    const config = { ...baseConfig, terrainPreset: 'EXTREME_SURVIVAL' } as const
    const baseline = createLunarSimulation(config)
    const footpad = createLunarSimulation({ ...config, strategy: 'FOOTPAD_AWARE' })
    baseline.stepBy(150)
    footpad.stepBy(150)
    expect(baseline.outcome).toBe('NOZZLE_STRIKE')
    expect(footpad.outcome).toBe('SAFE_TOUCHDOWN')
    expect(footpad.frame.target?.yawRad).toBeGreaterThan(0)
    expect(footpad.frame.target?.padResidualM).toBeDefined()
    expect(footpad.state.nozzleClearanceM).toBeGreaterThan(0.25)
  }, 15_000)

  it('启动或派发 Worker 同步失败时终止已启动的工作并报告错误', () => {
    const trials = lunarBatchTrials({
      baseConfig, seeds: [42, 43], presets: ['VON_KARMAN_NOMINAL'], strategies: ['BASELINE_COST'],
    })
    const terminate = vi.fn(), failed = vi.fn(), onResult = vi.fn()
    const fake = { terminate, postMessage: vi.fn(() => { throw new Error('dispatch failed') }) }
    expect(startLunarMonteCarlo(trials, () => fake as unknown as Worker, onResult, failed)).toBeUndefined()
    expect(terminate).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledOnce()
    expect(onResult).not.toHaveBeenCalled()
  })

  it.runIf(process.env.LUNAR_BENCHMARK === '1')('100 套地形 × 4 算法基准', () => {
    const result = runLunarMonteCarlo({
      baseConfig, seeds: Array.from({ length: 20 }, (_, i) => 42 + i),
      presets: LUNAR_TERRAIN_PRESETS, strategies: LUNAR_HDA_STRATEGIES,
    })
    expect(result.runs).toHaveLength(400)
    expect(result.groups.every(group => group.total === 20 && group.counts.TIMEOUT === 0)).toBe(true)
    const results = result.groups.map(group => ({
      terrain: group.terrainPreset, strategy: group.strategy, safe: group.counts.SAFE_TOUCHDOWN,
      fuelKg: group.fuelMeanKg.toFixed(2), divertM: group.divertMeanM.toFixed(2), retargets: group.retargets,
      hard: group.counts.HARD_LANDING, nozzle: group.counts.NOZZLE_STRIKE, tip: group.counts.TIP_OVER, empty: group.counts.PROPELLANT_EXHAUSTED,
    }))
    process.stdout.write(JSON.stringify(results) + '\n')
  }, 180_000)
})
