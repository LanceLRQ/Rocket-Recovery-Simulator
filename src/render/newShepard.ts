import * as THREE from 'three'
import type { ActuatorState, CompanionSnapshot, DerivedState, VehicleState } from '@/types'
import { NEW_SHEPARD_SPEC as spec } from '@/vehicle/newShepard'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

/** 阶段 1 的几何占位，箭体和舱体均以结构底面为原点。 */
export class NewShepardModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly stackLength = spec.totalLength
  readonly plumeProfile: PlumeProfile = {
    propellant: spec.propellant, exitRadii: [0.69], minLength: 3, maxLength: 17,
    firingIndices: count => count > 0 ? [0] : [],
    perEngineIntensity: () => 1,
  }

  private readonly booster = new THREE.Group()
  private readonly capsule = new THREE.Group()
  private readonly gimbal = new THREE.Group()
  private readonly nozzle = new THREE.Object3D()
  private readonly rcs: THREE.Object3D[] = []
  private readonly brakes: THREE.Group[] = []
  private readonly tailFins: THREE.Group[] = []
  private readonly legs: THREE.Group[] = []
  private readonly chutes = [new THREE.Group(), new THREE.Group()]
  private readonly dust = new THREE.Mesh(
    new THREE.RingGeometry(2.1, 4, 32),
    new THREE.MeshBasicMaterial({ color: 0xb5825d, transparent: true, depthWrite: false, opacity: 0.46, side: THREE.DoubleSide }),
  )
  private readonly center = new THREE.Vector3()
  private readonly frameCenter = new THREE.Vector3()
  private readonly onboardOffset = new THREE.Vector3(1.9, 5.6, 0)
  private readonly onboardAim = new THREE.Vector3(1.8, -12, 0)
  private attached = true

  constructor() {
    const pale = new THREE.MeshStandardMaterial({ color: 0xe9ebec, roughness: 0.62 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x23282d, roughness: 0.59 })
    const blue = new THREE.MeshStandardMaterial({ color: 0x246bbb, roughness: 0.56 })
    const red = new THREE.MeshStandardMaterial({ color: 0xf47950, roughness: 0.78 })
    const radius = spec.diameter / 2
    const capsuleHeight = spec.totalLength - spec.length
    this.object.add(this.booster, this.capsule, this.dust)

    const engineBayHeight = 0.48
    const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, spec.length - engineBayHeight, 24), pale)
    fuselage.position.y = (spec.length + engineBayHeight) / 2
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(2.1, radius, 0.7, 24), blue)
    ring.position.y = spec.length - 0.55
    this.booster.add(fuselage, ring, this.gimbal)
    const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.69, engineBayHeight, 16, 1, true), dark)
    bell.position.y = engineBayHeight / 2
    this.gimbal.add(bell, this.nozzle)

    for (let i = 0; i < 8; i++) {
      const azimuth = i * Math.PI / 4
      const mount = new THREE.Group()
      mount.rotation.y = azimuth
      const hinge = new THREE.Group()
      hinge.position.set(radius, spec.length - 1.3, 0)
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.1, 0.65), blue)
      plate.position.y = 0.55
      hinge.add(plate)
      mount.add(hinge)
      this.booster.add(mount)
      this.brakes.push(hinge)
      if (i % 2 !== 0) continue

      const fin = new THREE.Group()
      fin.position.set(radius, 1.65, 0)
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.14, 0.12), dark)
      blade.position.x = 0.34
      fin.add(blade)
      const leg = new THREE.Group()
      leg.position.set(radius - 0.06, 1.55, 0)
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.65, 0.21), dark)
      strut.position.y = -1.325
      leg.add(strut)
      const jet = new THREE.Object3D()
      jet.position.set(radius + 0.04, spec.length - 1, 0)
      mount.add(fin, leg, jet)
      this.tailFins.push(fin)
      this.legs.push(leg)
      this.rcs.push(jet)
    }

    const crewCabin = new THREE.Mesh(new THREE.CylinderGeometry(0.77, 1.9, capsuleHeight, 24), pale)
    crewCabin.position.y = capsuleHeight / 2
    const windows = new THREE.Mesh(new THREE.CylinderGeometry(1.30, 1.52, 0.72, 24), dark)
    windows.position.y = 1.80
    this.capsule.add(crewCabin, windows)
    this.chutes.forEach((stage, i) => {
      const count = i === 0 ? 2 : 3
      const radius = i === 0 ? 1.6 : 3.2
      for (let j = 0; j < count; j++) {
        const canopy = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), j === 1 ? red : pale)
        const angle = j * 2 * Math.PI / count
        canopy.position.set(1.45 * radius * Math.cos(angle), 2 * radius, 1.45 * radius * Math.sin(angle))
        stage.add(canopy)
      }
      stage.position.y = capsuleHeight
      this.capsule.add(stage)
    })
    this.dust.rotation.x = -Math.PI / 2
    this.reset()
  }

  update(_state: VehicleState, derived: DerivedState, actuator: ActuatorState): void {
    enuToThreeVector3(derived.enuPosition, this.booster.position)
    const contact = derived.groundContact
    if (contact?.upright) this.booster.position.y = contact.surfaceY - contact.compression
    const frame = derived.localEnuFrame ?? derived.targetEnuFrame
    if (frame) enuFrameToThreeQuaternion(frame, this.booster.quaternion)
    else this.booster.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))
    this.gimbal.rotation.set(actuator.gimbalPitch, 0, actuator.gimbalYaw)
    this.tailFins.forEach((fin, i) => { fin.rotation.x = actuator.gridfinActual[i]! })
    this.legs.forEach(leg => {
      leg.visible = actuator.legDeployRatio > 0
      leg.rotation.z = Math.acos(1.55 / 2.65) * actuator.legDeployRatio
    })
  }

  setDragBrakeDeploy(ratio: number): void {
    for (const hinge of this.brakes) hinge.rotation.z = -THREE.MathUtils.degToRad(75) * ratio
  }

  setCompanionState(snapshot: CompanionSnapshot | null): THREE.Object3D {
    this.attached = !snapshot || snapshot.phase === 'ATTACHED'
    if (this.attached) {
      this.capsule.position.set(0, spec.length, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
      this.capsule.quaternion.copy(this.booster.quaternion)
    } else if (snapshot) {
      enuToThreeVector3(snapshot.enuPosition, this.capsule.position)
      enuFrameToThreeQuaternion(snapshot.enuFrame, this.capsule.quaternion)
    }
    this.chutes.forEach((group, i) => {
      const inflation = this.attached || snapshot?.phase === 'TOUCHDOWN' ? 0 : snapshot?.chuteState[i]?.inflation ?? 0
      group.visible = inflation > 0
      group.scale.setScalar(inflation)
    })
    this.dust.visible = snapshot?.retroActive ?? false
    if (this.dust.visible && snapshot) {
      this.dust.position.copy(this.capsule.position)
      this.dust.position.y -= snapshot.altitudeAglM - 0.04
      this.dust.scale.setScalar(1 + 1.2 * Math.max(0, 1 - snapshot.altitudeAglM))
    }
    return this.capsule
  }

  reset(): void {
    this.setDragBrakeDeploy(0)
    this.setCompanionState(null)
  }

  dispose(): void {
    const materials = new Set<THREE.Material>()
    this.object.traverse(child => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose()
        for (const material of Array.isArray(child.material) ? child.material : [child.material]) materials.add(material)
      }
    })
    for (const material of materials) material.dispose()
  }

  getEngineExhaustMounts(): THREE.Object3D[] { return [this.nozzle] }
  getRcsMounts(): THREE.Object3D[] { return this.rcs }
  getBasePosition(): THREE.Vector3 { return this.booster.position }
  getBodyQuaternion(): THREE.Quaternion { return this.booster.quaternion }
  getBodyPosition(): THREE.Vector3 {
    return this.center.set(0, spec.length / 2, 0).applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }
  getFramingPosition(): THREE.Vector3 {
    return this.frameCenter.set(0, (this.attached ? this.stackLength : spec.length) / 2, 0)
      .applyQuaternion(this.booster.quaternion).add(this.booster.position)
  }
  getOnboardCameraOffset(): THREE.Vector3 { return this.onboardOffset }
  getOnboardCameraAim(): THREE.Vector3 { return this.onboardAim }
}
