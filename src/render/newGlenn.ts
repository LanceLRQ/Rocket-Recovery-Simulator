import * as THREE from 'three'
import type { ActuatorState, DerivedState, Phase, VehicleState } from '@/types'
import { NEW_GLENN_SPEC as spec } from '@/vehicle/newGlenn'
import { attitudeToThreeQuaternion, enuFrameToThreeQuaternion, enuToThreeVector3 } from './adapters'
import { bellNozzleGeometry, fairingGeometry } from './rocketGeometry'
import type { PlumeProfile, VehicleModel } from './vehicleModel'

const RADIUS = spec.diameter / 2
const NOZZLE_HEIGHT = 1.9
const NOZZLE_MOUNT_Y = NOZZLE_HEIGHT + 0.55
const NOZZLE_EXIT_RADIUS = 0.92
const SKIRT_TOP_Y = 8.5
const FOOT_RADIUS = 0.55
const FOOT_HEIGHT = 0.16
const LEG_HINGE = new THREE.Vector3(RADIUS - 0.15, SKIRT_TOP_Y - 0.3, 0)
const UP = new THREE.Vector3(0, 1, 0)
const ATTACHED_PHASES = new Set<Phase>(['PRELAUNCH', 'LIFTOFF', 'PITCH_KICK', 'GRAVITY_TURN', 'MECO'])

/** 以载具规格为尺度的 Stage 1 程序化占位。 */
export class NewGlennModel implements VehicleModel {
  readonly object = new THREE.Group()
  readonly stackLength = spec.totalLength
  readonly plumeProfile: PlumeProfile = {
    propellant: spec.propellant,
    exitRadii: Array<number>(spec.engine.count).fill(NOZZLE_EXIT_RADIUS),
    minLength: 8,
    maxLength: 23,
    firingIndices: spec.firingNozzles,
    perEngineIntensity: count => count <= 1 ? 1 : 1.5 / Math.sqrt(count),
  }
  private readonly upperStage = new THREE.Group()
  private readonly exhaust: THREE.Object3D[] = []
  private readonly gimbals: THREE.Group[] = []
  private readonly fins: THREE.Mesh[] = []
  private readonly rcs: THREE.Object3D[] = []
  private readonly legs: { strut: THREE.Mesh; foot: THREE.Mesh }[] = []
  private readonly geometries = new Set<THREE.BufferGeometry>()
  private readonly materials = new Set<THREE.Material>()
  private readonly bodyPosition = new THREE.Vector3()
  private readonly framingPosition = new THREE.Vector3()
  private readonly legDirection = new THREE.Vector3()
  private readonly legRotation = new THREE.Quaternion()

  constructor() {
    this.object.name = 'new-glenn'
    this.upperStage.name = 'ng-upper-stage'
    this.upperStage.position.y = spec.length
    this.object.add(this.upperStage)

    const white = new THREE.MeshStandardMaterial({ color: 0xf0f3f7, roughness: 0.58 })
    const navy = new THREE.MeshStandardMaterial({ color: 0x183047, roughness: 0.67 })
    const steel = new THREE.MeshStandardMaterial({ color: 0x555d65, metalness: 0.56, roughness: 0.52 })
    const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, name: string) => {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = name
      mesh.castShadow = mesh.receiveShadow = true
      this.geometries.add(geometry)
      this.materials.add(material)
      parent.add(mesh)
      return mesh
    }
    const cylinder = (parent: THREE.Object3D, bottom: number, top: number, material: THREE.MeshStandardMaterial, name: string) => {
      add(parent, new THREE.CylinderGeometry(RADIUS, RADIUS, top - bottom, 32), material, name)
        .position.y = (bottom + top) / 2
    }

    const interstageBottom = spec.length - 4.5
    cylinder(this.object, SKIRT_TOP_Y, interstageBottom, white, 'ng-core')
    cylinder(this.object, interstageBottom, spec.length, navy, 'ng-interstage')
    add(this.object, new THREE.CylinderGeometry(RADIUS, RADIUS + 0.35, SKIRT_TOP_Y - NOZZLE_MOUNT_Y, 32), navy, 'ng-skirt')
      .position.y = (SKIRT_TOP_Y + NOZZLE_MOUNT_Y) / 2
    const fairingBase = this.stackLength - spec.length - 22
    cylinder(this.upperStage, 0, fairingBase, white, 'ng-second-stage')
    add(this.upperStage, fairingGeometry({
      bodyRadius: RADIUS, fairingRadius: (spec.fairingDiameter ?? spec.diameter) / 2,
      boattailLength: 0.5, cylinderLength: 10.5, noseLength: 11, radialSegments: 32,
    }), white, 'ng-fairing').position.y = fairingBase

    const nozzle = bellNozzleGeometry({ height: NOZZLE_HEIGHT, throatRadius: 0.25, exitRadius: NOZZLE_EXIT_RADIUS })
    for (const ring of spec.engineLayout) {
      for (let i = 0; i < ring.count; i++) {
        const angle = 2 * Math.PI * i / ring.count + (ring.angleOffset ?? 0)
        const radius = RADIUS * 0.67 * ring.radius
        const pivot = new THREE.Group()
        pivot.position.set(radius * Math.cos(angle), NOZZLE_MOUNT_Y, radius * Math.sin(angle))
        this.object.add(pivot)
        add(pivot, nozzle, steel, 'ng-nozzle')
        if (spec.engine.gimballedNozzles?.includes(this.exhaust.length)) this.gimbals.push(pivot)
        const mount = new THREE.Object3D()
        mount.position.y = -NOZZLE_HEIGHT
        pivot.add(mount)
        this.exhaust.push(mount)
      }
    }

    const strake = new THREE.Shape()
    strake.moveTo(RADIUS - 0.08, 3.5)
    strake.lineTo(RADIUS + 1.4, 4.5)
    strake.lineTo(RADIUS + 0.95, 14.5)
    strake.lineTo(RADIUS - 0.08, 21)
    strake.closePath()
    const strakeGeometry = new THREE.ExtrudeGeometry(strake, { depth: 0.28, bevelEnabled: false }).translate(0, 0, -0.14)
    for (const angle of [0, Math.PI]) add(this.object, strakeGeometry, navy, 'ng-strake').rotation.y = angle

    const fin = new THREE.Shape()
    fin.moveTo(0, -1.3)
    fin.lineTo(3.2, -1.2)
    fin.lineTo(2.7, 0.55)
    fin.lineTo(0, 1.3)
    fin.closePath()
    const finGeometry = new THREE.ExtrudeGeometry(fin, { depth: 0.24, bevelEnabled: false }).translate(0, 0, -0.12)
    for (let i = 0; i < spec.gridFin.count; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = i * 2 * Math.PI / spec.gridFin.count
      this.object.add(radial)
      const surface = add(radial, finGeometry, navy, 'ng-forward-fin')
      surface.position.set(RADIUS - 0.08, 48.5, 0)
      this.fins.push(surface)
      const port = new THREE.Object3D()
      port.position.set(RADIUS + 0.05, 51, 0.65)
      radial.add(port)
      this.rcs.push(port)
    }

    const strutGeometry = new THREE.BoxGeometry(0.39, 1, 0.52)
    const footGeometry = new THREE.CylinderGeometry(FOOT_RADIUS, FOOT_RADIUS, FOOT_HEIGHT, 16)
    for (let i = 0; i < spec.landingLegs.count; i++) {
      const radial = new THREE.Group()
      radial.rotation.y = i * 2 * Math.PI / spec.landingLegs.count
      this.object.add(radial)
      this.legs.push({
        strut: add(radial, strutGeometry, steel, 'ng-leg'),
        foot: add(radial, footGeometry, steel, 'ng-leg-foot'),
      })
    }
    this.reset()
  }

  update(state: VehicleState, derived: DerivedState, actuator: ActuatorState, _dt: number): void {
    enuToThreeVector3(derived.enuPosition, this.object.position)
    const frame = derived.localEnuFrame ?? derived.targetEnuFrame
    if (frame) enuFrameToThreeQuaternion(frame, this.object.quaternion)
    else this.object.quaternion.copy(attitudeToThreeQuaternion(derived.pitch, derived.yaw, derived.roll))

    for (const gimbal of this.gimbals) gimbal.rotation.set(actuator.gimbalPitch, 0, actuator.gimbalYaw)
    this.fins.forEach((fin, i) => { fin.rotation.x = actuator.gridfinActual[i]! })
    this.setLegDeployment(actuator.legDeployRatio)
    if (state.phase !== 'FAILED') this.upperStage.visible = ATTACHED_PHASES.has(state.phase)
  }

  private setLegDeployment(ratio: number): void {
    const progress = THREE.MathUtils.smoothstep(ratio, 0, 1)
    const x = THREE.MathUtils.lerp(RADIUS - 0.25, spec.landingLegs.span / 2 - FOOT_RADIUS, progress)
    const y = THREE.MathUtils.lerp(NOZZLE_MOUNT_Y, FOOT_HEIGHT / 2, progress)
    this.legDirection.set(x, y, 0).sub(LEG_HINGE)
    const length = this.legDirection.length()
    this.legRotation.setFromUnitVectors(UP, this.legDirection.multiplyScalar(1 / length))
    for (const { strut, foot } of this.legs) {
      strut.visible = foot.visible = ratio > 0
      foot.position.set(x, y, 0)
      strut.position.copy(LEG_HINGE).addScaledVector(this.legDirection, length / 2)
      strut.scale.y = length
      strut.quaternion.copy(this.legRotation)
    }
  }

  reset(): void {
    this.upperStage.visible = true
    for (const gimbal of this.gimbals) gimbal.rotation.set(0, 0, 0)
    for (const fin of this.fins) fin.rotation.x = 0
    this.setLegDeployment(0)
  }

  getEngineExhaustMounts(): THREE.Object3D[] { return this.exhaust }
  getRcsMounts(): THREE.Object3D[] { return this.rcs }
  getBasePosition(): THREE.Vector3 { return this.object.position }
  getBodyQuaternion(): THREE.Quaternion { return this.object.quaternion }
  getOnboardCameraOffset(): THREE.Vector3 { return new THREE.Vector3(10, 0.75 * spec.length, 0) }
  getOnboardCameraAim(): THREE.Vector3 { return new THREE.Vector3() }

  getBodyPosition(): THREE.Vector3 {
    return this.bodyPosition.set(0, spec.length / 2, 0).applyQuaternion(this.object.quaternion).add(this.object.position)
  }

  getFramingPosition(): THREE.Vector3 {
    const length = this.upperStage.visible ? this.stackLength : spec.length
    return this.framingPosition.set(0, length / 2, 0).applyQuaternion(this.object.quaternion).add(this.object.position)
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
  }
}
