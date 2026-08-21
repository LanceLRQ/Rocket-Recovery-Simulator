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
import type { Phase } from '@/types'
import { enuToThreeVector3 } from './adapters'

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
      return 'ascent'
    case 'SEPARATION':
    case 'FLIP':
    case 'BOOSTBACK':
    case 'COAST':
      return 'coast'
    case 'ENTRY_BURN':
    case 'AERO_DESCENT':
      return 'reentry'
    case 'LANDING_BURN':
    case 'LEG_DEPLOY':
    case 'TOUCHDOWN':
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

export class TrajectoryTrail {
  readonly object = new THREE.Group()

  private readonly historyGeometry = new THREE.BufferGeometry()
  private readonly historyPositions = new Float32Array(MAX_TRAIL_POINTS * 3)
  private readonly historyColors = new Float32Array(MAX_TRAIL_POINTS * 3)
  private readonly historyMaterial: THREE.LineBasicMaterial
  private readonly historyLine: THREE.Line
  private pointCount = 0
  private lastRecorded: THREE.Vector3 | null = null
  /** 缓冲区打满只警告一次，否则每帧一条会把控制台刷成噪声。reset 时清零。 */
  private overflowWarned = false

  private readonly predictedGeometry = new THREE.BufferGeometry()
  private readonly predictedMaterial: THREE.LineDashedMaterial
  private readonly predictedLine: THREE.Line

  private readonly targetMarker: THREE.Group
  private readonly missCircle: THREE.Mesh

  constructor() {
    this.historyGeometry.setAttribute('position', new THREE.BufferAttribute(this.historyPositions, 3))
    this.historyGeometry.setAttribute('color', new THREE.BufferAttribute(this.historyColors, 3))
    this.historyGeometry.setDrawRange(0, 0)
    this.historyMaterial = new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false })
    this.historyLine = new THREE.Line(this.historyGeometry, this.historyMaterial)
    this.historyLine.frustumCulled = false
    this.object.add(this.historyLine)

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

    const posAttr = this.historyGeometry.getAttribute('position') as THREE.BufferAttribute
    const colorAttr = this.historyGeometry.getAttribute('color') as THREE.BufferAttribute
    posAttr.needsUpdate = true
    colorAttr.needsUpdate = true
    this.historyGeometry.setDrawRange(0, this.pointCount)
    // 不算包围球：这条线 frustumCulled = false（见构造函数），包围球没有消费者。
    // 而 computeBoundingSphere 遍历的是 attribute 的完整 count（= MAX_TRAIL_POINTS
    // 40,000），不是 drawRange，所以每记录一个点都要全量扫两遍——实测每点 0.34 ms，
    // 与已记录点数无关。上升段每帧能记录好几个点，这是白扔的帧预算。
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

  /** 重跑仿真时清空拖尾，几何体本身复用不重新分配。 */
  reset(): void {
    this.pointCount = 0
    this.lastRecorded = null
    this.overflowWarned = false
    this.historyGeometry.setDrawRange(0, 0)
    this.predictedLine.visible = false
    this.missCircle.visible = false
  }

  dispose(): void {
    this.historyGeometry.dispose()
    this.historyMaterial.dispose()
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
