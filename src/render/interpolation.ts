import { Matrix4, Quaternion, Vector3 } from 'three'
import type { DerivedState, RenderInterpolation, VehicleState } from '@/types'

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
  private readonly from = new Quaternion()
  private readonly to = new Quaternion()
  private readonly basis = new Matrix4()
  private readonly x = new Vector3()
  private readonly y = new Vector3()
  private readonly z = new Vector3()
  private source?: VehicleState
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
