/**
 * 历史轨迹拖尾 + 预测轨迹虚线 + 目标点标记。
 *
 * docs/04 第 6.4 节：
 *   - 历史轨迹：BufferGeometry 动态追加顶点，按阶段着色
 *   - 预测轨迹：外部通过 setPredictedPath() 注入，在此绘制虚线
 *   - 目标点：着陆区标记 + 落点预报误差圈
 */

import * as THREE from 'three'
import { Line2 } from 'three/examples/jsm/lines/Line2.js'
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import type { Phase } from '@/types'
import { enuToThreeVector3 } from './adapters'
import { groundEnuZ } from './world'

// ============================================================
// 阶段着色（纯函数，可单元测试）
// ============================================================

export type TrajectoryColorBucket = 'ascent' | 'coast' | 'reentry' | 'landing' | 'failed'

/**
 * 飞行阶段 -> 轨迹着色分组。
 * docs/04 第 6.4 节要求四类：上升橙 / 滑行灰 / 再入红 / 着陆绿。
 * FAILED 额外映射为独立的失败色，不与四个标称分组混淆。
 */
export function trajectoryColorBucket(phase: Phase): TrajectoryColorBucket {
  switch (phase) {
    case 'PRELAUNCH':
    case 'LIFTOFF':
    case 'PITCH_KICK':
    case 'GRAVITY_TURN':
    case 'BECO':
    case 'MECO':
    case 'HOT_STAGING':
      return 'ascent'
    case 'SEPARATION':
    case 'FLIP':
    case 'BOOSTBACK':
    case 'COAST':
      return 'coast'
    case 'HYPERSONIC_ENTRY':
    case 'BELLY_FLOP':
    case 'ENTRY_BURN':
    case 'AERO_DESCENT':
      return 'reentry'
    case 'LANDING_FLIP':
    case 'LANDING_BURN':
    case 'LEG_DEPLOY':
    case 'TOUCHDOWN':
    case 'CATCH':
      return 'landing'
    case 'FAILED':
      return 'failed'
  }
}

const BUCKET_COLOR: Record<TrajectoryColorBucket, THREE.Color> = {
  ascent: new THREE.Color(0xff8a1e),
  coast: new THREE.Color(0x9aa0a8),
  reentry: new THREE.Color(0xe0392b),
  landing: new THREE.Color(0x35c46a),
  failed: new THREE.Color(0x8b0000),
}

export function trajectoryColorForPhase(phase: Phase): THREE.Color {
  return BUCKET_COLOR[trajectoryColorBucket(phase)]
}

// ============================================================
// 拖尾几何体
// ============================================================

/** 高速段按速度拉开采样间距，在固定容量内覆盖星舰再入航程。 */
export const MAX_TRAIL_POINTS = 40_000
/** 两个记录点之间的最小间距 (m)，避免高频调用把缓冲区迅速打满。 */
const MIN_RECORD_DISTANCE = 20
/** 超过 100 km 后，Float32 全局坐标已接近厘米级量化步长。 */
const HISTORY_LOCAL_ORIGIN_DISTANCE = 100_000

/** 每段预留固定容量，装满后冻结。相邻分段共享一个端点，保证轨迹连续。 */
export const HISTORY_CHUNK_POINTS = 500

export const HISTORY_CHUNK_GROUP_NAME = 'trajectory-history-chunks'
export const GROUND_PROJECTION_NAME = 'trajectory-ground-projection'

export class TrajectoryTrail {
  readonly object = new THREE.Group()

  private readonly samples: { t: number; position: THREE.Vector3; color: THREE.Color }[] = []
  /** 缓冲区打满只警告一次，否则每帧一条会把控制台刷成噪声。reset 时清零。 */
  private overflowWarned = false

  /** 所有 Line2 分段共用同一份材质：线宽/颜色模式统一，resolution 也只需设一处。 */
  private readonly historyMaterial: LineMaterial
  private readonly historyChunkGroup = new THREE.Group()
  private readonly firstChunkGeometry = this.createChunkGeometry()
  private readonly chunkPoint = new THREE.Vector3()
  private openChunkLine: Line2 | null = null

  /** 历史轨迹垂直投影到地面的淡色影线，帮助读出下游距离——与历史轨迹逐点同步。 */
  private readonly groundPositions = new Float32Array(MAX_TRAIL_POINTS * 3)
  private readonly groundGeometry = new THREE.BufferGeometry()
  private readonly groundMaterial: THREE.LineBasicMaterial
  private readonly groundLine: THREE.Line

  private readonly predictedGeometry = new THREE.BufferGeometry()
  private readonly predictedMaterial: THREE.LineDashedMaterial
  private readonly predictedLine: THREE.Line

  private readonly targetMarker: THREE.Group
  private readonly missCircle: THREE.Mesh

  constructor(private readonly surfaceHeightAt?: (x: number, z: number) => number) {
    // linewidth 单位是像素（worldUnits: false），配合 resolution uniform 才能在
    // 任意窗口尺寸下保持真实像素宽度——resolution 由外部通过 setResolution() 注入
    // （构造函数阶段还不知道 canvas 尺寸），这里先给个非零占位避免除零。
    this.historyMaterial = new LineMaterial({
      vertexColors: true,
      linewidth: 2.5,
      worldUnits: false,
      transparent: true,
      toneMapped: false,
    })
    this.historyMaterial.resolution.set(1, 1)
    this.historyChunkGroup.name = HISTORY_CHUNK_GROUP_NAME
    this.object.add(this.historyChunkGroup)

    const groundPosition = new THREE.BufferAttribute(this.groundPositions, 3).setUsage(THREE.DynamicDrawUsage)
    groundPosition.onUpload(() => groundPosition.clearUpdateRanges())
    this.groundGeometry.setAttribute('position', groundPosition)
    this.groundGeometry.setDrawRange(0, 0)
    this.groundMaterial = new THREE.LineBasicMaterial({
      color: 0x3a3a3a,
      transparent: true,
      opacity: 0.3,
      toneMapped: false,
    })
    this.groundLine = new THREE.Line(this.groundGeometry, this.groundMaterial)
    this.groundLine.frustumCulled = false
    this.groundLine.name = GROUND_PROJECTION_NAME
    this.groundLine.visible = false
    this.object.add(this.groundLine)

    this.predictedMaterial = new THREE.LineDashedMaterial({
      color: 0xffffff,
      dashSize: 20,
      gapSize: 12,
      transparent: true,
      opacity: 0.85,
      toneMapped: false,
    })
    this.reservePredictedPoints(128)
    this.predictedGeometry.setDrawRange(0, 0)
    this.predictedLine = new THREE.Line(this.predictedGeometry, this.predictedMaterial)
    this.predictedLine.frustumCulled = false
    this.predictedLine.visible = false
    this.object.add(this.predictedLine)

    this.targetMarker = buildTargetMarker()
    this.object.add(this.targetMarker)

    const missGeometry = new THREE.RingGeometry(1, 1.15, 48)
    const missMaterial = new THREE.MeshBasicMaterial({
      color: 0xffe066,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.8,
      toneMapped: false,
    })
    this.missCircle = new THREE.Mesh(missGeometry, missMaterial)
    this.missCircle.rotation.x = -Math.PI / 2
    this.missCircle.position.y = 0.05
    this.missCircle.visible = false
    this.object.add(this.missCircle)
  }

  setTargetSurfaceY(y: number, showMarker = true, x = 0, z = 0): void {
    this.targetMarker.visible = showMarker
    this.targetMarker.position.set(x, y, z)
    this.missCircle.position.set(x, y + 0.05, z)
  }

  setDimmed(dimmed: boolean): void {
    const opacity = dimmed ? 0.25 : 1
    this.historyMaterial.opacity = opacity
    this.groundMaterial.opacity = 0.3 * opacity
    this.predictedMaterial.opacity = 0.85 * opacity
  }

  /** 每个渲染帧调用；内部按最小间距节流，不会让缓冲区无限增长。 */
  recordSample(enuPosition: THREE.Vector3, phase: Phase, t = this.samples.at(-1)?.t ?? 0): void {
    const last = this.samples.at(-1)
    if (last) {
      const distance = last.position.distanceTo(enuPosition)
      const dt = t - last.t
      const minDistance = dt > 0 ? Math.max(MIN_RECORD_DISTANCE, Math.min(400, (distance / dt) * 0.1)) : MIN_RECORD_DISTANCE
      if (distance < minDistance) return
    }
    if (this.samples.length >= MAX_TRAIL_POINTS) {
      if (!this.overflowWarned) {
        this.overflowWarned = true
        console.warn(`[trajectory] 历史航迹已达 ${MAX_TRAIL_POINTS} 点上限，后续采样不再记录`)
      }
      return
    }

    const color = trajectoryColorForPhase(phase)
    if (last) this.appendToActiveChunk(last.position, enuPosition, last.color, color)
    this.samples.push({ t, position: enuPosition.clone(), color })
    this.appendGroundProjectionPoint(enuPosition)
  }

  truncateAfter(timeS: number): void {
    let count = this.samples.length
    while (count > 0 && this.samples[count - 1]!.t > timeS) count--
    if (count === 0) {
      this.reset()
      return
    }
    if (count === this.samples.length) return
    this.samples.length = count
    this.overflowWarned = false
    this.groundGeometry.setDrawRange(0, count)

    const segmentsPerChunk = HISTORY_CHUNK_POINTS - 1
    const keptChunks = Math.ceil((count - 1) / segmentsPerChunk)
    const group = this.historyChunkGroup
    while (group.children.length > keptChunks) {
      const chunk = group.children.at(-1) as Line2
      group.remove(chunk)
      if (chunk.geometry !== this.firstChunkGeometry) chunk.geometry.dispose()
      else chunk.geometry.instanceCount = 0
    }
    this.openChunkLine = (group.children.at(-1) as Line2 | undefined) ?? null
    if (this.openChunkLine) {
      const { geometry, position } = this.openChunkLine
      const start = (keptChunks - 1) * segmentsPerChunk
      geometry.instanceCount = count - 1 - start
      geometry.boundingBox!.makeEmpty()
      for (let i = start; i < count; i++) {
        geometry.boundingBox!.expandByPoint(this.chunkPoint.subVectors(this.samples[i]!.position, position))
      }
      geometry.boundingBox!.getBoundingSphere(geometry.boundingSphere!)
    }
  }

  /** 视口分辨率变化（含首次布局）时调用，否则 Line2 的像素线宽会算错。 */
  setResolution(width: number, height: number): void {
    this.historyMaterial.resolution.set(width, height)
  }

  /** 预热用的绘制对象与第一段航迹共享实际几何缓冲，材质和缓冲均归轨迹所有。 */
  createWarmupLine(): Line2 {
    const geometry = this.firstChunkGeometry
    if (geometry.instanceCount === 0) {
      // 切换任务后首段缓冲可能还保存着上一趟飞行的顶点，重新放到预热相机前方。
      const start = geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute
      start.setXYZ(0, -0.05, 0, -2)
      geometry.getAttribute('instanceEnd').setXYZ(0, 0.05, 0, -2)
      start.data.addUpdateRange(0, 6)
      start.data.needsUpdate = true
    }
    const line = new Line2(geometry, this.historyMaterial)
    line.frustumCulled = false
    return line
  }

  private createChunkGeometry(): LineGeometry {
    const geometry = new LineGeometry()
    for (const [startName, endName] of [['instanceStart', 'instanceEnd'], ['instanceColorStart', 'instanceColorEnd']] as const) {
      const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array((HISTORY_CHUNK_POINTS - 1) * 6), 6)
        .setUsage(THREE.DynamicDrawUsage)
      buffer.onUpload(() => buffer.clearUpdateRanges())
      geometry.setAttribute(startName, new THREE.InterleavedBufferAttribute(buffer, 3, 0))
      geometry.setAttribute(endName, new THREE.InterleavedBufferAttribute(buffer, 3, 3))
    }
    geometry.instanceCount = 0
    geometry.boundingBox = new THREE.Box3()
    geometry.boundingSphere = new THREE.Sphere()
    return geometry
  }

  private appendToActiveChunk(start: THREE.Vector3, end: THREE.Vector3, startColor: THREE.Color, endColor: THREE.Color): void {
    if (!this.openChunkLine || this.openChunkLine.geometry.instanceCount === HISTORY_CHUNK_POINTS - 1) {
      const geometry = this.openChunkLine ? this.createChunkGeometry() : this.firstChunkGeometry
      this.openChunkLine = new Line2(geometry, this.historyMaterial)
      if (start.lengthSq() > HISTORY_LOCAL_ORIGIN_DISTANCE ** 2) this.openChunkLine.position.copy(start)
      geometry.boundingBox!.makeEmpty().expandByPoint(this.chunkPoint.subVectors(start, this.openChunkLine.position))
      this.openChunkLine.frustumCulled = false
      this.historyChunkGroup.add(this.openChunkLine)
    }

    const { geometry, position } = this.openChunkLine
    const { instanceStart, instanceEnd, instanceColorStart, instanceColorEnd } = geometry.attributes
    const segment = geometry.instanceCount
    instanceStart.setXYZ(segment, start.x - position.x, start.y - position.y, start.z - position.z)
    const localEnd = this.chunkPoint.subVectors(end, position)
    instanceEnd.setXYZ(segment, localEnd.x, localEnd.y, localEnd.z)
    instanceColorStart.setXYZ(segment, startColor.r, startColor.g, startColor.b)
    instanceColorEnd.setXYZ(segment, endColor.r, endColor.g, endColor.b)
    const positions = (instanceStart as THREE.InterleavedBufferAttribute).data
    const colors = (instanceColorStart as THREE.InterleavedBufferAttribute).data
    positions.addUpdateRange(segment * 6, 6)
    colors.addUpdateRange(segment * 6, 6)
    positions.needsUpdate = true
    colors.needsUpdate = true
    geometry.instanceCount++
    // Three 仍用包围球中心对透明物体排序。增量扩盒，避免扫描整个分段。
    geometry.boundingBox!.expandByPoint(localEnd).getBoundingSphere(geometry.boundingSphere!)
  }

  /** 历史轨迹垂直投影到地面：x/z 与轨迹点相同，y 换成该处地面高度。 */
  private appendGroundProjectionPoint(enuPosition: THREE.Vector3): void {
    const i = (this.samples.length - 1) * 3
    // enuPosition 是场景 Three 坐标（threeX=east, threeZ=-north），水平距离
    // 不受这个符号翻转影响：sqrt(east² + north²) = sqrt(threeX² + threeZ²)。
    const horizontalDistanceM = Math.sqrt(enuPosition.x * enuPosition.x + enuPosition.z * enuPosition.z)
    this.groundPositions[i] = enuPosition.x
    const surfaceY = this.surfaceHeightAt?.(enuPosition.x, enuPosition.z)
    this.groundPositions[i + 1] = surfaceY !== undefined && Number.isFinite(surfaceY)
      ? surfaceY : groundEnuZ(horizontalDistanceM, 0, 0)
    this.groundPositions[i + 2] = enuPosition.z

    const posAttr = this.groundGeometry.getAttribute('position') as THREE.BufferAttribute
    posAttr.addUpdateRange(i, 3)
    posAttr.needsUpdate = true
    this.groundGeometry.setDrawRange(0, this.samples.length)
    this.groundLine.visible = true
  }

  private reservePredictedPoints(capacity: number): void {
    const positions = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3)
    const distances = new THREE.BufferAttribute(new Float32Array(capacity), 1)
    this.predictedGeometry.setAttribute('position', positions.setUsage(THREE.DynamicDrawUsage))
    this.predictedGeometry.setAttribute('lineDistance', distances.setUsage(THREE.DynamicDrawUsage))
  }

  /** 预测轨迹：外部注入 ENU 位置点序列。 */
  setPredictedPath(pointsEnu: readonly THREE.Vector3[]): void {
    const count = pointsEnu.length
    if (count < 2) {
      this.predictedLine.visible = false
      return
    }
    if (this.predictedGeometry.getAttribute('position').count < count) {
      this.predictedGeometry.dispose()
      this.reservePredictedPoints(count)
    }
    const posAttr = this.predictedGeometry.getAttribute('position') as THREE.BufferAttribute
    const distAttr = this.predictedGeometry.getAttribute('lineDistance') as THREE.BufferAttribute
    const posArr = posAttr.array as Float32Array
    const distArr = distAttr.array as Float32Array
    // 浮动原点通过物体变换移除大坐标，写入 GPU 的顶点只保留相对位移。
    const origin = this.predictedLine.position.copy(pointsEnu[0]!)
    let accum = 0
    for (let i = 0; i < count; i++) {
      const p = pointsEnu[i]!
      const j = i * 3
      posArr[j] = p.x - origin.x
      posArr[j + 1] = p.y - origin.y
      posArr[j + 2] = p.z - origin.z
      if (i > 0) {
        const prev = pointsEnu[i - 1]!
        accum += Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z)
      }
      distArr[i] = accum
    }
    posAttr.clearUpdateRanges()
    posAttr.addUpdateRange(0, count * 3)
    posAttr.needsUpdate = true
    distAttr.clearUpdateRanges()
    distAttr.addUpdateRange(0, count)
    distAttr.needsUpdate = true
    this.predictedGeometry.setDrawRange(0, count)
    this.predictedLine.visible = true
  }

  /** 落点预报误差圈半径 (m)；传 null 隐藏。 */
  setImpactError(radiusM: number | null): void {
    if (radiusM === null || !Number.isFinite(radiusM) || radiusM <= 0) {
      this.missCircle.visible = false
      return
    }
    this.missCircle.scale.setScalar(radiusM)
    this.missCircle.visible = true
  }

  /** 重跑仿真时清空拖尾，可复用的缓冲区/材质本身不重新分配。 */
  reset(): void {
    this.samples.length = 0
    this.overflowWarned = false

    // 保留预热过的首段，后续按需分配的段随本次飞行释放。
    for (const chunk of [...this.historyChunkGroup.children]) {
      this.historyChunkGroup.remove(chunk)
      if (chunk instanceof Line2 && chunk.geometry !== this.firstChunkGeometry) chunk.geometry.dispose()
    }
    this.firstChunkGeometry.instanceCount = 0
    for (const name of ['instanceStart', 'instanceColorStart']) {
      const attribute = this.firstChunkGeometry.getAttribute(name) as THREE.InterleavedBufferAttribute
      attribute.data.clearUpdateRanges()
    }
    this.openChunkLine = null

    const groundPosition = this.groundGeometry.getAttribute('position') as THREE.BufferAttribute
    groundPosition.clearUpdateRanges()
    this.groundGeometry.setDrawRange(0, 0)
    this.groundLine.visible = false

    this.predictedLine.visible = false
    this.missCircle.visible = false
  }

  dispose(): void {
    for (const chunk of this.historyChunkGroup.children) {
      if (chunk instanceof Line2 && chunk.geometry !== this.firstChunkGeometry) chunk.geometry.dispose()
    }
    this.firstChunkGeometry.dispose()
    this.historyMaterial.dispose()
    this.groundGeometry.dispose()
    this.groundMaterial.dispose()
    this.predictedGeometry.dispose()
    this.predictedMaterial.dispose()
    this.missCircle.geometry.dispose()
    ;(this.missCircle.material as THREE.Material).dispose()
    disposeGroup(this.targetMarker)
  }
}

function buildTargetMarker(): THREE.Group {
  const group = new THREE.Group()
  const padGeometry = new THREE.CircleGeometry(9, 40)
  const padMaterial = new THREE.MeshBasicMaterial({ color: 0xdddddd, transparent: true, opacity: 0.35 })
  const pad = new THREE.Mesh(padGeometry, padMaterial)
  pad.rotation.x = -Math.PI / 2
  pad.position.y = 0.02
  group.add(pad)

  const crossGeometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-9, 0.06, 0),
    new THREE.Vector3(9, 0.06, 0),
    new THREE.Vector3(0, 0.06, -9),
    new THREE.Vector3(0, 0.06, 9),
  ])
  const crossMaterial = new THREE.LineBasicMaterial({ color: 0xffffff })
  const crossA = new THREE.LineSegments(crossGeometry, crossMaterial)
  group.add(crossA)

  return group
}

function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
      obj.geometry.dispose()
      const material = obj.material
      if (Array.isArray(material)) material.forEach((m) => m.dispose())
      else material.dispose()
    }
  })
}

/** 供上层把 ENU Vec3 数组直接转换为预测轨迹点，避免各调用方重复写转换代码。 */
export function toThreePoints(pointsEnu: readonly { x: number; y: number; z: number }[]): THREE.Vector3[] {
  return pointsEnu.map((p) => enuToThreeVector3(p))
}
