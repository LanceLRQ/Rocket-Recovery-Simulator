import { afterEach, expect, it, vi } from 'vitest'
import { createRocketAudio, type RocketAudioFrame } from './index'

const frame: RocketAudioFrame = {
  vehicle: 'SUPER_HEAVY',
  listener: {
    cameraMode: 'PAD',
    cameraPosition: { x: 20, y: -20, z: 0 },
    cameraRight: { x: 1, y: 0, z: 0 },
    cameraVelocity: { x: 0, y: 0, z: 0 },
    nozzlePosition: { x: 0, y: 0, z: 0 },
    exhaustDirection: { x: 0, y: -1, z: 0 },
    rocketVelocity: { x: 0, y: 0, z: 0 },
    groundClearanceM: 0,
  },
  enginesFiring: 3,
  totalEngines: 33,
  throttle: 0.5,
  ambientPressurePa: 101_325,
  dynamicPressurePa: 0,
  mach: 0,
  timeScale: 1,
  rcsFiring: false,
}

function mockParam() {
  return { value: 0, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }
}

class MockNode {
  connect = vi.fn((destination: MockNode) => destination)
  disconnect = vi.fn()
}

class MockSource extends MockNode {
  buffer: AudioBuffer | null = null
  loop = false
  playbackRate = mockParam()
  frequency = mockParam()
  start = vi.fn()
  stop = vi.fn()
  onended: (() => void) | null = null
}

class MockAudioContext {
  static instances: MockAudioContext[] = []
  state = 'suspended'
  currentTime = 10
  sampleRate = 8000
  destination = new MockNode()
  nodes: MockNode[] = []
  sources: MockSource[] = []
  oscillators: MockSource[] = []
  gains: ReturnType<typeof mockParam>[] = []
  filters: ReturnType<typeof mockParam>[] = []
  pan = mockParam()
  compressorThreshold = mockParam()
  resume = vi.fn(async () => { this.state = 'running' })
  close = vi.fn(async () => { this.state = 'closed' })
  createBuffer = vi.fn((_channels: number, length: number) => {
    const samples = new Float32Array(length)
    return { getChannelData: () => samples }
  })
  createBufferSource = () => this.trackSource(this.sources)
  createOscillator = () => this.trackSource(this.oscillators)
  createGain = () => {
    const gain = mockParam()
    this.gains.push(gain)
    return this.node({ gain })
  }
  createBiquadFilter = () => {
    const frequency = mockParam()
    this.filters.push(frequency)
    return this.node({ frequency, Q: mockParam() })
  }
  createWaveShaper = vi.fn(() => this.node({ curve: null }))
  createStereoPanner = () => this.node({ pan: this.pan })
  createDynamicsCompressor = () => this.node({
    threshold: this.compressorThreshold, knee: mockParam(), ratio: mockParam(), attack: mockParam(), release: mockParam(),
  })

  constructor() { MockAudioContext.instances.push(this) }

  private trackSource(sources: MockSource[]) {
    const source = new MockSource()
    sources.push(source)
    this.nodes.push(source)
    return source
  }

  private node<T extends object>(params: T) {
    const node = Object.assign(new MockNode(), params)
    this.nodes.push(node)
    return node
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  MockAudioContext.instances.length = 0
})

it('没有 Web Audio 时所有方法可安全调用', () => {
  vi.stubGlobal('AudioContext', undefined)
  const audio = createRocketAudio()
  expect(() => {
    audio.unlock()
    audio.update(frame)
    audio.setMuted(true)
    audio.setVolume(0.25)
    audio.silence()
    audio.dispose()
  }).not.toThrow()
})

it('首次解锁才创建上下文和四种循环缓存，连续层用参数自动化更新', () => {
  vi.stubGlobal('AudioContext', MockAudioContext)
  const audio = createRocketAudio()
  audio.update(frame)
  expect(MockAudioContext.instances).toHaveLength(0)
  audio.unlock()
  audio.unlock()
  const [ctx] = MockAudioContext.instances
  expect(MockAudioContext.instances).toHaveLength(1)
  expect(ctx!.resume).toHaveBeenCalledTimes(1)
  expect(ctx!.createBuffer).toHaveBeenCalledTimes(4)
  for (const [, length] of ctx!.createBuffer.mock.calls) expect(length / ctx!.sampleRate).toBeCloseTo(3.5)
  const loops = ctx!.sources.filter(source => source.loop)
  expect(loops.length).toBeGreaterThanOrEqual(8)
  expect(loops.every(source => source.start.mock.calls.length === 1)).toBe(true)
  expect(ctx!.createWaveShaper).toHaveBeenCalledOnce()
  audio.update(frame)
  expect(ctx!.pan.setTargetAtTime).toHaveBeenCalledWith(expect.closeTo(-Math.SQRT1_2), 10, expect.any(Number))
  expect(ctx!.compressorThreshold.setTargetAtTime).toHaveBeenCalledWith(expect.any(Number), 10, expect.any(Number))
  expect(loops.every(source => source.playbackRate.setTargetAtTime.mock.calls.length === 1)).toBe(true)
  expect(ctx!.filters.some(filter => filter.setTargetAtTime.mock.calls.length > 0)).toBe(true)
})

it('只在点火和超重分环增发时触发爆燃，暂停恢复不重放', () => {
  vi.stubGlobal('AudioContext', MockAudioContext)
  const audio = createRocketAudio()
  audio.unlock()
  const [ctx] = MockAudioContext.instances
  for (const enginesFiring of [0, 3, 3, 13, 33, 13, 3, 1]) audio.update({ ...frame, enginesFiring })
  expect(ctx!.oscillators).toHaveLength(3)
  expect(ctx!.sources.filter(source => !source.loop)).toHaveLength(3)
  expect(ctx!.oscillators.every(source => source.stop.mock.calls.length === 1)).toBe(true)
  const first = ctx!.oscillators[0]!
  first.onended?.()
  expect(first.disconnect).toHaveBeenCalledOnce()
  audio.silence()
  audio.update(frame)
  expect(ctx!.oscillators).toHaveLength(3)
  audio.silence(true)
  audio.update(frame)
  expect(ctx!.oscillators).toHaveLength(4)
})

it('真空中的箭载点火仍有结构传导冲击，普通箭型的加发不触发分环爆燃', () => {
  vi.stubGlobal('AudioContext', MockAudioContext)
  const audio = createRocketAudio()
  audio.unlock()
  const [ctx] = MockAudioContext.instances
  const onboard: RocketAudioFrame = {
    ...frame, vehicle: 'FALCON9', totalEngines: 9, ambientPressurePa: 0,
    listener: { ...frame.listener, cameraMode: 'ONBOARD' },
  }
  audio.update(onboard)
  expect(ctx!.oscillators).toHaveLength(1)
  audio.update({ ...onboard, enginesFiring: 9 })
  expect(ctx!.oscillators).toHaveLength(1)
})

it('静音、音量与暂停采用平滑增益，销毁停止音源并关闭上下文', () => {
  vi.stubGlobal('AudioContext', MockAudioContext)
  const audio = createRocketAudio()
  audio.setVolume(0.4)
  audio.unlock()
  const [ctx] = MockAudioContext.instances
  const volume = ctx!.gains.find(gain => gain.value === 0.4)!
  expect(volume).toBeDefined()
  audio.update(frame)
  audio.setMuted(true)
  expect(volume.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, expect.any(Number))
  audio.setVolume(2)
  expect(volume.setTargetAtTime).toHaveBeenLastCalledWith(0, 10, expect.any(Number))
  audio.setMuted(false)
  expect(volume.setTargetAtTime).toHaveBeenLastCalledWith(1, 10, expect.any(Number))
  audio.silence()
  expect(ctx!.gains.some(gain => gain !== volume && gain.setTargetAtTime.mock.calls.some(
    ([value, time, constant]) => value === 0 && time === 10 && constant > 0 && constant <= 0.02,
  ))).toBe(true)
  audio.dispose()
  audio.dispose()
  audio.unlock()
  expect(ctx!.close).toHaveBeenCalledOnce()
  expect(ctx!.sources.every(source => source.stop.mock.calls.length > 0)).toBe(true)
  expect(ctx!.nodes.every(node => node.disconnect.mock.calls.length > 0)).toBe(true)
  expect(MockAudioContext.instances).toHaveLength(1)
})
