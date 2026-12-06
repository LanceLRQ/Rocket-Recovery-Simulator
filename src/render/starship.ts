import * as THREE from 'three'
import type { ActuatorState, DerivedState, VehicleState } from '@/types'
import { attitudeToThreeQuaternion, enuToThreeVector3 } from './adapters'
import type { ReentryParticles } from './particles'
import { localReentryFlow, reentryAppearance } from './reentryPlasma'
import { SHIP_LENGTH, StarshipBody, STARSHIP_PLUME, shipHeatingLevel } from './starshipBody'
import type { VehicleModel } from './vehicleModel'

export { SHIP_CATCH_PIN_HEIGHT, SHIP_LENGTH, SHIP_RADIUS, STARSHIP_PLUME, StarshipBody, shipHeatingLevel, shipRadiusAt, stainlessMaterial, type FlapAngles } from './starshipBody'

export class StarshipModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly plumeProfile = STARSHIP_PLUME
  readonly body = new StarshipBody()

  private readonly bodyPositionScratch = new THREE.Vector3()
  private readonly inverseBody = new THREE.Quaternion()
  private readonly reentryParticles = {
    intensity: 0,
    downstream: new THREE.Vector3(),
    emitters: Array.from({ length: 6 }, () => new THREE.Vector3()),
  }

  constructor() {
    this.object.add(this.body.group)
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt: number): void {
    this.body.group.position.copy(enuToThreeVector3(derived.enuPosition))
    if (derived.targetEnuFrame && (state.r.x !== 0 || state.r.y !== 0 || state.r.z !== 0)) {
      const nose = enuToThreeVector3(derived.targetEnuFrame.nose)
      const belly = enuToThreeVector3(derived.targetEnuFrame.belly)
      const lateral = new THREE.Vector3().crossVectors(nose, belly).normalize()
      this.body.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(lateral, nose, belly))
    } else {
      this.body.group.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    }
    this.body.setGimbal(actuator.gimbalPitch, actuator.gimbalYaw)
    if (actuator.flapActual) this.body.setFlapAngles(actuator.flapActual)
    const heat = shipHeatingLevel(derived.heatFlux ?? 0)
    const appearance = reentryAppearance(derived, heat)
    this.body.heatUniform.value = heat
    const { reentry } = this.body
    if (appearance.intensity > 0) {
      localReentryFlow(derived.enuVelocity, this.body.group.quaternion, reentry.flowDirLocal, this.inverseBody)
      this.body.updateFlapHeating()
    }
    reentry.update(appearance, dt)
    this.reentryParticles.intensity = appearance.ablation
  }

  reset(): void {
    this.rewindTo(0)
  }

  rewindTo(timeS: number): void {
    this.body.heatUniform.value = 0
    this.body.reentry.reset(timeS)
    this.body.updateFlapHeating()
    this.reentryParticles.intensity = 0
  }

  getReentryParticles(): ReentryParticles | undefined {
    if (!this.body.reentry.group.parent) return undefined
    if (this.reentryParticles.intensity > 0) {
      this.body.getReentryEmitters(this.reentryParticles.emitters)
      this.reentryParticles.downstream.copy(this.body.reentry.flowDirLocal)
        .applyQuaternion(this.body.group.quaternion).negate()
    }
    return this.reentryParticles
  }

  dispose(): void {
    this.body.dispose()
  }

  getEngineExhaustMounts(): THREE.Object3D[] {
    return this.body.engines.map((e) => e.exhaustExit)
  }

  getRcsMounts(): THREE.Object3D[] {
    return this.body.rcsMounts
  }

  getBodyPosition(): THREE.Vector3 {
    return this.bodyPositionScratch
      .set(0, SHIP_LENGTH / 2, 0)
      .applyQuaternion(this.body.group.quaternion)
      .add(this.body.group.position)
  }

  getBasePosition(): THREE.Vector3 {
    return this.body.group.position
  }

  getBodyQuaternion(): THREE.Quaternion {
    return this.body.group.quaternion
  }

  /** 箭顶外侧、背风一侧回望箭尾：腹部朝下下落时镜头在上方，看得到襟翼与瓦面边缘的辉光 */
  getOnboardCameraOffset(): THREE.Vector3 {
    return new THREE.Vector3(10, SHIP_LENGTH / 2 + 14, -8)
  }

  getOnboardCameraAim(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, 0)
  }
}
