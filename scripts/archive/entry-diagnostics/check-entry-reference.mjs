/** 对同一批真值做因果预报和时钟消融。运行：node scripts/archive/entry-diagnostics/check-entry-reference.mjs [输出目录]。 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const output = resolve(process.argv[2] ?? `${root}/.superpowers/sdd/13-starship-tower-catch/entry-reference-check`)
const fixture = JSON.parse(readFileSync(resolve(root, 'scripts/archive/entry-diagnostics/fixtures/entryReference.json'), 'utf8'))
mkdirSync(output, { recursive: true })
const server = await createServer({ root, server: { middlewareMode: true } })
try {
  const [{ predictEntryReference }, { starshipCatchConfig }, { eciToEnu }, { V, Q, DEG }, { STARBASE_SITES }] = await Promise.all([
    server.ssrLoadModule('/scripts/archive/entry-diagnostics/entry-reference.ts'), server.ssrLoadModule('/src/vehicle/starship.ts'),
    server.ssrLoadModule('/src/physics/index.ts'), server.ssrLoadModule('/src/core/math.ts'), server.ssrLoadModule('/src/core/constants.ts'),
  ])
  const clocks = [{ name: 'reference', physicsDt: .005, guidanceHz: 10 },
    { name: 'physics-100hz', physicsDt: .01, guidanceHz: 10 },
    { name: 'physics-control-20hz', physicsDt: .05, guidanceHz: 10 },
    { name: 'guidance-100hz', physicsDt: .005, guidanceHz: 100 }]
  for (const clock of clocks) {
    const rows = []
    for (const scenario of fixture.cases) {
      const config = { ...starshipCatchConfig(), dryMass: scenario.dryMass }, targetSite = STARBASE_SITES.catch
      for (const profile of scenario.profiles) {
        const before = structuredClone(scenario.seed), start = performance.now()
        const result = predictEntryReference({ config, targetSite }, scenario.seed, profile.targetBank, profile.initialBank, clock)
        const elapsedMs = performance.now() - start
        assert(result.reachedHandoff, '参考预报没有到达交接')
        assert.deepEqual(scenario.seed, before, '预报不能修改初态')
        if (clock.name === 'reference') assert.deepEqual(result.state, profile.end, '原时钟必须逐位复现独立真值')
        const positionError = V.length(V.sub(eciToEnu(result.state.r, targetSite, result.state.t), eciToEnu(profile.end.r, targetSite, profile.end.t)))
        const rcsError = result.state.mRcs - profile.end.mRcs
        rows.push({ dryMass: scenario.dryMass, startTime: scenario.seed.state.t, targetBank: profile.targetBank / DEG, positionError,
          timeError: result.state.t - profile.end.t, attitudeError: Q.angle(Q.error(result.state.q, profile.end.q)) / DEG,
          rcsError, elapsedMs, steps: result.steps, state: result.state, flaps: result.actuator.flapActual,
          // 这是本轮离线模型筛选线，不替代最终捕获标准或生产浏览器性能验收。
          accuracyAccepted: positionError < 500 && Math.abs(rcsError) < 1 })
      }
    }
    const report = { ...clock, rows, accuracyAccepted: rows.every(row => row.accuracyAccepted),
      maxPositionError: Math.max(...rows.map(row => row.positionError)), maxRcsError: Math.max(...rows.map(row => Math.abs(row.rcsError))),
      minElapsedMs: Math.min(...rows.map(row => row.elapsedMs)), maxElapsedMs: Math.max(...rows.map(row => row.elapsedMs)) }
    writeFileSync(resolve(output, `${clock.name}.json`), JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify({ ...report, rows: rows.length }))
  }
  const paths = readdirSync(resolve(root, 'src'), { recursive: true }).filter(path => typeof path === 'string' && path.endsWith('.ts') && !path.endsWith('.test.ts')).map(path => `src/${path}`)
  const sources = Object.fromEntries([...paths, 'scripts/archive/entry-diagnostics/entry-reference.ts', 'scripts/archive/entry-diagnostics/check-entry-reference.mjs',
    'scripts/archive/entry-diagnostics/fixtures/entryReference.json', 'vite.config.ts', 'pnpm-lock.yaml']
    .map(path => [path, createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex')]))
  writeFileSync(resolve(output, 'manifest.json'), JSON.stringify({ time: new Date().toISOString(), node: process.version,
    baseline: fixture.baseline, clocks, sources }, null, 2) + '\n')
} finally {
  await server.close()
}
