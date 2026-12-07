import * as THREE from 'three'
import type { ActuatorState, BoosterId, DerivedState, VehicleState } from '@/types'
import { FALCON_HEAVY_LAYOUT, FALCON_HEAVY_SPEC } from '@/vehicle/falconHeavy'
import { enuToThreeVector3, threeToEnuVector3 } from './adapters'
import type { MultiBoosterRenderInput } from './index'
import { RenderPose } from './interpolation'
import type { PlumeSource } from './plume'
import { RocketModel } from './rocket'
import type { VehicleModel } from './vehicleModel'

const { centerSpacing, diameter, noseConeLength, totalLength } = FALCON_HEAVY_LAYOUT
const ids = ['core', 'sideLeft', 'sideRight'] as const

export class FalconHeavyModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly stackLength = totalLength
  readonly boosters = {
    core: new RocketModel(),
    sideLeft: new RocketModel(noseConeLength),
    sideRight: new RocketModel(noseConeLength),
  } as const
  readonly plumeProfile = {
    ...this.boosters.core.plumeProfile,
    exitRadii: ids.flatMap(id => this.boosters[id].plumeProfile.exitRadii),
    firingIndices: FALCON_HEAVY_SPEC.firingNozzles,
  }
  private readonly struts = new THREE.Group()
  private readonly beam = new THREE.CylinderGeometry(0.14, 0.14, centerSpacing - diameter + 0.16, 12)
  private readonly metal = new THREE.MeshStandardMaterial({ color: 0x999a9b, roughness: 0.58, metalness: 0.65 })
  private readonly offset = new THREE.Vector3()
  private readonly poses = { core: new RenderPose(), sideLeft: new RenderPose(), sideRight: new RenderPose() }
  private readonly contactPlane = new THREE.Plane()

  constructor() {
    this.object.name = 'falcon-heavy'
    for (const id of ids) {
      this.boosters[id].object.name = id
      this.object.add(this.boosters[id].object)
    }
    this.struts.name = 'attach-struts'
    for (const side of [-1, 1]) {
      for (const height of [5, 38]) {
        const beam = new THREE.Mesh(this.beam, this.metal)
        beam.rotation.x = Math.PI / 2
        beam.position.set(0, height, side * centerSpacing / 2)
        this.struts.add(beam)
      }
    }
    this.object.add(this.struts)
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, dt: number): void {
    this.boosters.core.update(state, derived, actuator, dt)
    for (const id of ['sideLeft', 'sideRight'] as const) {
      this.offset.set(0, 0, id === 'sideLeft' ? -centerSpacing : centerSpacing)
        .applyQuaternion(this.getBodyQuaternion()).add(this.getBasePosition())
      this.boosters[id].update(state, { ...derived, enuPosition: threeToEnuVector3(this.offset) }, actuator, dt)
    }
    this.updateStruts(true)
  }

  updateMulti(inputs: Readonly<Record<BoosterId, MultiBoosterRenderInput>>, coupled: boolean, dt: number): void {
    for (const id of ids) {
      const { state, actuator, derived, worldEnuPosition, worldEnuVelocity, worldEnuFrame } = inputs[id]
      const contact = derived.groundContact
      if (contact) {
        const normal = enuToThreeVector3(worldEnuFrame.up, this.contactPlane.normal).normalize()
        const ground = enuToThreeVector3(worldEnuPosition, this.offset)
          .addScaledVector(normal, contact.surfaceY - derived.enuPosition.z)
        this.contactPlane.setFromNormalAndCoplanarPoint(normal, ground)
      }
      const pose = this.poses[id]
      pose.sample(state, {
        ...derived, enuPosition: worldEnuPosition, enuVelocity: worldEnuVelocity,
        localEnuFrame: worldEnuFrame, targetEnuFrame: worldEnuFrame,
      }, inputs[id].previous ?? null)
      this.boosters[id].update(pose.state, contact ? { ...pose.derived, contactPlane: this.contactPlane } : pose.derived, actuator, dt)
    }
    this.updateStruts(coupled)
  }

  private updateStruts(coupled: boolean): void {
    this.struts.visible = coupled
    if (coupled) {
      this.struts.position.copy(this.getBasePosition())
      this.struts.quaternion.copy(this.getBodyQuaternion())
    }
  }

  setCoreExpendable(expendable: boolean): void {
    this.boosters.core.setRecoveryHardwareVisible(!expendable)
  }

  isCoreExpendable(): boolean {
    return !this.boosters.core.isRecoveryHardwareVisible()
  }

  getSideStrutsVisible() { return this.struts.visible }
  getBoosterBodyPosition(id: BoosterId) { return this.boosters[id].getBodyPosition() }
  getBoosterBasePosition(id: BoosterId) { return this.boosters[id].getBasePosition() }
  getBoosterQuaternion(id: BoosterId) { return this.boosters[id].getBodyQuaternion() }
  getBoosterOnboardOffset(id: BoosterId) { return this.boosters[id].getOnboardCameraOffset() }
  getBoosterOnboardAim(id: BoosterId) { return this.boosters[id].getOnboardCameraAim() }
  getBoosterPlumeSources(): Readonly<Record<BoosterId, PlumeSource>> { return this.boosters }
  getBoosterRcsMounts(id: BoosterId) { return this.boosters[id].getRcsMounts() }
  getBodyPosition() { return this.getBoosterBodyPosition('core') }
  getBasePosition() { return this.getBoosterBasePosition('core') }
  getBodyQuaternion() { return this.getBoosterQuaternion('core') }
  getOnboardCameraOffset() { return this.getBoosterOnboardOffset('core') }
  getOnboardCameraAim() { return this.getBoosterOnboardAim('core') }
  getRcsMounts() { return this.getBoosterRcsMounts('core') }
  getEngineExhaustMounts() { return ids.flatMap(id => this.boosters[id].getEngineExhaustMounts()) }
  setSootEnabled(enabled: boolean) { for (const id of ids) this.boosters[id].setSootEnabled(enabled) }
  rewindTo(timeS: number) { this.boosters.core.rewindUpperStage(timeS) }
  reset() {
    for (const id of ids) this.boosters[id].reset()
    this.updateStruts(true)
  }
  dispose() {
    for (const id of ids) this.boosters[id].dispose()
    this.beam.dispose()
    this.metal.dispose()
  }
}
