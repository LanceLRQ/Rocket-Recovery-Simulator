/** 离线再入诊断。运行：node scripts/archive/entry-diagnostics/entry-replay.mjs [输出目录] [干重kg ...]。
 * Vite 仅在此进程中暴露只读探针，不改生产源码或在线制导。
 * 固定指令回放先逐位核对六自由度，随后才比较低阶模型及受限姿态剖面。
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const output = resolve(process.argv[2] ?? `${root}/.superpowers/sdd/13-starship-tower-catch/entry-replay`)
const masses = process.argv.slice(3).map(Number)
if (!masses.length) masses.push(100000, 120000, 150000)
assert(masses.every(m => Number.isFinite(m) && m > 0), '干重必须是正数')
mkdirSync(output, { recursive: true })
const probes = {
  '/src/guidance/entryPredictor.ts': ['return { predict, refresh }', 'return { predict, refresh, evaluate }'],
  '/src/control/index.ts': ['return { compute }', `return { compute,
    auditState: () => ({ nextBellyAuthority, bellyAuthority }),
    auditRestore: memo => { nextBellyAuthority = memo.nextBellyAuthority; bellyAuthority = memo.bellyAuthority }
  }`],
  '/src/sim/simulation.ts': ['get state() {', `auditSnapshot: () => structuredClone({ state, derived, actuator, command, actuatorCmd, tick, control: controller.auditState() }),
    get state() {`],
}
const server = await createServer({ root, server: { middlewareMode: true }, plugins: [{
  name: 'entry-replay-probes', enforce: 'pre',
  transform(source, id) {
    const probe = Object.entries(probes).find(([suffix]) => id === root + suffix)?.[1]
    if (!probe) return
    assert.equal(source.split(probe[0]).length, 2, `探针锚点必须唯一：${id}`)
    return source.replace(probe[0], probe[1])
  },
}] })

try {
  const load = path => server.ssrLoadModule(`/src/${path}.ts`)
  const [{ createSimulation }, { starshipCatchConfig, STARSHIP_SPEC }, { V, Q, DEG, clamp }, physics,
    { createEntryPredictor }, { computeOpenEntry, entryAngleOfAttack }, { bellyAttitude },
    { createController }, { updateActuator }, { rk4Step }, { TIMING, STARBASE_SITES },
    { starshipAero, starshipSymmetricTrim }, { allocateFlaps }] = await Promise.all([
    load('sim/simulation'), load('vehicle/starship'), load('core/math'), load('physics/index'),
    load('guidance/entryPredictor'), load('guidance/entryGuidance'), load('guidance/bellyFlop'),
    load('control/index'), load('vehicle/actuators'), load('core/integrator'), load('core/constants'), load('vehicle/aeroModel'),
    load('control/allocation'),
  ])
  const site = STARBASE_SITES.catch, dt = TIMING.physicsDt
  const guidanceInterval = Math.round(1 / (TIMING.guidanceHz * dt))
  const controlInterval = Math.round(1 / (TIMING.controlHz * dt))
  const frames = physics.createGuidanceFrames()
  const distance = (a, b) => V.length(V.sub(a, b))
  const endpointError = (prediction, actual) => distance(physics.eciToEnu(prediction.r, site, prediction.t), actual.derived.enuPosition)
  const airOf = state => V.normalize(frames.airRelativeVelocity(state.r, state.v, V.zero()))
  const noseOf = (q, air) => V.normalize(V.rejectFrom(Q.rotate(q, { x: 1, y: 0, z: 0 }), air))
  const bankOf = (state, q) => {
    const air = airOf(state), up = V.normalize(V.rejectFrom(V.normalize(state.r), air)), nose = noseOf(q, air)
    return Math.atan2(V.dot(nose, V.cross(air, up)), V.dot(nose, up))
  }
  const summary = ({ state, derived, command, actuator }) => ({
    t: state.t, phase: state.phase, altitude: derived.altitude, mach: derived.mach,
    position: derived.enuPosition, velocity: derived.enuVelocity,
    range: physics.groundRange(state.r, frames.siteEciPosition(site, state.t)),
    alpha: derived.aoa / DEG, bank: bankOf(state, state.q) / DEG,
    commandBank: bankOf(state, command.qCmd) / DEG,
    attitudeError: Q.angle(Q.error(state.q, command.qCmd)) / DEG,
    flaps: actuator.flapActual.map(a => a / DEG), mRcs: state.mRcs, mProp: state.mProp,
  })
  // 重用生产控制器、作动器、200 Hz RK4；回放阶段转换也使用原飞行的物理步编号。
  function branch(config, initial, commandAt, stop, phases = new Map()) {
    let { state, derived, actuator, command, actuatorCmd, tick } = structuredClone(initial)
    const controller = createController(config)
    controller.auditRestore(initial.control)
    const samples = [], begin = state.t
    while (!stop({ state, derived, tick }) && state.t - begin < 1500 && derived.altitude > 0) {
      tick++
      if (tick % guidanceInterval === 0) command = commandAt({ state, derived, tick, command })
      if (tick % controlInterval === 0) actuatorCmd = controller.compute(state, derived, command, actuator)
      actuator = updateActuator(actuator, actuatorCmd, dt, config, state.mRcs)
      state = rk4Step(state, dt, physics.makeDerivativeFn(actuator, config))
      const oldHeat = derived.heatFlux, oldLoad = derived.heatLoad
      derived = physics.deriveState(state, actuator, config, site)
      derived.heatLoad = oldLoad + (oldHeat + derived.heatFlux) * .5 * dt
      if (phases.has(tick)) state = { ...state, phase: phases.get(tick) }
      if (tick % guidanceInterval === 0) samples.push({ state, derived, actuator, command, tick })
      assert(Object.values(state.r).every(Number.isFinite), '回放出现非有限位置')
    }
    return { state, derived, actuator, command, actuatorCmd, tick, samples, control: controller.auditState() }
  }
  const rk2 = (state, step, acceleration) => {
    const a = acceleration(state), middle = { ...state, t: state.t + step / 2,
      r: V.add(state.r, V.scale(state.v, step / 2)), v: V.add(state.v, V.scale(a, step / 2)) }
    return { ...state, t: state.t + step, r: V.add(state.r, V.scale(middle.v, step)),
      v: V.add(state.v, V.scale(acceleration(middle), step)) }
  }

  for (const dryMass of masses) {
    const config = { ...starshipCatchConfig(), dryMass }, sim = createSimulation(config)
    assert.equal(config.windEnabled, false, '本诊断固定无风，避免把装订风误差混入模型对照')
    const ctx = { config, env: physics.createEnvironmentModel(config), frames, targetSite: site }
    const tape = [sim.auditSnapshot()], phases = new Map(), checkpoints = []
    let phase = sim.state.phase, entryEnd, flipStart, start = performance.now()
    while (!sim.stopReason && sim.state.t < 1800) {
      sim.step()
      const changed = phase !== sim.state.phase
      if (changed || Math.round(sim.state.t / dt) % guidanceInterval === 0) {
        const row = sim.auditSnapshot()
        if (!flipStart) tape.push(row)
        if (changed) {
          phases.set(row.tick, row.state.phase)
          checkpoints.push(summary(row)); phase = row.state.phase
          if (phase === 'BELLY_FLOP') entryEnd = row
          if (phase === 'LANDING_FLIP') flipStart = row
        }
      }
    }
    assert(entryEnd && flipStart, '基线必须到达交接和翻转入口')
    const baseline = { outcome: sim.outcome, stop: sim.stopReason, final: summary(sim.auditSnapshot()), checkpoints }
    const commands = new Map(tape.map(row => [row.tick, row.command]))
    const replay = branch(config, tape[0], ({ tick }) => {
      assert(commands.has(tick), `缺少回放指令 ${tick}`)
      return commands.get(tick)
    }, ({ tick }) => tick >= flipStart.tick, phases)
    const recorded = new Map(tape.map(row => [row.tick, row]))
    for (const row of replay.samples) {
      const expected = recorded.get(row.tick)
      assert.deepEqual(row.state, expected.state, `状态回放 ${dryMass}/${row.tick}`)
      assert.deepEqual(row.actuator, expected.actuator, `作动器回放 ${dryMass}/${row.tick}`)
    }
    assert.deepEqual(replay.state, flipStart.state)
    const report = { dryMass, baseline, replay: { bitwiseEqualSamples: replay.samples.length }, forces: [], entryProfiles: [], bellyProfiles: [], fourFlapTable: [], seconds: 0 }
    const fixtures = { config, entry: [], belly: [] }
    console.log(JSON.stringify({ dryMass, baseline: baseline.stop, replaySamples: replay.samples.length, seconds: (performance.now() - start) / 1000 }))

    // 同一真实状态上的加速度分解，避免把不同轨迹上的力差当作模型误差。
    const predictor = createEntryPredictor(ctx, tape[0].derived.comOffset)
    for (const row of tape.filter(row => row.tick % 200 === 0 && row.state.t > 1)) {
      const { state, derived, actuator, command } = row
      const belly = state.phase === 'BELLY_FLOP', air = airOf(state)
      const bodyCommand = Q.rotate(Q.conjugate(command.qCmd), air)
      const commandAlpha = Math.atan2(bodyCommand.z, bodyCommand.x)
      predictor.refresh(derived.mach, actuator.flapActual, derived.aoa - entryAngleOfAttack(derived.mach), commandAlpha)
      const reference = belly ? noseOf(command.qCmd, air) : undefined
      const modeled = predictor.evaluate(state.r, state.v, state.t, derived.mass, belly ? 0 : bankOf(state, command.qCmd), belly, reference, commandAlpha).acceleration
      const actual = physics.makeDerivativeFn(actuator, config)(state).dv
      const trim = starshipSymmetricTrim(STARSHIP_SPEC, derived.aoa, derived.mach, derived.comOffset, actuator.flapActual)
      const trimmedForce = starshipAero(STARSHIP_SPEC, derived.bodyAirflow, derived.mach, derived.dynamicPressure, derived.comOffset, trim).forceBody
      const actualForce = starshipAero(STARSHIP_SPEC, derived.bodyAirflow, derived.mach, derived.dynamicPressure, derived.comOffset, actuator.flapActual).forceBody
      const trimmed = V.add(frames.gravityAcceleration(state.r, config.j2Enabled), V.scale(Q.rotate(state.q, trimmedForce), 1 / derived.mass))
      report.forces.push({ ...summary(row), modelAccelerationError: distance(modeled, actual),
        trimAccelerationError: distance(trimmed, actual), trimFlaps: trim.map(a => a / DEG), beta: derived.beta / DEG,
        actualAeroAccelerationBody: V.scale(actualForce, 1 / derived.mass),
        trimAeroAccelerationBody: V.scale(trimmedForce, 1 / derived.mass) })
    }

    // 在同一真实600s状态冻结目标倾侧，保持原0.3°/s速率；只比较再入段，不混入下落假设。
    const seed = tape.find(row => row.state.t >= 600)
    const initialBank = seed.command.debug.entryPrediction.bank
    // 因果候选：只使用600s状态，用生产分配器延续四片襟翼的静态配平支路。
    // 保留侧向力；仍是假定零力矩配平，不模拟未来控制/RCS/姿态滞后。
    let angles = [...seed.actuator.flapActual]
    const topMach = seed.derived.mach, offset = seed.derived.aoa - entryAngleOfAttack(topMach)
    for (let i = 12; i >= 0; i--) {
      const mach = 3 + (topMach - 3) * i / 12, alpha = entryAngleOfAttack(mach) + offset
      const air = { x: Math.cos(alpha), y: 0, z: Math.sin(alpha) }
      const body = starshipAero(STARSHIP_SPEC, air, mach, 1, seed.derived.comOffset, angles).bodyMoment
      angles = allocateFlaps(STARSHIP_SPEC, V.scale(body, -1), air, mach, 1, seed.derived.comOffset, angles).angles
      const force = starshipAero(STARSHIP_SPEC, air, mach, 1, seed.derived.comOffset, angles).forceBody
      report.fourFlapTable[i] = { mach, angles, drag: -V.dot(force, air), lift: force.x * Math.sin(alpha) - force.z * Math.cos(alpha), side: force.y }
    }
    const fourFlapAcceleration = (s, bank) => {
      const air = frames.airRelativeVelocity(s.r, s.v, V.zero()), speed = V.length(air), direction = V.normalize(air)
      const atmosphere = ctx.env.atmosphere(frames.altitudeOf(s.r)), mach = speed / atmosphere.speedOfSound
      const x = clamp((mach - 3) / (topMach - 3) * 12, 0, 11.999999), i = Math.floor(x), f = x - i
      const coefficient = key => report.fourFlapTable[i][key] * (1 - f) + report.fourFlapTable[i + 1][key] * f
      const up = V.normalize(V.rejectFrom(V.normalize(s.r), direction)), side = V.cross(direction, up)
      const liftDirection = V.add(V.scale(up, Math.cos(bank)), V.scale(side, Math.sin(bank)))
      const sideDirection = V.sub(V.scale(side, Math.cos(bank)), V.scale(up, Math.sin(bank)))
      const force = V.add(V.scale(direction, -coefficient('drag')),
        V.add(V.scale(liftDirection, coefficient('lift')), V.scale(sideDirection, coefficient('side'))))
      return V.add(frames.gravityAcceleration(s.r, config.j2Enabled), V.scale(force, .5 * atmosphere.density * speed * speed / seed.derived.mass))
    }
    for (const target of [initialBank, 0, -80 * DEG, 80 * DEG]) {
      const p = createEntryPredictor(ctx, seed.derived.comOffset)
      p.refresh(seed.derived.mach, seed.actuator.flapActual, seed.derived.aoa - entryAngleOfAttack(seed.derived.mach))
      const prediction = p.predict(seed.state, seed.derived.mass, target, initialBank, false)
      let bank = initialBank, previous = seed.state.t
      const result = branch(config, seed, ({ state, derived }) => {
        bank += clamp(target - bank, -.3 * DEG * (state.t - previous), .3 * DEG * (state.t - previous))
        previous = state.t
        return computeOpenEntry(state, derived, bank)
      }, ({ derived }) => derived.mach <= 3 || derived.altitude <= 30000)
      assert(result.derived.mach <= 3 || result.derived.altitude <= 30000, '固定剖面未到达交接')
      // 相同控制剖面在共同时间上的误差；0.25s用于检查2s积分误差能解释多少。
      const errors = []
      const history = [seed, ...result.samples]
      const comparisons = [{ step: 2, mode: 'command' }, { step: .25, mode: 'command' },
        { step: .25, mode: 'measured-bank' }, { step: .25, mode: 'measured-attitude-trim' },
        { step: .25, mode: 'measured-attitude-flaps' }, { step: .25, mode: 'four-flap-table' }]
      // measured-* 回填未来实测量，只用于归因，不能作为在线预测或可达性证据。
      for (const { step, mode } of comparisons) {
        let shadow = seed.state
        const series = []
        for (const row of result.samples.filter(row => row.tick % 400 === 0)) {
          while (shadow.t < row.state.t - 1e-8) {
            const h = Math.min(step, row.state.t - shadow.t)
            shadow = rk2(shadow, h, s => {
              let bank = initialBank + clamp(target - initialBank, -.3 * DEG * (s.t - seed.state.t), .3 * DEG * (s.t - seed.state.t))
              if (mode === 'four-flap-table') return fourFlapAcceleration(s, bank)
              if (mode.startsWith('measured-')) {
                const index = clamp(Math.floor((s.t - seed.state.t) / (guidanceInterval * dt)), 0, history.length - 2)
                const a = history[index], b = history[index + 1]
                const f = clamp((s.t - a.state.t) / (b.state.t - a.state.t), 0, 1)
                const qa = Q.slerp(a.state.q, b.state.q, f)
                if (mode === 'measured-bank') {
                  const ba = bankOf(a.state, a.state.q), bb = bankOf(b.state, b.state.q)
                  bank = ba + f * Math.atan2(Math.sin(bb - ba), Math.cos(bb - ba))
                } else {
                  const virtual = { ...s, q: qa }
                  let flapActual = a.actuator.flapActual.map((angle, i) => angle + f * (b.actuator.flapActual[i] - angle))
                  if (mode === 'measured-attitude-trim') {
                    const air = frames.airRelativeVelocity(s.r, s.v, V.zero()), body = Q.rotate(Q.conjugate(qa), air)
                    const mach = V.length(air) / ctx.env.atmosphere(frames.altitudeOf(s.r)).speedOfSound
                    flapActual = starshipSymmetricTrim(STARSHIP_SPEC, Math.atan2(body.z, body.x), mach, seed.derived.comOffset, flapActual)
                  }
                  return physics.makeDerivativeFn({ ...a.actuator, flapActual }, config)(virtual).dv
                }
              }
              return p.evaluate(s.r, s.v, s.t, seed.derived.mass, bank).acceleration
            })
          }
          series.push({ t: row.state.t, position: distance(shadow.r, row.state.r), velocity: distance(shadow.v, row.state.v) })
        }
        errors.push({ step, mode, series })
      }
      report.entryProfiles.push({ targetBank: target / DEG, initialBank: initialBank / DEG, initial: summary(seed),
        actual: summary(result), prediction: { t: prediction.t, altitude: frames.altitudeOf(prediction.r),
          positionErrorEnu: endpointError(prediction, result), timeError: prediction.t - result.state.t },
        maxAttitudeError: Math.max(...result.samples.map(row => Q.angle(Q.error(row.state.q, row.command.qCmd)) / DEG)),
        errors })
      fixtures.entry.push({ seed, targetBank: target, initialBank, end: result.state,
        samples: result.samples.filter(row => row.tick % 200 === 0).map(row => ({ state: row.state, derived: row.derived, actuator: row.actuator, command: row.command })) })
      console.log(JSON.stringify({ dryMass, entryTarget: target / DEG, error: report.entryProfiles.at(-1).prediction }))
    }

    // 从真实交接状态采样下落可达范围；转态保持1°/s，真实控制器与RCS约束均保留。
    const initialNose = noseOf(entryEnd.state.q, airOf(entryEnd.state))
    for (const [alphaDegrees, bankDegrees] of [[90, 0], [80, 0], [100, 0], [80, -90], [80, 90]]) {
      const targetAlpha = alphaDegrees * DEG, targetBank = bankDegrees * DEG
      const p = createEntryPredictor(ctx, entryEnd.derived.comOffset)
      p.refresh(entryEnd.derived.mach, entryEnd.actuator.flapActual, 0, targetAlpha)
      const ideal = p.predict(entryEnd.state, entryEnd.derived.mass, 0, 0, true, { nose: initialNose, bank: targetBank })
      const prediction = p.predict(entryEnd.state, entryEnd.derived.mass, 0, 0, true,
        { nose: initialNose, bank: targetBank, initialBank: 0, initialAlpha: entryEnd.derived.aoa, slew: DEG })
      let reference = initialNose, alpha = entryEnd.derived.aoa, bank = 0, previous = entryEnd.state.t
      const result = branch(config, entryEnd, ({ state, derived, command }) => {
        const elapsed = state.t - previous; previous = state.t
        alpha += clamp(targetAlpha - alpha, -DEG * elapsed, DEG * elapsed)
        bank += clamp(targetBank - bank, -DEG * elapsed, DEG * elapsed)
        const air = airOf(state)
        reference = V.normalize(V.rejectFrom(reference, air))
        const nose = Q.rotate(Q.fromAxisAngle(air, bank), reference)
        return { ...command, phase: 'BELLY_FLOP', engineCount: 0, throttle: 0, aCmd: V.zero(), qCmd: bellyAttitude(air, nose, alpha) }
      }, ({ derived }) => derived.altitude <= 1000)
      assert(result.derived.altitude <= 1000, '固定下落剖面未到达1km')
      fixtures.belly.push({ seed: entryEnd, alpha: targetAlpha, bank: targetBank, nose: initialNose, end: result.state,
        samples: result.samples.filter(row => row.tick % 200 === 0).map(row => ({ state: row.state, derived: row.derived, actuator: row.actuator, command: row.command })) })
      report.bellyProfiles.push({ alphaDegrees, bankDegrees, actual: summary(result),
        ideal: { t: ideal.t, range: ideal.error, positionErrorEnu: endpointError(ideal, result) },
        transition: { t: prediction.t, range: prediction.error, positionErrorEnu: endpointError(prediction, result) },
        maxAttitudeError: Math.max(...result.samples.map(row => Q.angle(Q.error(row.state.q, row.command.qCmd)) / DEG)),
        samples: result.samples.filter(row => row.tick % 1000 === 0).map(summary) })
      console.log(JSON.stringify({ dryMass, bellyAlpha: alphaDegrees, bellyBank: bankDegrees,
        actualRange: report.bellyProfiles.at(-1).actual.range, error: report.bellyProfiles.at(-1).transition.positionErrorEnu }))
    }
    report.seconds = (performance.now() - start) / 1000
    writeFileSync(resolve(output, `${dryMass}.json`), JSON.stringify(report, null, 2) + '\n')
    writeFileSync(resolve(output, `${dryMass}-fixtures.json`), JSON.stringify(fixtures) + '\n')
  }
  const paths = readdirSync(resolve(root, 'src'), { recursive: true }).filter(path => typeof path === 'string' && path.endsWith('.ts') && !path.endsWith('.test.ts')).map(path => `src/${path}`)
  const sources = Object.fromEntries([...paths, 'scripts/archive/entry-diagnostics/entry-replay.mjs', 'vite.config.ts', 'pnpm-lock.yaml']
    .map(path => [path, createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex')]))
  writeFileSync(resolve(output, 'manifest.json'), JSON.stringify({ time: new Date().toISOString(), node: process.version, masses, sources }, null, 2) + '\n')
} finally {
  await server.close()
}
