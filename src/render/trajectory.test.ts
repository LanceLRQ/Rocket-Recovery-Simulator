// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as THREE from 'three'
import { Line2 } from 'three/examples/jsm/lines/Line2.js'
import { PHASES } from '@/types'
import type { DerivedState, Phase, VehicleState } from '@/types'
import { V, Q } from '@/core/math'
import { createActuatorState } from '@/vehicle/actuators'
import { missionConfig } from '@/vehicle/missions'
import { FloatingOrigin } from './floatingOrigin'
import { createRenderer } from './index'
import * as sceneModule from './scene'
import { ShadowRig } from './shadowRig'
import { SUN_DIRECTION } from './sky'
import { loadVehicleFactory } from './vehicleLoader'
import { groundEnuZ } from './world'
import {
  GROUND_PROJECTION_NAME,
  HISTORY_CHUNK_GROUP_NAME,
  HISTORY_CHUNK_POINTS,
  MAX_TRAIL_POINTS,
  TrajectoryTrail,
  trajectoryColorBucket,
  trajectoryColorForPhase,
} from './trajectory'

/** 从 trail.object 里取出承载历史分段的 Group，测试只读它的 children，不改内部实现。 */
function getChunkGroup(trail: TrajectoryTrail): THREE.Group {
  const group = trail.object.getObjectByName(HISTORY_CHUNK_GROUP_NAME)
  if (!(group instanceof THREE.Group)) throw new Error('未找到历史分段 Group')
  return group
}

function getGroundLine(trail: TrajectoryTrail): THREE.Line {
  const line = trail.object.getObjectByName(GROUND_PROJECTION_NAME)
  if (!(line instanceof THREE.Line)) throw new Error('未找到地面投影线')
  return line
}

function getPredictedLine(trail: THREE.Group): THREE.Line {
  return trail.children.find(
    child => child instanceof THREE.Line && child.material instanceof THREE.LineDashedMaterial,
  ) as THREE.Line
}

describe('trajectoryColorBucket', () => {
  it('覆盖 PHASES 中的全部阶段，不遗漏', () => {
    for (const phase of PHASES) {
      expect(() => trajectoryColorBucket(phase)).not.toThrow()
    }
  })

  it('上升相关阶段归为 ascent', () => {
    const ascentPhases: Phase[] = ['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO']
    for (const phase of ascentPhases) {
      expect(trajectoryColorBucket(phase)).toBe('ascent')
    }
  })

  it('滑行/返场相关阶段归为 coast', () => {
    const coastPhases: Phase[] = ['SEPARATION', 'FLIP', 'BOOSTBACK', 'COAST']
    for (const phase of coastPhases) {
      expect(trajectoryColorBucket(phase)).toBe('coast')
    }
  })

  it('再入相关阶段归为 reentry', () => {
    expect(trajectoryColorBucket('ENTRY_BURN')).toBe('reentry')
    expect(trajectoryColorBucket('AERO_DESCENT')).toBe('reentry')
  })

  it('着陆相关阶段归为 landing', () => {
    const landingPhases: Phase[] = ['LANDING_BURN', 'LEG_DEPLOY', 'TOUCHDOWN']
    for (const phase of landingPhases) {
      expect(trajectoryColorBucket(phase)).toBe('landing')
    }
  })

  it('FAILED 独立分组，不与四个标称分组混淆', () => {
    const bucket = trajectoryColorBucket('FAILED')
    expect(bucket).toBe('failed')
    expect(bucket).not.toBe('ascent')
    expect(bucket).not.toBe('coast')
    expect(bucket).not.toBe('reentry')
    expect(bucket).not.toBe('landing')
  })
})

describe('TrajectoryTrail：缓冲区上限', () => {
  it.each([
    ['低速着陆', 20, 1],
    ['高速爬升', 120, 0.1],
    ['高超声速再入', 400, 0.05],
  ] as const)('%s 在最小间距前跳过采样，到达阈值后记录', (_phase, spacing, dt) => {
    const trail = new TrajectoryTrail()
    onTestFinished(() => trail.dispose())
    const ground = getGroundLine(trail)
    trail.recordSample(new THREE.Vector3(0, 1000, 0), 'AERO_DESCENT', 0)
    trail.recordSample(new THREE.Vector3(spacing - 1, 1000, 0), 'AERO_DESCENT', dt * (spacing - 1) / spacing)
    expect(ground.geometry.drawRange.count).toBe(1)
    trail.recordSample(new THREE.Vector3(spacing, 1000, 0), 'AERO_DESCENT', dt)
    expect(ground.geometry.drawRange.count).toBe(2)
  })

  it('连续采样 5,000 km 再入轨迹仍能保留末端及其地面投影', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trail = new TrajectoryTrail()
    onTestFinished(() => trail.dispose())
    const point = new THREE.Vector3(0, 100_000, 0)
    for (let distance = 0; distance <= 5_000_000; distance += 100) {
      point.x = distance
      trail.recordSample(point, 'HYPERSONIC_ENTRY', distance / 7800)
    }
    const geometry = getGroundLine(trail).geometry
    expect(geometry.drawRange.count).toBe(12_501)
    expect(geometry.getAttribute('position').getX(12_500)).toBe(5_000_000)
    expect(warn).not.toHaveBeenCalled()
  })

  it('跨分段截断历史轨迹与影线，后续从保留的末点接续', () => {
    const trail = new TrajectoryTrail()
    const group = getChunkGroup(trail)
    const ground = getGroundLine(trail)
    const t = HISTORY_CHUNK_POINTS
    for (let i = 0; i < 2 * t + 1; i++) {
      trail.recordSample(new THREE.Vector3(i * 25, 100, 0), 'COAST', i)
    }
    expect(group.children).toHaveLength(3)
    const first = group.children[0]
    trail.truncateAfter(t + 0.5)
    expect(group.children).toHaveLength(2)
    expect(group.children[0]).toBe(first)
    const tail = (group.children[1] as Line2).geometry
    expect(tail.instanceCount).toBe(1)
    expect(ground.geometry.drawRange.count).toBe(t + 1)
    trail.recordSample(new THREE.Vector3(t * 25 + 50, 120, 40), 'ENTRY_BURN', t + 1)
    expect(tail.instanceCount).toBe(2)
    expect(tail.getAttribute('instanceStart').getX(1)).toBe(t * 25)
    expect(tail.getAttribute('instanceEnd').getZ(1)).toBe(40)
    expect(ground.geometry.drawRange.count).toBe(t + 2)
    trail.truncateAfter(-1)
    expect(group.children).toHaveLength(0)
    expect(ground.geometry.drawRange.count).toBe(0)
    expect(ground.visible).toBe(false)
    trail.dispose()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** 沿 +X 方向每次前进 MIN_RECORD_DISTANCE 以上，保证每次采样都被真的记录下来。 */
  function feed(trail: TrajectoryTrail, count: number): void {
    for (let i = 0; i < count; i++) {
      trail.recordSample(new THREE.Vector3(i * 25, 0, 0), 'GRAVITY_TURN')
    }
  }

  it('打满缓冲区后警告一次，不再静默丢点', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trail = new TrajectoryTrail()

    feed(trail, MAX_TRAIL_POINTS)
    expect(warn).not.toHaveBeenCalled() // 恰好填满还没溢出

    feed(trail, 1)
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toContain('上限')
  })

  it('溢出后持续采样只警告一次，不把控制台刷成噪声', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trail = new TrajectoryTrail()

    feed(trail, MAX_TRAIL_POINTS + 50)

    expect(warn).toHaveBeenCalledOnce()
  })

  it('reset 后重新计数，也重新允许警告——重跑是一段新航迹', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trail = new TrajectoryTrail()

    feed(trail, MAX_TRAIL_POINTS + 1)
    trail.reset()
    feed(trail, MAX_TRAIL_POINTS + 1)

    expect(warn).toHaveBeenCalledTimes(2)
  })
})

describe('trajectoryColorForPhase', () => {
  it('同一分组内所有阶段返回相同颜色', () => {
    const a = trajectoryColorForPhase('LIFTOFF')
    const b = trajectoryColorForPhase('GRAVITY_TURN')
    expect(a.getHex()).toBe(b.getHex())
  })

  it('不同分组返回不同颜色', () => {
    const ascent = trajectoryColorForPhase('LIFTOFF')
    const coast = trajectoryColorForPhase('COAST')
    const reentry = trajectoryColorForPhase('ENTRY_BURN')
    const landing = trajectoryColorForPhase('TOUCHDOWN')
    const colors = new Set([ascent.getHex(), coast.getHex(), reentry.getHex(), landing.getHex()])
    expect(colors.size).toBe(4)
  })
})

describe('TrajectoryTrail：setResolution', () => {
  it('把宽高写进历史轨迹 Line2 共用的 material.resolution', () => {
    const trail = new TrajectoryTrail()
    trail.recordSample(new THREE.Vector3(0, 0, 0), 'GRAVITY_TURN')
    trail.recordSample(new THREE.Vector3(25, 0, 0), 'GRAVITY_TURN')
    trail.setResolution(1920, 1080)

    const chunk = getChunkGroup(trail).children[0]
    expect(chunk).toBeInstanceOf(Line2)
    const line = chunk as Line2
    expect(line.material.resolution.x).toBe(1920)
    expect(line.material.resolution.y).toBe(1080)
  })

  it('先 setResolution 后再产生分段，新分段仍共用同一份已设置好的 resolution', () => {
    const trail = new TrajectoryTrail()
    trail.setResolution(800, 600)
    trail.recordSample(new THREE.Vector3(0, 0, 0), 'GRAVITY_TURN')
    trail.recordSample(new THREE.Vector3(25, 0, 0), 'GRAVITY_TURN')

    const line = getChunkGroup(trail).children[0] as Line2
    expect(line.material.resolution.x).toBe(800)
    expect(line.material.resolution.y).toBe(600)
  })
})

describe('TrajectoryTrail：历史轨迹分段（避免每帧全量重建几何体）', () => {
  /** 沿 +X 方向前进，保证每次采样都被真的记录下来。 */
  function feed(trail: TrajectoryTrail, count: number, startIndex = 0): void {
    for (let i = 0; i < count; i++) {
      const idx = startIndex + i
      trail.recordSample(new THREE.Vector3(idx * 25, 0, 0), 'GRAVITY_TURN')
    }
  }

  it('单个分段内点数不超过 HISTORY_CHUNK_POINTS，超出后另开一段', () => {
    const trail = new TrajectoryTrail()
    feed(trail, HISTORY_CHUNK_POINTS + 10)

    const children = getChunkGroup(trail).children
    expect(children.length).toBeGreaterThanOrEqual(2)
  })

  it('打开的分段复用几何体，只更新新线段的端点和颜色', () => {
    const trail = new TrajectoryTrail()
    feed(trail, 2)
    const group = getChunkGroup(trail)
    const line = group.children[0] as Line2
    const geometry = line.geometry
    const position = geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute
    const color = geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute
    position.data.clearUpdateRanges()
    color.data.clearUpdateRanges()

    feed(trail, 1, 2)

    expect(group.children[0]).toBe(line)
    expect(line.geometry).toBe(geometry)
    expect(geometry.instanceCount).toBe(2)
    expect(position.count).toBe(HISTORY_CHUNK_POINTS - 1)
    expect(position.getX(1)).toBe(25)
    expect(geometry.attributes.instanceEnd.getX(1)).toBe(50)
    for (const attr of [position, color]) {
      expect(attr.data.usage).toBe(THREE.DynamicDrawUsage)
      expect(attr.data.updateRanges).toEqual([{ start: 6, count: 6 }])
    }
    trail.dispose()
  })

  it('分段封顶后不再被重建：已封顶段的 Line2 对象引用在后续采样中保持不变', () => {
    const trail = new TrajectoryTrail()
    // 喂够一个分段的点数，让第一段封顶、第二段开始生成。
    feed(trail, HISTORY_CHUNK_POINTS + 5)
    const chunkGroup = getChunkGroup(trail)
    expect(chunkGroup.children.length).toBeGreaterThanOrEqual(2)
    const closedChunk = chunkGroup.children[0]

    // 继续喂点，只应该影响"当前打开"的最后一段。
    feed(trail, 20, HISTORY_CHUNK_POINTS + 5)

    expect(getChunkGroup(trail).children[0]).toBe(closedChunk)
  })

  it('分段之间共享首尾一个点，保证视觉上不断线', () => {
    const trail = new TrajectoryTrail()
    feed(trail, HISTORY_CHUNK_POINTS + 5)

    const [first, second] = getChunkGroup(trail).children as Line2[]
    const firstPositions = first.geometry.attributes.instanceEnd.array as Float32Array
    const secondPositions = second.geometry.attributes.instanceStart.array as Float32Array
    // instanceEnd 最后一个分量三元组 = 第一段的末点；instanceStart 第一个三元组 = 第二段的首点。
    const lastOfFirst = [
      firstPositions[firstPositions.length - 3],
      firstPositions[firstPositions.length - 2],
      firstPositions[firstPositions.length - 1],
    ]
    const firstOfSecond = [secondPositions[0], secondPositions[1], secondPositions[2]]
    expect(firstOfSecond).toEqual(lastOfFirst)
  })

  it('顶点着色仍按阶段分档：切换阶段后新增分段的颜色随之变化', () => {
    const trail = new TrajectoryTrail()
    trail.recordSample(new THREE.Vector3(0, 0, 0), 'GRAVITY_TURN')
    trail.recordSample(new THREE.Vector3(25, 0, 0), 'TOUCHDOWN')

    const line = getChunkGroup(trail).children[0] as Line2
    const colorAttr = line.geometry.attributes.instanceColorStart as THREE.InterleavedBufferAttribute
    const colors = colorAttr.data.array as Float32Array
    const ascentColor = trajectoryColorForPhase('GRAVITY_TURN')
    const landingColor = trajectoryColorForPhase('TOUCHDOWN')
    // 每个 InstancedInterleavedBuffer 项是 [r1,g1,b1, r2,g2,b2]：起点色 + 终点色。
    expect(colors[0]).toBeCloseTo(ascentColor.r)
    expect(colors[1]).toBeCloseTo(ascentColor.g)
    expect(colors[2]).toBeCloseTo(ascentColor.b)
    expect(colors[3]).toBeCloseTo(landingColor.r)
    expect(colors[4]).toBeCloseTo(landingColor.g)
    expect(colors[5]).toBeCloseTo(landingColor.b)
  })

  it('预热首段可跨 reset 复用，后续分段独立释放', () => {
    const trail = new TrajectoryTrail()
    const warm = trail.createWarmupLine().geometry
    const releaseWarm = vi.spyOn(warm, 'dispose')
    feed(trail, HISTORY_CHUNK_POINTS + 5)
    const [first, second] = getChunkGroup(trail).children as Line2[]
    expect(first.geometry).toBe(warm)
    const releaseSecond = vi.spyOn(second.geometry, 'dispose')
    trail.reset()
    expect(getChunkGroup(trail).children).toHaveLength(0)
    expect(warm.instanceCount).toBe(0)
    expect(releaseSecond).toHaveBeenCalledOnce()
    expect(releaseWarm).not.toHaveBeenCalled()
    const prewarmed = trail.createWarmupLine().geometry
    expect(prewarmed.getAttribute('instanceStart').getZ(0)).toBe(-2)
    expect(prewarmed.getAttribute('instanceEnd').getZ(0)).toBe(-2)
    feed(trail, 3)
    expect((getChunkGroup(trail).children[0] as Line2).geometry).toBe(warm)
    expect(warm.instanceCount).toBe(2)
    trail.dispose()
    expect(releaseWarm).toHaveBeenCalledOnce()
  })
})

it('5000 km 外的历史与预测端点在浮动原点偏移后保留厘米级精度', () => {
  const scene = new THREE.Scene()
  const trail = new TrajectoryTrail()
  onTestFinished(() => trail.dispose())
  scene.add(trail.object)
  const origin = new FloatingOrigin(scene)
  const camera = new THREE.PerspectiveCamera()
  const start = new THREE.Vector3(5_000_000.125, -1_800_000.02, 511_000.007)
  const end = start.clone().add(new THREE.Vector3(-25.01, 0.04, -0.02))
  camera.position.copy(start).add(new THREE.Vector3(0, 50, 40))
  const eye = camera.position.clone()
  trail.recordSample(start, 'HYPERSONIC_ENTRY', 0)
  trail.recordSample(end, 'HYPERSONIC_ENTRY', 1)
  trail.setPredictedPath([start, end])
  const history = getChunkGroup(trail).children[0] as Line2
  const predicted = getPredictedLine(trail.object)
  origin.render(camera, true, () => {
    for (const [line, attribute, index] of [[history, 'instanceEnd', 0], [predicted, 'position', 1]] as const) {
      expect(line.frustumCulled).toBe(false)
      const gpuMatrix = new THREE.Matrix4().fromArray(line.matrixWorld.elements.map(Math.fround))
      const vertex = new THREE.Vector3().fromBufferAttribute(line.geometry.getAttribute(attribute), index)
      expect(vertex.applyMatrix4(gpuMatrix).distanceTo(end.clone().sub(eye))).toBeLessThan(0.01)
    }
  })
})

it('长征十号乙切换到 TOWER 后仍由轨道开关控制历史线、预测线和影线', async () => {
  const scene = new THREE.Scene()
  const sun = new THREE.DirectionalLight()
  scene.add(sun, sun.target)
  const sceneContext = vi.spyOn(sceneModule, 'createSceneContext').mockReturnValue({
    scene, sun,
    shadowRig: new ShadowRig(sun, SUN_DIRECTION),
    renderer: { domElement: document.createElement('canvas'), shadowMap: {}, getContext: () => ({ isContextLost: () => true }) },
    resize() {}, dispose() {},
  } as unknown as ReturnType<typeof sceneModule.createSceneContext>)
  onTestFinished(() => sceneContext.mockRestore())
  const config = missionConfig('CZ10B_NET_CATCH')
  await Promise.all([loadVehicleFactory('FALCON9'), loadVehicleFactory('CZ10B')])
  const viewport = document.createElement('div')
  Object.defineProperties(viewport, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
  const renderer = createRenderer(viewport, missionConfig('F9_RTLS'))
  onTestFinished(() => renderer.dispose())
  const state: VehicleState = { t: 1, r: V.zero(), v: V.zero(), q: Q.identity(), w: V.zero(), mProp: 0, mRcs: 0, phase: 'LANDING_BURN' }
  const derived: DerivedState = {
    altitude: 125, terminalHeight: 100, downrange: 0, speed: 20, groundSpeed: 20,
    verticalSpeed: -20, mach: 0.06, dynamicPressure: 240, axialAccel: 0, aoa: 0,
    mass: 50_000, airDensity: 1.2, pitch: Math.PI / 2, yaw: 0, roll: 0,
    enuPosition: V.create(0, 0, 100), enuVelocity: V.create(0, 0, -20), comOffset: 15, inertia: V.create(1, 1, 1),
  }
  const actuator = createActuatorState()
  const chunks = scene.getObjectByName(HISTORY_CHUNK_GROUP_NAME)!
  const trail = chunks.parent as THREE.Group
  renderer.render(state, derived, actuator, undefined, null, 0)
  renderer.setPredictedPath([derived.enuPosition, V.create(0, 0, 50)])
  renderer.applyConfig(config)
  expect(getPredictedLine(trail).visible).toBe(false)
  expect(trail.getObjectByName(GROUND_PROJECTION_NAME)?.visible).toBe(false)
  renderer.setCameraMode('TOWER')
  renderer.render(state, derived, actuator, undefined, null, 0)
  renderer.render({ ...state, t: 1.9 }, { ...derived, enuPosition: V.create(0, 0, 81) }, actuator, undefined, null, 0)
  expect(chunks.children).toHaveLength(0)
  renderer.setPredictedPath([derived.enuPosition, V.create(0, 0, 50)])
  for (const visible of [true, false, true]) {
    renderer.setTrajectoryVisible(visible)
    renderer.render({ ...state, t: 2 }, { ...derived, enuPosition: V.create(0, 0, 75) }, actuator, undefined, null, 0)
    expect(chunks.children).toHaveLength(1)
    expect((chunks.children[0] as Line2).material.resolution.toArray()).toEqual([800, 600])
    expect(trail.visible).toBe(visible)
    expect(trail.getObjectByName(GROUND_PROJECTION_NAME)?.visible).toBe(true)
    expect(getPredictedLine(trail).visible).toBe(true)
  }
})

it('预测线在预热时已有缓冲，首次写入和重跑共用属性，长序列仍可扩容', () => {
  const trail = new TrajectoryTrail()
  const predicted = getPredictedLine(trail.object)
  const position = predicted.geometry.getAttribute('position')
  const distance = predicted.geometry.getAttribute('lineDistance')
  expect(predicted.visible).toBe(false)
  expect(predicted.geometry.drawRange.count).toBe(0)
  const points = Array.from({ length: 129 }, (_, i) => new THREE.Vector3(i, 0, 0))
  trail.setPredictedPath(points.slice(0, 100))
  expect(predicted.geometry.getAttribute('position')).toBe(position)
  expect(predicted.geometry.getAttribute('lineDistance')).toBe(distance)
  trail.reset()
  trail.setPredictedPath(points.slice(0, 2))
  expect(predicted.geometry.getAttribute('position')).toBe(position)
  expect(predicted.geometry.drawRange.count).toBe(2)
  trail.setPredictedPath(points)
  expect(predicted.geometry.drawRange.count).toBe(129)
  expect(predicted.geometry.getAttribute('lineDistance').getX(128)).toBe(128)
  trail.dispose()
})

describe('TrajectoryTrail：地面投影影线', () => {
  function readGroundPoint(trail: TrajectoryTrail, index: number): THREE.Vector3 {
    const line = getGroundLine(trail)
    const posAttr = line.geometry.getAttribute('position') as THREE.BufferAttribute
    return new THREE.Vector3().fromBufferAttribute(posAttr, index)
  }

  it('初始不可见、点数为零', () => {
    const trail = new TrajectoryTrail()
    const line = getGroundLine(trail)
    expect(line.visible).toBe(false)
    expect(line.geometry.drawRange.count).toBe(0)
  })

  it('顶点数与历史轨迹一致，且每个投影点的 y 等于 groundEnuZ(该点水平距离, 0, 0)', () => {
    const trail = new TrajectoryTrail()
    const samples: THREE.Vector3[] = [
      new THREE.Vector3(0, 100, 0),
      new THREE.Vector3(300, 5000, 400),
      new THREE.Vector3(1200, 20000, -800),
    ]
    for (const p of samples) trail.recordSample(p, 'AERO_DESCENT')

    const line = getGroundLine(trail)
    expect(line.visible).toBe(true)
    expect(line.geometry.drawRange.count).toBe(samples.length)

    samples.forEach((p, i) => {
      const horizontalDistanceM = Math.sqrt(p.x * p.x + p.z * p.z)
      const expectedY = groundEnuZ(horizontalDistanceM, 0, 0)
      const projected = readGroundPoint(trail, i)
      expect(projected.y).toBeCloseTo(expectedY, 6)
    })
  })

  it('投影点的 x/z 与对应轨迹点严格相同，投影只改高度', () => {
    const trail = new TrajectoryTrail()
    const p = new THREE.Vector3(543.21, 8765.4, -321.9)
    trail.recordSample(p, 'AERO_DESCENT')

    // Float32Array 精度：与 p 的分量做浮点近似比较，不要求逐位相等。
    const projected = readGroundPoint(trail, 0)
    expect(projected.x).toBeCloseTo(p.x, 3)
    expect(projected.z).toBeCloseTo(p.z, 3)
    expect(projected.y).not.toBeCloseTo(p.y, 3)
  })

  it('reset 后投影线不可见且点数归零', () => {
    const trail = new TrajectoryTrail()
    trail.recordSample(new THREE.Vector3(0, 100, 0), 'AERO_DESCENT')
    trail.recordSample(new THREE.Vector3(300, 5000, 400), 'AERO_DESCENT')
    trail.reset()

    const line = getGroundLine(trail)
    expect(line.visible).toBe(false)
    expect(line.geometry.drawRange.count).toBe(0)
  })

  it('只上传新增投影点，重置时丢弃尚未上传的范围', () => {
    const trail = new TrajectoryTrail()
    const position = getGroundLine(trail).geometry.getAttribute('position') as THREE.BufferAttribute
    trail.recordSample(new THREE.Vector3(0, 100, 0), 'LIFTOFF')
    position.clearUpdateRanges()
    trail.recordSample(new THREE.Vector3(0, 130, 0), 'LIFTOFF')
    expect(position.updateRanges).toEqual([{ start: 3, count: 3 }])
    trail.reset()
    expect(position.updateRanges).toEqual([])
    trail.recordSample(new THREE.Vector3(25, 50, 0), 'LIFTOFF')
    expect(position.updateRanges).toEqual([{ start: 0, count: 3 }])
    trail.dispose()
  })
})
