/**
 * 猎鹰 9 号金标准回归（docs/13 §5.4）：默认配置下 RTLS / ASDS 两个剖面的事件、
 * 终局与每 10 s 一次的全状态采样，**全精度逐位**比对夹具。
 *
 * 用途是守住"箭型参数化重构不改变任何行为"。`toBe` / `toEqual` 比的是 double
 * 本身，任何一处浮点运算顺序被改动都会在这里显形——`nominalTimeline.ts` 里两位
 * 小数的标称时间分辨不出这种漂移。
 *
 * 夹具只在行为**有意**改变时重新生成：`GOLDEN_UPDATE=1 pnpm vitest run src/sim/golden.test.ts`。
 * 重新生成前先说清楚为什么变，改动要能追溯到 docs/06 的一条记录。
 */

import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { FlightEvent, FlightOutcome, RecoveryMode, VehicleState } from '@/types'
import { defaultSimConfig } from '@/vehicle/falcon9'
import { createSimulation } from './simulation'

interface GoldenRun {
  events: FlightEvent[]
  outcome: FlightOutcome | null
  stopReason: string | null
  finalState: VehicleState
  samples: VehicleState[]
}

const FIXTURE_PATH = fileURLToPath(new URL('./__golden__/falcon9.json', import.meta.url))
const SAMPLE_INTERVAL_S = 10
const MAX_STEPS = 400_000

function runGolden(recoveryMode: RecoveryMode): GoldenRun {
  const sim = createSimulation({ ...defaultSimConfig(), recoveryMode })
  const samples: VehicleState[] = []
  let nextSample = 0
  for (let i = 0; i < MAX_STEPS && sim.stopReason === null; i++) {
    if (sim.state.t >= nextSample) {
      samples.push(structuredClone(sim.state))
      nextSample += SAMPLE_INTERVAL_S
    }
    sim.step()
  }
  return {
    events: structuredClone([...sim.telemetry.events()]),
    outcome: structuredClone(sim.outcome),
    stopReason: sim.stopReason,
    finalState: structuredClone(sim.state),
    samples,
  }
}

const runs = { RTLS: runGolden('RTLS'), ASDS: runGolden('ASDS') }

if (process.env.GOLDEN_UPDATE === '1') {
  writeFileSync(FIXTURE_PATH, `${JSON.stringify(runs, null, 1)}\n`)
}

// JSON 往返对 double 是精确的（最短可往返表示），比对前把本次结果也过一遍 JSON，
// 只是为了让 undefined 字段与夹具口径一致，不会抹掉任何数值差异。
const golden = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as typeof runs
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

describe.each(['RTLS', 'ASDS'] as const)('猎鹰 9 号 %s 金标准逐位回归', (mode) => {
  const actual = roundTrip(runs[mode])
  const expected = golden[mode]

  it('终局判决与触地数据逐位相同', () => {
    expect(actual.stopReason).toBe(expected.stopReason)
    expect(actual.outcome).toEqual(expected.outcome)
  })

  it('全部事件（时刻、阶段、快照）逐位相同', () => {
    expect(actual.events).toEqual(expected.events)
  })

  it('终态全部字段逐位相同', () => {
    expect(actual.finalState).toEqual(expected.finalState)
  })

  it('每 10 s 状态采样逐位相同', () => {
    expect(actual.samples.length).toBe(expected.samples.length)
    actual.samples.forEach((sample, i) => {
      expect(sample, `T+${expected.samples[i]!.t.toFixed(1)}s`).toEqual(expected.samples[i])
    })
  })
})
