import { describe, expect, it, vi } from 'vitest'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { missionConfig } from '@/vehicle/missions'
import {
  buildMonteCarloCsv,
  buildMonteCarloJson,
  computeMonteCarloSummary,
  generateMonteCarloSamples,
  runMonteCarloSlice,
  monteCarloRunConfig,
  runMonteCarloBatch,
  type MonteCarloRequest,
  type MonteCarloRunResult,
} from './monteCarlo'
import { WorkerClient } from './workerClient'

const request: MonteCarloRequest = {
  baseConfig: defaultSimConfig(), samples: 1, seed: 42,
  dispersion: { windSpeedSigmaMs: 2, dryMassSigmaPct: 1, propellantSigmaPct: 3 },
}

function run(east: number, north: number, verdict: MonteCarloRunResult['verdict']): MonteCarloRunResult {
  return {
    index: 1, seed: 16, verdict, stopReason: 'TOUCHDOWN',
    eastErrorM: east, northErrorM: north, radialErrorM: Math.hypot(east, north),
    verticalSpeed: -east, horizontalSpeed: 2, tiltDeg: 3, propellantRemainingKg: 200,
    flightTimeS: 350, windSpeed: 5, windDirectionDeg: 75, dryMassKg: 25600, initialPropellantMassKg: 411000,
  }
}

describe('蒙特卡洛打靶', () => {
  it('相同 seed 逐字段复现，载入配置后无扰动重跑得到相同终局', { timeout: 20_000 }, async () => {
    const onProgress = vi.fn()
    const first = await runMonteCarloBatch(request, { onProgress })
    const local = new WorkerClient()
    expect(await local.request('runMonteCarlo', request).promise).toEqual(first)
    local.dispose()
    expect(onProgress).toHaveBeenCalledExactlyOnceWith({
      completed: 1, total: 1, latestRun: first.runs[0], summary: first.summary,
    })
    const shot = first.runs[0]!
    expect(shot.stopReason).toBe('TOUCHDOWN')
    expect(shot.dryMassKg).not.toBe(request.baseConfig.dryMass)
    expect(shot.initialPropellantMassKg).toBe(411000)
    expect(shot.windDirectionDeg).toBe(75)
    expect(shot.radialErrorM).toBe(Math.hypot(shot.eastErrorM, shot.northErrorM))

    const replay = await runMonteCarloBatch({
      ...request, seed: 43, baseConfig: monteCarloRunConfig(first.meta.baseConfig, shot),
      dispersion: { windSpeedSigmaMs: 0, dryMassSigmaPct: 0, propellantSigmaPct: 0 },
    })
    expect(replay.runs[0]!.seed).not.toBe(shot.seed)
    expect(replay.runs[0]).toEqual({ ...shot, seed: replay.runs[0]!.seed })
  })

  it('四种现有任务均能结束，星舰初始推进剂按 σ 采样', { timeout: 30_000 }, async () => {
    for (const mission of ['F9_ASDS', 'SH_CATCH', 'SHIP_CATCH'] as const) {
      const baseConfig = { ...missionConfig(mission), ...(mission === 'SHIP_CATCH' ? { initialPropellantMass: 16000 } : {}) }
      const result = await runMonteCarloBatch({ ...request, baseConfig })
      const shot = result.runs[0]!
      expect(shot.stopReason).not.toBe('TIMEOUT')
      expect(shot.flightTimeS).toBeGreaterThan(0)
      if (mission !== 'F9_ASDS') {
        expect(shot.stopReason).toBe('CATCH')
        expect(shot.verdict).toBe('CAUGHT')
        // 终局闭合轴位置与对地速度均为零，打靶仍统计缓冲前的接触数据。
        expect(Math.abs(shot.eastErrorM)).toBeGreaterThan(0.001)
        expect(shot.verticalSpeed).toBeLessThan(-0.5)
      }
      if (mission === 'SHIP_CATCH') {
        expect(shot.initialPropellantMassKg).not.toBe(16000)
        expect(shot.initialPropellantMassKg).toBeGreaterThan(0)
        expect(shot.initialPropellantMassKg).toBeLessThanOrEqual(20000)
      }
    }
  })

  it('保留原串行种子和扰动序列，切片可逆序执行并在两发之间取消', { timeout: 30_000 }, async () => {
    const ship = missionConfig('SHIP_CATCH')
    const config = {
      ...request, samples: 3, baseConfig: {
        ...ship, initialPropellantMass: 16000,
        entryInterface: { ...ship.entryInterface!, altitude: 150, speed: 80, flightPathAngle: -1 },
      },
    }
    const serial = await runMonteCarloBatch(config)
    expect(serial.runs.map(({ seed, windSpeed, windDirectionDeg, dryMassKg, initialPropellantMassKg }) =>
      [seed, windSpeed, windDirectionDeg, dryMassKg, initialPropellantMassKg])).toStrictEqual([
      [2581720956, 0, 75, 120923.70449876365, 16790.186431380836],
      [1925393290, 1.8285624673656014, 75, 121745.69805825563, 15780.692993616762],
      [3661312704, 0, 75, 121075.18576862756, 15839.100571317844],
    ])
    const samples = [...generateMonteCarloSamples(config)].reverse()
    const runs: MonteCarloRunResult[] = []
    await runMonteCarloSlice(config.baseConfig, samples, run => runs.push(run), () => runs.length === 2)
    expect(runs).toStrictEqual([serial.runs[2], serial.runs[1]])
  })

  it('收到进度即可取消，保留已完成的单发', { timeout: 15_000 }, async () => {
    let cancelled = false
    const onProgress = vi.fn(() => { cancelled = true })
    const result = await runMonteCarloBatch({ ...request, samples: 10 }, {
      onProgress, shouldCancel: () => cancelled,
    })
    expect(result.meta.cancelled).toBe(true)
    expect(result.summary.total).toBe(1)
    expect(onProgress).toHaveBeenCalledOnce()
  })

  it('无 Worker 时可在本地批跑途中取消', async () => {
    vi.stubGlobal('Worker', undefined)
    const client = new WorkerClient()
    try {
      const onProgress = vi.fn()
      const job = client.request('runMonteCarlo', { ...request, samples: 10 }, onProgress)
      setTimeout(() => client.cancel(job.requestId), 40)
      await expect(job.promise).rejects.toMatchObject({ name: 'AbortError' })
      expect(onProgress).not.toHaveBeenCalled()
    } finally {
      client.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('计算终局计数、分位数与退化的协方差椭圆', () => {
    const runs = [run(0, 0, 'SUCCESS'), run(2, 0, 'CAUGHT'), run(4, 0, 'HARD_LANDING')]
    const summary = computeMonteCarloSummary(runs)
    expect(summary).toMatchObject({
      total: 3, successCount: 2, successRate: 2 / 3,
      verdictCounts: { SUCCESS: 1, CAUGHT: 1, HARD_LANDING: 1, CRASH: 0 },
      cep50: 2, cep90: 3.6, cep95: 3.8, verticalSpeedP95: 3.8,
      horizontalSpeedP95: 2, tiltDegP95: 3, meanPropellantKg: 200,
    })
    expect(summary.ellipse95).toEqual({
      meanEast: 2, meanNorth: 0, semiMajor: 2 * Math.sqrt(-2 * Math.log(0.05)), semiMinor: 0, angleRad: 0,
    })
    const rotated = computeMonteCarloSummary([run(4, 4, 'SUCCESS'), run(-4, -4, 'CRASH')])
    expect(rotated.ellipse95?.angleRad).toBeCloseTo(Math.PI / 4)
    expect(computeMonteCarloSummary([])).toMatchObject({ total: 0, successRate: 0, cep50: null, ellipse95: null })
    expect(computeMonteCarloSummary(runs.slice(0, 1)).ellipse95).toBeNull()
  })

  it('以 CRLF 输出 CSV，JSON 带完整复现元数据', () => {
    const runs = [run(3, 4, 'SUCCESS')]
    const result = { meta: { ...request, cancelled: false }, summary: computeMonteCarloSummary(runs), runs }
    const csv = buildMonteCarloCsv(result)
    const [header, row, trailing] = csv.split('\r\n')
    expect(header).toContain('index,seed,verdict,stopReason,eastErrorM,northErrorM,radialErrorM')
    expect(row).toContain('1,16,SUCCESS,TOUCHDOWN,3,4,5')
    expect(row).toContain('""SUCCESS"":1')
    expect(trailing).toBe('')
    expect(JSON.parse(buildMonteCarloJson(result))).toEqual(result)
  })

  it('重型猎鹰任务直接拒绝单箭蒙特卡洛仿真', async () => {
    const heavy = { ...request, baseConfig: missionConfig('FH_TRIPLE') }
    await expect(runMonteCarloBatch(heavy)).rejects.toThrow('重型猎鹰多体蒙特卡洛暂未开放')
  })
})
