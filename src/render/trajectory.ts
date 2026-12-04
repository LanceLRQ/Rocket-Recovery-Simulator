/**
 * 历史轨迹拖尾 + 预测轨迹虚线 + 目标点标记。
 *
 * docs/04 第 6.4 节：
 *   - 历史轨迹：BufferGeometry 动态追加顶点，按阶段着色
 *   - 预测轨迹：虚线显示（数据来自 guidance/predictor.ts，但渲染层不依赖 guidance
 *     模块——见 docs/04 第 8 节依赖矩阵。predictor 的输出改由外部通过
 *     setPredictedPath() 注入，而不是本模块自己调用制导层）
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

/**
 * 容量预算：MAX_TRAIL_POINTS × MIN_RECORD_DISTANCE 必须覆盖最长的实际航迹。
 * ASDS 任务下游距离可达 ~650 km（docs/02 第 1 节），加上上升 + 返场的绕行，
 * 取 40,000 点 × 20 m ≈ 800 km 留有余量。
 */
export const MAX_TRAIL_POINTS = 40_000
/** 两个记录点之间的最小间距 (m)，避免高频调用把缓冲区迅速打满。 */
const MIN_RECORD_DISTANCE = 20

/**
 * Line2（LineSegmentsGeometry）没有 drawRange 增量更新这条路——`setPositions`/
 * `setColors` 每次都整段重建 InstancedInterleavedBuffer，并且内部还会顺带
 * `computeBoundingBox` / `computeBoundingSphere`，代价与传入点数成正比。
 * 如果拿全部历史点重建一次，就是 40,000 点的历史轨迹每记录一个新点都要
 * 整段重扫——正是 LineBasicMaterial 版本靠不调用 computeBoundingSphere
 * 省下来的那份帧预算，只是换了个入口白扔掉。
 *
 * 因此把历史轨迹切成定长分段：每段最多 HISTORY_CHUNK_POINTS 个点，只有
 * "当前打开"的最后一段会在每次 recordSample 时重建，重建代价被限制在
 * 分段大小以内，与已经飞了多远无关。相邻分段共享一个端点，保证视觉上
 * 不断线。已经封顶的分段冻结不动、Line2 对象引用不再变化，代价是总
 * drawcall 数随点数线性增长（40,000 点上限对应约 80 次绘制），可接受。
 */
export const HISTORY_CHUNK_POINTS = 500

export const HISTORY_CHUNK_GROUP_NAME = 'trajectory-history-chunks'
export const GROUND_PROJECTION_NAME = 'trajectory-ground-projection'

export class TrajectoryTrail {
  readonly object = new THREE.Group()

  /** 历史轨迹的原始数据源：Line2 分段与地面投影都从这里切片，不重复存一份。 */
  private readonly historyPositions = new Float32Array(MAX_TRAIL_POINTS * 3)
  private readonly historyColors = new Float32Array(MAX_TRAIL_POINTS * 3)
  private pointCount = 0
  private lastRecorded: THREE.Vector3 | null = null
  /** 缓冲区打满只警告一次，否则每帧一条会把控制台刷成噪声。reset 时清零。 */
  private overflowWarned = false

  /** 所有 Line2 分段共用同一份材质：线宽/颜色模式统一，resolution 也只需设一处。 */
  private readonly historyMaterial: LineMaterial
  private readonly historyChunkGroup = new THREE.Group()
  /** 当前打开（仍会被重建）的分段起点，是 historyPositions 里的点索引。 */
  private openChunkStart = 0
  private openChunkLine: Line2 | null = null
  /** 记录 openChunkLine 是用哪个 openChunkStart 建的，用来判断"是否还是同一段"。 */
  private openChunkLineStart: number | null = null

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

    this.groundGeometry.setAttribute('position', new THREE.BufferAttribute(this.groundPositions, 3))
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

  setTargetSurfaceY(y: number, showMarker = true): void {
    this.targetMarker.visible = showMarker
    this.targetMarker.position.y = y
    this.missCircle.position.y = y + 0.05
  }

  /** 每个渲染帧调用；内部按最小间距节流，不会让缓冲区无限增长。 */
  recordSample(enuPosition: THREE.Vector3, phase: Phase): void {
    if (this.lastRecorded && this.lastRecorded.distanceTo(enuPosition) < MIN_RECORD_DISTANCE) return
    if (this.pointCount >= MAX_TRAIL_POINTS) {
      // 静默截断会让"航迹后半段没画出来"看起来像渲染 bug 或飞行提前结束。
      // 容量预算按 800 km 留了余量，真触顶说明航程超出了设计假设，值得知道。
      if (!this.overflowWarned) {
        this.overflowWarned = true
        console.warn(
          `[trajectory] 历史航迹已达 ${MAX_TRAIL_POINTS} 点上限` +
            `（约 ${(MAX_TRAIL_POINTS * MIN_RECORD_DISTANCE) / 1000} km），后续采样不再记录`,
        )
      }
      return
    }

    const i = this.pointCount * 3
    this.historyPositions[i] = enuPosition.x
    this.historyPositions[i + 1] = enuPosition.y
    this.historyPositions[i + 2] = enuPosition.z

    const color = trajectoryColorForPhase(phase)
    this.historyColors[i] = color.r
    this.historyColors[i + 1] = color.g
    this.historyColors[i + 2] = color.b

    this.pointCount++
    this.lastRecorded = (this.lastRecorded ?? new THREE.Vector3()).copy(enuPosition)

    this.appendGroundProjectionPoint(enuPosition)
    this.appendToActiveChunk()
  }

  /** 视口分辨率变化（含首次布局）时调用，否则 Line2 的像素线宽会算错。 */
  setResolution(width: number, height: number): void {
    this.historyMaterial.resolution.set(width, height)
  }

  /** 把新点纳入"当前打开"的分段；分段装满就封顶冻结，另开一段共享交界点。 */
  private appendToActiveChunk(): void {
    const localCount = this.pointCount - this.openChunkStart
    if (localCount > HISTORY_CHUNK_POINTS) {
      // 当前段已经装满：新段从上一个点开始，两段共享该点保证不断线；
      // 旧段的 Line2 对象从此不再被这里的重建逻辑触碰。
      this.openChunkStart = this.pointCount - 2
    }
    this.rebuildOpenChunkGeometry()
  }

  private rebuildOpenChunkGeometry(): void {
    const start = this.openChunkStart
    const count = this.pointCount - start
    if (count < 2) return // Line2 至少需要两个点才能连成一条线段

    const positions = this.historyPositions.slice(start * 3, this.pointCount * 3)
    const colors = this.historyColors.slice(start * 3, this.pointCount * 3)

    const geometry = new LineGeometry()
    geometry.setPositions(positions)
    geometry.setColors(colors)

    const line = new Line2(geometry, this.historyMaterial)
    line.frustumCulled = false
    line.computeLineDistances()

    // 只替换仍属于"同一个打开段"的旧 Line2；一旦 start 变了（开了新段），
    // 旧的 Line2 就此冻结留在场景里，不进入这里的移除/dispose 分支。
    if (this.openChunkLine && this.openChunkLineStart === start) {
      this.historyChunkGroup.remove(this.openChunkLine)
      this.openChunkLine.geometry.dispose()
    }
    this.historyChunkGroup.add(line)
    this.openChunkLine = line
    this.openChunkLineStart = start
  }

  /** 历史轨迹垂直投影到地面：x/z 与轨迹点相同，y 换成该处地面高度。 */
  private appendGroundProjectionPoint(enuPosition: THREE.Vector3): void {
    const i = (this.pointCount - 1) * 3
    // enuPosition 是场景 Three 坐标（threeX=east, threeZ=-north），水平距离
    // 不受这个符号翻转影响：sqrt(east² + north²) = sqrt(threeX² + threeZ²)。
    const horizontalDistanceM = Math.sqrt(enuPosition.x * enuPosition.x + enuPosition.z * enuPosition.z)
    this.groundPositions[i] = enuPosition.x
    const surfaceY = this.surfaceHeightAt?.(enuPosition.x, enuPosition.z)
    this.groundPositions[i + 1] = surfaceY !== undefined && Number.isFinite(surfaceY)
      ? surfaceY : groundEnuZ(horizontalDistanceM, 0, 0)
    this.groundPositions[i + 2] = enuPosition.z

    const posAttr = this.groundGeometry.getAttribute('position') as THREE.BufferAttribute
    posAttr.needsUpdate = true
    this.groundGeometry.setDrawRange(0, this.pointCount)
    this.groundLine.visible = true
  }

  /** 预测轨迹：外部（guidance/predictor.ts 的调用方）注入 ENU 位置点序列。 */
  setPredictedPath(pointsEnu: readonly THREE.Vector3[]): void {
    if (pointsEnu.length < 2) {
      this.predictedLine.visible = false
      return
    }
    this.predictedGeometry.setFromPoints([...pointsEnu])
    this.predictedLine.computeLineDistances()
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
    this.pointCount = 0
    this.lastRecorded = null
    this.overflowWarned = false

    // 历史轨迹的每一段 Line2 几何体都是独立分配的，reset 必须清空并释放，
    // 不能像预分配缓冲区那样只归零计数——否则每次重跑都会泄漏一批分段。
    for (const chunk of [...this.historyChunkGroup.children]) {
      this.historyChunkGroup.remove(chunk)
      if (chunk instanceof Line2) chunk.geometry.dispose()
    }
    this.openChunkStart = 0
    this.openChunkLine = null
    this.openChunkLineStart = null

    this.groundGeometry.setDrawRange(0, 0)
    this.groundLine.visible = false

    this.predictedLine.visible = false
    this.missCircle.visible = false
  }

  dispose(): void {
    for (const chunk of this.historyChunkGroup.children) {
      if (chunk instanceof Line2) chunk.geometry.dispose()
    }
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
