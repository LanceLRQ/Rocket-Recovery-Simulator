import { clamp, lerp } from '@/core/math'
import type { VehicleId } from '@/types'
import { computeAcousticParams, type AcousticFrameInput } from './acoustics'
import { ENGINE_ACOUSTIC_PROFILES } from './engineProfiles'

export interface RocketAudioFrame extends AcousticFrameInput {
  vehicle: VehicleId
}

export interface RocketAudioController {
  unlock(): void
  update(frame: RocketAudioFrame): void
  /** 暂停保留点火状态，重置任务时清空。 */
  silence(resetIgnition?: boolean): void
  setMuted(muted: boolean): void
  setVolume(volume: number): void
  dispose(): void
}

const FADE_TIME_CONSTANT = 0.016
const LAYER_TIME_CONSTANT = 0.05

function createNoiseBuffers(context: AudioContext) {
  const length = Math.round(3.5 * context.sampleRate)
  const overlap = Math.round(0.1 * context.sampleRate)
  const makeBuffer = () => context.createBuffer(1, length, context.sampleRate)
  const brown = makeBuffer()
  const pink = makeBuffer()
  const crackle = makeBuffer()
  const white = makeBuffer()
  const brownData = brown.getChannelData(0)
  const pinkData = pink.getChannelData(0)
  const crackleData = crackle.getChannelData(0)
  const whiteData = white.getChannelData(0)
  let red = 0
  let pinkLow = 0
  let pinkMid = 0
  let pinkHigh = 0
  let shock = 0

  for (let i = 0; i < length + overlap; i++) {
    const noise = Math.random() * 2 - 1
    red = 0.996 * red + 0.022 * noise
    pinkLow = 0.997 * pinkLow + 0.023 * noise
    pinkMid = 0.96 * pinkMid + 0.068 * noise
    pinkHigh = 0.57 * pinkHigh + 0.16 * noise
    shock *= 0.69
    if (Math.random() < 0.005) shock += noise > -0.55 ? 1 + noise : 0.48 * noise

    // 将缓冲区末尾之后的一小段与开头交叉淡化，保持循环接缝连续。
    const index = i < length ? i : i - length
    const blend = i < length ? 0 : index / overlap
    brownData[index] = lerp(red, brownData[index]!, blend)
    pinkData[index] = lerp(pinkLow + pinkMid + pinkHigh + 0.06 * noise, pinkData[index]!, blend)
    crackleData[index] = lerp(shock + 0.025 * noise, crackleData[index]!, blend)
    whiteData[index] = lerp(0.65 * noise, whiteData[index]!, blend)
  }
  return { brown, pink, crackle, white }
}

function createGraph(context: AudioContext, volume: number) {
  const panner = context.createStereoPanner()
  const compressor = context.createDynamicsCompressor()
  compressor.threshold.value = -14
  compressor.knee.value = 18
  compressor.ratio.value = 5
  compressor.attack.value = 0.008
  compressor.release.value = 0.18
  const activity = context.createGain()
  activity.gain.value = 0
  const output = context.createGain()
  output.gain.value = volume
  panner.connect(compressor).connect(activity).connect(output).connect(context.destination)
  const nodes: AudioNode[] = [panner, compressor, activity, output]
  const loops: AudioBufferSourceNode[] = []
  const noise = createNoiseBuffers(context)
  const shaper = context.createWaveShaper()
  shaper.curve = Float32Array.from({ length: 513 }, (_, i) => Math.tanh((i / 256 - 1) * 2.2))
  nodes.push(shaper)

  function layer(buffer: AudioBuffer, type: BiquadFilterType, q: number, shape?: WaveShaperNode) {
    const source = context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    const filter = context.createBiquadFilter()
    filter.type = type
    filter.Q.value = q
    const gain = context.createGain()
    gain.gain.value = 0
    if (shape) source.connect(shape).connect(filter)
    else source.connect(filter)
    filter.connect(gain).connect(panner)
    nodes.push(source, filter, gain)
    source.start(0, loops.length * 0.31)
    loops.push(source)
    return { source, filter, gain }
  }

  const sub = layer(noise.brown, 'bandpass', 0.8)
  const roar = layer(noise.pink, 'lowpass', 0.7)
  const crackle = layer(noise.crackle, 'lowpass', 0.7, shaper)
  const turbine = layer(noise.white, 'bandpass', 2.8)
  const pad = layer(noise.brown, 'bandpass', 0.9)
  const steam = layer(noise.white, 'bandpass', 0.7)
  const hull = layer(noise.brown, 'lowpass', 0.6)
  const aero = layer(noise.white, 'bandpass', 0.55)
  const rcs = layer(noise.white, 'highpass', 0.6)
  return { context, panner, compressor, activity, output, nodes, loops, noise, sub, roar, crackle, turbine, pad, steam, hull, aero, rcs }
}

type AudioGraph = ReturnType<typeof createGraph>
type Layer = AudioGraph['roar']

function setLayer(layer: Layer, gain: number, frequency: number, rate: number, now: number): void {
  layer.gain.gain.setTargetAtTime(gain, now, LAYER_TIME_CONSTANT)
  layer.filter.frequency.setTargetAtTime(frequency, now, LAYER_TIME_CONSTANT)
  layer.source.playbackRate.setTargetAtTime(rate, now, LAYER_TIME_CONSTANT)
}

export function createRocketAudio(): RocketAudioController {
  let graph: AudioGraph | undefined
  let disposed = false
  let playing = false
  let muted = false
  let volume = 0.75
  let previousVehicle: VehicleId | undefined
  let previousEngines = 0
  const transients = new Set<() => void>()

  function unlock(): void {
    if (disposed || typeof AudioContext !== 'function') return
    if (!graph) {
      let context: AudioContext
      try { context = new AudioContext() } catch { return }
      graph = createGraph(context, muted ? 0 : volume)
    }
    if (graph.context.state !== 'running') void graph.context.resume().catch(() => {})
  }

  function ignition(audio: AudioGraph, frequency: number, gain: number, cutoff: number, rate: number, now: number): void {
    const { context, panner, noise } = audio
    const thump = context.createOscillator()
    thump.frequency.setValueAtTime(frequency * 1.55 * rate, now)
    thump.frequency.exponentialRampToValueAtTime(frequency * 0.72 * rate, now + 0.26)
    const burst = context.createBufferSource()
    burst.buffer = noise.pink
    burst.playbackRate.value = rate
    const filter = context.createBiquadFilter()
    filter.frequency.value = cutoff
    filter.Q.value = 0.7
    const envelope = context.createGain()
    envelope.gain.value = 0
    envelope.gain.setValueAtTime(0, now)
    envelope.gain.setTargetAtTime(gain, now, 0.004)
    envelope.gain.setTargetAtTime(0, now + 0.02, 0.085)
    thump.connect(envelope)
    burst.connect(filter).connect(envelope).connect(panner)

    function release(): void {
      thump.onended = null
      thump.disconnect()
      burst.disconnect()
      filter.disconnect()
      envelope.disconnect()
      transients.delete(stop)
    }
    function stop(): void {
      thump.stop()
      burst.stop()
      release()
    }
    transients.add(stop)
    thump.onended = release
    thump.start(now)
    burst.start(now)
    burst.stop(now + 0.35)
    thump.stop(now + 0.4)
  }

  function update(frame: RocketAudioFrame): void {
    if (!graph || graph.context.state !== 'running') return
    const { context, panner, compressor, activity, sub, roar, crackle, turbine, pad, steam, hull, aero, rcs } = graph
    const now = context.currentTime
    const profile = ENGINE_ACOUSTIC_PROFILES[frame.vehicle]
    const params = computeAcousticParams(frame)
    const { engineGain, engineLpfHz, playbackRate } = params
    const cutoff = Math.min(engineLpfHz, context.sampleRate * 0.45)

    if (!playing) {
      activity.gain.setTargetAtTime(1, now, FADE_TIME_CONSTANT)
      playing = true
    }
    panner.pan.setTargetAtTime(params.pan, now, LAYER_TIME_CONSTANT)
    compressor.threshold.setTargetAtTime(lerp(-12, -18, Math.min(engineGain * profile.roarGain, 1)), now, LAYER_TIME_CONSTANT)
    setLayer(sub, engineGain * profile.subGain, profile.subHz, playbackRate, now)
    setLayer(roar, engineGain * profile.roarGain, Math.min(cutoff, profile.roarLpfHz), playbackRate, now)
    setLayer(crackle, params.crackleGain * profile.crackleGain, cutoff, playbackRate, now)
    setLayer(turbine, engineGain * profile.turbineGain, Math.min(cutoff, profile.turbineHz), playbackRate, now)
    setLayer(pad, params.padReflectionGain * profile.subGain * 0.46, profile.subHz * 1.4, playbackRate, now)
    setLayer(steam, params.padReflectionGain * 0.17, Math.min(cutoff, 2400), playbackRate, now)
    setLayer(hull, params.hullRumbleGain * profile.subGain, params.hullLpfHz, playbackRate, now)
    setLayer(aero, params.aeroGain, Math.min(params.aeroLpfHz, context.sampleRate * 0.45), playbackRate, now)
    setLayer(rcs, params.rcsGain, 1800, playbackRate, now)

    if (previousVehicle !== frame.vehicle) previousEngines = 0
    if (frame.enginesFiring > 0 && (previousEngines === 0
      || (frame.vehicle === 'SUPER_HEAVY' && frame.enginesFiring - previousEngines >= 6))) {
      const gain = (engineGain * 0.64 + params.hullRumbleGain * 0.38) * profile.subGain
      if (gain > 0) ignition(graph, profile.subHz, gain, Math.min(cutoff, 1300), playbackRate, now)
    }
    previousVehicle = frame.vehicle
    previousEngines = frame.enginesFiring
  }

  function silence(resetIgnition = false): void {
    if (resetIgnition) previousEngines = 0
    if (graph && playing) graph.activity.gain.setTargetAtTime(0, graph.context.currentTime, FADE_TIME_CONSTANT)
    playing = false
  }

  function updateVolume(): void {
    if (graph) graph.output.gain.setTargetAtTime(muted ? 0 : volume, graph.context.currentTime, FADE_TIME_CONSTANT)
  }

  return {
    unlock,
    update,
    silence,
    setMuted(value) { muted = value; updateVolume() },
    setVolume(value) { volume = clamp(value, 0, 1); updateVolume() },
    dispose() {
      disposed = true
      if (!graph) return
      for (const stop of transients) stop()
      for (const loop of graph.loops) loop.stop()
      for (const node of graph.nodes) node.disconnect()
      void graph.context.close().catch(() => {})
      graph = undefined
    },
  }
}
