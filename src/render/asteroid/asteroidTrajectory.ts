import * as THREE from 'three'
import type { Quat, Vec3 } from '@/types'
import { aciQuatToThree, aciToThreeVec3 } from './coords'

export type AsteroidTrajectoryFrame = 'INERTIAL' | 'BODY'
const CAPACITY = 8192
const SAMPLE_INTERVAL_S = 0.25

function createTrail(color: number, capacity = CAPACITY, opacity = 0.7) {
  const geometry = new THREE.BufferGeometry()
  const positions = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3)
    .setUsage(THREE.DynamicDrawUsage)
  positions.onUpload(() => positions.clearUpdateRanges())
  geometry.setAttribute('position', positions)
  geometry.setDrawRange(0, 0)
  const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, toneMapped: false, depthWrite: false })
  const line = new THREE.Line(geometry, material)
  line.frustumCulled = false
  return { line, positions }
}

function createReplayTrail(name: string, points: readonly Vec3[]) {
  const flown = createTrail(0x58bfff, points.length + 1, 0.95)
  const upcoming = createTrail(0x4572a2, points.length + 1, 0.38)
  flown.line.name = `replay-${name}-flown`
  upcoming.line.name = `replay-${name}-upcoming`
  points.forEach((p, i) => {
    flown.positions.setXYZ(i, p.x, p.z, -p.y)
    upcoming.positions.setXYZ(i + 1, p.x, p.z, -p.y)
  })
  return { flown, upcoming, points }
}

/** 固连轨迹逐点存入采样时刻的本体系；显示时整条线只乘当前小行星姿态。 */
export class AsteroidTrajectoryTrail {
  readonly object = new THREE.Group()
  private readonly inertial = createTrail(0x58d6de)
  private readonly body = createTrail(0xf3af54)
  private readonly times = new Float64Array(CAPACITY)
  private readonly attitudes = new Float32Array(CAPACITY * 4)
  private readonly point = new THREE.Vector3()
  private readonly inverse = new THREE.Quaternion()
  private count = 0
  private frame: AsteroidTrajectoryFrame = 'INERTIAL'
  private replay?: { inertial: ReturnType<typeof createReplayTrail>; body: ReturnType<typeof createReplayTrail>;
    passed: number; t: number }

  constructor() {
    this.inertial.line.name = 'inertial-trail'
    this.body.line.name = 'body-trail'
    this.object.add(this.inertial.line, this.body.line)
    this.setFrame('INERTIAL')
  }

  setFrame(frame: AsteroidTrajectoryFrame): void {
    this.frame = frame
    this.inertial.line.visible = !this.replay && frame === 'INERTIAL'
    this.body.line.visible = !this.replay && frame === 'BODY'
    if (this.replay) {
      const { inertial, body } = this.replay
      inertial.flown.line.visible = inertial.upcoming.line.visible = frame === 'INERTIAL'
      body.flown.line.visible = body.upcoming.line.visible = frame === 'BODY'
    }
  }

  setVisible(visible: boolean): void {
    this.object.visible = visible
  }

  setReplayPath(pointsInertial: readonly Vec3[], pointsBody: readonly Vec3[]): void {
    this.reset()
    const inertial = createReplayTrail('inertial', pointsInertial)
    const body = createReplayTrail('body', pointsBody)
    this.replay = { inertial, body, passed: 0, t: -Infinity }
    this.object.add(inertial.upcoming.line, inertial.flown.line, body.upcoming.line, body.flown.line)
    this.setFrame(this.frame)
  }

  update(t: number, r: Vec3, asteroidQ: Quat, replayPassedCount?: number): void {
    if (this.replay && replayPassedCount !== undefined) {
      const replay = this.replay
      if (t === replay.t) return
      const q = aciQuatToThree(asteroidQ, this.inverse)
      replay.body.flown.line.quaternion.copy(q)
      replay.body.upcoming.line.quaternion.copy(q)
      const p = aciToThreeVec3(r, this.point)
      for (const path of [replay.inertial, replay.body]) {
        const { points, flown, upcoming } = path
        const old = replay.passed, next = replayPassedCount
        if (old > 0 && old < points.length && old !== next) {
          const end = points[old]!, start = points[old - 1]!
          flown.positions.setXYZ(old, end.x, end.z, -end.y)
          upcoming.positions.setXYZ(old, start.x, start.z, -start.y)
        }
        if (next < points.length) {
          flown.positions.setXYZ(next, p.x, p.y, p.z)
          upcoming.positions.setXYZ(next, p.x, p.y, p.z)
        }
        flown.positions.needsUpdate = upcoming.positions.needsUpdate = true
        flown.line.geometry.setDrawRange(0, Math.min(next + 1, points.length))
        upcoming.line.geometry.setDrawRange(next, next === points.length ? 0 : points.length + 1 - next)
        p.applyQuaternion(q.invert())
      }
      replay.passed = replayPassedCount
      replay.t = t
      return
    }
    if (this.count && t < this.times[this.count - 1]) this.rewindTo(t)
    const last = this.count - 1
    // 最新端点始终跟随探测器；每隔 0.25 仿真秒固定一个历史点。
    const append = !this.count || (t > this.times[last] &&
      (last === 0 || this.times[last] - this.times[last - 1] >= SAMPLE_INTERVAL_S))
    let firstChanged = append ? this.count : last
    if (append && this.count === CAPACITY) {
      // 缓冲满时一次腾出半段；长时间运行也能继续追加，搬移开销摊到数千个样本。
      const drop = CAPACITY / 2
      this.times.copyWithin(0, drop)
      this.attitudes.copyWithin(0, drop * 4)
      this.inertial.positions.array.copyWithin(0, drop * 3)
      this.body.positions.array.copyWithin(0, drop * 3)
      this.count -= drop
      firstChanged = 0
    }
    if (append) this.count++
    const i = this.count - 1
    this.times[i] = t
    const q = aciQuatToThree(asteroidQ, this.body.line.quaternion)
    q.toArray(this.attitudes, i * 4)
    const p = aciToThreeVec3(r, this.point)
    this.inertial.positions.setXYZ(i, p.x, p.y, p.z)
    p.applyQuaternion(this.inverse.copy(q).invert())
    this.body.positions.setXYZ(i, p.x, p.y, p.z)
    for (const { positions, line } of [this.inertial, this.body]) {
      // 不可见参考系可能许久未上传，合并成一个范围即可。
      const start = Math.min(firstChanged * 3, positions.updateRanges[0]?.start ?? Infinity)
      positions.clearUpdateRanges()
      positions.addUpdateRange(start, this.count * 3 - start)
      positions.needsUpdate = true
      line.geometry.setDrawRange(0, this.count)
    }
  }

  rewindTo(t: number): void {
    while (this.count && this.times[this.count - 1] > t) this.count--
    this.inertial.line.geometry.setDrawRange(0, this.count)
    this.body.line.geometry.setDrawRange(0, this.count)
    if (this.count) this.body.line.quaternion.fromArray(this.attitudes, (this.count - 1) * 4).normalize()
    else this.body.line.quaternion.identity()
  }

  reset(): void {
    this.rewindTo(-Infinity)
    if (this.replay) {
      const { inertial, body } = this.replay
      for (const { line } of [inertial.flown, inertial.upcoming, body.flown, body.upcoming]) {
        line.geometry.dispose()
        line.material.dispose()
        line.removeFromParent()
      }
      this.replay = undefined
      this.setFrame(this.frame)
    }
  }

  dispose(): void {
    this.reset()
    for (const { line } of [this.inertial, this.body]) {
      line.geometry.dispose()
      line.material.dispose()
    }
    this.object.clear()
    this.object.removeFromParent()
  }
}
