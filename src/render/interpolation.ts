import { Matrix4, Quaternion, Vector3 } from 'three'
import type { CompanionSnapshot, DerivedState, RenderInterpolation, VehicleState } from '@/types'

type EnuFrame = NonNullable<DerivedState['targetEnuFrame']>

function createFrame() {
  return { nose: new Vector3(), belly: new Vector3(), up: new Vector3() }
}

/** 仅渲染器持有的暂存，采样不会写入物理状态或遥测。 */
export class RenderPose {
  private readonly position = new Vector3()
  private readonly velocity = new Vector3()
  private readonly attitude = new Quaternion()
  private readonly local = createFrame()
  private readonly target = createFrame()
  private readonly companionPosition = new Vector3()
  private readonly companionVelocity = new Vector3()
  private readonly companionFrame = createFrame()
  private readonly from = new Quaternion()
  private readonly to = new Quaternion()
  private readonly basis = new Matrix4()
  private readonly x = new Vector3()
  private readonly y = new Vector3()
  private readonly z = new Vector3()
  private source?: VehicleState
  private companionSource?: CompanionSnapshot
  private sampledCompanion?: { -readonly [K in keyof CompanionSnapshot]: CompanionSnapshot[K] }
  state!: VehicleState
  derived!: DerivedState

  sample(state: VehicleState, derived: DerivedState, previous: RenderInterpolation | null): void {
    if (previous) {
      // 正常单步的位移受速度与步长限制。锚点跳转时直接显示新位置。
      const dt = state.t - previous.state.t
      const maxTravel = 1 + dt * Math.max(derived.groundSpeed, previous.derived.groundSpeed)
      if (this.x.copy(derived.enuPosition).distanceToSquared(previous.derived.enuPosition) > maxTravel ** 2) previous = null
    }
    if (!previous) {
      this.source = undefined
      this.state = state
      this.derived = derived
      return
    }
    if (state !== this.source) {
      this.source = state
      this.state = { ...state, q: this.attitude }
      this.derived = { ...derived, enuPosition: this.position, enuVelocity: this.velocity }
    }
    const { alpha } = previous
    this.state.t = previous.state.t + (state.t - previous.state.t) * alpha
    this.derived.altitude = previous.derived.altitude + (derived.altitude - previous.derived.altitude) * alpha
    this.position.lerpVectors(previous.derived.enuPosition, derived.enuPosition, alpha)
    this.velocity.lerpVectors(previous.derived.enuVelocity, derived.enuVelocity, alpha)
    this.attitude.copy(previous.state.q).slerp(this.to.copy(state.q), alpha)
    this.derived.localEnuFrame = this.frame(previous.derived.localEnuFrame, derived.localEnuFrame, alpha, this.local)
    this.derived.targetEnuFrame = this.frame(previous.derived.targetEnuFrame, derived.targetEnuFrame, alpha, this.target)
  }

  /** 用与推进模块相同的亚步长 alpha 同步插值伴随载人舱，消除高速分离时的帧间相对抽搐。 */
  sampleCompanion(companion: CompanionSnapshot, previous: RenderInterpolation | null): CompanionSnapshot {
    const prev = previous?.companion
    if (!prev || prev.phase !== companion.phase || companion.phase === 'ATTACHED') {
      this.companionSource = undefined
      return companion
    }
    const dt = companion.state.t - prev.state.t
    if (dt <= 0) return companion
    const maxTravel = 1 + dt * Math.max(companion.speedMs, prev.speedMs)
    if (this.x.copy(companion.enuPosition).distanceToSquared(prev.enuPosition) > maxTravel ** 2) return companion
    if (companion !== this.companionSource) {
      this.companionSource = companion
      this.sampledCompanion = {
        ...companion,
        enuPosition: this.companionPosition,
        enuVelocity: this.companionVelocity,
        enuFrame: this.companionFrame,
      }
    }
    const alpha = previous!.alpha
    const out = this.sampledCompanion!
    this.companionPosition.lerpVectors(prev.enuPosition, companion.enuPosition, alpha)
    this.companionVelocity.lerpVectors(prev.enuVelocity, companion.enuVelocity, alpha)
    this.frame(prev.enuFrame, companion.enuFrame, alpha, this.companionFrame)
    out.altitudeM = prev.altitudeM + (companion.altitudeM - prev.altitudeM) * alpha
    out.altitudeAglM = prev.altitudeAglM + (companion.altitudeAglM - prev.altitudeAglM) * alpha
    out.distanceFromPadM = Math.hypot(this.companionPosition.x, this.companionPosition.y)
    return out
  }

  private rotation(frame: EnuFrame, out: Quaternion): Quaternion {
    this.x.copy(frame.nose)
    this.z.copy(frame.belly)
    this.y.crossVectors(this.z, this.x).normalize()
    return out.setFromRotationMatrix(this.basis.makeBasis(this.x, this.y, this.z))
  }

  private frame(a: EnuFrame | undefined, b: EnuFrame | undefined, alpha: number, out: ReturnType<typeof createFrame>) {
    if (!a || !b) return b
    const q = this.rotation(a, this.from).slerp(this.rotation(b, this.to), alpha)
    out.nose.set(1, 0, 0).applyQuaternion(q)
    out.belly.set(0, 0, 1).applyQuaternion(q)
    // up 是当地铅垂方向，独立于箭体旋转。
    this.to.setFromUnitVectors(this.x.copy(a.up), this.z.copy(b.up))
    out.up.copy(a.up).applyQuaternion(this.from.identity().slerp(this.to, alpha))
    return out
  }
}
